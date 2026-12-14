(function () {
  'use strict';

  const root = document.getElementById('app');
  const token = new URLSearchParams(location.search).get('token') || '';
  const BASE_W = 460;
  const BASE_H = 640;

  const state = {
    snap: { sessions: [], jobs: [], now: 0 },
    connected: false,
    pinned: true,
    completedOpen: false,
    armedStopId: null,
    menuId: null,
    copiedId: null,
    samples: [],
    lastSampleAt: 0,
    armTimer: null,
    copyTimer: null,
  };

  // ---------- helpers ----------
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function clampPct(v) { return Math.max(0, Math.min(100, v)); }
  function pad2(n) { const s = String(n); return s.length >= 2 ? s : '0' + s; }
  function fmtBytes(n) {
    if (n == null || !isFinite(n) || n < 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let v = n; let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
    if (i === 0) return Math.round(v) + ' B';
    return v.toFixed(2) + ' ' + units[i];
  }
  function fmtSpeed(bps) {
    if (bps == null || !isFinite(bps) || bps <= 0) return '';
    return fmtBytes(bps) + '/s';
  }
  function splitSpeed(bps) {
    if (!bps || !isFinite(bps) || bps <= 0) return { value: '0.0', unit: 'B/s' };
    const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    let v = bps; let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
    return { value: v.toFixed(1), unit: units[i] };
  }
  function fmtDuration(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    if (s >= 3600) return Math.floor(s / 3600) + ' 小时 ' + Math.floor((s % 3600) / 60) + ' 分';
    if (s >= 60) return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
    return s + ' 秒';
  }
  function fmtElapsed(ms) {
    const s = Math.max(0, Number(ms) || 0) / 1000;
    if (s >= 60) return fmtDuration(s);
    return s.toFixed(1) + ' 秒';
  }
  function baseName(p) {
    const s = String(p || '');
    const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    return i >= 0 ? s.slice(i + 1) : s;
  }
  function urlBasename(label) {
    const m = /https?:\/\/[^\s"'`]+/.exec(String(label || ''));
    if (!m) return undefined;
    try {
      const u = new URL(m[0]);
      const seg = u.pathname.split('/').filter(Boolean).pop();
      return seg ? decodeURIComponent(seg) : undefined;
    } catch (e) { return undefined; }
  }
  function downloadName(job) {
    const label = String((job && job.label) || '');
    let m = /(?:^|\s)(?:--output|-o)\s+"([^"]+)"/.exec(label)
      || /(?:^|\s)(?:--output|-o)\s+([^\s"']+)/.exec(label);
    if (m) return baseName(m[1]);
    if (/\bwget\b/i.test(label)) {
      m = /(?:^|\s)-O\s+"([^"]+)"/.exec(label) || /(?:^|\s)-O\s+([^\s"']+)/.exec(label);
      if (m) return baseName(m[1]);
    }
    const u = urlBasename(label);
    if (u) return u;
    return String((job && job.kind) || 'download');
  }
  function statusText(status) {
    switch (status) {
      case 'completed': return '已完成';
      case 'killed': return '已停止';
      case 'failed': return '失败';
      case 'stopping': return '正在停止';
      default: return status || '';
    }
  }
  function effectiveStatus(job) {
    if (job && job.status === 'completed' && job.detail) {
      const m = /exit code:\s*(-?\d+)/i.exec(String(job.detail));
      if (m && Number(m[1]) !== 0) return 'failed';
    }
    return job ? job.status : '';
  }

  // ---------- icons ----------
  const ICONS = {
    wave: 'M2 12h4l2-6 4 12 2-6h6',
    pin: 'M12 17v5|M9 3h6l-1 7 3 3H7l3-3-1-7z',
    minus: 'M5 12h14',
    close: 'M6 6l12 12|M18 6L6 18',
    download: 'M12 3v12|M8 11l4 4 4-4|M4 21h16',
    robot: 'M12 2v3|M5 9h14a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z|M9 14v2|M15 14v2',
    terminal: 'M4 5h16v14H4z|M7 9l3 3-3 3|M12 15h5',
    stop: 'M7 7h10v10H7z',
    checkCircle: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z|M8 12l3 3 5-6',
    cube: 'M12 2l9 5-9 5-9-5 9-5z|M3 7v10l9 5 9-5V7|M12 12v10',
    folderOpen: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3V7z|M3 10h18l-1.5 8a2 2 0 0 1-2 2H6.5a2 2 0 0 1-2-2L3 10z',
    layers: 'M12 3l9 5-9 5-9-5 9-5z|M3 13l9 5 9-5',
    chevron: 'M9 6l6 6-6 6',
    chevronsDown: 'M7 7l5 5 5-5|M7 13l5 5 5-5',
    more: 'M5 12h.01|M12 12h.01|M19 12h.01',
    pause: 'M9 5v14|M15 5v14',
  };
  function icon(name, size, cls) {
    const paths = (ICONS[name] || '').split('|').filter(Boolean)
      .map(function (d) { return '<path d="' + d + '"/>'; }).join('');
    const sw = name === 'more' ? 2.4 : 1.8;
    return '<svg width="' + (size || 16) + '" height="' + (size || 16) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
      + ' stroke-width="' + sw + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"'
      + (cls ? ' class="' + cls + '"' : '') + '>' + paths + '</svg>';
  }

  function setText(node, text) {
    const s = String(text == null ? '' : text);
    if (node.textContent !== s) node.textContent = s;
  }
  function setAttr(node, name, value) {
    if (value == null) { if (node.hasAttribute(name)) node.removeAttribute(name); }
    else if (node.getAttribute(name) !== String(value)) node.setAttribute(name, String(value));
  }
  function setClass(node, cls) {
    if (node.className !== cls) node.className = cls;
  }
  function setHtml(node, html) {
    if (node.__tpHtml !== html) {
      node.__tpHtml = html;
      node.innerHTML = html;
    }
  }
  function setHidden(node, hidden) {
    if (node.hidden !== hidden) node.hidden = hidden;
  }

  // ---------- uniform scaling: the whole layout tracks the window size ----------
  function applyScale() {
    const w = window.innerWidth || BASE_W;
    const h = window.innerHeight || BASE_H;
    const scale = Math.max(0.55, Math.min(2.4, Math.min(w / BASE_W, h / BASE_H)));
    root.style.width = Math.max(1, Math.floor(w / scale)) + 'px';
    root.style.height = Math.max(1, Math.floor(h / scale)) + 'px';
    root.style.transform = 'scale(' + scale + ')';
    root.style.transformOrigin = 'top left';
  }
  window.addEventListener('resize', applyScale);

  // ---------- static skeleton (built once; re-renders only patch values) ----------
  const SEG_COUNT = 24;
  function segSpans() {
    let s = '';
    for (let i = 0; i < SEG_COUNT; i += 1) s += '<span class="tp-seg"></span>';
    return s;
  }

  root.innerHTML =
    '<section class="tp-card" role="region" aria-label="任务进度">'
    + '<div class="tp-handle">'
    + '<div class="tp-handle-icon" aria-hidden="true">' + icon('wave', 18) + '</div>'
    + '<span class="tp-handle-title">任务进度</span>'
    + '<span class="tp-live"><span class="tp-live-dot" aria-hidden="true"></span><span class="tp-live-text">LIVE</span></span>'
    + '<span class="tp-spacer"></span>'
    + '<button type="button" class="tp-icon-btn" data-action="pin" title="固定" aria-label="固定">' + icon('pin', 15) + '</button>'
    + '<button type="button" class="tp-icon-btn" data-action="minimize" title="最小化" aria-label="最小化">' + icon('minus', 15) + '</button>'
    + '<button type="button" class="tp-icon-btn" data-action="close" title="关闭" aria-label="关闭">' + icon('close', 15) + '</button>'
    + '</div>'
    + '<div class="tp-offline" hidden>与 DSH 的连接已断开，正在重连…</div>'
    + '<div class="tp-body">'
    + '<div class="tp-empty" hidden>暂无运行中的任务</div>'
    + '<div class="tp-section tp-par-section" hidden>'
    + '<div class="tp-section-head"><span class="tp-head-icon">' + icon('layers', 15) + '</span><span>并行任务</span><span class="tp-count"></span></div>'
    + '<div class="tp-rows tp-par-rows"></div>'
    + '</div>'
    + '<div class="tp-section tp-dl-section" hidden>'
    + '<div class="tp-hero">'
    + '<div class="tp-hero-left">'
    + '<div class="tp-hero-label">' + icon('chevronsDown', 14) + '<span>实时下载速度</span></div>'
    + '<div class="tp-hero-num"><span class="tp-hero-value">0.0</span><span class="tp-hero-unit">B/s</span></div>'
    + '</div>'
    + '<div class="tp-hero-chart"></div>'
    + '</div>'
    + '<div class="tp-section-head"><span class="tp-head-icon">' + icon('download', 15) + '</span><span>下载队列</span><span class="tp-count"></span></div>'
    + '<div class="tp-rows tp-dl-rows"></div>'
    + '</div>'
    + '<div class="tp-section tp-completed-list" hidden></div>'
    + '</div>'
    + '<div class="tp-footer" hidden>'
    + '<button type="button" class="tp-footer-btn" data-action="completed" aria-expanded="false">'
    + icon('checkCircle', 16, 'tp-footer-check') + '<span class="tp-footer-done-text">已完成 0</span>' + icon('chevron', 12) + '</button>'
    + '<span class="tp-spacer"></span>'
    + '<button type="button" class="tp-footer-btn tp-footer-stop" data-action="stopAll">'
    + icon('pause', 13, 'tp-footer-pause') + '<span class="tp-footer-stop-text">全部停止</span></button>'
    + '</div>'
    + '</section>';

  const ui = {
    live: root.querySelector('.tp-live'),
    liveText: root.querySelector('.tp-live-text'),
    pinBtn: root.querySelector('[data-action="pin"]'),
    offline: root.querySelector('.tp-offline'),
    empty: root.querySelector('.tp-empty'),
    parSection: root.querySelector('.tp-par-section'),
    parCount: root.querySelector('.tp-par-section .tp-count'),
    parRows: root.querySelector('.tp-par-rows'),
    dlSection: root.querySelector('.tp-dl-section'),
    dlCount: root.querySelector('.tp-dl-section .tp-count'),
    dlRows: root.querySelector('.tp-dl-rows'),
    heroValue: root.querySelector('.tp-hero-value'),
    heroUnit: root.querySelector('.tp-hero-unit'),
    heroChart: root.querySelector('.tp-hero-chart'),
    completedList: root.querySelector('.tp-completed-list'),
    footer: root.querySelector('.tp-footer'),
    doneBtn: root.querySelector('[data-action="completed"]'),
    doneText: root.querySelector('.tp-footer-done-text'),
    stopAllBtn: root.querySelector('[data-action="stopAll"]'),
    stopAllText: root.querySelector('.tp-footer-stop-text'),
  };

  // sparkline (created once; attributes updated in place so the head-dot animation never restarts)
  const spark = (function () {
    const NS = 'http://www.w3.org/2000/svg';
    const W = 210; const H = 64;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', String(W));
    svg.setAttribute('height', String(H));
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('class', 'tp-spark');
    svg.setAttribute('aria-hidden', 'true');
    [16, 32, 48].forEach(function (y) {
      const line = document.createElementNS(NS, 'line');
      line.setAttribute('x1', '0'); line.setAttribute('y1', String(y));
      line.setAttribute('x2', String(W)); line.setAttribute('y2', String(y));
      line.setAttribute('stroke', 'rgba(140,170,255,0.10)');
      line.setAttribute('stroke-width', '1');
      svg.appendChild(line);
    });
    const poly = document.createElementNS(NS, 'polygon');
    poly.setAttribute('fill', 'rgba(120,140,255,0.18)');
    const line = document.createElementNS(NS, 'polyline');
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', '#7aa8ff');
    line.setAttribute('stroke-width', '2');
    line.setAttribute('stroke-linejoin', 'round');
    line.setAttribute('stroke-linecap', 'round');
    const dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('r', '3.6');
    dot.setAttribute('fill', '#9ff2ff');
    dot.setAttribute('class', 'tp-spark-dot');
    dot.setAttribute('filter', 'drop-shadow(0 0 4px #9ff2ff)');
    svg.appendChild(poly);
    svg.appendChild(line);
    svg.appendChild(dot);
    ui.heroChart.appendChild(svg);
    return { W, H, poly, line, dot };
  })();

  function updateSpark(samples) {
    const { W, H, poly, line, dot } = spark;
    if (samples.length < 2) {
      poly.style.display = 'none';
      line.style.display = 'none';
      dot.style.display = 'none';
      return;
    }
    poly.style.display = '';
    line.style.display = '';
    dot.style.display = '';
    let max = 1;
    for (let i = 0; i < samples.length; i += 1) if (samples[i] > max) max = samples[i];
    const step = W / (samples.length - 1);
    const pts = [];
    for (let i = 0; i < samples.length; i += 1) {
      const x = i * step;
      const y = H - 7 - (samples[i] / max) * (H - 16);
      pts.push([x, y]);
    }
    const linePts = pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ');
    setAttr(poly, 'points', '0,' + H + ' ' + linePts + ' ' + W + ',' + H);
    setAttr(line, 'points', linePts);
    const last = pts[pts.length - 1];
    setAttr(dot, 'cx', last[0].toFixed(1));
    setAttr(dot, 'cy', last[1].toFixed(1));
  }

  // ---------- row factories (created once per job/session; only values patched) ----------
  function createDownloadRow() {
    const el = document.createElement('div');
    el.className = 'tp-row';
    el.innerHTML =
      '<div class="tp-row-icon" aria-hidden="true"></div>'
      + '<div class="tp-row-body">'
      + '<div class="tp-row-line"><span class="tp-row-title"></span><span class="tp-badge"></span><span class="tp-pct"></span></div>'
      + '<div class="tp-segbar" role="progressbar" aria-valuemin="0" aria-valuemax="100">' + segSpans() + '</div>'
      + '<div class="tp-meta"></div>'
      + '<div class="tp-inline-menu" hidden></div>'
      + '</div>'
      + '<div class="tp-row-actions"></div>';
    const ref = {
      el,
      iconEl: el.querySelector('.tp-row-icon'),
      title: el.querySelector('.tp-row-title'),
      badge: el.querySelector('.tp-badge'),
      pct: el.querySelector('.tp-pct'),
      bar: el.querySelector('.tp-segbar'),
      segs: Array.prototype.slice.call(el.querySelectorAll('.tp-seg')),
      meta: el.querySelector('.tp-meta'),
      menu: el.querySelector('.tp-inline-menu'),
      actions: el.querySelector('.tp-row-actions'),
      iconName: '',
      metaSig: '',
      menuSig: '',
      actSig: '',
    };
    el.__tpRef = ref;
    return ref;
  }

  function updateDownloadRow(ref, job, accent) {
    const done = effectiveStatus(job) === 'completed';
    const d = job.download || {};
    const pct = done ? 100 : d.percent;
    const determinate = done || (typeof pct === 'number' && isFinite(pct));
    const name = downloadName(job);
    const badge = badgeOf(job);

    const iconCls = 'tp-row-icon ' + (done ? 'tp-icon-done' : 'tp-icon-' + accent);
    setClass(ref.iconEl, iconCls);
    const iconName = done ? 'folderOpen' : 'cube';
    if (ref.iconName !== iconName) {
      ref.iconName = iconName;
      ref.iconEl.innerHTML = icon(iconName, 22);
    }
    setText(ref.title, name);
    setAttr(ref.title, 'title', job.label || '');
    setClass(ref.badge, 'tp-badge ' + badge.cls);
    setText(ref.badge, badge.text);
    setAttr(ref.badge, 'title', badge.text);

    if (determinate) {
      setClass(ref.pct, 'tp-pct' + (done ? ' tp-pct-done' : accent === 'magenta' ? ' tp-pct-magenta' : ''));
      ref.pct.style.display = '';
      setText(ref.pct, Math.round(pct) + '%');
    } else {
      ref.pct.style.display = 'none';
    }

    const filled = determinate ? Math.max(0, Math.min(SEG_COUNT, Math.round((clampPct(pct) / 100) * SEG_COUNT))) : 4;
    for (let i = 0; i < SEG_COUNT; i += 1) {
      let cls = 'tp-seg';
      if (i < filled) {
        if (done) cls += ' tp-seg-done';
        else if (accent === 'magenta') cls += ' tp-seg-on-magenta';
        else cls += ' tp-seg-on';
        if (!done && determinate && i === filled - 1) cls += ' tp-seg-head';
      }
      setClass(ref.segs[i], cls);
    }
    setClass(ref.bar, 'tp-segbar' + (determinate ? '' : ' tp-segbar-indet'));
    setAttr(ref.bar, 'aria-valuenow', determinate ? String(Math.round(pct)) : null);
    setAttr(ref.bar, 'aria-label', '任务进度: ' + name);

    const meta = [];
    if (d.downloadedBytes != null && d.totalBytes != null) {
      meta.push(fmtBytes(d.downloadedBytes) + ' / ' + fmtBytes(d.totalBytes));
    } else if (!done && d.downloadedBytes != null) {
      meta.push(fmtBytes(d.downloadedBytes) + ' 已下载');
    } else if (!done && d.totalBytes != null) {
      meta.push(fmtBytes(d.totalBytes));
    }
    if (!done) {
      const speedText = fmtSpeed(d.speedBps);
      if (speedText) meta.push(speedText);
      if (d.etaSeconds != null && isFinite(d.etaSeconds)) meta.push('剩余 ' + fmtDuration(d.etaSeconds));
    }
    const metaHtml = meta.map(esc).join(' · ');
    const metaFull = done
      ? '<div class="tp-meta tp-meta-done">'
        + (metaHtml ? '<span>' + metaHtml + '</span><span>·</span>' : '')
        + '<span class="tp-done-label">' + icon('checkCircle', 13) + ' 下载完成</span></div>'
      : (meta.length ? '<div class="tp-meta">' + metaHtml + '</div>' : '');
    if (ref.metaSig !== metaFull) {
      ref.metaSig = metaFull;
      ref.meta.innerHTML = metaFull;
    }

    const armed = state.armedStopId === String(job.id);
    const copied = state.copiedId === String(job.id);
    const menuOpen = !done && state.menuId === String(job.id);
    const menuSig = menuOpen ? 'open|' + armed + '|' + copied : 'closed';
    if (ref.menuSig !== menuSig) {
      ref.menuSig = menuSig;
      setHidden(ref.menu, !menuOpen);
      if (menuOpen) {
        ref.menu.innerHTML =
          '<button type="button" class="tp-inline-btn" data-action="copy" data-id="' + esc(job.id) + '">' + (copied ? '已复制' : '复制命令') + '</button>'
          + '<button type="button" class="tp-inline-btn" data-action="stop" data-id="' + esc(job.id) + '">' + (armed ? '确认停止' : '停止') + '</button>';
      } else {
        ref.menu.innerHTML = '';
      }
    }
    const actSig = done ? 'done' : armed ? 'armed' : 'idle';
    if (ref.actSig !== actSig) {
      ref.actSig = actSig;
      if (done) {
        ref.actions.innerHTML = '<span class="tp-round-btn tp-round-btn-done" aria-hidden="true">' + icon('folderOpen', 15) + '</span>';
      } else {
        ref.actions.innerHTML =
          '<button type="button" class="tp-round-btn' + (armed ? ' tp-round-btn-armed' : '') + '" data-action="stop" data-id="' + esc(job.id) + '"'
          + ' title="' + (armed ? '确认停止' : '停止') + '" aria-label="' + (armed ? '确认停止' : '停止') + '">' + icon('stop', 13) + '</button>'
          + '<button type="button" class="tp-icon-btn tp-more" data-action="more" data-id="' + esc(job.id) + '" title="更多操作" aria-label="更多操作">' + icon('more', 18) + '</button>';
      }
    }
  }

  function createBackgroundRow() {
    const el = document.createElement('div');
    el.className = 'tp-row';
    el.innerHTML =
      '<div class="tp-row-icon tp-icon-amber" aria-hidden="true">' + icon('terminal', 20) + '</div>'
      + '<div class="tp-row-body">'
      + '<div class="tp-row-line"><span class="tp-row-title"></span><span class="tp-badge"></span></div>'
      + '<div class="tp-meta"></div>'
      + '<div class="tp-inline-menu" hidden></div>'
      + '</div>'
      + '<div class="tp-task-right"></div>'
      + '<div class="tp-row-actions"></div>';
    const ref = {
      el,
      title: el.querySelector('.tp-row-title'),
      badge: el.querySelector('.tp-badge'),
      meta: el.querySelector('.tp-meta'),
      menu: el.querySelector('.tp-inline-menu'),
      right: el.querySelector('.tp-task-right'),
      actions: el.querySelector('.tp-row-actions'),
      rightMode: '',
      rightText: null,
      metaSig: '',
      menuSig: '',
      actSig: '',
    };
    el.__tpRef = ref;
    return ref;
  }

  function updateBackgroundRow(ref, job) {
    const st = effectiveStatus(job);
    const done = st !== 'running' && st !== 'stopping';
    const badge = badgeOf(job);
    setText(ref.title, job.label || job.kind || 'job');
    setAttr(ref.title, 'title', job.label || '');
    setClass(ref.badge, 'tp-badge ' + badge.cls);
    setText(ref.badge, badge.text);
    setAttr(ref.badge, 'title', badge.text);
    let detail;
    if (done) {
      const elapsed = job.finishedAt && job.startedAt ? job.finishedAt - job.startedAt : 0;
      const label = st === 'completed' ? '构建成功' : statusText(st);
      detail = elapsed > 0 ? label + '，用时 ' + fmtElapsed(elapsed) : label;
    } else {
      detail = job.detail || job.progress || '运行中';
    }
    setText(ref.meta, detail || '运行中');

    const rightMode = done ? 'done' : (st === 'stopping' ? 'stopping' : 'live');
    if (ref.rightMode !== rightMode) {
      ref.rightMode = rightMode;
      if (done) {
        ref.right.innerHTML = '<span class="tp-check">' + icon('checkCircle', 15) + '</span><span class="tp-right-text"></span>';
        setClass(ref.right, 'tp-task-right tp-task-done');
      } else {
        ref.right.innerHTML = '<span class="tp-spinner tp-spinner-amber" aria-hidden="true"></span><span class="tp-right-text"></span>';
        setClass(ref.right, 'tp-task-right');
      }
      ref.rightText = ref.right.querySelector('.tp-right-text');
    }
    if (ref.rightText) {
      setText(ref.rightText, done ? (st === 'completed' ? '已完成' : statusText(st)) : (st === 'stopping' ? '正在停止' : '运行中'));
    }

    const armed = state.armedStopId === String(job.id);
    const copied = state.copiedId === String(job.id);
    const menuOpen = !done && state.menuId === String(job.id);
    const menuSig = menuOpen ? 'open|' + armed + '|' + copied : 'closed';
    if (ref.menuSig !== menuSig) {
      ref.menuSig = menuSig;
      setHidden(ref.menu, !menuOpen);
      if (menuOpen) {
        ref.menu.innerHTML =
          '<button type="button" class="tp-inline-btn" data-action="copy" data-id="' + esc(job.id) + '">' + (copied ? '已复制' : '复制命令') + '</button>'
          + '<button type="button" class="tp-inline-btn" data-action="stop" data-id="' + esc(job.id) + '">' + (armed ? '确认停止' : '停止') + '</button>';
      } else {
        ref.menu.innerHTML = '';
      }
    }
    if (done) {
      if (ref.actSig !== 'done') {
        ref.actSig = 'done';
        ref.actions.innerHTML = '';
      }
    } else if (ref.actSig !== 'live') {
      ref.actSig = 'live';
      ref.actions.innerHTML = '<button type="button" class="tp-icon-btn tp-more" data-action="more" data-id="' + esc(job.id) + '" title="更多操作" aria-label="更多操作">' + icon('more', 18) + '</button>';
    }
  }

  function createAgentRow() {
    const el = document.createElement('div');
    el.className = 'tp-row';
    el.innerHTML =
      '<div class="tp-row-icon tp-icon-violet" aria-hidden="true">' + icon('robot', 20) + '</div>'
      + '<div class="tp-row-body">'
      + '<div class="tp-row-line"><span class="tp-row-title"></span><span class="tp-badge"></span></div>'
      + '<div class="tp-meta"></div>'
      + '</div>'
      + '<div class="tp-task-right"></div>';
    const ref = {
      el,
      title: el.querySelector('.tp-row-title'),
      badge: el.querySelector('.tp-badge'),
      meta: el.querySelector('.tp-meta'),
      right: el.querySelector('.tp-task-right'),
      rightMode: '',
      steps: null,
      stepText: null,
    };
    el.__tpRef = ref;
    return ref;
  }

  function rightKeyOf(session) {
    const todos = session.todos;
    return todos && todos.total > 0 ? 'steps' : 'spin';
  }

  function updateAgentRow(ref, session) {
    const isAgent = session.kind === 'agent';
    setText(ref.title, session.title || session.id);
    setAttr(ref.title, 'title', session.title || session.id);
    setClass(ref.badge, 'tp-badge' + (isAgent ? ' tp-badge-agent' : ''));
    setText(ref.badge, isAgent ? 'Agent' : '会话');
    const todos = session.todos;
    setText(ref.meta, todos && todos.running ? todos.running : '运行中');

    const mode = rightKeyOf(session);
    if (ref.rightMode !== mode) {
      ref.rightMode = mode;
      if (mode === 'steps') {
        let segs = '';
        for (let i = 0; i < 5; i += 1) segs += '<span class="tp-step"></span>';
        ref.right.innerHTML = '<div class="tp-steps" aria-hidden="true">' + segs + '</div><span class="tp-right-text"></span>';
        ref.steps = Array.prototype.slice.call(ref.right.querySelectorAll('.tp-step'));
        ref.stepText = ref.right.querySelector('.tp-right-text');
      } else {
        ref.right.innerHTML = '<span class="tp-spinner" aria-hidden="true"></span><span class="tp-right-text"></span>';
        ref.steps = null;
        ref.stepText = ref.right.querySelector('.tp-right-text');
      }
    }
    if (mode === 'steps') {
      const filled = Math.max(0, Math.min(5, Math.round((todos.done / todos.total) * 5)));
      for (let i = 0; i < 5; i += 1) {
        setClass(ref.steps[i], 'tp-step' + (i < filled ? ' tp-step-on' : ''));
      }
      setText(ref.stepText, todos.done + ' / ' + todos.total + ' 步');
    } else {
      setText(ref.stepText, '运行中');
    }
  }

  // ---------- row reconciliation ----------
  const dlMap = new Map();
  const parMap = new Map(); // key: 's:' + id | 'j:' + id

  function reconcile(map, container, items, keyOf, create, update) {
    const seen = new Set();
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const key = keyOf(item);
      seen.add(key);
      let ref = map.get(key);
      if (!ref) { ref = create(); map.set(key, ref); }
      update(ref, item);
      const wanted = container.children[i];
      if (wanted !== ref.el) container.insertBefore(ref.el, wanted || null);
    }
    map.forEach(function (ref, key) {
      if (!seen.has(key)) {
        ref.el.remove();
        map.delete(key);
      }
    });
  }

  function badgeOf(job) {
    if (!job.owner) return { text: '后台', cls: 'tp-badge-bg' };
    if (job.ownerIsAgent) return { text: 'Agent', cls: 'tp-badge-agent' };
    if (job.ownerTitle) return { text: job.ownerTitle, cls: '' };
    return { text: '会话', cls: '' };
  }

  function totalSpeedOf(downloads) {
    let total = 0;
    for (let i = 0; i < downloads.length; i += 1) {
      const d = downloads[i].download;
      if (d && d.speedBps) total += d.speedBps;
    }
    return total;
  }

  // ---------- render: derive lists, then patch only what changed ----------
  function render() {
    const snap = state.snap || { sessions: [], jobs: [] };
    const allJobs = snap.jobs || [];
    const sessions = snap.sessions || [];
    const now = Date.now();
    const RECENT_MS = 20000;

    const live = allJobs.filter(function (j) {
      const st = effectiveStatus(j);
      return st === 'running' || st === 'stopping';
    });
    const liveDownloads = live.filter(function (j) { return j.isDownload; });
    const recentDone = allJobs.filter(function (j) {
      return effectiveStatus(j) === 'completed'
        && typeof j.finishedAt === 'number'
        && (now - j.finishedAt) < RECENT_MS;
    });
    const downloads = liveDownloads.concat(recentDone.filter(function (j) { return j.isDownload; }));
    const backgrounds = live.filter(function (j) { return !j.isDownload; })
      .concat(recentDone.filter(function (j) { return !j.isDownload; }));
    const completed = allJobs
      .filter(function (j) {
        const st = effectiveStatus(j);
        return st !== 'running' && st !== 'stopping';
      })
      .sort(function (a, b) { return (b.finishedAt || b.startedAt || 0) - (a.finishedAt || a.startedAt || 0); });

    // header / connection state
    setClass(ui.live, state.connected ? 'tp-live' : 'tp-live tp-live-off');
    setText(ui.liveText, state.connected ? 'LIVE' : '离线');
    setHidden(ui.offline, state.connected);
    setClass(ui.pinBtn, state.pinned ? 'tp-icon-btn tp-pinned' : 'tp-icon-btn');
    setAttr(ui.pinBtn, 'aria-pressed', state.pinned ? 'true' : 'false');

    const activeCount = live.length + sessions.length;
    setHidden(ui.empty, !(activeCount === 0 && completed.length === 0));

    // parallel tasks first
    const parallelCount = sessions.length + backgrounds.length;
    setHidden(ui.parSection, parallelCount === 0);
    setText(ui.parCount, pad2(parallelCount));
    const parItems = sessions.map(function (s) { return { kind: 's', s }; })
      .concat(backgrounds.map(function (j) { return { kind: 'j', j }; }));
    reconcileKinds(parMap, ui.parRows, parItems);

    // downloads block (hero + queue) only when there are downloads
    setHidden(ui.dlSection, downloads.length === 0);
    setText(ui.dlCount, pad2(downloads.length));
    const speed = splitSpeed(totalSpeedOf(liveDownloads));
    setText(ui.heroValue, speed.value);
    setText(ui.heroUnit, speed.unit);
    updateSpark(state.samples);
    reconcile(
      dlMap,
      ui.dlRows,
      downloads,
      function (job) { return String(job.id); },
      createDownloadRow,
      function (ref, job) {
        const idx = downloads.indexOf(job);
        updateDownloadRow(ref, job, idx % 2 === 0 ? 'cyan' : 'magenta');
      }
    );

    // completed list (only when open)
    const showCompleted = state.completedOpen && completed.length > 0;
    setHidden(ui.completedList, !showCompleted);
    if (showCompleted) {
      let html = '';
      for (let i = 0; i < Math.min(completed.length, 12); i += 1) {
        const j = completed[i];
        html += '<div class="tp-completed-row">'
          + '<span class="tp-row-title" title="' + esc(j.label) + '">' + esc(j.label || j.kind || 'job') + '</span>'
          + '<span style="margin-left:auto">' + esc(statusText(effectiveStatus(j))) + '</span>'
          + '</div>';
      }
      setHtml(ui.completedList, html);
    } else if (ui.completedList.__tpHtml) {
      ui.completedList.innerHTML = '';
      ui.completedList.__tpHtml = '';
    }

    // footer
    const showFooter = completed.length > 0 || live.length > 0;
    setHidden(ui.footer, !showFooter);
    if (showFooter) {
      setHidden(ui.doneBtn, completed.length === 0);
      setText(ui.doneText, '已完成 ' + completed.length);
      setAttr(ui.doneBtn, 'aria-expanded', state.completedOpen ? 'true' : 'false');
      setHidden(ui.stopAllBtn, live.length === 0);
      const allArmed = state.armedStopId === 'all';
      setClass(ui.stopAllBtn, 'tp-footer-btn tp-footer-stop' + (allArmed ? ' tp-stop-armed' : ''));
      setText(ui.stopAllText, allArmed ? '确认全部停止' : '全部停止');
    }
  }

  function reconcileKinds(map, container, items) {
    const seen = new Set();
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      const key = it.kind === 's' ? 's:' + it.s.id : 'j:' + it.j.id;
      seen.add(key);
      let ref = map.get(key);
      if (!ref) {
        ref = it.kind === 's' ? { kind: 's', ref: createAgentRow() } : { kind: 'j', ref: createBackgroundRow() };
        map.set(key, ref);
      }
      if (it.kind === 's') updateAgentRow(ref.ref, it.s);
      else updateBackgroundRow(ref.ref, it.j);
      const el = ref.ref.el;
      const wanted = container.children[i];
      if (wanted !== el) container.insertBefore(el, wanted || null);
    }
    map.forEach(function (ref, key) {
      if (!seen.has(key)) {
        ref.ref.el.remove();
        map.delete(key);
      }
    });
  }

  // ---------- SSE ----------
  function sampleSpeed(snap) {
    const jobs = snap.jobs || [];
    let total = 0;
    let hasDownload = false;
    for (let i = 0; i < jobs.length; i += 1) {
      const j = jobs[i];
      if (j.status === 'running' || j.status === 'stopping') {
        if (j.isDownload) hasDownload = true;
        if (j.download && j.download.speedBps) total += j.download.speedBps;
      }
    }
    const now = Date.now();
    if (now - state.lastSampleAt >= 800) {
      state.lastSampleAt = now;
      state.samples = state.samples.concat([total]);
      if (state.samples.length > 30) state.samples = state.samples.slice(state.samples.length - 30);
    }
    if (!hasDownload && state.samples.length > 0) state.samples = [];
  }

  let es = null;
  function connect() {
    if (es) { try { es.close(); } catch (e) {} }
    es = new EventSource('/events?token=' + encodeURIComponent(token));
    es.onopen = function () { state.connected = true; render(); };
    es.onmessage = function (event) {
      try {
        const snap = JSON.parse(event.data);
        state.snap = snap;
        state.connected = true;
        sampleSpeed(snap);
        render();
      } catch (e) {}
    };
    es.onerror = function () {
      if (state.connected) { state.connected = false; render(); }
    };
  }

  // ---------- actions ----------
  function sendCommand(payload) {
    return fetch('/command?token=' + encodeURIComponent(token), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(function () {});
  }
  function armTimer() {
    if (state.armTimer) clearTimeout(state.armTimer);
    state.armTimer = setTimeout(function () {
      state.armTimer = null;
      state.armedStopId = null;
      render();
    }, 3000);
  }
  function pressStop(id) {
    if (state.armedStopId !== id) {
      state.armedStopId = id;
      armTimer();
      render();
      return;
    }
    state.armedStopId = null;
    sendCommand({ action: 'kill', jobId: id });
    render();
  }
  function pressStopAll() {
    if (state.armedStopId !== 'all') {
      state.armedStopId = 'all';
      armTimer();
      render();
      return;
    }
    state.armedStopId = null;
    sendCommand({ action: 'killAll' });
    render();
  }
  function copyCommand(id) {
    const job = (state.snap.jobs || []).find(function (j) { return String(j.id) === String(id); });
    if (!job) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(String(job.label || ''));
    } catch (e) {}
    state.copiedId = String(id);
    if (state.copyTimer) clearTimeout(state.copyTimer);
    state.copyTimer = setTimeout(function () {
      state.copyTimer = null;
      state.copiedId = null;
      render();
    }, 1500);
    render();
  }

  root.addEventListener('click', function (event) {
    const el = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (!el) return;
    const action = el.getAttribute('data-action');
    const id = el.getAttribute('data-id') || '';
    if (action === 'pin') {
      state.pinned = !state.pinned;
      if (window.tpWindow && window.tpWindow.setAlwaysOnTop) window.tpWindow.setAlwaysOnTop(state.pinned);
      render();
    } else if (action === 'minimize') {
      if (window.tpWindow && window.tpWindow.minimize) window.tpWindow.minimize();
    } else if (action === 'close') {
      if (window.tpWindow && window.tpWindow.close) window.tpWindow.close();
    } else if (action === 'completed') {
      state.completedOpen = !state.completedOpen;
      render();
    } else if (action === 'more') {
      state.menuId = state.menuId === id ? null : id;
      render();
    } else if (action === 'copy') {
      copyCommand(id);
    } else if (action === 'stop') {
      pressStop(id);
    } else if (action === 'stopAll') {
      pressStopAll();
    }
  });

  applyScale();
  render();
  connect();
})();
