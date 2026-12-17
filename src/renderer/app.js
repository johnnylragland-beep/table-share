/* Table Share: renderer */
const $ = s => document.querySelector(s);
// window.api is provided by preload.js
const TOKENS = ['🙂', '😎', '🤓', '🧔', '👨‍🦳', '👴', '🐻', '🦊', '🦉', '🐕', '🎣', '🛠️', '☕', '🎸', '🚀', '🌻', '🫏', '🍓', '🐧', '💻'];
const BLUE = '#5b8cff', AMBER = '#f5a524';

const S = {
  settings: {}, state: { status: 'idle' }, platform: '', version: '',
  wasConnected: false,
  tables: {}, tableKey: null,   // saved tables; the one showing
  share: null, links: new Map(), remote: new Map(), view: 'all',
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
const peerById = id => (S.state.peers || []).find(p => p.id === id) || null;
const isUp = id => !!id && !!peerById(id);
const peerName = id => (peerById(id) || {}).name || 'your partner';
const peerNames = () => (S.state.peers || []).map(p => p.name).join(' & ') || 'your partner';
const connected = () => (S.state.peers || []).length > 0;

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
  const st = S.state, s = S.settings, peers = st.peers || [];
  $('#meName').textContent = s.name || 'You';
  $('#meEmoji').textContent = s.avatar || '🙂';
  const link = $('#link');
  link.className = 'status';
  const chip = $('#peerChip');
  if (peers.length) {
    link.classList.add('on');
    $('#linkText').textContent = peers.length > 1 ? `Connected to ${peers.length} computers` : 'Connected';
    $('#peerName').textContent = peerNames();
    $('#peerSub').textContent = peers.length === 1 ? (peers[0].address || '') : '';
    $('#peerEmoji').textContent = peers.map(p => p.avatar || '🙂').join('');
    chip.classList.remove('empty');
    chip.classList.toggle('multi', peers.length > 1);
  } else {
    chip.classList.add('empty');
    chip.classList.remove('multi');
    $('#peerEmoji').textContent = '·';
    if (!st.listening && st.port) { link.classList.add('err'); $('#linkText').textContent = 'Network problem'; }
    else if (st.status === 'asking') { link.classList.add('wait'); $('#linkText').textContent = `Waiting for ${st.target} to accept…`; }
    else if (st.status === 'searching') { link.classList.add('wait'); $('#linkText').textContent = `Waiting for ${st.target}…`; }
    else $('#linkText').textContent = 'Not connected';
    $('#peerName').textContent = st.status === 'searching' || st.status === 'asking' ? st.target : 'No one';
    $('#peerSub').textContent = '';
  }
  $('#dropName').textContent = peerName(S.tableKey);
  $('#askLabel').textContent = peers.length === 1 ? `Ask to see ${peers[0].name}'s screen` : 'Ask to see their screen';
  $('#chatInput').placeholder = !peers.length ? 'Connect to someone to chat' : peers.length > 1 ? 'Message everyone…' : `Message ${peers[0].name}…`;
}

function renderMat() {
  const st = S.state;
  const idle = $('#idle');
  const showViewer = S.remote.size > 0 && connected();
  const sharing = !!S.share;
  $('#viewer').classList.toggle('hidden', !showViewer);
  $('#sharing').classList.toggle('hidden', !sharing || showViewer);
  const both = sharing && showViewer;

  $('#btnShareBack').classList.toggle('hidden', sharing);
  for (const id of ['#viewerLive', '#btnSwitch2', '#btnStop2']) $(id).classList.toggle('hidden', !both);
  $('#sharingSource').textContent = S.share && S.share.name ? `Showing: ${S.share.name}` : '';
  $('#btnAskBack').classList.toggle('hidden', !(sharing && !showViewer && connected()));
  idle.classList.toggle('hidden', showViewer || sharing);
  idle.classList.toggle('searching', st.status === 'searching' || st.status === 'asking');
  $('#idleActions').classList.toggle('hidden', !connected());
  $('#idleOffline').classList.toggle('hidden', connected());
  const canRejoin = !!(st.paused && st.target);
  $('#btnRejoin').classList.toggle('hidden', !canRejoin);
  $('#btnRejoin').textContent = 'Connect';
  $('#btnFind').textContent = canRejoin ? 'Someone else' : 'Connect to someone';
  $('#btnFind').classList.toggle('primary', !canRejoin);
  $('#btnRejoin').classList.toggle('primary', canRejoin);
  if (connected()) {
    $('#idleTitle').textContent = `Connected to ${peerNames()}`;
    $('#idleText').textContent = 'Share your screen, chat, or minimize this window and drop files on the coffee table.';
  } else if (st.status === 'asking') {
    $('#idleTitle').textContent = 'Asking to connect…';
    $('#idleText').textContent = `Waiting for ${st.target} to click Allow.`;
  } else if (st.status === 'searching') {
    $('#idleTitle').textContent = 'Waiting for connection…';
    $('#idleText').textContent = `Waiting for ${st.target} to open Table Share. You'll connect automatically as soon as it does.`;
  } else if (canRejoin) {
    $('#idleTitle').textContent = S.wasConnected ? 'Disconnected' : 'Ready to connect';
    $('#idleText').textContent = `Connect to ${st.target}. If they connect first, you'll be asked to allow it.`;
  } else {
    $('#idleTitle').textContent = 'Welcome to Table Share';
    $('#idleText').textContent = 'Choose who to connect to. You only need to do this once.';
  }
  $('#sharingText').textContent = connected() ? `Sharing your screen with ${peerNames()}` : 'Your screen will be shared once connected';
  renderViewer();
  const remoteNames = [...S.remote.keys()].map(id => peerName(id));
  const viewing = S.view === 'all' || S.remote.size < 2 ? remoteNames.join(' & ') : peerName(S.view);
  $('#winScreenTitle').textContent = showViewer ? `${viewing}${both ? ' · you\'re sharing too' : ''}` : (sharing ? 'Sharing your screen' : 'Screen');
}

function renderAll() { renderSeats(); renderMat(); renderTableTabs(); }

// Click the partner avatar(s) to disconnect one computer.
$('#peerChip').addEventListener('click', e => {
  const peers = S.state.peers || [];
  if (!peers.length) return;
  e.stopPropagation();
  const menu = $('#peerMenu');
  menu.innerHTML = '';
  for (const p of peers) {
    const b = document.createElement('button');
    b.className = 'ctx-danger';
    b.textContent = `Disconnect ${p.avatar || ''} ${p.name}`;
    b.onclick = () => { menu.classList.add('hidden'); api.invoke('leave', p.id); };
    menu.appendChild(b);
  }
  menu.classList.remove('hidden');
  const r = $('#peerChip').getBoundingClientRect();
  menu.style.left = Math.min(r.left, innerWidth - menu.offsetWidth - 8) + 'px';
  menu.style.top = r.bottom + 6 + 'px';
});
document.addEventListener('click', e => { if (!e.target.closest('#peerMenu')) $('#peerMenu').classList.add('hidden'); });

function onState(st) {
  const before = new Set((S.state.peers || []).map(p => p.id));
  S.state = st;
  const now = new Set((st.peers || []).map(p => p.id));
  for (const p of st.peers || []) {
    if (before.has(p.id)) continue;
    // A new computer joined.
    Sounds.dice();
    const chip = $('#peerChip'); chip.classList.remove('pop'); void chip.offsetWidth; chip.classList.add('pop');
    toast(`Connected to ${p.name}`, { timeout: 3500 });
    S.wasConnected = true;
    closeModal('connectModal');
    const t = getT(p.id);
    syncLink(p.id);
    t.table.onConnected();
    sendInventory(p.id);
    if (S.share) linkFor(p.id).share(S.share.stream, S.share.name).catch(() => {});
  }
  for (const id of before) {
    if (now.has(id)) continue;
    // A computer left.
    Sounds.leave();
    dropRemote(id);
    const l = S.links.get(id);
    if (l) { l.unshare(true); l.closeRemote(); S.links.delete(id); }
    if (T.has(id)) syncLink(id);
  }
  pickVisibleTable();
  renderAll();
}

// Accept or refuse someone who is trying to connect.
const requestToasts = new Map();
function onConnRequest(r) {
  Sounds.knock();
  const prev = requestToasts.get(r.id); if (prev) prev();
  let answered = false;
  const answer = allow => { answered = true; requestToasts.delete(r.id); api.invoke('answer-request', r.id, allow); };
  const close = toast(`${r.avatar || '🙂'} ${r.name} wants to connect${r.address ? ` (${r.address})` : ''}`, {
    timeout: 58000,
    actions: [
      { label: 'Allow', primary: true, onClick: () => answer(true) },
      { label: 'Cancel', onClick: () => answer(false) },
    ],
  });
  requestToasts.set(r.id, () => { if (!answered) close(); });
}
function onConnRequestGone(r) { const c = requestToasts.get(r.id); if (c) { c(); requestToasts.delete(r.id); } }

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

// ---------- coffee tables ----------
// One table per partner computer, each synced live with that computer.
// Stored as S.tables[partnerId] = { items, removed }; `removed` remembers what
// was taken off, so syncing doesn't bring it back.
const T = new Map(); // partner id -> { table, root, removed, groups, saveTimer }

function saveTableNow(key) {
  const t = T.get(key);
  if (!t) return;
  clearTimeout(t.saveTimer);
  const data = { items: t.table.serialize(), removed: t.removed.slice(-1000) };
  S.tables[key] = data;
  api.invoke('table-save', key, data);
}
function scheduleTableSave(key) { const t = T.get(key); if (!t) return; clearTimeout(t.saveTimer); t.saveTimer = setTimeout(() => saveTableNow(key), 1000); }

function getT(key) {
  if (T.has(key)) return T.get(key);
  let saved = S.tables[key];
  if (!saved && key !== '_legacy' && S.tables._legacy) {
    saved = S.tables._legacy;                   // pre-1.4 table goes to the first partner
    delete S.tables._legacy;
    api.invoke('table-save', '_legacy', { drop: true });
  }
  const root = document.createElement('div');
  root.className = 'table-root hidden';
  $('#tableRoot').appendChild(root);
  const t = { root, removed: saved && Array.isArray(saved.removed) ? saved.removed.slice() : [], groups: new Map(), saveTimer: null };
  t.table = new CoffeeTable(root, {
    send: msg => api.invoke('peer-send', msg, key),
    myId: S.settings.id,
    colorFor: ownerId => ownerId === (S.settings.id < key ? S.settings.id : key) ? BLUE : AMBER,
    onOpen: item => openItem(item),
    onContextMenu: (item, x, y) => showCtx(item, x, y),
    onChange: () => scheduleTableSave(key),
    onRemove: ids => { for (const id of ids) if (!t.removed.includes(id)) t.removed.push(id); },
  });
  T.set(key, t);
  t.table.load(saved && Array.isArray(saved.items) ? saved.items : []);
  saveTableNow(key);
  return t;
}

const curT = () => S.tableKey && T.get(S.tableKey);
function syncLink(key) {
  const t = T.get(key);
  if (t) t.table.setLink({ connected: isUp(key), host: S.settings.id < key, peerId: key });
}

function showTableFor(key) {
  if (!key) return;
  getT(key);
  S.tableKey = key;
  for (const [k, t] of T) t.root.classList.toggle('hidden', k !== key);
  const tab = document.querySelector(`#tableTabs [data-key="${CSS.escape(key)}"]`);
  if (tab) tab.classList.remove('new');
  renderTableTabs();
  $('#dropName').textContent = peerName(key);
}

// Keep the chosen table if that computer is still here; otherwise show a connected one.
function pickVisibleTable() {
  const peers = S.state.peers || [];
  if (S.tableKey && (isUp(S.tableKey) || !peers.length)) return showTableFor(S.tableKey);
  if (peers.length) return showTableFor(peers[0].id);
  showTableFor(S.settings.lastPeerId || (S.tables._legacy ? '_legacy' : null));
}

function renderTableTabs() {
  const peers = S.state.peers || [];
  const box = $('#tableTabs');
  box.classList.toggle('hidden', peers.length < 2);
  const marked = new Set([...box.querySelectorAll('.new')].map(b => b.dataset.key));
  box.innerHTML = '';
  for (const p of peers) {
    const b = document.createElement('button');
    b.className = 'seg-btn' + (p.id === S.tableKey ? ' on' : '') + (marked.has(p.id) && p.id !== S.tableKey ? ' new' : '');
    b.dataset.key = p.id;
    b.title = `Show the table you share with ${p.name}`;
    b.textContent = `${p.avatar || '🙂'} ${p.name}`;
    b.onclick = () => showTableFor(p.id);
    box.appendChild(b);
  }
}

function sendInventory(key) {
  const t = T.get(key);
  if (!t) return;
  const items = t.table.serialize().map(m => { const c = { ...m }; delete c.path; return c; });
  api.invoke('peer-send', { type: 'table-inventory', items, removed: t.removed.slice(-1000) }, key);
}

// A partner told us what's on their copy of the table we share with them.
function mergeInventory(m) {
  const key = m.peer;
  if (!isUp(key)) return;
  const t = getT(key), table = t.table;
  const removed = new Set(t.removed);
  for (const id of Array.isArray(m.removed) ? m.removed : []) {
    if (typeof id !== 'string') continue;
    if (!removed.has(id)) { removed.add(id); t.removed.push(id); }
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
    if (dir === 'in') api.invoke('guess-path', r.name).then(p => { if (p) { table.updateItem(r.id, { path: p }); scheduleTableSave(key); } });
  }
  if (S.settings.id < key) table.onConnected();   // the host re-sends positions
  scheduleTableSave(key);
  if (added) toast(`Synced ${added} item${added > 1 ? 's' : ''} from ${peerName(key)}'s table`, { timeout: 3000 });
}

function itemMeta(item) { return (item && (item.meta || item)) || {}; }
function openItem(item) {
  const m = itemMeta(item);
  if (m.state === 'done' && m.path) api.invoke('open-path', m.path);
  else if (m.state === 'failed') toast('This one didn\'t arrive. Ask them to drop it again.', { kind: 'error' });
  else if (m.state === 'done') toast('This file isn\'t on this computer anymore.', { kind: 'error' });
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
  if (b.dataset.act === 'remove' && curT()) curT().table.removeItem(id, { broadcast: true });
  hideCtx();
});
window.addEventListener('blur', hideCtx);

function markTable(key) {
  if (tableCovered()) { $('#tableBadge').classList.remove('hidden'); $('#tableBadge').classList.add('dot'); $('#tableBadge').textContent = ''; pulse($('#dockTable')); }
  if (key !== S.tableKey) { const tab = document.querySelector(`#tableTabs [data-key="${CSS.escape(key)}"]`); if (tab) tab.classList.add('new'); }
}

// group (file transfer) events -> table items
function onGroup(g) {
  if (!g.peer) return;
  const t = getT(g.peer);
  const prev = t.groups.get(g.gid);
  const merged = { ...(prev || {}), ...g };
  t.groups.set(g.gid, merged);
  const patch = { id: g.gid };
  for (const k of ['name', 'isDir', 'count', 'size', 'dir', 'state', 'done', 'path', 'owner', 'x', 'y', 'a']) if (g[k] !== undefined) patch[k] = g[k];
  if (!prev && g.name !== undefined) t.table.addItem(patch);
  else t.table.updateItem(g.gid, patch);

  const wasDone = prev && prev.state === 'done';
  if (g.state === 'done' && !wasDone && prev) {
    Sounds.slide();
    if (merged.dir === 'in') {
      toast(`${peerName(g.peer)} put ${merged.name} on the table`, {
        actions: [
          { label: 'Open', primary: true, onClick: () => api.invoke('open-path', merged.path) },
          { label: 'Show in folder', onClick: () => api.invoke('show-in-folder', merged.path) },
        ],
      });
      markTable(g.peer);
    }
  }
  if (!prev && merged.dir === 'in') { Sounds.slide(); markTable(g.peer); }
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
  const table = curT().table;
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
    toast(`On the table for ${peerName(S.tableKey)}`, { timeout: 3500, actions: [{ label: 'Show table', primary: true, onClick: showTable }] });
  }
}

// Files go to the computer whose table is showing.
function dropTarget() {
  if (!connected()) { toast('Not connected yet. Connect first, then drop files on the table.', { kind: 'error' }); return null; }
  if (!isUp(S.tableKey)) { toast('That computer isn\'t connected right now. Pick another table.', { kind: 'error' }); return null; }
  return S.tableKey;
}

async function sendPaths(paths, clientX, clientY) {
  paths = paths.filter(Boolean);
  if (!paths.length) return;
  const to = dropTarget();
  if (!to) return;
  const p = dropPoint(clientX, clientY);
  await api.invoke('send-files', paths, { positions: fanPositions(paths.length, p.x, p.y) }, to);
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
  const to = dropTarget();
  if (!to) return;
  const p = dropPoint();
  if (await api.invoke('choose-files', { x: p.x, y: p.y }, to)) afterDrop();
};
$('#btnFolder').onclick = () => api.invoke('open-downloads');
$('#btnTidy').onclick = () => curT() && curT().table.tidy();

// ---------- screen sharing ----------
// S.share: my capture, sent to every partner. S.links: one ScreenLink per
// partner. S.remote: partners whose screen I'm receiving (one tile each).
function linkFor(id) {
  if (S.links.has(id)) return S.links.get(id);
  const l = new ScreenLink({
    send: msg => api.invoke('peer-send', msg, id),
    iceServers: () => {
      const p = peerById(id);
      return p && p.address && !isTailscaleOrLocal(p.address) ? [{ urls: 'stun:stun.l.google.com:19302' }] : [];
    },
    onRemoteStream: stream => showRemote(id, stream),
    onRemoteEnded: () => {
      if (S.remote.has(id) && isUp(id)) toast(`${peerName(id)} stopped sharing`, { timeout: 3500 });
      dropRemote(id);
    },
    onRemoteProblem: () => toast(`${peerName(id)}'s picture couldn't get through. If this keeps happening, use “Allow connections” in Settings on both computers.`, { kind: 'error', timeout: 9000 }),
  });
  S.links.set(id, l);
  return l;
}

function tileFor(id) {
  let tile = document.querySelector(`#viewerFrame .tile[data-peer="${CSS.escape(id)}"]`);
  if (tile) return tile;
  tile = document.createElement('div');
  tile.className = 'tile';
  tile.dataset.peer = id;
  tile.innerHTML = `<video autoplay playsinline></video>
    <div class="viewer-wait"><div class="spinner"></div><span></span></div>
    <div class="tile-bar"><span class="tile-name"></span>
      <label class="vol hidden" title="Volume"><span class="vol-icon">🔊</span><input type="range" min="0" max="100" step="1"></label></div>`;
  tile.querySelector('.viewer-wait span').textContent = `Connecting to ${peerName(id)}'s screen…`;
  tile.querySelector('.tile-name').textContent = `${peerName(id)}'s screen`;
  const video = tile.querySelector('video');
  const range = tile.querySelector('input');
  const saved = Number(localStorage['vol:' + id]);
  range.value = Number.isFinite(saved) && localStorage['vol:' + id] != null ? saved : 100;
  const applyVol = () => {
    video.volume = range.value / 100;
    tile.querySelector('.vol-icon').textContent = +range.value === 0 ? '🔇' : range.value < 50 ? '🔉' : '🔊';
    try { localStorage['vol:' + id] = range.value; } catch {}
  };
  range.addEventListener('input', applyVol);
  tile.querySelector('.vol-icon').addEventListener('click', e => { e.preventDefault(); range.value = +range.value ? 0 : 100; applyVol(); });
  applyVol();
  // Double-click: from the side-by-side view, focus that screen; otherwise full screen.
  tile.addEventListener('dblclick', e => {
    if (e.target.closest('.tile-bar')) return;
    if (S.view === 'all' && S.remote.size > 1) { S.view = id; renderMat(); }
    else $('#btnFull').click();
  });
  $('#viewerFrame').appendChild(tile);
  return tile;
}

function remoteShareBegan(id) {
  if (!S.remote.has(id)) S.remote.set(id, null);
  tileFor(id).querySelector('.viewer-wait').classList.remove('hidden');
  if (isMin('winScreen')) setMin('winScreen', false);
  renderMat();
}

function showRemote(id, stream) {
  S.remote.set(id, stream);
  const tile = tileFor(id);
  const v = tile.querySelector('video');
  if (v.srcObject !== stream) v.srcObject = stream;
  v.onloadeddata = () => tile.querySelector('.viewer-wait').classList.add('hidden');
  v.play().catch(() => {});
  // ontrack fires once per track, so audio may show up after the video.
  tile.querySelector('.vol').classList.toggle('hidden', !stream.getAudioTracks().length);
  stream.onaddtrack = () => tile.querySelector('.vol').classList.toggle('hidden', !stream.getAudioTracks().length);
  renderMat();
}

function dropRemote(id) {
  if (!S.remote.has(id)) return;
  S.remote.delete(id);
  const tile = document.querySelector(`#viewerFrame .tile[data-peer="${CSS.escape(id)}"]`);
  if (tile) { tile.querySelector('video').srcObject = null; tile.remove(); }
  if (S.view === id) S.view = 'all';
  if (!S.remote.size && document.fullscreenElement) document.exitFullscreen();
  renderMat();
}

// Tabs over the viewer: one per shared screen, plus "Side by side".
function renderViewer() {
  const ids = [...S.remote.keys()];
  if (S.view !== 'all' && !S.remote.has(S.view)) S.view = 'all';
  const multi = ids.length > 1;
  const frame = $('#viewerFrame');
  frame.classList.toggle('grid', multi && S.view === 'all');
  frame.style.setProperty('--cols', ids.length > 2 ? 2 : ids.length || 1);
  for (const tile of frame.querySelectorAll('.tile')) tile.classList.toggle('hidden', multi && S.view !== 'all' && tile.dataset.peer !== S.view);
  const tabs = $('#viewTabs');
  tabs.classList.toggle('hidden', !multi);
  $('#viewerTitle').classList.toggle('hidden', multi);
  if (!multi) { $('#viewerTitle').textContent = ids.length ? `${peerName(ids[0])}'s screen` : ''; return; }
  tabs.innerHTML = '';
  const add = (key, label) => {
    const b = document.createElement('button');
    b.className = 'seg-btn' + (S.view === key ? ' on' : '');
    b.textContent = label;
    b.onclick = () => { S.view = key; renderMat(); };
    tabs.appendChild(b);
  };
  add('all', 'Side by side');
  for (const id of ids) add(id, `${peerById(id)?.avatar || '🖥️'} ${peerName(id)}`);
}
// Number keys switch screens: 0 = side by side, 1..n = each screen.
document.addEventListener('keydown', e => {
  if (S.remote.size < 2 || e.target.closest?.('input, textarea') || isMin('winScreen')) return;
  const n = Number(e.key);
  if (!Number.isInteger(n)) return;
  const ids = [...S.remote.keys()];
  if (n === 0) S.view = 'all'; else if (ids[n - 1]) S.view = ids[n - 1]; else return;
  renderMat();
});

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
  const screens = list.filter(x => x.screen && x.display);
  if (screens.length > 1) {
    const f = document.createElement('button');
    f.className = 'source';
    f.innerHTML = '<div class="thumb follow">🖱️</div><div class="sname">🖥️ <span>Follow my mouse</span></div>';
    f.title = 'Shows whichever monitor your mouse is on';
    f.onclick = () => beginFollow(screens);
    box.appendChild(f);
  }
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

async function capture(pick) {
  await api.invoke('pick-source', pick);
  const video = { frameRate: { ideal: 30, max: 30 } };
  try { return await navigator.mediaDevices.getDisplayMedia({ video, audio: !!pick.audio }); }
  catch (e) {
    if (!pick.audio) throw e;
    return navigator.mediaDevices.getDisplayMedia({ video, audio: false });
  }
}

async function beginShare(pick) {
  closeModal('sourceModal');
  pick.audio = S.platform === 'win32' && $('#shareAudio').checked;
  try {
    const stream = await capture(pick);
    if (S.share) stopShare(true);
    const vt = stream.getVideoTracks()[0];
    if (vt) { vt.contentHint = 'detail'; vt.onended = () => stopShare(); }
    S.share = { stream, name: pick.name || '' };
    for (const p of S.state.peers || []) linkFor(p.id).share(stream, S.share.name).catch(() => {});
    renderMat();
  } catch (e) {
    toast('Couldn\'t start sharing: ' + (e.message || e), { kind: 'error' });
  }
}

// Share every monitor but send only the one the mouse is on (main process says when it moves).
async function beginFollow(screens) {
  closeModal('sourceModal');
  const audio = S.platform === 'win32' && $('#shareAudio').checked;
  const caps = [];
  try {
    for (const [i, s] of screens.entries()) {
      const stream = await capture({ id: s.id, name: 'Screen', audio: audio && i === 0 }); // sound comes from the first capture only
      stream.getVideoTracks().forEach(t => { t.contentHint = 'detail'; t.onended = () => stopShare(); });
      caps.push({ display: s.display, stream });
    }
  } catch (e) {
    caps.forEach(c => c.stream.getTracks().forEach(t => { t.onended = null; t.stop(); }));
    toast('Couldn\'t start sharing: ' + (e.message || e), { kind: 'error' });
    return;
  }
  if (S.share) stopShare(true);
  const first = (await api.invoke('cursor-now')) || caps[0].display;
  const cur = caps.find(c => c.display === first) || caps[0];
  const out = new MediaStream([cur.stream.getVideoTracks()[0], ...caps[0].stream.getAudioTracks()]);
  S.share = { stream: out, name: 'Follow my mouse', caps, active: cur };
  for (const p of S.state.peers || []) linkFor(p.id).share(out, S.share.name).catch(() => {});
  await api.invoke('follow-start');
  renderMat();
}
api.on('cursor-display', id => {
  const sh = S.share;
  if (!sh || !sh.caps) return;
  const next = sh.caps.find(c => c.display === id);
  if (!next || next === sh.active) return;
  const track = next.stream.getVideoTracks()[0];
  sh.stream.removeTrack(sh.active.stream.getVideoTracks()[0]);
  sh.stream.addTrack(track);
  sh.active = next;
  for (const l of S.links.values()) l.replaceVideo(track).catch(() => {});
});

// silent: swapping to another screen, so partners don't see a "stopped".
function stopShare(silent) {
  if (!S.share) return;
  if (S.share.caps) {
    api.invoke('follow-stop');
    S.share.caps.forEach(c => c.stream.getTracks().forEach(t => { t.onended = null; t.stop(); }));
  }
  S.share.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
  S.share = null;
  for (const l of S.links.values()) l.unshare(silent);
  renderMat();
}

$('#btnShare').onclick = openSourcePicker;
$('#btnSwitch').onclick = openSourcePicker;
$('#btnShareBack').onclick = openSourcePicker;
$('#btnSwitch2').onclick = openSourcePicker;
$('#btnStop2').onclick = () => stopShare();
$('#btnAskBack').onclick = () => $('#btnAsk').click();
$('#btnStop').onclick = () => stopShare();
$('#btnAsk').onclick = () => {
  if (!connected()) return;
  api.invoke('peer-send', { type: 'share-request' });
  toast(`Asked ${peerNames()} to show their screen…`, { timeout: 3500 });
};
$('#btnZoom').onclick = () => {
  const f = $('#viewerFrame');
  f.classList.toggle('actual');
  $('#btnZoom').textContent = f.classList.contains('actual') ? 'Fit to window' : 'Actual size';
};
$('#btnFull').onclick = () => { const f = $('#viewerFrame'); document.fullscreenElement ? document.exitFullscreen() : f.requestFullscreen(); };

function onPeerMsg(m) {
  const id = m.peer;
  if (m.type === 'table-inventory') { mergeInventory(m); return; }
  if (typeof m.type === 'string' && m.type.startsWith('table-')) { if (isUp(id)) getT(id).table.handleMessage(m); return; }
  switch (m.type) {
    case 'share-start':
      remoteShareBegan(id);
      Sounds.slide();
      break;
    case 'share-stop':
      if (m.local) { const l = S.links.get(id); if (l) l.closeRemote(); dropRemote(id); }
      else if (S.links.has(id)) S.links.get(id).handle(m);
      break;
    case 'rtc':
      if (!isUp(id)) break;
      if (m.from === 'sharer' && !S.remote.has(id)) remoteShareBegan(id);
      linkFor(id).handle(m).catch(err => console.warn('rtc', err));
      break;
    case 'share-request':
      Sounds.knock();
      toast(`${peerName(id)} would like to see your screen`, {
        timeout: 30000,
        actions: [
          { label: 'Show my screen', primary: true, onClick: () => { setMin('winScreen', false); if (!S.share) openSourcePicker(); } },
          { label: 'Not now', onClick: () => api.invoke('peer-send', { type: 'share-decline' }, id) },
        ],
      });
      break;
    case 'share-decline':
      toast(`${peerName(id)} said "not right now"`);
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
  $('#sSource').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === (s.updateSource || 'ubserver')));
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
$('#btnClearTable').onclick = () => { const t = curT(); if (!t) return; t.table.clear({ broadcast: true }); t.groups.clear(); toast('Table cleared. Your files are still in the Received folder.', { timeout: 3500 }); };
$('#btnLeave').onclick = async () => { await api.invoke('leave'); closeModal('settingsModal'); };
$('#sSource').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return;
  $('#sSource').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  await saveSettings({ updateSource: b.dataset.v });
  $('#updState').textContent = 'Checking…'; api.invoke('update-check');
};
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
$('#btnUpdate').onclick = () => { stopShare(); api.invoke('update-install'); };

// ---------- start ----------
(async function init() {
  const d = await api.invoke('init');
  S.settings = d.settings; S.state = d.state; S.platform = d.platform; S.version = d.version;
  Sounds.setEnabled(d.settings.sounds !== false);
  document.body.classList.add('os-' + d.platform);
  if (d.chat.length) d.chat.forEach(m => addNote(m, { animate: false })); else chatEmpty();
  S.tables = d.tables && typeof d.tables === 'object' ? d.tables : {};
  try {
    const ws = JSON.parse(localStorage.winState || '{}');
    WINS.forEach(id => $('#' + id).classList.toggle('min', !!ws[id]));
  } catch {}
  renderDock();
  S.wasConnected = connected();
  for (const p of d.state.peers || []) { getT(p.id); syncLink(p.id); }
  pickVisibleTable();
  renderAll();
  onUpdate(d.update || {});

  api.on('state', onState);
  api.on('settings', s => { S.settings = s; renderAll(); });
  api.on('chat', onChat);
  api.on('group', onGroup);
  api.on('peer-msg', onPeerMsg);
  api.on('conn-request', onConnRequest);
  api.on('conn-request-gone', onConnRequestGone);
  for (const r of d.requests || []) onConnRequest(r);
  api.on('toast', t => toast(t.text, { kind: t.kind }));
  api.on('update', onUpdate);

  for (const p of d.state.peers || []) { T.get(p.id).table.onConnected(); sendInventory(p.id); }
  if (!d.settings.peer && !d.settings.setupDone) openConnect();
  if (d.platform === 'win32' && d.packaged) renderFirewall(await api.invoke('firewall-status'));
})();
