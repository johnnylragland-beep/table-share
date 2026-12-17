// Peer-to-peer links between Table Share apps (up to MAX_PEERS at once).
// Each app runs a small HTTP + WebSocket server and also dials the saved
// partner address, so whichever side can reach the other wins. Chat, file
// transfer and WebRTC signalling all travel over that one WebSocket.
const { EventEmitter } = require('events');
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');

const CHUNK = 256 * 1024;
const MAX_PAYLOAD = 8 * 1024 * 1024;
const DIAL_EVERY_MS = 4000;
const HIGH_WATER = 8 * 1024 * 1024;
const LOW_WATER = 2 * 1024 * 1024;

function drained(ws, below = LOW_WATER) {
  return new Promise(resolve => {
    const t = setInterval(() => {
      if (ws.bufferedAmount <= below || ws.readyState !== WebSocket.OPEN) { clearInterval(t); resolve(); }
    }, 8);
  });
}

function parseAddr(addr, defPort) {
  let a = String(addr || '').trim().replace(/^wss?:\/\//, '').replace(/\/.*$/, '');
  if (!a) return null;
  let host = a, port = defPort;
  const v6 = a.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (v6) { host = v6[1]; if (v6[2]) port = +v6[2]; }
  else if ((a.match(/:/g) || []).length === 1) { const [h, p] = a.split(':'); host = h; port = +p || defPort; }
  return { host, port };
}

function normAddr(a) { return String(a || '').replace(/^::ffff:/, ''); }

function safeRel(rel) {
  const parts = String(rel).split(/[\\/]+/)
    .filter(p => p && p !== '.' && p !== '..')
    .map(p => p.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || '_');
  return parts.length ? parts.join(path.sep) : 'file';
}

async function uniquePath(p) {
  const dir = path.dirname(p), ext = path.extname(p), base = path.basename(p, ext);
  let cand = p, i = 1;
  while (true) {
    try { await fsp.access(cand); cand = path.join(dir, `${base} (${i++})${ext}`); }
    catch { return cand; }
  }
}

async function expandPaths(paths) {
  const out = [];
  async function walk(abs, rel) {
    const st = await fsp.stat(abs);
    if (st.isDirectory()) {
      for (const name of await fsp.readdir(abs)) await walk(path.join(abs, name), path.join(rel, name));
    } else if (st.isFile()) out.push({ abs, rel, size: st.size });
  }
  for (const p of paths) { try { await walk(p, path.basename(p)); } catch { /* skip unreadable */ } }
  return out;
}

const MAX_PEERS = 4;
const ASK_TIMEOUT_MS = 60000;   // how long a connection request waits for Allow
const RECONNECT_GRACE_MS = 60000; // a dropped partner reconnecting this soon isn't asked again

class Peer extends EventEmitter {
  constructor({ id, port, version, getProfile, getDownloadDir }) {
    super();
    this.id = id;
    this.port = port;
    this.version = version;
    this.getProfile = getProfile;
    this.getDownloadDir = getDownloadDir;
    this.conns = new Map();     // partner id -> open, accepted socket
    this.pending = new Map();   // partner id -> incoming socket waiting for Allow/Cancel
    this.recent = new Map();    // partner id -> when the link dropped
    this.target = null;         // the address I dial
    this.targetId = null;       // who answered at that address
    this.paused = false;
    this.dialing = null;        // outgoing socket not yet accepted
    this.asking = false;        // that socket is waiting for them to click Allow
    this.incoming = new Map();
    this.outgoing = new Map();
    this.groupsIn = new Map();
    this.groupsOut = new Map();
    this.sendChain = Promise.resolve();
    this.listening = false;
  }

  // ---------- lifecycle ----------
  start() {
    this.http = http.createServer((req, res) => {
      if (req.url === '/hello') {
        const p = this.getProfile();
        res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
        res.end(JSON.stringify({ app: 'table-share', id: this.id, name: p.name, avatar: p.avatar, version: this.version, busy: this.conns.size >= MAX_PEERS }));
      } else { res.writeHead(404); res.end(); }
    });
    this.wss = new WebSocket.Server({ server: this.http, maxPayload: MAX_PAYLOAD });
    this.wss.on('connection', (ws, req) => this._adopt(ws, false, normAddr(req.socket.remoteAddress)));
    this.http.on('error', e => { this.listening = false; this.emit('server-error', e); this._emitState(); });
    this.http.listen(this.port, () => { this.listening = true; this._emitState(); });
    this.timer = setInterval(() => this._tick(), DIAL_EVERY_MS);
  }

  // dial=false remembers the address but waits for the user (or them) to connect.
  setTarget(addr, { dial = true } = {}) {
    const next = addr ? String(addr).trim() : null;
    if (next !== this.target) {
      this.targetId = null;
      if (this.dialing) { this.dialing._ts.byMe = true; this.dialing.close(); }
    }
    this.target = next;
    this.paused = !dial;
    this._emitState();
    if (dial) this._dial();
  }

  // Disconnect one partner, or everyone when id is omitted.
  leave(id) {
    const ids = id ? [id] : [...this.conns.keys()];
    if (!id || id === this.targetId) this.paused = true;
    if (!id && this.dialing) { this.dialing._ts.byMe = true; this.dialing.close(); }
    for (const pid of ids) {
      const ws = this.conns.get(pid);
      if (ws) { ws._ts.byMe = true; ws.close(1000, 'left'); }
    }
    this._emitState();
  }

  // Answer a connection request.
  answer(id, allow) {
    const ws = this.pending.get(id);
    if (!ws) return;
    this.pending.delete(id);
    clearTimeout(ws._ts.askTimer);
    this.emit('request-gone', { id });
    if (!allow) { this._sendOn(ws, { type: 'declined', name: this.getProfile().name }); ws.close(1000, 'declined'); return; }
    this._sendHello(ws);
    this._establish(ws);
  }

  state() {
    const peers = [...this.conns.values()].map(ws => {
      const h = ws._ts.hello;
      return { id: h.id, name: h.name, avatar: h.avatar, version: h.version, address: ws._ts.addr };
    });
    const targetUp = this.targetId && this.conns.has(this.targetId);
    let status = 'idle';
    if (peers.length) status = 'connected';
    else if (this.asking) status = 'asking';
    else if (this.target && !this.paused) status = 'searching';
    return {
      status, peers, target: this.target, targetUp: !!targetUp, asking: this.asking,
      paused: this.paused, listening: this.listening, port: this.port,
    };
  }

  _emitState() { this.emit('state', this.state()); }

  _tick() {
    for (const ws of this.conns.values()) {
      // A busy transfer can delay pongs (the receiver pauses reading while its
      // disk catches up), so only give up when nothing at all has moved.
      if (!ws._ts.alive && Date.now() - ws._ts.act > 20000) { ws.terminate(); continue; }
      ws._ts.alive = false;
      try { ws.ping(); } catch {}
    }
    this._dial();
  }

  _dial() {
    if (!this.target || this.paused || this.dialing) return;
    if (this.targetId && this.conns.has(this.targetId)) return;
    if (this.conns.size >= MAX_PEERS) return;
    const t = parseAddr(this.target, this.port);
    if (!t) return;
    const hostPart = t.host.includes(':') ? `[${t.host}]` : t.host;
    let ws;
    try { ws = new WebSocket(`ws://${hostPart}:${t.port}/`, { handshakeTimeout: 3500, maxPayload: MAX_PAYLOAD }); }
    catch { return; }
    this.dialing = ws;
    ws.once('open', () => { if (this.dialing === ws) this._adopt(ws, true, t.host); else ws.close(); });
    ws.on('error', () => {});
    ws.once('close', () => { if (this.dialing === ws) { this.dialing = null; if (this.asking) { this.asking = false; this._emitState(); } } });
  }

  // ---------- connection handling ----------
  _adopt(ws, outgoing, addr) {
    ws._ts = { outgoing, addr, alive: true, hello: null, since: Date.now(), act: Date.now() };
    ws.on('message', (data, isBinary) => { ws._ts.act = Date.now(); this._onMessage(ws, data, isBinary); });
    ws.on('close', (_code, reason) => this._onClose(ws, String(reason || '')));
    ws.on('error', () => {});
    ws.on('pong', () => { ws._ts.alive = true; });
    // The side being called answers only once it has decided to let them in.
    if (outgoing) this._sendHello(ws);
    ws._ts.helloTimer = setTimeout(() => { if (!ws._ts.hello || (!outgoing && !ws._ts.est && !ws._ts.waiting)) ws.terminate(); }, 8000);
  }

  _sendHello(ws) {
    const p = this.getProfile();
    this._sendOn(ws, { type: 'hello', app: 'table-share', id: this.id, name: p.name, avatar: p.avatar, version: this.version });
  }

  _onHello(ws, h) {
    if (ws._ts.hello) return;
    clearTimeout(ws._ts.helloTimer);
    if (h.app !== 'table-share' || !h.id || typeof h.id !== 'string') return ws.close();
    if (h.id === this.id) { ws._ts.self = true; return ws.close(); } // dialled ourselves
    ws._ts.hello = h;
    if (ws._ts.outgoing) {
      this.targetId = h.id;
      if (this.dialing === ws) { this.dialing = null; this.asking = false; }
      return this._establish(ws);
    }
    if (this.conns.has(h.id)) { this._sendHello(ws); return this._establish(ws); } // same partner, second socket
    if (this.conns.size >= MAX_PEERS) { this._sendOn(ws, { type: 'busy', name: this.getProfile().name }); return ws.close(); }
    const back = this.recent.get(h.id);
    const known = (back && Date.now() - back < RECONNECT_GRACE_MS) || (h.id === this.targetId && !this.paused);
    if (known) { this._sendHello(ws); return this._establish(ws); }
    // Ask the user. Only one request per partner at a time.
    const prev = this.pending.get(h.id);
    if (prev) { clearTimeout(prev._ts.askTimer); prev.close(); }
    ws._ts.waiting = true;
    this.pending.set(h.id, ws);
    this._sendOn(ws, { type: 'asking' });
    ws._ts.askTimer = setTimeout(() => this.answer(h.id, false), ASK_TIMEOUT_MS);
    this.emit('request', { id: h.id, name: String(h.name || 'Someone'), avatar: h.avatar, address: ws._ts.addr });
  }

  _establish(ws) {
    const h = ws._ts.hello;
    ws._ts.initiator = ws._ts.outgoing ? this.id : h.id;
    const cur = this.conns.get(h.id);
    if (cur && cur !== ws) {
      // Same partner on two sockets (both dialled at once, or a stale link).
      const min = this.id < h.id ? this.id : h.id;
      const stale = Date.now() - cur._ts.since > 5000;
      const keepNew = stale || ws._ts.initiator === min;
      if (!keepNew) { ws._ts.replaced = true; return ws.close(); }
      cur._ts.replaced = true; cur.close();
      ws._ts.est = true;
      this.conns.set(h.id, ws);
      this._emitState();
      return;
    }
    ws._ts.est = true;
    this.conns.set(h.id, ws);
    if (h.id === this.targetId) this.paused = false;
    this.emit('connected', { peer: { id: h.id, name: h.name, avatar: h.avatar }, incoming: !ws._ts.outgoing, address: ws._ts.addr });
    this._emitState();
  }

  _onClose(ws, reason) {
    clearTimeout(ws._ts && ws._ts.helloTimer);
    clearTimeout(ws._ts && ws._ts.askTimer);
    const h = ws._ts && ws._ts.hello;
    if (h && this.pending.get(h.id) === ws) { this.pending.delete(h.id); this.emit('request-gone', { id: h.id }); return; }
    if (!h || this.conns.get(h.id) !== ws) return;
    this.conns.delete(h.id);
    this.recent.set(h.id, Date.now());
    // They disconnected on purpose: don't redial them; either side can click Connect.
    if (!ws._ts.byMe && reason === 'left' && h.id === this.targetId) this.paused = true;
    if (ws._ts.byMe && reason === 'left') this.recent.delete(h.id); // reconnecting after a Disconnect asks again
    for (const [fid, f] of this.incoming) {
      if (f.ws !== ws) continue;
      if (f.stream) f.stream.destroy();
      if (f.path) fsp.unlink(f.path).catch(() => {});
      this.incoming.delete(fid);
    }
    for (const [fid, o] of this.outgoing) if (o.g.ws === ws) this.outgoing.delete(fid);
    for (const [gid, g] of this.groupsIn) if (g.ws === ws) { this.groupsIn.delete(gid); this.emit('group', { gid, peer: g.peer, dir: 'in', done: g.received, state: 'failed', path: g.path }); }
    for (const [gid, g] of this.groupsOut) if (g.ws === ws) { g.aborted = true; this.groupsOut.delete(gid); this.emit('group', { gid, peer: g.peer, dir: 'out', done: g.sent, state: 'failed', path: g.path }); }
    this.emit('disconnected', { id: h.id, name: h.name });
    this._emitState();
  }

  _onMessage(ws, data, isBinary) {
    if (isBinary) return this._onChunk(ws, data);
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'hello') return this._onHello(ws, msg);
    if (!ws._ts.est) {
      if (msg.type === 'busy') this.emit('busy', msg);
      if (msg.type === 'asking' && ws === this.dialing) {
        clearTimeout(ws._ts.helloTimer);
        ws._ts.helloTimer = setTimeout(() => { if (!ws._ts.hello) ws.terminate(); }, ASK_TIMEOUT_MS + 5000);
        this.asking = true; this._emitState();
      }
      if (msg.type === 'declined' && ws === this.dialing) { this.paused = true; this.emit('declined', msg); this._emitState(); }
      return;
    }
    const from = ws._ts.hello.id;
    switch (msg.type) {
      case 'profile':
        Object.assign(ws._ts.hello, { name: msg.name, avatar: msg.avatar });
        return this._emitState();
      case 'chat': return this.emit('chat', { id: msg.id, text: String(msg.text || ''), ts: msg.ts || Date.now(), mine: false, from: ws._ts.hello.name, fromId: from });
      case 'group-start': return this._onGroupStart(ws, msg);
      case 'file-start': return this._onFileStart(ws, msg);
      case 'file-end': return this._onFileEnd(ws, msg);
      case 'file-ack': return this._onFileAck(msg);
      default: return this.emit('message', { ...msg, peer: from, fromName: ws._ts.hello.name });
    }
  }

  _sendOn(ws, obj) {
    if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(obj)); return true; }
    return false;
  }

  // to: a partner id, or omitted for everyone.
  sendJSON(obj, to) {
    if (to) return this._sendOn(this.conns.get(to), obj);
    let n = 0;
    for (const ws of this.conns.values()) if (this._sendOn(ws, obj)) n++;
    return n > 0;
  }

  peerName(id) { const ws = this.conns.get(id); return (ws && ws._ts.hello.name) || 'Your partner'; }

  sendProfile() { const p = this.getProfile(); this.sendJSON({ type: 'profile', name: p.name, avatar: p.avatar }); }

  sendChat(text) {
    const msg = { type: 'chat', id: crypto.randomBytes(6).toString('hex'), text: String(text).slice(0, 10000), ts: Date.now() };
    if (!this.sendJSON(msg)) return null;
    return { id: msg.id, text: msg.text, ts: msg.ts, mine: true, from: this.getProfile().name };
  }

  // ---------- file transfer ----------
  // Every top-level dropped path is one "group" (one card on the table).
  // A folder is one group containing many files.

  _groupProgress(g, dir, force) {
    const now = Date.now();
    if (!force && now - g.last < 150) return;
    g.last = now;
    this.emit('group', { gid: g.gid, peer: g.peer, dir, done: dir === 'in' ? g.received : g.sent, state: 'moving', path: g.path });
  }

  async _onGroupStart(ws, m) {
    const p = ws._ts.hello;
    const g = {
      gid: String(m.gid), name: safeRel(m.name).split(path.sep).pop(), isDir: !!m.isDir,
      count: Math.max(0, +m.count || 0), size: Math.max(0, +m.size || 0),
      received: 0, filesDone: 0, last: 0, path: null,
      owner: { id: p.id, name: p.name, avatar: p.avatar }, ws, peer: p.id,
    };
    this.groupsIn.set(g.gid, g);
    g.ready = (async () => {
      if (g.isDir) {
        g.path = await uniquePath(path.join(this.getDownloadDir(), g.name));
        await fsp.mkdir(g.path, { recursive: true });
      }
    })().catch(() => {});
    this.emit('group', {
      gid: g.gid, peer: g.peer, dir: 'in', name: g.name, isDir: g.isDir, count: g.count, size: g.size, done: 0,
      state: 'waiting', path: null, owner: g.owner, x: m.x, y: m.y, a: m.a,
    });
    await g.ready;
    if (g.count === 0) this._groupDone(g, 'in');
  }

  _groupDone(g, dir) {
    if (dir === 'in') this.groupsIn.delete(g.gid); else this.groupsOut.delete(g.gid);
    this.emit('group', { gid: g.gid, peer: g.peer, dir, done: g.size, state: 'done', path: g.path, name: g.name, owner: g.owner });
  }

  async _onFileStart(ws, m) {
    const g = this.groupsIn.get(String(m.gid));
    const f = { size: +m.size || 0, received: 0, path: null, stream: null, queue: [], ended: false, g, ws };
    this.incoming.set(m.fid, f);
    try {
      let target;
      if (g) await g.ready;
      if (g && g.isDir && g.path) {
        const parts = safeRel(m.rel || m.name).split(path.sep);
        parts[0] = path.basename(g.path); // the (possibly renamed) group folder
        target = await uniquePath(path.join(path.dirname(g.path), ...parts));
      } else {
        target = await uniquePath(path.join(this.getDownloadDir(), safeRel(m.name)));
        if (g) g.path = target;
      }
      await fsp.mkdir(path.dirname(target), { recursive: true });
      f.path = target;
      f.stream = fs.createWriteStream(target);
      f.stream.on('error', () => { this.incoming.delete(m.fid); if (g) this.emit('group', { gid: g.gid, peer: g.peer, dir: 'in', state: 'failed', done: g.received, path: g.path }); });
      for (const c of f.queue) this._writeChunk(ws, f, c);
      f.queue = null;
      if (f.ended) this._finishIncoming(ws, m.fid, f);
    } catch (e) {
      this.incoming.delete(m.fid);
      if (g) this.emit('group', { gid: g.gid, peer: g.peer, dir: 'in', state: 'failed', done: g.received, path: g.path });
    }
  }

  _onChunk(ws, buf) {
    if (!ws._ts.est || buf.length < 16) return;
    const fid = buf.subarray(0, 16).toString('hex');
    const f = this.incoming.get(fid);
    if (!f || f.ws !== ws) return;
    const data = buf.subarray(16);
    if (f.queue) f.queue.push(data); else this._writeChunk(ws, f, data);
  }

  _writeChunk(ws, f, data) {
    f.received += data.length;
    if (!f.stream.write(data) && !ws._ts.paused) {
      // Let the disk catch up. 'drain' never fires if the file is ended
      // first, so also resume on finish/close.
      ws._ts.paused = true;
      ws.pause();
      const st = f.stream;
      const resume = () => {
        st.off('drain', resume); st.off('finish', resume); st.off('close', resume);
        if (ws._ts.paused) { ws._ts.paused = false; ws.resume(); }
      };
      st.on('drain', resume);
      st.on('finish', resume);
      st.on('close', resume);
    }
    if (f.g) { f.g.received += data.length; this._groupProgress(f.g, 'in'); }
  }

  _onFileEnd(ws, m) {
    const f = this.incoming.get(m.fid);
    if (!f || f.ws !== ws) return;
    if (!f.stream) { f.ended = true; return; }
    this._finishIncoming(ws, m.fid, f);
  }

  _finishIncoming(ws, fid, f) {
    f.stream.end(() => {
      this.incoming.delete(fid);
      this._sendOn(ws, { type: 'file-ack', fid });
      const g = f.g;
      if (g && ++g.filesDone >= g.count) this._groupDone(g, 'in');
    });
  }

  _onFileAck(m) {
    const o = this.outgoing.get(m.fid);
    if (!o) return;
    this.outgoing.delete(m.fid);
    const g = o.g;
    if (++g.acked >= g.count) this._groupDone(g, 'out');
  }

  // paths: absolute paths; opts.positions: [{x,y,a}] one per path (table coords).
  async sendFiles(paths, opts = {}, to) {
    const ws = this.conns.get(to);
    if (!ws) return [];
    const p = this.getProfile();
    const owner = { id: this.id, name: p.name, avatar: p.avatar };
    const groups = [];
    for (let i = 0; i < paths.length; i++) {
      const abs = paths[i];
      let st;
      try { st = await fsp.stat(abs); } catch { continue; }
      const files = await expandPaths([abs]);
      const pos = (opts.positions || [])[i] || {};
      const g = {
        gid: crypto.randomBytes(8).toString('hex'), name: path.basename(abs), isDir: st.isDirectory(),
        count: files.length, size: files.reduce((a, f) => a + f.size, 0), path: abs, files,
        sent: 0, acked: 0, last: 0, aborted: false, owner, ws, peer: to,
      };
      groups.push(g);
      this.groupsOut.set(g.gid, g);
      const info = { gid: g.gid, name: g.name, isDir: g.isDir, count: g.count, size: g.size, x: pos.x, y: pos.y, a: pos.a };
      this._sendOn(ws, { type: 'group-start', ...info });
      this.emit('group', { ...info, peer: to, dir: 'out', done: 0, state: 'waiting', path: abs, owner });
      if (!g.count) this._groupDone(g, 'out');
    }
    this.sendChain = this.sendChain.then(async () => {
      for (const g of groups) for (const f of g.files) { if (g.aborted) break; await this._sendOne(g, f); }
    }).catch(() => {});
    return groups.map(g => g.gid);
  }

  async _sendOne(g, file) {
    const ws = g.ws;
    if (!ws._ts.est || ws.readyState !== WebSocket.OPEN || g.aborted) return;
    const fid = crypto.randomBytes(16).toString('hex');
    this.outgoing.set(fid, { g });
    const idBuf = Buffer.from(fid, 'hex');
    this._sendOn(ws, { type: 'file-start', fid, gid: g.gid, name: path.basename(file.rel), rel: file.rel, size: file.size });
    try {
      let err = null;
      const sent = e => { if (e) err = e; else ws._ts.act = Date.now(); };
      const stream = fs.createReadStream(file.abs, { highWaterMark: CHUNK });
      for await (const chunk of stream) {
        if (err) throw err;
        if (g.aborted || ws.readyState !== WebSocket.OPEN) { stream.destroy(); return; }
        ws.send(Buffer.concat([idBuf, chunk]), { binary: true }, sent);
        g.sent += chunk.length;
        this._groupProgress(g, 'out');
        // Keep a few MB in flight instead of waiting on every chunk.
        if (ws.bufferedAmount > HIGH_WATER) await drained(ws);
      }
      await drained(ws, 0);
      if (err) throw err;
      this._groupProgress(g, 'out', true);
      this._sendOn(ws, { type: 'file-end', fid });
    } catch (e) {
      this.outgoing.delete(fid);
      g.aborted = true;
      this.groupsOut.delete(g.gid);
      this.emit('group', { gid: g.gid, peer: g.peer, dir: 'out', state: 'failed', done: g.sent, path: g.path });
    }
  }
}

module.exports = { Peer, parseAddr };
