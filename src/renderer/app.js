/* Table Share: renderer */
const $ = s => document.querySelector(s);
// window.api is provided by preload.js
const TOKENS = ['🙂', '😎', '🤓', '🧔', '👨‍🦳', '👴', '🐻', '🦊', '🦉', '🐕', '🎣', '🛠️', '☕', '🎸', '🚀', '🌻'];
const BLUE = '#5b8cff', AMBER = '#f5a524';

const S = {
  settings: {}, state: { status: 'idle' }, platform: '', version: '',
  remoteSharing: false, wasConnected: false,
  tables: {}, tableKey: null, removed: [],
  groups: new Map(),   // gid -> latest merged group info
  unread: 0,
};

// ---------- helpers ----------
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function linkify(text) {
  return esc(text).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, u => `<a href="#" data-url="${u}">${u}</a>`);
}
function fmtSize(n) {
  if (!n && n !== 0) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i ? 1 : 0)} ${u[i]}`;
}
const fmtTime = ts => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtDay = ts => new Date(ts).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
const peerName = () => (S.state.peer && S.state.peer.name) || 'your partner';
const connected = () => S.state.status === 'connected';
const peerId = () => (S.state.peer && S.state.peer.id) || null;
const isHost = () => !connected() || !peerId() || S.settings.id < peerId();

function isTailscaleOrLocal(addr) {
  const m = String(addr || '').replace(/^::ffff:/, '').match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (!m) return /\.ts\.net$/i.test(addr || '') || addr === '::1';
  const a = +m[1], b = +m[2];
  return a === 127 || (a === 100 && b >= 64 && b <= 127);
}

function toast(text, { kind = 'info', actions = [], timeout = 5000 } = {}) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = '<span class="t-text"></span>';
  el.querySelector('.t-text').textContent = text;
  const close = () => el.remove();
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = a.primary ? 'btn primary' : 'btn';
    b.textContent = a.label;
    b.onclick = () => { close(); a.onClick && a.onClick(); };
    el.appendChild(b);
  }
  $('#toasts').appendChild(el);
  if (timeout) setTimeout(close, timeout);
  return close;
}

function openModal(id) { $('#' + id).classList.remove('hidden'); }
function closeModal(id) { $('#' + id).classList.add('hidden'); }
document.addEventListener('click', e => {
  const c = e.target.closest('[data-close]');
  if (c) closeModal(c.dataset.close);
  const u = e.target.closest('[data-url]');
  if (u) { e.preventDefault(); api.invoke('open-url', u.dataset.url); }
  const cp = e.target.closest('[data-copy]');
  if (cp) {
    const src = document.getElementById(cp.dataset.copy);
    navigator.clipboard.writeText((src ? src.textContent : cp.dataset.copy).trim());
    const old = cp.textContent; cp.textContent = 'Copied!'; setTimeout(() => (cp.textContent = old), 1400);
  }
  if (!e.target.closest('#ctxMenu')) hideCtx();
});
document.querySelectorAll('.overlay.modal').forEach(m => m.addEventListener('mousedown', e => { if (e.target === m) m.classList.add('hidden'); }));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { document.querySelectorAll('.overlay.modal:not(.hidden)').forEach(m => m.classList.add('hidden')); hideCtx(); }
});

// ---------- windows & dock ----------
const WINS = ['winScreen', 'winChat'];
const isMin = id => $('#' + id).classList.contains('min');
function setMin(id, min) {
  $('#' + id).classList.toggle('min', min);
  renderDock();
}
function renderDock() {
  $('#dockScreen').classList.toggle('on', !isMin('winScreen'));
  $('#dockChat').classList.toggle('on', !isMin('winChat'));
  const allMin = WINS.every(isMin);
  $('#dockTable').classList.toggle('on', allMin);
  $('#room').classList.toggle('chat-min', isMin('winChat'));
  // The toolbar shows only when the table is fully uncovered.
  $('#room').classList.toggle('covered', !isMin('winScreen'));
  if (!isMin('winChat')) { S.unread = 0; }
  const cb = $('#chatBadge');
  cb.textContent = S.unread > 9 ? '9+' : String(S.unread);
  cb.classList.toggle('hidden', !S.unread);
  if (allMin) $('#tableBadge').classList.add('hidden');
  if (!isMin('winScreen')) $('#screenBadge').classList.add('hidden');
  try { localStorage.winState = JSON.stringify({ winScreen: isMin('winScreen'), winChat: isMin('winChat') }); } catch {}
}
const tableCovered = () => !isMin('winScreen');
function showTable() { WINS.forEach(id => setMin(id, true)); }
function pulse(el) { el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse'); }

document.querySelectorAll('[data-min]').forEach(b => b.addEventListener('click', () => setMin(b.dataset.min, true)));
$('#dockScreen').onclick = () => setMin('winScreen', !isMin('winScreen'));
$('#dockChat').onclick = () => { setMin('winChat', !isMin('winChat')); if (!isMin('winChat')) $('#chatInput').focus(); };
$('#dockTable').onclick = () => {
  if (WINS.every(isMin)) WINS.forEach(id => setMin(id, false));
  else showTable();
};

// ---------- header / status ----------
function renderSeats() {
  const st = S.state, s = S.settings;
  $('#meName').textContent = s.name || 'You';
  $('#meEmoji').textContent = s.avatar || '🙂';
  const link = $('#link');
  link.className = 'status';
  const chip = $('#peerChip');
  if (st.status === 'connected') {
    link.classList.add('on');
    $('#linkText').textContent = 'Connected';
    $('#peerName').textContent = st.peer.name;
    $('#peerSub').textContent = st.peer.address || '';
    $('#peerEmoji').textContent = st.peer.avatar || '🙂';
    chip.classList.remove('empty');
  } else {
    chip.classList.add('empty');
    $('#peerEmoji').textContent = '·';
    if (!st.listening && st.port) { link.classList.add('err'); $('#linkText').textContent = 'Network problem'; }
    else if (st.status === 'searching') { link.classList.add('wait'); $('#linkText').textContent = `Waiting for ${st.target}…`; }
    else $('#linkText').textContent = 'Not connected';
    $('#peerName').textContent = st.status === 'searching' ? st.target : 'No one';
    $('#peerSub').textContent = '';
  }
  $('#dropName').textContent = peerName();
  $('#askLabel').textContent = connected() ? `Ask to see ${st.peer.name}'s screen` : 'Ask to see their screen';
  $('#chatInput').placeholder = connected() ? `Message ${st.peer.name}…` : 'Connect to someone to chat';
}

function renderMat() {
  const st = S.state;
  const idle = $('#idle');
  const showViewer = S.remoteSharing && connected();
  $('#viewer').classList.toggle('hidden', !showViewer);
  $('#sharing').classList.toggle('hidden', !shareLink.sharing || showViewer);
  const both = shareLink.sharing && showViewer;

  $('#btnShareBack').classList.toggle('hidden', shareLink.sharing);
  for (const id of ['#viewerLive', '#btnSwitch2', '#btnStop2']) $(id).classList.toggle('hidden', !both);
  $('#sharingSource').textContent = shareLink.pick && shareLink.pick.name ? `Showing: ${shareLink.pick.name}` : '';
  $('#btnAskBack').classList.toggle('hidden', !(shareLink.sharing && !showViewer && connected()));
  idle.classList.toggle('hidden', showViewer || shareLink.sharing);
  idle.classList.toggle('searching', st.status === 'searching');
  $('#idleActions').classList.toggle('hidden', !connected());
  $('#idleOffline').classList.toggle('hidden', connected());
  $('#btnRejoin').classList.toggle('hidden', !(st.paused && st.target));
  $('#btnRejoin').textContent = st.target ? `Connect to ${st.target}` : 'Connect';
  $('#btnFind').textContent = st.paused && st.target ? 'Someone else…' : 'Connect to someone';
  $('#btnFind').classList.toggle('primary', !(st.paused && st.target));
  $('#btnRejoin').classList.toggle('primary', !!(st.paused && st.target));
  if (connected()) {
    $('#idleTitle').textContent = `Connected to ${st.peer.name}`;
    $('#idleText').textContent = 'Share your screen, chat, or minimize this window and drop files on the coffee table.';
  } else if (st.status === 'searching') {
    $('#idleTitle').textContent = 'Waiting for connection…';
    $('#idleText').textContent = `Waiting for ${st.target} to open Table Share. You'll connect automatically as soon as it does.`;
  } else if (st.paused && st.target) {
    $('#idleTitle').textContent = S.wasConnected ? 'Disconnected' : 'Ready to connect';
    $('#idleText').textContent = `Click Connect to connect to ${st.target}. If they connect first, you'll join automatically.`;
  } else {
    $('#idleTitle').textContent = 'Welcome to Table Share';
    $('#idleText').textContent = 'Choose who to connect to. You only need to do this once.';
  }
  $('#sharingText').textContent = connected() ? `Sharing your screen with ${peerName()}` : 'Your screen will be shared once connected';
  $('#winScreenTitle').textContent = both ? `${peerName()}'s screen · you're sharing too` : showViewer ? `${peerName()}'s screen` : (shareLink.sharing ? 'Sharing your screen' : 'Screen');
}

function renderAll() { renderSeats(); renderMat(); }

function syncTableLink() {
  table.setLink({ connected: connected(), host: isHost(), peerId: peerId() });
}

function onState(st) {
  const was = S.state.status;
  S.state = st;
  if (st.status === 'connected' && peerId()) switchTable(peerId());
  syncTableLink();
  if (st.status === 'connected' && was !== 'connected') {
    Sounds.dice();
    const chip = $('#peerChip'); chip.classList.remove('pop'); void chip.offsetWidth; chip.classList.add('pop');
    if (S.wasConnected || was === 'searching') toast(`Connected to ${st.peer.name}`);
    S.wasConnected = true;
    if (shareLink.sharing) shareLink.offer().catch(() => {});
    closeModal('connectModal');
    table.onConnected();
    sendInventory();
  }
  if (st.status !== 'connected' && was === 'connected') {
    Sounds.leave();
    S.remoteSharing = false;
    shareLink.closeRemote();
    $('#remoteVideo').srcObject = null;
  }
  renderAll();
}

// ---------- chat ----------
let lastDay = '';
function addNote(m, { animate = true } = {}) {
  const log = $('#chatLog');
  log.querySelector('.chat-empty')?.remove();
  const day = new Date(m.ts).toDateString();
  if (day !== lastDay) {
    lastDay = day;
    const d = document.createElement('div'); d.className = 'day'; d.textContent = fmtDay(m.ts); log.appendChild(d);
  }
  const el = document.createElement('div');
  el.className = `note ${m.mine ? 'mine' : 'theirs'}`;
  if (!animate) el.style.animation = 'none';
  el.innerHTML = `<div class="who">${esc(m.mine ? 'You' : m.from || 'Them')} · ${fmtTime(m.ts)}</div><div class="text">${linkify(m.text)}</div>`;
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  log.appendChild(el);
  if (nearBottom || m.mine || !animate) log.scrollTop = log.scrollHeight;
}
function chatEmpty() {
  $('#chatLog').innerHTML = '<div class="chat-empty">No messages yet</div>';
  lastDay = '';
}

const input = $('#chatInput');
function growInput() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 130) + 'px'; }
input.addEventListener('input', growInput);
input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#chatForm').requestSubmit(); } });
$('#chatForm').addEventListener('submit', async e => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  if (!connected()) { toast('Not connected yet.', { kind: 'error' }); return; }
  const m = await api.invoke('chat', text);
  if (!m) { toast('Message not sent. Try again in a moment.', { kind: 'error' }); return; }
  input.value = ''; growInput();
  addNote(m); Sounds.tick();
});

function onChat(m) {
  addNote(m);
  Sounds.knock();
  if (isMin('winChat')) { S.unread++; renderDock(); }
}

// ---------- coffee table ----------
function colorFor(ownerId) {
  const me = S.settings.id, other = peerId();
  if (other) return ownerId === (me < other ? me : other) ? BLUE : AMBER;
  return ownerId === me ? BLUE : AMBER;
}

// Each partner has their own table: S.tables[partnerId] = { items, removed }.
// `removed` remembers what was taken off, so syncing doesn't bring it back.
let saveTimer = null;
function saveTableNow() {
  clearTimeout(saveTimer);
  if (!S.tableKey) return;
  const data = { items: table.serialize(), removed: S.removed.slice(-1000) };
  S.tables[S.tableKey] = data;
  api.invoke('table-save', S.tableKey, data);
}
function scheduleTableSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveTableNow, 1000); }

function switchTable(key) {
  if (key === S.tableKey) return;
  if (S.tableKey) saveTableNow();
  let t = key && S.tables[key];
  if (!t && key && key !== '_legacy' && S.tables._legacy) {
    t = S.tables._legacy;                       // pre-1.4 table goes to the first partner
    delete S.tables._legacy;
    api.invoke('table-save', '_legacy', { drop: true });
  }
  S.tableKey = key || null;
  S.removed = (t && Array.isArray(t.removed)) ? t.removed.slice() : [];
  S.groups.clear();
  table.load(t && Array.isArray(t.items) ? t.items : []);
  if (S.tableKey) saveTableNow();
}

function sendInventory() {
  const items = table.serialize().map(m => { const c = { ...m }; delete c.path; return c; });
  api.invoke('peer-send', { type: 'table-inventory', items, removed: S.removed.slice(-1000) });
}

// The partner told us what's on their copy of our shared table.
function mergeInventory(m) {
  if (!connected() || S.tableKey !== peerId()) return;
  const removed = new Set(S.removed);
  for (const id of Array.isArray(m.removed) ? m.removed : []) {
    if (typeof id !== 'string') continue;
    if (!removed.has(id)) { removed.add(id); S.removed.push(id); }
    if (table.items.has(id)) table.removeItem(id, { broadcast: false });
  }
  let added = 0;
  for (const r of Array.isArray(m.items) ? m.items : []) {
    if (!r || typeof r.id !== 'string' || removed.has(r.id) || table.items.has(r.id)) continue;
    if (r.state !== 'done') continue;          // an unfinished transfer won't resume
    const dir = r.dir === 'in' ? 'out' : 'in';
    const it = { ...r, dir }; delete it.path;
    table.addItem(it, { animate: true });
    added++;
    if (dir === 'in') api.invoke('guess-path', r.name).then(p => { if (p) { table.updateItem(r.id, { path: p }); scheduleTableSave(); } });
  }
  if (isHost()) table.syncPositions();
  scheduleTableSave();
  if (added) toast(`Synced ${added} item${added > 1 ? 's' : ''} from ${peerName()}'s table`, { timeout: 3000 });
}

const table = new CoffeeTable($('#tableRoot'), {
  send: msg => api.invoke('peer-send', msg),
  myId: null, // filled in at init
  colorFor,
  onOpen: item => openItem(item),
  onContextMenu: (item, x, y) => showCtx(item, x, y),
  onChange: scheduleTableSave,
  onRemove: ids => { for (const id of ids) if (!S.removed.includes(id)) S.removed.push(id); },
});

function itemMeta(item) { return (item && (item.meta || item)) || {}; }
function openItem(item) {
  const m = itemMeta(item);
  if (m.state === 'done' && m.path) api.invoke('open-path', m.path);
  else if (m.state === 'failed') toast('This one didn\'t arrive. Ask them to drop it again.', { kind: 'error' });
  else toast('Still on its way…', { timeout: 2500 });
}

// context menu
let ctxItem = null;
function showCtx(item, x, y) {
  ctxItem = item;
  const m = itemMeta(item);
  const menu = $('#ctxMenu');
  const ready = m.state === 'done' && !!m.path;
  menu.querySelector('[data-act="open"]').disabled = !ready;
  menu.querySelector('[data-act="folder"]').disabled = !m.path;
  menu.classList.remove('hidden');
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  menu.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
}
function hideCtx() { $('#ctxMenu').classList.add('hidden'); ctxItem = null; }
$('#ctxMenu').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]');
  if (!b || b.disabled || !ctxItem) return;
  const m = itemMeta(ctxItem);
  const id = m.id || ctxItem.id;
  if (b.dataset.act === 'open') openItem(ctxItem);
  if (b.dataset.act === 'folder') api.invoke('show-in-folder', m.path);
  if (b.dataset.act === 'remove') table.removeItem(id, { broadcast: true });
  hideCtx();
});
window.addEventListener('blur', hideCtx);

// group (file transfer) events -> table items
function onGroup(g) {
  const prev = S.groups.get(g.gid);
  const merged = { ...(prev || {}), ...g };
  S.groups.set(g.gid, merged);
  const patch = { id: g.gid };
  for (const k of ['name', 'isDir', 'count', 'size', 'dir', 'state', 'done', 'path', 'owner', 'x', 'y', 'a']) if (g[k] !== undefined) patch[k] = g[k];
  if (!prev && g.name !== undefined) table.addItem(patch);
  else table.updateItem(g.gid, patch);

  const wasDone = prev && prev.state === 'done';
  if (g.state === 'done' && !wasDone && prev) {
    Sounds.slide();
    if (merged.dir === 'in') {
      toast(`${peerName()} put ${merged.name} on the table`, {
        actions: [
          { label: 'Open', primary: true, onClick: () => api.invoke('open-path', merged.path) },
          { label: 'Show in folder', onClick: () => api.invoke('show-in-folder', merged.path) },
        ],
      });
      if (tableCovered()) { $('#tableBadge').classList.remove('hidden'); $('#tableBadge').classList.add('dot'); $('#tableBadge').textContent = ''; }
    }
  }
  if (!prev && merged.dir === 'in') {
    Sounds.slide();
    if (tableCovered()) { $('#tableBadge').classList.remove('hidden'); $('#tableBadge').classList.add('dot'); $('#tableBadge').textContent = ''; pulse($('#dockTable')); }
  }
  if (g.state === 'failed' && !(prev && prev.state === 'failed')) toast(`${merged.name || 'A file'} didn't make it across.`, { kind: 'error' });
}

// positions for several dropped paths: a small fan around the drop point
function fanPositions(n, x, y) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const off = (i - (n - 1) / 2);
    out.push({ x: x + off * 46 + (Math.random() - .5) * 16, y: y + Math.abs(off) * 10 + (Math.random() - .5) * 16, a: off * 0.12 + (Math.random() - .5) * 0.2 });
  }
  return out;
}

function dropPoint(clientX, clientY) {
  if (!tableCovered() && clientX != null) {
    const p = table.clientToTable(clientX, clientY);
    if (p && p.inside) return p;
  }
  // Covered or outside: somewhere near the middle of the table.
  const c = $('#tableRoot').getBoundingClientRect();
  const p = table.clientToTable(c.left + c.width / 2, c.top + c.height / 2) || { x: 800, y: 500 };
  return { x: p.x + (Math.random() - .5) * 160, y: p.y + (Math.random() - .5) * 100 };
}

function afterDrop() {
  Sounds.slide();
  if (tableCovered()) {
    pulse($('#dockTable'));
    toast('On the table', { timeout: 3500, actions: [{ label: 'Show table', primary: true, onClick: showTable }] });
  }
}

async function sendPaths(paths, clientX, clientY) {
  paths = paths.filter(Boolean);
  if (!paths.length) return;
  if (!connected()) { toast('Not connected yet. Connect first, then drop files on the table.', { kind: 'error' }); return; }
  const p = dropPoint(clientX, clientY);
  await api.invoke('send-files', paths, { positions: fanPositions(paths.length, p.x, p.y) });
  afterDrop();
}

// Drag and drop from the desktop, anywhere on the window.
let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#dropOverlay').classList.remove('hidden'); });
window.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = connected() ? 'copy' : 'none'; });
window.addEventListener('dragleave', e => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $('#dropOverlay').classList.add('hidden'); } });
window.addEventListener('drop', e => {
  e.preventDefault();
  dragDepth = 0; $('#dropOverlay').classList.add('hidden');
  if (!hasFiles(e)) return;
  sendPaths([...e.dataTransfer.files].map(f => api.pathForFile(f)), e.clientX, e.clientY);
});

$('#btnPick').onclick = async () => {
  if (!connected()) { toast('Not connected yet.', { kind: 'error' }); return; }
  const p = dropPoint();
  if (await api.invoke('choose-files', { x: p.x, y: p.y })) afterDrop();
};
$('#btnFolder').onclick = () => api.invoke('open-downloads');
$('#btnTidy').onclick = () => table.tidy();

// ---------- screen sharing ----------
const shareLink = new ScreenLink({
  send: msg => api.invoke('peer-send', msg),
  iceServers: () => {
    const addr = S.state.peer && S.state.peer.address;
    return addr && !isTailscaleOrLocal(addr) ? [{ urls: 'stun:stun.l.google.com:19302' }] : [];
  },
  onRemoteStream: stream => {
    const v = $('#remoteVideo');
    v.srcObject = stream;
    v.onloadeddata = () => $('#viewerWait').classList.add('hidden');
    v.play().catch(() => {});
  },
  onRemoteEnded: () => {
    if (S.remoteSharing && connected()) toast(`${peerName()} stopped sharing`, { timeout: 3500 });
    S.remoteSharing = false;
    $('#remoteVideo').srcObject = null;
    if (document.fullscreenElement) document.exitFullscreen();
    renderMat();
  },
  onRemoteProblem: () => toast('The picture couldn\'t get through. If this keeps happening, use “Allow connections” in Settings on both computers.', { kind: 'error', timeout: 9000 }),
});
shareLink.onLocalEnded = () => renderMat();

async function openSourcePicker() {
  if (!connected()) { toast('Not connected yet.', { kind: 'error' }); return; }
  const box = $('#sources');
  box.innerHTML = '<div class="chairs-loading"><div class="spinner"></div> Loading screens…</div>';
  $('#audioWrap').classList.toggle('hidden', S.platform !== 'win32');
  openModal('sourceModal');
  let list = [];
  try { list = await api.invoke('sources'); } catch {}
  box.innerHTML = '';
  if (!list.length) {
    // Wayland and some setups only offer the system picker.
    box.innerHTML = '<p>Your system will ask which screen to share.</p>';
    const b = document.createElement('button'); b.className = 'btn primary'; b.textContent = 'Continue';
    b.onclick = () => beginShare({ id: null, name: 'Screen' });
    box.appendChild(b);
    return;
  }
  list.sort((a, b) => b.screen - a.screen);
  let n = 0;
  for (const s of list) {
    const b = document.createElement('button');
    b.className = 'source';
    const label = s.screen ? (list.filter(x => x.screen).length > 1 ? `Whole screen ${++n}` : 'Whole screen') : s.name;
    b.innerHTML = `${s.thumb ? `<img class="thumb" src="${s.thumb}">` : '<div class="thumb"></div>'}<div class="sname">${s.icon ? `<img src="${s.icon}">` : (s.screen ? '🖥️' : '🪟')} <span></span></div>`;
    b.querySelector('.sname span').textContent = label;
    b.onclick = () => beginShare({ id: s.id, name: label });
    box.appendChild(b);
  }
}

async function beginShare(pick) {
  closeModal('sourceModal');
  pick.audio = S.platform === 'win32' && $('#shareAudio').checked;
  try {
    await shareLink.startShare(pick);
    renderMat();
  } catch (e) {
    toast('Couldn\'t start sharing: ' + (e.message || e), { kind: 'error' });
  }
}

$('#btnShare').onclick = openSourcePicker;
$('#btnSwitch').onclick = openSourcePicker;
$('#btnShareBack').onclick = openSourcePicker;
$('#btnSwitch2').onclick = openSourcePicker;
$('#btnStop2').onclick = () => { shareLink.stopShare(); };
$('#btnAskBack').onclick = () => $('#btnAsk').click();
$('#btnStop').onclick = () => { shareLink.stopShare(); };
$('#btnAsk').onclick = () => {
  if (!connected()) return;
  api.invoke('peer-send', { type: 'share-request' });
  toast(`Asked ${peerName()} to show their screen…`, { timeout: 3500 });
};
$('#btnZoom').onclick = () => {
  const f = $('#viewerFrame');
  f.classList.toggle('actual');
  $('#btnZoom').textContent = f.classList.contains('actual') ? 'Fit to window' : 'Actual size';
};
$('#btnFull').onclick = () => { const f = $('#viewerFrame'); document.fullscreenElement ? document.exitFullscreen() : f.requestFullscreen(); };
$('#viewerFrame').addEventListener('dblclick', () => $('#btnFull').click());

function remoteShareBegan() {
  S.remoteSharing = true;
  $('#viewerTitle').textContent = `${peerName()}'s screen`;
  $('#viewerWait').classList.remove('hidden');
  if (isMin('winScreen')) setMin('winScreen', false);
  renderMat();
}

function onPeerMsg(m) {
  if (m.type === 'table-inventory') { mergeInventory(m); return; }
  if (typeof m.type === 'string' && m.type.startsWith('table-')) { table.handleMessage(m); return; }
  switch (m.type) {
    case 'share-start':
      remoteShareBegan();
      Sounds.slide();
      break;
    case 'share-stop':
      if (m.local) { S.remoteSharing = false; shareLink.closeRemote(); renderMat(); }
      else shareLink.handle(m);
      break;
    case 'rtc':
      if (m.from === 'sharer' && !S.remoteSharing) remoteShareBegan();
      shareLink.handle(m).catch(err => console.warn('rtc', err));
      break;
    case 'share-request':
      Sounds.knock();
      toast(`${peerName()} would like to see your screen`, {
        timeout: 30000,
        actions: [
          { label: 'Show my screen', primary: true, onClick: () => { setMin('winScreen', false); openSourcePicker(); } },
          { label: 'Not now', onClick: () => api.invoke('peer-send', { type: 'share-decline' }) },
        ],
      });
      break;
    case 'share-decline':
      toast(`${peerName()} said "not right now"`);
      break;
  }
}

// ---------- connect dialog ----------
function renderTokens(box, current, onPick) {
  box.innerHTML = '';
  for (const t of TOKENS) {
    const b = document.createElement('button');
    b.className = 'token' + (t === current ? ' sel' : '');
    b.textContent = t;
    b.onclick = () => { box.querySelectorAll('.token').forEach(x => x.classList.remove('sel')); b.classList.add('sel'); onPick(t); Sounds.tick(); };
    box.appendChild(b);
  }
}

async function saveSettings(patch) {
  S.settings = await api.invoke('save-settings', patch);
  renderAll();
}

function setMode(mode, persist = true) {
  mode = mode === 'direct' ? 'direct' : 'tailscale';
  document.querySelectorAll('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
  $('#paneTailscale').classList.toggle('hidden', mode !== 'tailscale');
  $('#paneDirect').classList.toggle('hidden', mode !== 'direct');
  if (mode === 'tailscale') loadChairs(); else loadLocalIps();
  if (persist && S.settings.connectMode !== mode) saveSettings({ connectMode: mode });
}
document.querySelectorAll('#modeSeg button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));

async function openConnect() {
  $('#cName').value = S.settings.name || '';
  $('#cAddr').value = S.settings.peer || '';
  $('#dAddr').value = S.settings.peer && !/[a-z]/i.test(S.settings.peer.replace(/^\[.*\]/, '')) ? S.settings.peer : '';
  renderTokens($('#cTokens'), S.settings.avatar, t => saveSettings({ avatar: t }));
  openModal('connectModal');
  setMode(S.settings.connectMode || 'tailscale', false);
}

async function loadLocalIps() {
  const port = S.settings.port || 47820;
  $('#myPort').textContent = `· port ${port}`;
  document.querySelectorAll('.portNum').forEach(el => (el.textContent = port));
  const box = $('#localIps');
  let ips = [];
  try { ips = await api.invoke('local-ips'); } catch {}
  box.innerHTML = '';
  if (!ips.length) { box.innerHTML = '<div class="muted">No network addresses found.</div>'; return; }
  ips.forEach((ip, i) => {
    const row = document.createElement('div');
    row.className = 'ip-row';
    row.innerHTML = `<span><code id="lip${i}"></code><small></small></span><button class="btn sm" data-copy="lip${i}">Copy</button>`;
    row.querySelector('code').textContent = ip.address;
    row.querySelector('small').textContent = ip.name || '';
    box.appendChild(row);
  });
}

async function loadChairs() {
  const box = $('#chairs');
  box.innerHTML = '<div class="chairs-loading"><div class="spinner"></div> Looking around your Tailscale network…</div>';
  const ts = await api.invoke('tailscale');
  $('#myDns').textContent = ts.self.dns || ts.self.name || '(unknown)';
  $('#myIp').textContent = ts.self.ip || '(no Tailscale IP found)';
  const warn = $('#tsWarn');
  if (!ts.installed) {
    warn.innerHTML = 'Tailscale doesn\'t seem to be installed. Install it on both computers (<a href="#" data-url="https://tailscale.com/download">tailscale.com/download</a>), or use the <b>Direct IP</b> tab instead.';
    warn.classList.remove('hidden');
  } else if (!ts.running) {
    warn.textContent = `Tailscale is installed but not connected (${ts.state}). Open Tailscale and log in, then press "Refresh" — or use the Direct IP tab.`;
    warn.classList.remove('hidden');
  } else warn.classList.add('hidden');
  box.innerHTML = '';
  if (!ts.peers.length) {
    box.innerHTML = '<div class="chairs-loading">No other devices found. You can still type an address below.</div>';
    return;
  }
  const osIcon = o => /windows/i.test(o) ? '🪟' : /linux/i.test(o) ? '🐧' : /mac|ios/i.test(o) ? '🍎' : /android/i.test(o) ? '📱' : '💻';
  for (const p of ts.peers) {
    const b = document.createElement('button');
    b.className = 'chair' + (p.online ? '' : ' offline') + (p.app ? ' has-app' : '');
    const sub = p.app ? `✅ Table Share open · ${esc(p.app.name)}` : (p.online ? `Online · ${esc(p.ip)}` : 'Offline');
    b.innerHTML = `<span class="chair-emoji">${p.app ? esc(p.app.avatar || '🙂') : osIcon(p.os)}</span><div><div class="chair-name">${esc(p.name)}</div><div class="chair-sub">${sub}</div></div>`;
    b.title = p.dns || p.ip;
    b.onclick = () => sitWith(p.dns || p.ip);
    box.appendChild(b);
  }
}

async function sitWith(addr) {
  addr = String(addr || '').trim();
  if (!addr) { toast('Type a name or IP address first.', { kind: 'error' }); return; }
  const name = $('#cName').value.trim();
  if (name && name !== S.settings.name) await saveSettings({ name });
  S.settings = await api.invoke('connect', addr);
  Sounds.tick();
  closeModal('connectModal');
  toast(`Saved. Connecting to ${addr} — this happens automatically once Table Share is open there.`);
  renderAll();
}

$('#cName').addEventListener('change', () => saveSettings({ name: $('#cName').value.trim() || S.settings.name }));
$('#btnSit').onclick = () => sitWith($('#cAddr').value);
$('#cAddr').addEventListener('keydown', e => { if (e.key === 'Enter') sitWith($('#cAddr').value); });
$('#btnDirect').onclick = () => sitWith($('#dAddr').value);
$('#dAddr').addEventListener('keydown', e => { if (e.key === 'Enter') sitWith($('#dAddr').value); });
$('#btnRefresh').onclick = loadChairs;
$('#btnConnect').onclick = openConnect;
$('#btnFind').onclick = openConnect;
$('#btnRejoin').onclick = () => api.invoke('rejoin');

// ---------- settings ----------
async function openSettings() {
  const s = S.settings;
  $('#sName').value = s.name;
  $('#sPeer').value = s.peer || '';
  $('#sPort').value = s.port || 47820;
  $('#sFolder').value = s.downloadDir;
  $('#sAutostart').checked = !!s.autostart;
  $('#sAutoConnect').checked = !!s.autoConnect;
  $('#sSounds').checked = s.sounds !== false;
  $('#verText').textContent = 'v' + S.version;
  renderTokens($('#sTokens'), s.avatar, t => saveSettings({ avatar: t }));
  openModal('settingsModal');
  if (S.platform === 'win32') {
    $('#fwField').classList.remove('hidden');
    const fw = await api.invoke('firewall-status');
    renderFirewall(fw);
  }
}
function renderFirewall(fw) {
  const p = $('#fwStatus');
  p.textContent = fw.ok ? 'Allowed ✓' : 'Not set up yet';
  p.className = 'pill ' + (fw.ok ? 'ok' : 'bad');
  $('#btnFirewall').textContent = fw.ok ? 'Re-apply' : 'Allow connections';
  $('#firewallBar').classList.toggle('hidden', !!fw.ok || localStorage.fwLater === '1');
}
async function fixFirewall() {
  toast('Windows will ask for permission. Click “Yes”.');
  const fw = await api.invoke('firewall-fix');
  renderFirewall(fw);
  if (fw.ok) toast('Firewall is set. Your partner can reach this computer now.');
}
$('#btnSettings').onclick = openSettings;
$('#sName').addEventListener('change', () => saveSettings({ name: $('#sName').value.trim() || S.settings.name }));
$('#btnPeerSave').onclick = async () => { S.settings = await api.invoke('connect', $('#sPeer').value); renderAll(); toast('Saved.', { timeout: 2000 }); };
$('#btnPortSave').onclick = async () => {
  const port = Math.round(Number($('#sPort').value));
  if (!(port >= 1024 && port <= 65535)) { toast('Pick a port between 1024 and 65535.', { kind: 'error' }); return; }
  await saveSettings({ port });
  toast(`Port set to ${port}. Restart Table Share to apply.`, { timeout: 5000 });
};
$('#btnChooseFolder').onclick = async () => { const d = await api.invoke('choose-folder'); if (d) { S.settings.downloadDir = d; $('#sFolder').value = d; } };
$('#sAutostart').onchange = e => saveSettings({ autostart: e.target.checked });
$('#sAutoConnect').onchange = e => saveSettings({ autoConnect: e.target.checked });
$('#sSounds').onchange = e => { Sounds.setEnabled(e.target.checked); saveSettings({ sounds: e.target.checked }); };
$('#btnFirewall').onclick = fixFirewall;
$('#btnFirewallBar').onclick = fixFirewall;
$('#btnFirewallLater').onclick = () => { localStorage.fwLater = '1'; $('#firewallBar').classList.add('hidden'); };
$('#btnClearChat').onclick = async () => { await api.invoke('clear-chat'); chatEmpty(); };
$('#btnClearTable').onclick = () => { table.clear({ broadcast: true }); S.groups.clear(); toast('Table cleared. Your files are still in the Received folder.', { timeout: 3500 }); };
$('#btnLeave').onclick = async () => { await api.invoke('leave'); closeModal('settingsModal'); };
$('#btnCheck').onclick = () => { $('#updState').textContent = 'Checking…'; api.invoke('update-check'); };

// ---------- updates ----------
function onUpdate(u) {
  const t = $('#updState');
  const map = { checking: 'Checking…', current: 'You have the latest version', downloading: `Downloading v${u.version || ''} ${u.percent ? u.percent + '%' : ''}`, ready: `v${u.version} ready`, error: 'Couldn\'t check right now', dev: 'Updates work in the installed app' };
  t.textContent = map[u.state] || '';
  if (u.state === 'ready') {
    $('#updateText').textContent = `Table Share ${u.version} is ready. It installs automatically next time you close the app, or right now:`;
    $('#updateBar').classList.remove('hidden');
  }
}
$('#btnUpdate').onclick = () => { if (shareLink.sharing) shareLink.stopShare(); api.invoke('update-install'); };

// ---------- start ----------
(async function init() {
  const d = await api.invoke('init');
  S.settings = d.settings; S.state = d.state; S.platform = d.platform; S.version = d.version;
  table.myId = d.settings.id;
  if (table.o) table.o.myId = d.settings.id;
  Sounds.setEnabled(d.settings.sounds !== false);
  document.body.classList.add('os-' + d.platform);
  if (d.chat.length) d.chat.forEach(m => addNote(m, { animate: false })); else chatEmpty();
  S.tables = d.tables && typeof d.tables === 'object' ? d.tables : {};
  {
    const pid = d.state.status === 'connected' && d.state.peer ? d.state.peer.id : null;
    const key = pid || d.settings.lastPeerId || (S.tables._legacy ? '_legacy' : null);
    switchTable(key);
  }
  try {
    const ws = JSON.parse(localStorage.winState || '{}');
    WINS.forEach(id => $('#' + id).classList.toggle('min', !!ws[id]));
  } catch {}
  renderDock();
  S.wasConnected = d.state.status === 'connected';
  syncTableLink();
  renderAll();
  onUpdate(d.update || {});

  api.on('state', onState);
  api.on('settings', s => { S.settings = s; renderAll(); });
  api.on('chat', onChat);
  api.on('group', onGroup);
  api.on('peer-msg', onPeerMsg);
  api.on('toast', t => toast(t.text, { kind: t.kind }));
  api.on('update', onUpdate);

  if (d.state.status === 'connected') { table.onConnected(); sendInventory(); }
  if (!d.settings.peer && !d.settings.setupDone) openConnect();
  if (d.platform === 'win32' && d.packaged) renderFirewall(await api.invoke('firewall-status'));
})();
