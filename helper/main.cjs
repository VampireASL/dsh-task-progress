/**
 * dsh-task-progress detached window helper (Electron main, CommonJS).
 * Launched by the Host plugin as its own Electron process: an independent
 * frameless, always-on-top OS window that loads the task-progress page from
 * the Host's local HTTP/SSE server. Bounds and pin state persist across runs.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, screen } = require('electron');

const url = process.env.DSH_TASKPROGRESS_URL;
if (!url) {
  process.stderr.write('[task-progress helper] missing DSH_TASKPROGRESS_URL\n');
  process.exit(2);
}

app.setName('dsh-task-progress');
if (process.platform === 'win32') app.setAppUserModelId('com.dsh.taskprogress.helper');

function dirWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.write-test');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}
try {
  let userDataDir = path.join(app.getPath('appData'), 'dsh-task-progress');
  if (!dirWritable(userDataDir)) {
    const fallback = path.join(os.tmpdir(), 'dsh-task-progress');
    if (dirWritable(fallback)) userDataDir = fallback;
  }
  app.setPath('userData', userDataDir);
} catch {}

let win = null;
let alwaysOnTop = true;

function stateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch {
    return null;
  }
}

function saveState() {
  if (!win || win.isDestroyed()) return;
  try {
    const b = win.getBounds();
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify({
      x: b.x, y: b.y, width: b.width, height: b.height, alwaysOnTop: alwaysOnTop,
    }));
  } catch {}
}

function clampToWorkArea(bounds) {
  const displays = screen.getAllDisplays();
  let target = null;
  let bestArea = 0;
  for (const d of displays) {
    const wa = d.workArea;
    const ox = Math.max(0, Math.min(bounds.x + bounds.width, wa.x + wa.width) - Math.max(bounds.x, wa.x));
    const oy = Math.max(0, Math.min(bounds.y + bounds.height, wa.y + wa.height) - Math.max(bounds.y, wa.y));
    const area = ox * oy;
    if (area > bestArea) { bestArea = area; target = d; }
  }
  const wa = (target || screen.getPrimaryDisplay()).workArea;
  const width = Math.min(bounds.width, wa.width);
  const height = Math.min(bounds.height, wa.height);
  const x = Math.min(Math.max(bounds.x, wa.x), wa.x + wa.width - width);
  const y = Math.min(Math.max(bounds.y, wa.y), wa.y + wa.height - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function validBounds(s) {
  if (!s
    || typeof s.x !== 'number' || typeof s.y !== 'number'
    || typeof s.width !== 'number' || typeof s.height !== 'number') return null;
  return clampToWorkArea({
    x: s.x,
    y: s.y,
    width: Math.max(320, Math.min(1400, Math.round(s.width))),
    height: Math.max(220, Math.min(1400, Math.round(s.height))),
  });
}

function createWindow() {
  const saved = readState();
  if (saved && typeof saved.alwaysOnTop === 'boolean') alwaysOnTop = saved.alwaysOnTop;
  const bounds = validBounds(saved);
  const options = {
    width: bounds ? bounds.width : 460,
    height: bounds ? bounds.height : 640,
    minWidth: 320,
    minHeight: 220,
    frame: false,
    show: false,
    backgroundColor: '#0b0d1a',
    skipTaskbar: false,
    resizable: true,
    alwaysOnTop: alwaysOnTop,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
  if (bounds) {
    options.x = bounds.x;
    options.y = bounds.y;
  }
  win = new BrowserWindow(options);
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => { try { win.show(); } catch {} });
  win.loadURL(url).catch(() => {});
  let saveTimer = null;
  const scheduleSave = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; saveState(); }, 400);
  };
  win.on('move', scheduleSave);
  win.on('resize', scheduleSave);
  win.on('closed', () => { win = null; });
  if (!bounds) {
    try {
      const wa = screen.getPrimaryDisplay().workArea;
      const [w, h] = win.getSize();
      const pos = clampToWorkArea({
        x: wa.x + wa.width - w - 20,
        y: wa.y + wa.height - h - 20,
        width: w,
        height: h,
      });
      win.setPosition(pos.x, pos.y);
    } catch {}
  }
  ipcMain.on('tp:minimize', (event) => {
    if (win && event.sender === win.webContents) win.minimize();
  });
  ipcMain.on('tp:close', (event) => {
    if (win && event.sender === win.webContents) win.close();
  });
  ipcMain.on('tp:set-always-on-top', (event, value) => {
    if (!win || event.sender !== win.webContents) return;
    alwaysOnTop = !!value;
    try { win.setAlwaysOnTop(alwaysOnTop, 'floating'); } catch {}
    saveState();
  });
}

app.whenReady().then(createWindow).catch(() => { app.exit(1); });
app.on('window-all-closed', () => { app.quit(); });
