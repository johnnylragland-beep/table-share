// Peer-to-peer link between two Table Share apps.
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

class Peer extends EventEmitter {
  constructor({ id, port, version, getProfile, getDownloadDir }) {
    super();
    this.id = id;
    this.port = port;
    this.version = version;
    this.getProfile = getProfile;
    this.getDownloadDir = getDownloadDir;
    this.active = null;
    this.target = null;
    this.paused = false;
    this.dialing = false;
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
        res.end(JSON.stringify({ app: 'table-share', id: this.id, name: p.name, avatar: p.avatar, version: this.version, busy: !!this.active }));
      } else { res.writeHead(404); res.end(); }
    });
    this.wss = new WebSocket.Server({ server: this.http, maxPayload: MAX_PAYLOAD });
    this.wss.on('connection', (ws, req) => this._adopt(ws, false, normAddr(req.socket.remoteAddress)));
    this.http.on('error', e => { this.listening = false; this.emit('server-error', e); this._emitState(); });
    this.http.listen(this.port, () => { this.listening = true; this._emitState(); });
    this.timer = setInterval(() => this._tick(), DIAL_EVERY_MS);
  }

  // dial=false remembers the partner but waits for the user (or them) to connect.
  setTarget(addr, { dial = true } = {}) {
    const prev = this.target;
    this.target = addr ? String(addr).trim() : null;
    this.paused = !dial;
    // Drop the live link if the user picked a different computer. (Comparing
    // the address alone isn't enough: two apps can share an IP, and a link the
    // other side dialled has no port we could match.)
    if (this.active && this.target && prev !== this.target) {
      const old = this.active._ts.hello;
      // Keep the old partner (who will keep redialling) from slipping back in
      // before we reach the new one.
      if (old) this.cooldown = { id: old.id, until: Date.now() + 15000 };
      this.active._ts.byMe = true;
      this.active.close(1000, 'switched');
    }
    this._emitState();
    if (dial) this._dial();
  }

  leave() {
    this.paused = true;
    if (this.active) { this.active._ts.byMe = true; this.active.close(1000, 'left'); }
    this._emitState();
  }

  state() {
    let status = 'idle';
    if (this.active) status = 'connected';
    else if (this.target && !this.paused) status = 'searching';
    const ph = this.active && this.active._ts.hello;
    return {
      status, target: this.target, paused: this.paused, listening: this.listening, port: this.port,
      peer: ph ? { id: ph.id, name: ph.name, avatar: ph.avatar, version: ph.version, address: this.active._ts.addr } : null,
    };
  }

  _emitState() { this.emit('state', this.state()); }

  _tick() {
    if (this.active) {
      const ws = this.active;
      // A busy transfer can delay pongs (the receiver pauses reading while its
      // disk catches up), so only give up when nothing at all has moved.
      if (!ws._ts.alive && Date.now() - ws._ts.act > 20000) { ws.terminate(); return; }
      ws._ts.alive = false;
      try { ws.ping(); } catch {}
    } else this._dial();
  }

  _dial() {
    if (!this.target || this.paused || this.active || this.dialing) return;
    const t = parseAddr(this.target, this.port);
    if (!t) return;
    const hostPart = t.host.includes(':') ? `[${t.host}]` : t.host;
    this.dialing = true;
    let ws;
    try { ws = new WebSocket(`ws://${hostPart}:${t.port}/`, { handshakeTimeout: 3500, maxPayload: MAX_PAYLOAD }); }
    catch { this.dialing = false; return; }
    let opened = false;
    ws.once('open', () => { opened = true; this.dialing = false; this._adopt(ws, true, t.host); });
    ws.on('error', () => {});
    ws.once('close', () => { if (!opened) this.dialing = false; });
  }

  // ---------- connection handling ----------
  _adopt(ws, outgoing, addr) {
    ws._ts = { outgoing, addr, alive: true, hello: null, since: Date.now(), act: Date.now() };
    ws.on('message', (data, isBinary) => { ws._ts.act = Date.now(); this._onMessage(ws, data, isBinary); });
    ws.on('close', (_code, reason) => this._onClose(ws, String(reason || '')));
    ws.on('error', () => {});
    ws.on('pong', () => { ws._ts.alive = true; });
    const p = this.getProfile();
    this._sendOn(ws, { type: 'hello', app: 'table-share', id: this.id, name: p.name, avatar: p.avatar, version: this.version });
    ws._ts.helloTimer = setTimeout(() => { if (!ws._ts.hello) ws.terminate(); }, 8000);
  }

  _onHello(ws, h) {
    clearTimeout(ws._ts.helloTimer);
    if (h.app !== 'table-share' || !h.id) return ws.close();
    if (h.id === this.id) { ws._ts.self = true; return ws.close(); } // dialled ourselves
    if (!ws._ts.outgoing && this.cooldown && this.cooldown.id === h.id && Date.now() < this.cooldown.until) {
      this._sendOn(ws, { type: 'busy', name: this.getProfile().name });
      return ws.close();
    }
    ws._ts.hello = h;
    ws._ts.initiator = ws._ts.outgoing ? this.id : h.id;
    const cur = this.active;
    if (cur && cur !== ws) {
      if (cur._ts.hello.id !== h.id) { this._sendOn(ws, { type: 'busy', name: this.getProfile().name }); return ws.close(); }
      // Same partner on two sockets (both dialled at once, or a stale link).
      const min = this.id < h.id ? this.id : h.id;
      const stale = Date.now() - cur._ts.since > 5000;
      const keepNew = stale || ws._ts.initiator === min;
      if (!keepNew) { ws._ts.replaced = true; return ws.close(); }
      cur._ts.replaced = true; cur.close();
      this.active = ws;
      this._emitState();
      return;
    }
    this.active = ws;
    this.paused = false;
    this.emit('connected', { peer: this.state().peer, incoming: !ws._ts.outgoing, address: ws._ts.addr });
    this._emitState();
  }

  _onClose(ws, reason) {
    clearTimeout(ws._ts && ws._ts.helloTimer);
    if (ws !== this.active) return;
    this.active = null;
    // They disconnected on purpose (or picked someone else): don't redial
    // them; they can connect again, or we can click Connect.
    if (!ws._ts.byMe && (reason === 'left' || reason === 'switched')) this.paused = true;
    for (const f of this.incoming.values()) {
      if (f.stream) f.stream.destroy();
      if (f.path) fsp.unlink(f.path).catch(() => {});
    }
    this.incoming.clear();
    this.outgoing.clear();
    for (const g of this.groupsIn.values()) this.emit('group', { gid: g.gid, dir: 'in', done: g.received, state: 'failed', path: g.path });
    for (const g of this.groupsOut.values()) { g.aborted = true; this.emit('group', { gid: g.gid, dir: 'out', done: g.sent, state: 'failed', path: g.path }); }
    this.groupsIn.clear();
    this.groupsOut.clear();
    this.emit('disconnected');
    this._emitState();
  }

  _onMessage(ws, data, isBinary) {
    if (isBinary) return this._onChunk(ws, data);
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (msg.type === 'hello') return this._onHello(ws, msg);
    if (ws !== this.active) { if (msg.type === 'busy') this.emit('busy', msg); return; }
    switch (msg.type) {
      case 'profile':
        Object.assign(ws._ts.hello, { name: msg.name, avatar: msg.avatar });
        return this._emitState();
      case 'chat': return this.emit('chat', { id: msg.id, text: String(msg.text || ''), ts: msg.ts || Date.now(), mine: false, from: ws._ts.hello.name });
      case 'group-start': return this._onGroupStart(ws, msg);
      case 'file-start': return this._onFileStart(ws, msg);
      case 'file-end': return this._onFileEnd(ws, msg);
      case 'file-ack': return this._onFileAck(msg);
      default: return this.emit('message', msg);
    }
  }

  _sendOn(ws, obj) {
    if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(obj)); return true; }
    return false;
  }

  sendJSON(obj) { return this._sendOn(this.active, obj); }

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
    this.emit('group', { gid: g.gid, dir, done: dir === 'in' ? g.received : g.sent, state: 'moving', path: g.path });
  }

  async _onGroupStart(ws, m) {
    const p = ws._ts.hello;
    const g = {
      gid: String(m.gid), name: safeRel(m.name).split(path.sep).pop(), isDir: !!m.isDir,
      count: Math.max(0, +m.count || 0), size: Math.max(0, +m.size || 0),
      received: 0, filesDone: 0, last: 0, path: null,
      owner: { id: p.id, name: p.name, avatar: p.avatar },
    };
    this.groupsIn.set(g.gid, g);
    g.ready = (async () => {
      if (g.isDir) {
        g.path = await uniquePath(path.join(this.getDownloadDir(), g.name));
        await fsp.mkdir(g.path, { recursive: true });
      }
    })().catch(() => {});
    this.emit('group', {
      gid: g.gid, dir: 'in', name: g.name, isDir: g.isDir, count: g.count, size: g.size, done: 0,
      state: 'waiting', path: null, owner: g.owner, x: m.x, y: m.y, a: m.a,
    });
    await g.ready;
    if (g.count === 0) this._groupDone(g, 'in');
  }

  _groupDone(g, dir) {
    if (dir === 'in') this.groupsIn.delete(g.gid); else this.groupsOut.delete(g.gid);
    this.emit('group', { gid: g.gid, dir, done: g.size, state: 'done', path: g.path, name: g.name, owner: g.owner });
  }

  async _onFileStart(ws, m) {
    const g = this.groupsIn.get(String(m.gid));
    const f = { size: +m.size || 0, received: 0, path: null, stream: null, queue: [], ended: false, g };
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
      f.stream.on('error', () => { this.incoming.delete(m.fid); if (g) this.emit('group', { gid: g.gid, dir: 'in', state: 'failed', done: g.received, path: g.path }); });
      for (const c of f.queue) this._writeChunk(ws, f, c);
      f.queue = null;
      if (f.ended) this._finishIncoming(ws, m.fid, f);
    } catch (e) {
      this.incoming.delete(m.fid);
      if (g) this.emit('group', { gid: g.gid, dir: 'in', state: 'failed', done: g.received, path: g.path });
    }
  }

  _onChunk(ws, buf) {
    if (ws !== this.active || buf.length < 16) return;
    const fid = buf.subarray(0, 16).toString('hex');
    const f = this.incoming.get(fid);
    if (!f) return;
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
    if (!f) return;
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
  async sendFiles(paths, opts = {}) {
    const ws = this.active;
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
        sent: 0, acked: 0, last: 0, aborted: false, owner,
      };
      groups.push(g);
      this.groupsOut.set(g.gid, g);
      const info = { gid: g.gid, name: g.name, isDir: g.isDir, count: g.count, size: g.size, x: pos.x, y: pos.y, a: pos.a };
      this._sendOn(ws, { type: 'group-start', ...info });
      this.emit('group', { ...info, dir: 'out', done: 0, state: 'waiting', path: abs, owner });
      if (!g.count) this._groupDone(g, 'out');
    }
    this.sendChain = this.sendChain.then(async () => {
      for (const g of groups) for (const f of g.files) { if (g.aborted) break; await this._sendOne(g, f); }
    }).catch(() => {});
    return groups.map(g => g.gid);
  }

  async _sendOne(g, file) {
    const ws = this.active;
    if (!ws || g.aborted) return;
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
        if (g.aborted || ws !== this.active) { stream.destroy(); return; }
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
      this.emit('group', { gid: g.gid, dir: 'out', state: 'failed', done: g.sent, path: g.path });
    }
  }
}

module.exports = { Peer, parseAddr };
