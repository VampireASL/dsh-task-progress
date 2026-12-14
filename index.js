/**
 * Task-progress Host half.
 *
 * Aggregates live progress on the Host (running agents + background jobs +
 * download output parsing), exposes it over a token-protected local SSE/command
 * HTTP server on 127.0.0.1, and launches a separate Electron helper window
 * (its own OS window, independent of the DSH window) that renders the floating
 * task-progress card. This mirrors the dsh-pet desktop-helper pattern.
 */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'task-progress';
export const inject = ['jobs', 'agents'];

const PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url));

// ---------- download progress parsing (mirror of the client parser) ----------
function clampPct(v) { return Math.max(0, Math.min(100, v)); }

function toBytes(num, unit) {
  const n = parseFloat(String(num).replace(/,/g, ''));
  if (!isFinite(n)) return undefined;
  const u = String(unit || '').toUpperCase().replace(/\s+/g, '').replace(/IB$/, 'B').replace(/^([KMGTP])$/, '$1B');
  const map = { B: 1, KB: 1024, MB: 1048576, GB: 1073741824, TB: 1099511627776, PB: 1125899906842624 };
  return n * (map[u] !== undefined ? map[u] : 1);
}

function parseEta(str) {
  if (str == null) return undefined;
  const s = String(str).trim();
  if (!s) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(s)) return parseFloat(s);
  const re = /(\d+)\s*([hms])/gi;
  let total = 0;
  let found = false;
  let m;
  while ((m = re.exec(s)) !== null) {
    found = true;
    const n = parseFloat(m[1]);
    const u = m[2].toLowerCase();
    total += u === 'h' ? n * 3600 : u === 'm' ? n * 60 : n;
  }
  return found ? total : undefined;
}

function parseSizeToken(token) {
  const m = /^([\d.,]+)\s*([KMGT]?)(?:i?B)?$/i.exec(String(token || '').trim());
  if (!m) return undefined;
  return toBytes(m[1], m[2] || '');
}

function parseClock(token) {
  const m = /^(?:(\d+):)?(\d+):(\d+)$/.exec(String(token || '').trim());
  if (!m) return undefined;
  if (m[1] !== undefined) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number(m[2]) * 60 + Number(m[3]);
}

function parseProgressLine(line) {
  const clipped = line.slice(0, 2000);
  // curl default progress meter (stderr table row):
  //  89 24.00M  89 21.37M   0      0  1.50M      0   00:15   00:14   00:01  1.49M
  if (!clipped.includes('%') && /\d+:\d+/.test(clipped)) {
    const f = clipped.trim().split(/\s+/);
    if (f.length >= 12) {
      const pct = parseFloat(f[0]);
      const totalBytes = parseSizeToken(f[1]);
      const downloadedBytes = parseSizeToken(f[3]);
      const avgSpeed = parseSizeToken(f[6]);
      const speedBps = parseSizeToken(f[11]);
      if (totalBytes != null || downloadedBytes != null) {
        return {
          percent: isFinite(pct) ? clampPct(pct) : undefined,
          downloadedBytes,
          totalBytes,
          speedBps: speedBps != null ? speedBps : avgSpeed,
          etaSeconds: parseClock(f[10]),
        };
      }
    }
  }
  if (/DL:|ETA:/.test(clipped) && /(?:\d|%)/.test(clipped)) {
    const pct = /\((\d+(?:\.\d+)?)%\)/.exec(clipped);
    const ratio = /([\d.]+)\s*([KMGT]?i?B)\s*\/\s*([\d.]+)\s*([KMGT]?i?B)/.exec(clipped);
    const dl = /DL:\s*([\d.]+)\s*([KMGT]?i?B)/i.exec(clipped);
    const eta = /ETA:\s*([0-9a-zA-Z]+)/i.exec(clipped);
    if (pct || ratio) {
      return {
        percent: pct ? clampPct(parseFloat(pct[1])) : undefined,
        downloadedBytes: ratio ? toBytes(ratio[1], ratio[2]) : undefined,
        totalBytes: ratio ? toBytes(ratio[3], ratio[4]) : undefined,
        speedBps: dl ? toBytes(dl[1], dl[2]) : undefined,
        etaSeconds: eta ? parseEta(eta[1]) : undefined,
      };
    }
  }
  if (/\d+\s*%\s*\[/.test(clipped) || /\[[^\]]*\]\s*\d+\s*%/.test(clipped)) {
    const pct = /(\d{1,3})\s*%/.exec(clipped);
    const speed = /([\d.,]+)\s*([KMGT]?B\/s)/i.exec(clipped);
    const eta = /(?:eta|in)\s+([0-9][0-9a-zA-Z ]*)/i.exec(clipped);
    const after = /\]\s*([\d.,]+)\s*([KMGT]?)\b/.exec(clipped);
    return {
      percent: pct ? clampPct(parseFloat(pct[1])) : undefined,
      downloadedBytes: after ? toBytes(after[1], after[2] || 'B') : undefined,
      totalBytes: undefined,
      speedBps: speed ? toBytes(speed[1], speed[2].replace(/\/s$/i, '')) : undefined,
      etaSeconds: eta ? parseEta(eta[1]) : undefined,
    };
  }
  const pctMatch = /(\d{1,3}(?:\.\d+)?)\s*%/.exec(clipped);
  if (pctMatch) {
    const speed = /([\d.,]+)\s*([KMGT]?B\/s)/i.exec(clipped);
    return {
      percent: clampPct(parseFloat(pctMatch[1])),
      speedBps: speed ? toBytes(speed[1], speed[2].replace(/\/s$/i, '')) : undefined,
    };
  }
  return null;
}

function extractProgress(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  const lines = text.split(/[\r\n]+/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line || line.length > 4000) continue;
    const parsed = parseProgressLine(line);
    if (parsed) return parsed;
  }
  return null;
}

const DOWNLOAD_RE = /(?:^|[;&|(\s])(?:curl|wget|aria2c|git\s+clone|pip3?\s+install|python\s+-m\s+pip\s+install|uv\s+pip\s+install|npm\s+(?:i|install)|pnpm\s+(?:add|install)|yarn\s+add)(?=$|[\s;&|)])/i;
function isDownloadLabel(label) {
  return DOWNLOAD_RE.test(String(label || ''));
}

function dshHome() {
  const home = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh');
  return home;
}

function electronRelative() {
  if (process.platform === 'win32') return 'electron.exe';
  if (process.platform === 'darwin') return join('Electron.app', 'Contents', 'MacOS', 'Electron');
  return 'electron';
}

function resolveElectron() {
  const candidates = [];
  if (process.env.DSH_TASKPROGRESS_ELECTRON_PATH) candidates.push(process.env.DSH_TASKPROGRESS_ELECTRON_PATH);
  candidates.push(join(dshHome(), 'electron', electronRelative()));
  for (const p of candidates) {
    try {
      const st = statSync(p);
      if (st.isFile() && st.size > 0) return p;
    } catch {}
  }
  return undefined;
}

function hasDisplay() {
  if (process.platform === 'win32' || process.platform === 'darwin') return true;
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export async function apply(ctx) {
  const token = randomBytes(16).toString('hex');
  let disposed = false;
  const clients = new Set();
  const sessions = new Map(); // sessionId -> { id, title, kind, session, todos }
  const jobs = new Map(); // jobId -> { view, isDownload, download, lastOffset, tail, rate }
  let debounceTimer = null;
  let tickTimer = null;
  let heartbeatTick = 0;
  let helperChild = null;
  let restartTimer = null;
  let server = null;
  let port = 0;
  let helperNoSandbox = false;

  const logger = ctx.logger || console;

  // ---------- session tracking ----------
  function titleOf(session) {
    try {
      const svc = ctx.get('sessionTitle');
      if (svc && session) {
        const snap = svc.get(session);
        if (snap && snap.title) return snap.title;
      }
    } catch {}
    return undefined;
  }

  function todosOf(session) {
    try {
      const svc = ctx.get('sessionProjections');
      if (!svc || !session) return null;
      const snap = svc.snapshot(session, ['todos']);
      const todos = snap && snap.values ? snap.values.todos : null;
      if (!Array.isArray(todos)) return null;
      let done = 0;
      let total = 0;
      let running = null;
      for (const item of todos) {
        if (!item) continue;
        total += 1;
        if (item.status === 'completed') done += 1;
        if (item.status === 'in_progress' && !running) running = item.content || null;
      }
      return { done, total, running };
    } catch {
      return null;
    }
  }

  function upsertAgent(agent) {
    if (!agent || !agent.session) return;
    const id = String(agent.session.id);
    const running = agent.status === 'running';
    if (!running) {
      if (sessions.delete(id)) scheduleBroadcast();
      return;
    }
    const header = agent.session.header || {};
    const prev = sessions.get(id);
    const title = titleOf(agent.session) || (prev && prev.title) || id;
    sessions.set(id, {
      id,
      title,
      kind: header.origin === 'subagent' ? 'agent' : 'session',
      session: agent.session,
      todos: todosOf(agent.session),
    });
    scheduleBroadcast();
  }

  function refreshTodos() {
    for (const entry of sessions.values()) entry.todos = todosOf(entry.session);
  }

  try {
    for (const agent of ctx.agents.list()) upsertAgent(agent);
  } catch {}

  const offStatus = ctx.on('agent/status', (payload) => {
    try { if (payload && payload.agent) upsertAgent(payload.agent); } catch {}
  });
  const offCreated = ctx.on('agent/created', (payload) => {
    try { if (payload && payload.agent) upsertAgent(payload.agent); } catch {}
  });
  const offDisposed = ctx.on('agent/disposed', (payload) => {
    try {
      const agent = payload && payload.agent;
      if (agent && agent.session && sessions.delete(String(agent.session.id))) scheduleBroadcast();
    } catch {}
  });

  // ---------- job tracking ----------
  function jobEntry(job) {
    const id = String(job.id);
    let entry = jobs.get(id);
    if (!entry) {
      entry = { view: job, isDownload: isDownloadLabel(job.label), download: null, lastOffset: 0, tail: '', rate: null };
      jobs.set(id, entry);
    } else {
      entry.view = job;
      entry.isDownload = isDownloadLabel(job.label);
    }
    return entry;
  }

  function readJobOutput(entry) {
    const view = entry.view;
    try {
      const res = ctx.jobs.readAt(view.id, entry.lastOffset, view.owner);
      if (!res) return;
      if (typeof res.next === 'number' && res.next >= entry.lastOffset) entry.lastOffset = res.next;
      let text = '';
      for (const chunk of res.chunks || []) text += chunk.text || '';
      if (text) {
        entry.tail = (entry.tail + text).slice(-8192);
        const parsed = extractProgress(entry.tail);
        if (parsed) entry.download = parsed;
      }
    } catch {}
  }

  function jobEvent(evt) {
    if (!evt) return;
    try {
      if (evt.type === 'output') {
        const entry = jobs.get(String(evt.id));
        if (entry) {
          if (entry.view && entry.view.owner !== evt.owner && evt.owner !== undefined) entry.view = { ...entry.view, owner: evt.owner };
          if (entry.isDownload) readJobOutput(entry);
          scheduleBroadcast();
        }
        return;
      }
      const view = evt.job;
      if (!view) return;
      if (evt.type === 'removed') {
        jobs.delete(String(view.id));
        scheduleBroadcast();
        return;
      }
      const entry = jobEntry(view);
      if (entry.isDownload && (evt.type === 'settled' || evt.type === 'registered' || evt.type === 'progress')) {
        readJobOutput(entry);
      }
      if (evt.type === 'settled') pruneJobs();
      scheduleBroadcast();
    } catch {}
  }

  function pruneJobs() {
    const settled = [...jobs.values()]
      .filter((e) => e.view && e.view.status !== 'running' && e.view.status !== 'stopping')
      .sort((a, b) => (b.view.finishedAt || b.view.startedAt || 0) - (a.view.finishedAt || a.view.startedAt || 0));
    for (let i = 25; i < settled.length; i += 1) jobs.delete(String(settled[i].view.id));
  }

  let offJobEvents = null;
  try {
    offJobEvents = ctx.jobs.events.subscribe({ owners: 'all' }, jobEvent);
    // Seed with any jobs already registered before this plugin loaded.
    for (const job of ctx.jobs.list() || []) jobEntry(job);
  } catch {}

  // ---------- snapshot ----------
  function downloadView(entry, now) {
    const d = entry.download;
    if (!d) return null;
    let percent = d.percent;
    let totalBytes = d.totalBytes;
    let speed = d.speedBps;
    let eta = d.etaSeconds;
    if (totalBytes == null && d.downloadedBytes != null && typeof percent === 'number' && percent > 0) {
      totalBytes = d.downloadedBytes / (percent / 100);
    }
    if (percent == null && totalBytes != null && d.downloadedBytes != null && totalBytes > 0) {
      percent = clampPct((d.downloadedBytes / totalBytes) * 100);
    }
    if (d.downloadedBytes != null) {
      if (!entry.rate) entry.rate = { at: now, bytes: d.downloadedBytes, speed: null };
      const r = entry.rate;
      const dt = (now - r.at) / 1000;
      if (dt >= 0.5) {
        const delta = d.downloadedBytes - r.bytes;
        if (delta >= 0) {
          const inst = delta / dt;
          r.speed = r.speed != null ? r.speed * 0.6 + inst * 0.4 : inst;
          if (speed == null) speed = r.speed;
          if (eta == null && totalBytes != null && speed > 0) eta = Math.max(0, totalBytes - d.downloadedBytes) / speed;
          r.at = now;
          r.bytes = d.downloadedBytes;
        }
      }
    }
    return { percent, downloadedBytes: d.downloadedBytes, totalBytes, speedBps: speed, etaSeconds: eta };
  }

  function ownerInfo(owner) {
    if (!owner) return null;
    try {
      const agent = ctx.agents.get(owner);
      const session = agent ? agent.session : (ctx.get('sessions') ? ctx.get('sessions').get(owner) : null);
      if (!session) return null;
      const header = session.header || {};
      return { title: titleOf(session) || String(owner), isAgent: header.origin === 'subagent' };
    } catch {
      return null;
    }
  }

  function buildSnapshot() {
    const now = Date.now();
    refreshTodos();
    const sessionList = [...sessions.values()].map((s) => ({
      id: s.id, title: s.title, kind: s.kind, todos: s.todos,
    }));
    const jobList = [];
    for (const entry of jobs.values()) {
      const v = entry.view;
      if (!v) continue;
      const info = ownerInfo(v.owner);
      jobList.push({
        id: String(v.id),
        kind: v.kind,
        label: v.label,
        owner: v.owner ? String(v.owner) : null,
        ownerTitle: info ? info.title : null,
        ownerIsAgent: info ? info.isAgent : false,
        status: v.status,
        progress: v.progress || null,
        detail: v.detail || null,
        startedAt: v.startedAt || 0,
        finishedAt: v.finishedAt || null,
        isDownload: entry.isDownload,
        download: entry.isDownload ? downloadView(entry, now) : null,
        outputTotal: v.output ? v.output.total : 0,
      });
    }
    return { sessions: sessionList, jobs: jobList, now };
  }

  // ---------- SSE broadcast ----------
  function broadcast() {
    if (clients.size === 0) return;
    let data;
    try {
      data = 'data: ' + JSON.stringify(buildSnapshot()) + '\n\n';
    } catch {
      return;
    }
    for (const res of clients) {
      try { res.write(data); } catch {}
    }
  }

  function scheduleBroadcast() {
    if (debounceTimer || disposed) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      broadcast();
    }, 120);
  }

  // ---------- HTTP server ----------
  async function handleRequest(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;
    if (req.method === 'GET' && (p === '/' || p === '/window.css' || p === '/window.js')) {
      const files = {
        '/': ['window/index.html', 'text/html; charset=utf-8'],
        '/window.css': ['window/window.css', 'text/css; charset=utf-8'],
        '/window.js': ['window/window.js', 'application/javascript; charset=utf-8'],
      };
      const spec = files[p];
      try {
        const data = readFileSync(join(PACKAGE_ROOT, spec[0]));
        res.writeHead(200, { 'content-type': spec[1], 'cache-control': 'no-store' });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('not found');
      }
      return;
    }
    if (url.searchParams.get('token') !== token) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    if (req.method === 'GET' && p === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        'connection': 'keep-alive',
      });
      clients.add(res);
      try { res.write('retry: 1500\n\n'); res.write('data: ' + JSON.stringify(buildSnapshot()) + '\n\n'); } catch {}
      req.on('close', () => { clients.delete(res); });
      return;
    }
    if (req.method === 'POST' && p === '/command') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; if (body.length > 20000) { try { req.destroy(); } catch {} } });
      req.on('end', () => {
        let payload = {};
        try { payload = JSON.parse(body || '{}'); } catch {}
        let ok = false;
        try {
          if (payload.action === 'kill' && payload.jobId) {
            const entry = jobs.get(String(payload.jobId));
            if (entry && entry.view) {
              ctx.jobs.kill(entry.view.id, entry.view.owner, 'cancelled by the user');
              ok = true;
            }
          } else if (payload.action === 'killAll') {
            for (const entry of jobs.values()) {
              const v = entry.view;
              if (v && v.status === 'running') {
                try { ctx.jobs.kill(v.id, v.owner, 'cancelled by the user'); } catch {}
              }
            }
            ok = true;
          }
        } catch {
          ok = false;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok }));
        scheduleBroadcast();
      });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  }

  try {
    server = createServer((req, res) => {
      handleRequest(req, res).catch(() => {
        try { res.writeHead(500); res.end(); } catch {}
      });
    });
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', rejectListen);
        resolveListen();
      });
    });
    port = server.address().port;
  } catch (error) {
    logger.warn && logger.warn('[task-progress] HTTP server failed: ' + String(error));
    return;
  }

  // ---------- Electron helper window ----------
  function spawnHelper() {
    if (disposed || helperChild) return;
    if (!hasDisplay()) return;
    const electron = resolveElectron();
    if (!electron) {
      logger.warn && logger.warn('[task-progress] electron runtime not found (set DSH_TASKPROGRESS_ELECTRON_PATH or install one at $DSH_HOME/electron); detached window disabled');
      return;
    }
    const helperMain = join(PACKAGE_ROOT, 'helper', 'main.cjs');
    const env = { ...process.env, DSH_TASKPROGRESS_URL: 'http://127.0.0.1:' + port + '/?token=' + token };
    delete env.ELECTRON_RUN_AS_NODE;
    const args = helperNoSandbox ? ['--no-sandbox', helperMain] : [helperMain];
    let child;
    try {
      child = spawn(electron, args, { env, stdio: 'ignore' });
    } catch (error) {
      logger.warn && logger.warn('[task-progress] helper spawn failed: ' + String(error));
      return;
    }
    helperChild = child;
    const startedAt = Date.now();
    child.on('error', (error) => {
      logger.warn && logger.warn('[task-progress] helper error: ' + String(error));
    });
    child.on('exit', (code) => {
      if (helperChild === child) helperChild = null;
      if (disposed) return;
      const ranMs = Date.now() - startedAt;
      // A helper that exits right after start most likely failed Chromium sandbox
      // initialization (restricted token): retry once with --no-sandbox.
      if (ranMs < 4000 && !helperNoSandbox) {
        helperNoSandbox = true;
        spawnHelper();
        return;
      }
      // A clean exit after running (user closed the window) stays closed.
      if (code === 0 && ranMs >= 4000) return;
      if (ranMs < 1500) return; // crash-loop guard
      if (restartTimer) return;
      restartTimer = setTimeout(() => { restartTimer = null; spawnHelper(); }, 2000);
    });
  }

  spawnHelper();

  // ---------- timers ----------
  if (!tickTimer) {
    tickTimer = setInterval(() => {
      if (clients.size === 0) return;
      heartbeatTick += 1;
      broadcast();
      if (heartbeatTick % 15 === 0) {
        for (const res of clients) { try { res.write(': ping\n\n'); } catch {} }
      }
    }, 1000);
  }

  // ---------- cleanup ----------
  ctx.effect(() => () => {
    disposed = true;
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    try { if (typeof offStatus === 'function') offStatus(); } catch {}
    try { if (typeof offCreated === 'function') offCreated(); } catch {}
    try { if (typeof offDisposed === 'function') offDisposed(); } catch {}
    try { if (typeof offJobEvents === 'function') offJobEvents(); } catch {}
    if (server) { try { server.close(); } catch {} server = null; }
    for (const res of clients) { try { res.end(); } catch {} }
    clients.clear();
    if (helperChild) {
      try { helperChild.kill(); } catch {}
      helperChild = null;
    }
  }, 'task-progress: detached window');
}
