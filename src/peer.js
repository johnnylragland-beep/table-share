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

  setTarget(addr) {
    this.target = addr ? String(addr).trim() : null;
    this.paused = false;
    // Drop a live link to someone else if the user picked a new partner.
    if (this.active && this.target) {
      const t = parseAddr(this.target, this.port);
      const cur = this.active._ts;
      if (t && cur.outgoing && cur.addr !== t.host) this.active.close();
    }
    this._emitState();
    this._dial();
  }

  leave() {
    this.paused = true;
    if (this.active) this.active.close(1000, 'left');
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
      if (!ws._ts.alive) { ws.terminate(); return; }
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
    ws._ts = { outgoing, addr, alive: true, hello: null, since: Date.now() };
    ws.on('message', (data, isBinary) => this._onMessage(ws, data, isBinary));
    ws.on('close', () => this._onClose(ws));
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

  _onClose(ws) {
    clearTimeout(ws._ts && ws._ts.helloTimer);
    if (ws !== this.active) return;
    this.active = null;
    for (const [fid, f] of this.incoming) {
      f.stream.destroy();
      fsp.unlink(f.path).catch(() => {});
      this.emit('file-failed', { fid, dir: 'in', name: f.name });
    }
    this.incoming.clear();
    for (const [fid, f] of this.outgoing) { f.aborted = true; this.emit('file-failed', { fid, dir: 'out', name: f.name }); }
    this.outgoing.clear();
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
      case 'file-start': return this._onFileStart(ws, msg);
      case 'file-end': return this._onFileEnd(ws, msg);
      case 'file-ack': {
        const f = this.outgoing.get(msg.fid);
        if (f) { this.outgoing.delete(msg.fid); this.emit('file-done', { fid: msg.fid, dir: 'out', name: f.name, size: f.size, path: f.abs }); }
        return;
      }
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
  async _onFileStart(ws, m) {
    const dir = this.getDownloadDir();
    const rel = safeRel(m.rel || m.name);
    const f = { name: path.basename(rel), size: +m.size || 0, received: 0, last: 0, path: null, stream: null, queue: [] , ended: false };
    this.incoming.set(m.fid, f);
    try {
      const target = await uniquePath(path.join(dir, rel));
      await fsp.mkdir(path.dirname(target), { recursive: true });
      f.path = target;
      f.stream = fs.createWriteStream(target);
      f.stream.on('error', () => { this.incoming.delete(m.fid); this.emit('file-failed', { fid: m.fid, dir: 'in', name: f.name }); });
      for (const c of f.queue) this._writeChunk(ws, f, c, m.fid);
      f.queue = null;
      this.emit('file-progress', { fid: m.fid, dir: 'in', name: f.name, size: f.size, done: f.received });
      if (f.ended) this._finishIncoming(ws, m.fid, f);
    } catch (e) {
      this.incoming.delete(m.fid);
      this.emit('file-failed', { fid: m.fid, dir: 'in', name: f.name, error: String(e.message || e) });
    }
  }

  _onChunk(ws, buf) {
    if (ws !== this.active || buf.length < 16) return;
    const fid = buf.subarray(0, 16).toString('hex');
    const f = this.incoming.get(fid);
    if (!f) return;
    const data = buf.subarray(16);
    if (f.queue) f.queue.push(data); else this._writeChunk(ws, f, data, fid);
  }

  _writeChunk(ws, f, data, fid) {
    f.received += data.length;
    if (!f.stream.write(data)) { ws.pause(); f.stream.once('drain', () => ws.resume()); }
    const now = Date.now();
    if (now - f.last > 150) { f.last = now; this.emit('file-progress', { fid, dir: 'in', name: f.name, size: f.size, done: f.received }); }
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
      this.emit('file-done', { fid, dir: 'in', name: f.name, size: f.received, path: f.path });
    });
  }

  sendFiles(paths) {
    this.sendChain = this.sendChain.then(async () => {
      const files = await expandPaths(paths);
      // Show every file in the tray right away as "waiting".
      const jobs = files.map(file => ({ ...file, fid: crypto.randomBytes(16).toString('hex'), name: path.basename(file.rel) }));
      for (const j of jobs) this.emit('file-progress', { fid: j.fid, dir: 'out', name: j.name, size: j.size, done: 0, waiting: true });
      for (const j of jobs) await this._sendOne(j);
    }).catch(() => {});
    return this.sendChain;
  }

  async _sendOne(j) {
    const ws = this.active;
    if (!ws) { this.emit('file-failed', { fid: j.fid, dir: 'out', name: j.name }); return; }
    const job = { name: j.name, size: j.size, abs: j.abs, aborted: false };
    this.outgoing.set(j.fid, job);
    const idBuf = Buffer.from(j.fid, 'hex');
    this._sendOn(ws, { type: 'file-start', fid: j.fid, name: j.name, rel: j.rel, size: j.size });
    let sent = 0, last = 0;
    try {
      const stream = fs.createReadStream(j.abs, { highWaterMark: CHUNK });
      for await (const chunk of stream) {
        if (job.aborted || ws !== this.active) { stream.destroy(); return; }
        await new Promise((res, rej) => ws.send(Buffer.concat([idBuf, chunk]), { binary: true }, e => e ? rej(e) : res()));
        sent += chunk.length;
        const now = Date.now();
        if (now - last > 150) { last = now; this.emit('file-progress', { fid: j.fid, dir: 'out', name: j.name, size: j.size, done: sent }); }
      }
      this.emit('file-progress', { fid: j.fid, dir: 'out', name: j.name, size: j.size, done: sent });
      this._sendOn(ws, { type: 'file-end', fid: j.fid });
    } catch (e) {
      this.outgoing.delete(j.fid);
      this.emit('file-failed', { fid: j.fid, dir: 'out', name: j.name, error: String(e.message || e) });
    }
  }
}

module.exports = { Peer, parseAddr };
