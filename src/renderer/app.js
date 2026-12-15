/* Table Share: renderer */
const $ = s => document.querySelector(s);
// window.api is provided by preload.js
const TOKENS = ['🙂', '😎', '🤓', '🧔', '👨‍🦳', '👴', '🐻', '🦊', '🦉', '🐕', '🎣', '🛠️', '☕', '🎸', '🚀', '🌻'];

const S = {
  settings: {}, state: { status: 'idle' }, platform: '', version: '',
  files: new Map(), remoteSharing: false, wasConnected: false,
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

function toast(text, { kind = 'info', icon, actions = [], timeout = 5000 } = {}) {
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
  if (cp) { navigator.clipboard.writeText($('#' + cp.dataset.copy).textContent.trim()); cp.textContent = 'Copied!'; setTimeout(() => (cp.textContent = 'Copy'), 1400); }
});
document.querySelectorAll('.overlay.modal').forEach(m => m.addEventListener('mousedown', e => { if (e.target === m) m.classList.add('hidden'); }));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') document.querySelectorAll('.overlay.modal:not(.hidden)').forEach(m => m.classList.add('hidden'));
});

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
    $('#peerSub').textContent = st.peer.address || 'Connected';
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
  $('#sharing').classList.toggle('hidden', !shareLink.sharing);
  $('#mat').classList.toggle('solo-share', shareLink.sharing && !showViewer);
  idle.classList.toggle('hidden', showViewer || shareLink.sharing);
  idle.classList.toggle('searching', st.status === 'searching');
  $('#idleActions').classList.toggle('hidden', !connected());
  $('#idleOffline').classList.toggle('hidden', connected());
  $('#btnRejoin').classList.toggle('hidden', !(st.paused && st.target));
  if (connected()) {
    $('#idleTitle').textContent = `Connected to ${st.peer.name}`;
    $('#idleText').textContent = 'Chat on the right, drop files anywhere to send them, or share your screen.';
  } else if (st.status === 'searching') {
    $('#idleTitle').textContent = 'Waiting for connection…';
    $('#idleText').textContent = `Waiting for ${st.target} to open Table Share. You'll connect automatically as soon as it does.`;
  } else if (st.paused && st.target) {
    $('#idleTitle').textContent = 'Disconnected';
    $('#idleText').textContent = `Click Reconnect to connect to ${st.target} again.`;
  } else {
    $('#idleTitle').textContent = 'Welcome to Table Share';
    $('#idleText').textContent = 'Choose who to connect to. You only need to do this once.';
  }
  $('#sharingText').textContent = connected() ? `Sharing your screen with ${peerName()}` : 'Your screen will be shared once connected';
}

function renderAll() { renderSeats(); renderMat(); }

function onState(st) {
  const was = S.state.status;
  S.state = st;
  if (st.status === 'connected' && was !== 'connected') {
    Sounds.dice();
    const chip = $('#peerChip'); chip.classList.remove('pop'); void chip.offsetWidth; chip.classList.add('pop');
    if (S.wasConnected || was === 'searching') toast(`Connected to ${st.peer.name}`);
    S.wasConnected = true;
    if (shareLink.sharing) shareLink.offer().catch(() => {});
    closeModal('connectModal');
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

// ---------- files ----------
function fileIcon(name) {
  const ext = name.includes('.') ? name.split('.').pop() : '';
  return (ext || 'file').slice(0, 4);
}

function renderFile(f) {
  const prev = S.files.get(f.fid) || {};
  f = { ...prev, ...f };
  S.files.set(f.fid, f);
  let el = document.querySelector(`[data-fid="${f.fid}"]`);
  if (!el) {
    el = document.createElement('div');
    el.dataset.fid = f.fid;
    el.innerHTML = `<div class="ficon"></div><div class="fmain"><div class="fname"></div><div class="fsub"></div><div class="fbar"><i></i></div></div><div class="fact"></div>`;
    $('#fileList').prepend(el);
    el.addEventListener('click', ev => {
      const r = S.files.get(f.fid);
      if (ev.target.closest('.fbtn')) { api.invoke('show-in-folder', r.path); return; }
      if (r.state === 'done' && r.dir === 'in') api.invoke('open-path', r.path);
    });
  }
  el.className = `fcard ${f.dir} ${f.state}`;
  el.querySelector('.ficon').textContent = fileIcon(f.name);
  el.querySelector('.fname').textContent = f.name;
  el.title = f.dir === 'in' && f.state === 'done' ? 'Click to open' : f.name;
  const pct = f.size ? Math.min(100, Math.round((f.done || 0) / f.size * 100)) : (f.state === 'done' ? 100 : 0);
  el.querySelector('.fbar i').style.width = pct + '%';
  const who = f.dir === 'in' ? `from ${peerName()}` : `to ${peerName()}`;
  let sub;
  switch (f.state) {
    case 'waiting': sub = `Waiting… · ${fmtSize(f.size)}`; break;
    case 'moving': sub = `${f.dir === 'in' ? 'Receiving' : 'Sending'} ${pct}% · ${fmtSize(f.done)} of ${fmtSize(f.size)}`; break;
    case 'done': sub = `${fmtSize(f.size)} · ${f.dir === 'in' ? 'received' : 'sent'}${f.ts ? ' · ' + fmtTime(f.ts) : ''}`; break;
    case 'failed': sub = 'Failed'; break;
    default: sub = fmtSize(f.size);
  }
  el.querySelector('.fsub').textContent = `${f.dir === 'in' ? 'From ' + peerName() : 'To ' + peerName()} · ${sub}`;
  el.querySelector('.fact').innerHTML = f.state === 'done' && f.path ? '<button class="fbtn" title="Show in folder"><svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></button>' : '';
  $('#trayEmpty').classList.toggle('hidden', S.files.size > 0);
}

function onFile(f) {
  const prev = S.files.get(f.fid);
  renderFile(f);
  if (f.state === 'done' && (!prev || prev.state !== 'done')) {
    Sounds.slide();
    if (f.dir === 'in') toast(`${peerName()} sent you ${f.name}`, { actions: [{ label: 'Open', primary: true, onClick: () => api.invoke('open-path', f.path) }, { label: 'Show in folder', onClick: () => api.invoke('show-in-folder', f.path) }] });
  }
  if (f.state === 'failed' && (!prev || prev.state !== 'failed')) toast(`${f.name} failed to transfer.`, { kind: 'error' });
}

async function sendPaths(paths) {
  paths = paths.filter(Boolean);
  if (!paths.length) return;
  if (!connected()) { toast('Not connected yet.', { kind: 'error' }); return; }
  Sounds.slide();
  await api.invoke('send-files', paths);
}

// Drag and drop anywhere on the window.
let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#dropOverlay').classList.remove('hidden'); $('#tray').classList.add('hot'); });
window.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = connected() ? 'copy' : 'none'; });
window.addEventListener('dragleave', e => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $('#dropOverlay').classList.add('hidden'); $('#tray').classList.remove('hot'); } });
window.addEventListener('drop', e => {
  e.preventDefault();
  dragDepth = 0; $('#dropOverlay').classList.add('hidden'); $('#tray').classList.remove('hot');
  if (!hasFiles(e)) return;
  sendPaths([...e.dataTransfer.files].map(f => api.pathForFile(f)));
});
$('#btnPick').onclick = async () => {
  if (!connected()) { toast('Not connected yet.', { kind: 'error' }); return; }
  if (await api.invoke('choose-files')) Sounds.slide();
};
$('#btnFolder').onclick = () => api.invoke('open-downloads');

// ---------- screen sharing ----------
const shareLink = new ScreenLink({
  send: msg => api.invoke('peer-send', msg),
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
shareLink.onLocalEnded = () => { $('#localVideo').srcObject = null; renderMat(); };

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
    const stream = await shareLink.startShare(pick);
    $('#localVideo').srcObject = stream;
    renderMat();
  } catch (e) {
    toast('Couldn\'t start sharing: ' + (e.message || e), { kind: 'error' });
  }
}

$('#btnShare').onclick = openSourcePicker;
$('#btnSwitch').onclick = openSourcePicker;
$('#btnStop').onclick = () => { shareLink.stopShare(); };
$('#btnAsk').onclick = () => {
  if (!connected()) return;
  api.invoke('peer-send', { type: 'share-request' });
  toast(`Asked ${peerName()} to show their screen…`, { icon: '👀', timeout: 3500 });
};
$('#btnZoom').onclick = () => {
  const f = $('#viewerFrame');
  f.classList.toggle('actual');
  $('#btnZoom').textContent = f.classList.contains('actual') ? 'Fit to window' : 'Actual size';
};
$('#btnFull').onclick = () => { const f = $('#viewerFrame'); document.fullscreenElement ? document.exitFullscreen() : f.requestFullscreen(); };
$('#viewerFrame').addEventListener('dblclick', () => $('#btnFull').click());

function onPeerMsg(m) {
  switch (m.type) {
    case 'share-start':
      S.remoteSharing = true;
      $('#viewerTitle').textContent = `${peerName()}'s screen`;
      $('#viewerWait').classList.remove('hidden');
      Sounds.slide();
      renderMat();
      break;
    case 'share-stop':
      if (m.local) { S.remoteSharing = false; shareLink.closeRemote(); renderMat(); }
      else shareLink.handle(m);
      break;
    case 'rtc':
      if (m.from === 'sharer' && !S.remoteSharing) { S.remoteSharing = true; $('#viewerWait').classList.remove('hidden'); renderMat(); }
      shareLink.handle(m).catch(err => console.warn('rtc', err));
      break;
    case 'share-request':
      Sounds.knock();
      toast(`${peerName()} would like to see your screen`, {
        icon: '👀', timeout: 30000,
        actions: [
          { label: 'Show my screen', primary: true, onClick: openSourcePicker },
          { label: 'Not now', onClick: () => api.invoke('peer-send', { type: 'share-decline' }) },
        ],
      });
      break;
    case 'share-decline':
      toast(`${peerName()} said "not right now"`, { icon: '✋' });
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

async function openConnect() {
  $('#cName').value = S.settings.name || '';
  $('#cAddr').value = S.settings.peer || '';
  renderTokens($('#cTokens'), S.settings.avatar, t => saveSettings({ avatar: t }));
  openModal('connectModal');
  loadChairs();
}

async function loadChairs() {
  const box = $('#chairs');
  box.innerHTML = '<div class="chairs-loading"><div class="spinner"></div> Looking around your Tailscale network…</div>';
  const ts = await api.invoke('tailscale');
  $('#myDns').textContent = ts.self.dns || ts.self.name || '(unknown)';
  $('#myIp').textContent = ts.self.ip || '(no Tailscale IP found)';
  const warn = $('#tsWarn');
  if (!ts.installed) {
    warn.innerHTML = 'Tailscale doesn\'t seem to be installed. Install it on both computers and sign in with the same account (or share the device): <a href="#" data-url="https://tailscale.com/download">tailscale.com/download</a>';
    warn.classList.remove('hidden');
  } else if (!ts.running) {
    warn.textContent = `Tailscale is installed but not connected (${ts.state}). Open Tailscale and log in, then press "Look again".`;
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
  if (!addr) { toast('Type a Tailscale name or IP first.', { kind: 'error' }); return; }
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
$('#btnRefresh').onclick = loadChairs;
$('#btnConnect').onclick = openConnect;
$('#btnFind').onclick = openConnect;
$('#btnRejoin').onclick = () => api.invoke('rejoin');

// ---------- settings ----------
async function openSettings() {
  const s = S.settings;
  $('#sName').value = s.name;
  $('#sPeer').value = s.peer || '';
  $('#sFolder').value = s.downloadDir;
  $('#sAutostart').checked = !!s.autostart;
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
  toast('Windows will ask for permission. Click “Yes”.', { icon: '🛡️' });
  const fw = await api.invoke('firewall-fix');
  renderFirewall(fw);
  if (fw.ok) toast('Firewall is set. Your partner can reach this computer now.', { icon: '✅' });
}
$('#btnSettings').onclick = openSettings;
$('#sName').addEventListener('change', () => saveSettings({ name: $('#sName').value.trim() || S.settings.name }));
$('#btnPeerSave').onclick = async () => { S.settings = await api.invoke('connect', $('#sPeer').value); renderAll(); toast('Saved.', { icon: '🪑', timeout: 2000 }); };
$('#btnChooseFolder').onclick = async () => { const d = await api.invoke('choose-folder'); if (d) { S.settings.downloadDir = d; $('#sFolder').value = d; } };
$('#sAutostart').onchange = e => saveSettings({ autostart: e.target.checked });
$('#sSounds').onchange = e => { Sounds.setEnabled(e.target.checked); saveSettings({ sounds: e.target.checked }); };
$('#btnFirewall').onclick = fixFirewall;
$('#btnFirewallBar').onclick = fixFirewall;
$('#btnFirewallLater').onclick = () => { localStorage.fwLater = '1'; $('#firewallBar').classList.add('hidden'); };
$('#btnClearChat').onclick = async () => { await api.invoke('clear-chat'); chatEmpty(); };
$('#btnClearFiles').onclick = async () => { await api.invoke('clear-files'); S.files.clear(); $('#fileList').innerHTML = ''; $('#trayEmpty').classList.remove('hidden'); };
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
  Sounds.setEnabled(d.settings.sounds !== false);
  document.body.classList.add('os-' + d.platform);
  if (d.chat.length) d.chat.forEach(m => addNote(m, { animate: false })); else chatEmpty();
  d.files.forEach(f => renderFile(f));
  $('#trayEmpty').classList.toggle('hidden', S.files.size > 0);
  S.wasConnected = d.state.status === 'connected';
  renderAll();
  onUpdate(d.update || {});

  api.on('state', onState);
  api.on('settings', s => { S.settings = s; renderAll(); });
  api.on('chat', m => { addNote(m); Sounds.knock(); });
  api.on('file', onFile);
  api.on('peer-msg', onPeerMsg);
  api.on('toast', t => toast(t.text, { kind: t.kind }));
  api.on('update', onUpdate);

  if (!d.settings.peer && !d.settings.setupDone) openConnect();
  if (d.platform === 'win32' && d.packaged) renderFirewall(await api.invoke('firewall-status'));
})();
