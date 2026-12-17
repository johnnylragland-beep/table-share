const { app, BrowserWindow, ipcMain, desktopCapturer, session, shell, Notification, dialog, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { Peer } = require('./peer');
const tailscale = require('./tailscale');
const UPDATE_URL = 'http://100.70.228.119/johnnylragland-beep/table-share/'; // ubserver, over Tailscale
const FEEDS = {
  ubserver: { provider: 'generic', url: UPDATE_URL },
  github: { provider: 'github', owner: 'johnnylragland-beep', repo: 'table-share' },
};
let applyFeed = () => {}; // set by setupUpdater once the updater exists

// Let WebRTC use real Tailscale IPs instead of hiding them behind mDNS names.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

function arg(name) {
  const p = process.argv.find(a => a.startsWith(name + '='));
  return p ? p.slice(name.length + 1) : null;
}

// --profile=x runs a second, independent copy (used for testing on one PC).
const PROFILE = arg('--profile');
if (PROFILE) app.setPath('userData', path.join(app.getPath('appData'), 'Table Share Profiles', PROFILE));

const gotLock = PROFILE ? true : app.requestSingleInstanceLock();
if (!gotLock) app.exit(0);

let win = null;
let peer = null;
let settings = {};
let chat = [];
let tables = {}; // partner id -> { items, removed }
let pendingSource = null;
let followTimer = null;
const requests = new Map(); // partner id -> connection request waiting for Allow/Cancel
let updateInfo = { state: 'idle' };

const userFile = n => path.join(app.getPath('userData'), n);
function readJSON(n, def) { try { return JSON.parse(fs.readFileSync(userFile(n), 'utf8')); } catch { return def; } }
let saveTimers = {};
function writeJSON(n, data) {
  clearTimeout(saveTimers[n]);
  saveTimers[n] = setTimeout(() => {
    try { fs.mkdirSync(app.getPath('userData'), { recursive: true }); fs.writeFileSync(userFile(n), JSON.stringify(data, null, 2)); } catch {}
  }, 200);
}

function niceName() {
  let n = '';
  try { n = os.userInfo().username; } catch {}
  n = (n || 'Friend').replace(/[._-]+/g, ' ');
  return n.charAt(0).toUpperCase() + n.slice(1);
}

function loadSettings() {
  const s = readJSON('settings.json', {});
  settings = {
    id: crypto.randomBytes(8).toString('hex'),
    name: niceName(),
    avatar: '🎲',
    peer: '',
    port: 47820,
    downloadDir: path.join(app.getPath('downloads'), 'Table Share'),
    autostart: false,
    autoConnect: false,
    setupDone: false,
    sounds: true,
    connectMode: 'tailscale',
    ...s,
  };
  if (arg('--port')) settings.port = +arg('--port');
  writeJSON('settings.json', settings);
  chat = readJSON('chat.json', []);
  tables = readJSON('tables.json', null);
  if (!tables || typeof tables !== 'object') {
    // Before 1.4 there was one shared table; hand it to the next partner who connects.
    const old = readJSON('table.json', []);
    tables = Array.isArray(old) && old.length ? { _legacy: { items: old, removed: [] } } : {};
  }
}

function toUI(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

function notify(title, body) {
  if (win && win.isFocused()) return;
  try { new Notification({ title, body, silent: false }).show(); } catch {}
  if (win) win.flashFrame(true);
}



function startPeer() {
  peer = new Peer({
    id: settings.id,
    port: settings.port,
    version: app.getVersion(),
    getProfile: () => ({ name: settings.name, avatar: settings.avatar }),
    getDownloadDir: () => settings.downloadDir,
  });
  peer.on('state', s => toUI('state', s));
  peer.on('server-error', e => toUI('toast', { kind: 'error', text: `Can't open port ${settings.port}: ${e.code || e.message}. Is Table Share already running?` }));
  peer.on('connected', ({ peer: p, incoming, address }) => {
    // Whoever dials first teaches the other side the address, so only one
    // person ever has to type anything.
    if (incoming && address && !settings.peer) { settings.peer = address; settings.setupDone = true; writeJSON('settings.json', settings); peer.target = address; }
    if (p && p.id && settings.lastPeerId !== p.id) { settings.lastPeerId = p.id; writeJSON('settings.json', settings); }
    notify('Table Share', `Connected to ${p.name}`);
    toUI('settings', settings);
  });
  peer.on('disconnected', d => toUI('peer-msg', { type: 'share-stop', local: true, peer: d.id }));
  peer.on('request', r => {
    requests.set(r.id, r); // kept so a window that's still loading can show it
    toUI('conn-request', r);
    notify('Table Share', `${r.name} wants to connect`);
    if (win) { if (win.isMinimized()) win.restore(); win.show(); }
  });
  peer.on('request-gone', r => { requests.delete(r.id); toUI('conn-request-gone', r); });
  peer.on('declined', m => toUI('toast', { kind: 'error', text: `${m.name || 'They'} didn't accept the connection.` }));
  let lastBusy = 0; // the dialler retries every few seconds; don't repeat the toast
  peer.on('busy', m => {
    if (Date.now() - lastBusy < 120000) return;
    lastBusy = Date.now();
    toUI('toast', { kind: 'error', text: `${m.name || 'That computer'} already has the most connections it allows.` });
  });
  peer.on('chat', m => {
    chat.push(m); if (chat.length > 500) chat = chat.slice(-500); writeJSON('chat.json', chat);
    toUI('chat', m);
    notify(m.from, m.text);
  });
  peer.on('group', g => {
    toUI('group', g);
    if (g.dir === 'in' && g.state === 'done') notify(peer.peerName(g.peer), `Put ${g.name} on the table`);
  });
  peer.on('message', m => {
    if (m.type === 'share-request') notify(m.fromName, 'Would like to see your screen');
    if (m.type === 'share-start') notify(m.fromName, 'Started sharing their screen');
    toUI('peer-msg', m);
  });
  peer.start();
  // Don't connect on launch unless the user turned that on.
  if (settings.peer) peer.setTarget(settings.peer, { dial: !!settings.autoConnect });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 980, minHeight: 640,
    backgroundColor: '#3a2213',
    title: PROFILE ? `Table Share (${PROFILE})` : 'Table Share',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // keep table physics + sync running when minimized
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('focus', () => win.flashFrame(false));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) win.webContents.toggleDevTools();
  });
}

// ---------- screen capture ----------
function setupCapture() {
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const pick = pendingSource || {};
      const src = sources.find(s => s.id === pick.id) || sources.find(s => s.id.startsWith('screen')) || sources[0];
      if (!src) return callback({});
      const res = { video: src };
      if (pick.audio && process.platform === 'win32') res.audio = 'loopback';
      callback(res);
    } catch { callback({}); }
  });
}

// ---------- updates ----------
function setupUpdater() {
  if (!app.isPackaged) return;
  if (process.platform === 'linux' && !process.env.APPIMAGE) return;
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch { return; }
  // Releases are built on GitHub; ubserver copies each one. Settings picks which one to check.
  applyFeed = () => autoUpdater.setFeedURL(FEEDS[settings.updateSource] || FEEDS.ubserver);
  applyFeed();
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  const set = s => { updateInfo = s; toUI('update', s); };
  autoUpdater.on('checking-for-update', () => set({ state: 'checking' }));
  autoUpdater.on('update-not-available', () => set({ state: 'current' }));
  autoUpdater.on('update-available', i => set({ state: 'downloading', version: i.version, percent: 0 }));
  autoUpdater.on('download-progress', p => set({ ...updateInfo, state: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', i => set({ state: 'ready', version: i.version }));
  autoUpdater.on('error', e => set({ state: 'error', error: String((e && e.message) || e).slice(0, 200) }));
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 3000);
  setInterval(check, 2 * 60 * 60 * 1000);
  ipcMain.handle('update-check', () => check());
  ipcMain.handle('update-install', () => { setImmediate(() => autoUpdater.quitAndInstall(true, true)); });
}

// ---------- start with computer ----------
function applyAutostart() {
  if (PROFILE) return;
  if (process.platform === 'linux') {
    const dir = path.join(os.homedir(), '.config', 'autostart');
    const file = path.join(dir, 'table-share.desktop');
    if (settings.autostart) {
      const exe = process.env.APPIMAGE || process.execPath;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Table Share\nExec="${exe}" --no-sandbox\nX-GNOME-Autostart-enabled=true\n`);
    } else { try { fs.unlinkSync(file); } catch {} }
  } else {
    app.setLoginItemSettings({ openAtLogin: !!settings.autostart });
  }
}

// ---------- Windows firewall ----------
function firewallStatus() {
  return new Promise(resolve => {
    if (process.platform !== 'win32') return resolve({ needed: false });
    execFile('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=Table Share'], { windowsHide: true }, (err, out) => {
      resolve({ needed: true, ok: !err && /Table Share/.test(out || '') });
    });
  });
}

function fixFirewall() {
  return new Promise(resolve => {
    const exe = process.execPath;
    const script = path.join(os.tmpdir(), 'table-share-firewall.cmd');
    fs.writeFileSync(script, [
      '@echo off',
      'netsh advfirewall firewall delete rule name="Table Share" >nul 2>&1',
      `netsh advfirewall firewall add rule name="Table Share" dir=in action=allow protocol=TCP localport=${settings.port} profile=any`,
      `netsh advfirewall firewall add rule name="Table Share" dir=in action=allow program="${exe}" profile=any`,
    ].join('\r\n'));
    execFile('powershell.exe', ['-NoProfile', '-Command', `Start-Process -FilePath '${script.replace(/'/g, "''")}' -Verb RunAs -Wait -WindowStyle Hidden`],
      { windowsHide: true }, () => firewallStatus().then(resolve));
  });
}

// ---------- IPC ----------
function setupIPC() {
  ipcMain.handle('init', () => ({
    settings, state: peer.state(), chat, tables, version: app.getVersion(), platform: process.platform,
    update: updateInfo, packaged: app.isPackaged, profile: PROFILE, requests: [...requests.values()],
  }));
  ipcMain.handle('save-settings', (_e, patch) => {
    const prev = { ...settings };
    settings = { ...settings, ...patch };
    writeJSON('settings.json', settings);
    if (prev.name !== settings.name || prev.avatar !== settings.avatar) peer.sendProfile();
    if (prev.peer !== settings.peer) peer.setTarget(settings.peer, { dial: !peer.paused });
    if (prev.autostart !== settings.autostart) applyAutostart();
    if (prev.updateSource !== settings.updateSource) applyFeed();
    return settings;
  });
  ipcMain.handle('connect', (_e, addr) => {
    settings.peer = String(addr || '').trim();
    settings.setupDone = true;
    writeJSON('settings.json', settings);
    peer.setTarget(settings.peer);
    return settings;
  });
  ipcMain.handle('leave', (_e, id) => peer.leave(typeof id === 'string' ? id : undefined));
  ipcMain.handle('answer-request', (_e, id, allow) => { requests.delete(id); peer.answer(id, !!allow); });
  ipcMain.handle('rejoin', () => peer.setTarget(settings.peer));
  ipcMain.handle('chat', (_e, text) => {
    const m = peer.sendChat(text);
    if (m) { chat.push(m); if (chat.length > 500) chat = chat.slice(-500); writeJSON('chat.json', chat); }
    return m;
  });
  ipcMain.handle('clear-chat', () => { chat = []; writeJSON('chat.json', chat); });
  ipcMain.handle('table-save', (_e, key, data) => {
    if (!key || typeof key !== 'string' || !data) return;
    if (data.drop) delete tables[key];
    else tables[key] = { items: (data.items || []).slice(0, 500), removed: (data.removed || []).slice(-1000) };
    writeJSON('tables.json', tables);
  });
  // Where a file they sent us would have landed, if it's still there.
  ipcMain.handle('guess-path', (_e, name) => {
    if (!name || /[\\/]/.test(name)) return null;
    const p = path.join(settings.downloadDir, name);
    return fs.existsSync(p) ? p : null;
  });
  ipcMain.handle('send-files', async (_e, paths, opts, to) => {
    if (!peer.conns.has(to) || !Array.isArray(paths)) return false;
    await peer.sendFiles(paths.filter(p => typeof p === 'string' && p), opts || {}, to);
    return true;
  });
  ipcMain.handle('local-ips', () => {
    const out = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const a of list || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal) out.push({ name, address: a.address });
    }
    return out;
  });
  ipcMain.handle('peer-send', (_e, msg, to) => peer.sendJSON(msg, typeof to === 'string' ? to : undefined));
  ipcMain.handle('sources', async () => {
    const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 400, height: 250 }, fetchWindowIcons: true });
    return list.filter(s => s.name !== 'Table Share' && !s.name.startsWith('Table Share (')).map(s => ({
      // Wayland (PipeWire) hands back one unnamed source: what the system picker chose.
      id: s.id, display: s.display_id || '', name: s.name.trim() || 'Entire screen', screen: s.id.startsWith('screen') || !s.name.trim(),
      thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : null,
      icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
    }));
  });
  ipcMain.handle('pick-source', (_e, pick) => { pendingSource = pick; });
  // "Follow my mouse": tell the window whenever the cursor settles on a different monitor.
  // Polled here (not in the window) because a minimized window's timers are throttled.
  ipcMain.handle('follow-start', () => {
    clearInterval(followTimer);
    let shown = '', seen = '', count = 0;
    followTimer = setInterval(() => {
      const id = String(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id);
      count = id === seen ? count + 1 : 1; seen = id;
      if (count >= 2 && id !== shown) { shown = id; toUI('cursor-display', id); } // 2 ticks: ignore a quick flick across
    }, 250);
  });
  ipcMain.handle('cursor-now', () => String(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id));
  ipcMain.handle('follow-stop', () => { clearInterval(followTimer); followTimer = null; });
  ipcMain.handle('tailscale', async () => {
    const st = await tailscale.status();
    await Promise.all(st.peers.filter(p => p.online).map(async p => {
      const hit = await tailscale.probe(p.ip, settings.port);
      if (hit) p.app = { name: hit.name, avatar: hit.avatar, busy: hit.busy };
    }));
    return st;
  });
  ipcMain.handle('open-path', (_e, p) => shell.openPath(p));
  ipcMain.handle('show-in-folder', (_e, p) => shell.showItemInFolder(p));
  ipcMain.handle('open-downloads', async () => { fs.mkdirSync(settings.downloadDir, { recursive: true }); return shell.openPath(settings.downloadDir); });
  ipcMain.handle('choose-folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.downloadDir });
    if (r.canceled || !r.filePaths[0]) return null;
    settings.downloadDir = r.filePaths[0]; writeJSON('settings.json', settings);
    return settings.downloadDir;
  });
  ipcMain.handle('choose-files', async (_e, at, to) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
    if (r.canceled || !r.filePaths.length || !peer.conns.has(to)) return false;
    // Fan the cards out around the requested spot (table coords, 1600x1000).
    const cx = at && Number.isFinite(at.x) ? at.x : 800, cy = at && Number.isFinite(at.y) ? at.y : 500;
    const positions = r.filePaths.map((_, i) => ({ x: cx + (i - (r.filePaths.length - 1) / 2) * 70, y: cy + (i % 2) * 24, a: (Math.random() - 0.5) * 0.5 }));
    await peer.sendFiles(r.filePaths, { positions }, to);
    return true;
  });
  ipcMain.handle('firewall-status', () => firewallStatus());
  ipcMain.handle('firewall-fix', () => fixFirewall());
  ipcMain.handle('open-url', (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
  if (!app.isPackaged) {
    ipcMain.handle('update-check', () => toUI('update', { state: 'dev' }));
    ipcMain.handle('update-install', () => {});
  }
}

if (gotLock) {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  app.whenReady().then(() => {
    loadSettings();
    startPeer();
    setupIPC();
    setupCapture();
    createWindow();
    setupUpdater();
    applyAutostart();
  });
  app.on('window-all-closed', () => app.quit());
}
