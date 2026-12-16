/* CoffeeTable: a shared tabletop where dropped files live as cards with physics.
 * Virtual space is W x H units; one side (the host, or whoever is alone) runs the
 * physics and streams positions; the guest drags locally and sends its moves. */
(function () {
  const W = 1600, H = 1000;
  const RIM = 38;                    // wood rim; cards stay inside it
  const CW = 150, CH = 188;          // card size (card artwork is 120x150 zoomed 1.25x)
  const HW = CW / 2, HH = CH / 2;
  const R = 85;                      // collision radius
  const MUG = { x: 1450, y: 150, r: 70 };
  const FRICTION = 2.4;              // per second, exponential
  const ANG_DAMP = 3.5;
  const WALL_E = 0.55, HIT_E = 0.45;
  const MAX_V = 3000;
  const SEND_MS = 33;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const now = () => performance.now();
  function fmtSize(n) {
    if (!n && n !== 0) return '';
    const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(n < 10 && i ? 1 : 0)} ${u[i]}`;
  }
  function angDiff(a, b) { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; }
  const FOLDER_SVG = '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

  class CoffeeTable {
    constructor(root, opts) {
      this.root = root;
      this.o = opts || {};
      this.myId = this.o.myId || '';
      this.items = new Map();
      this.link = { connected: false, host: true, peerId: null };
      this.drag = null;
      this.z = 10;
      this.lastSend = 0;
      this.active = false;
      this.changeTimer = null;
      this._build();
      this._last = now();
      const loop = t => { this._tick(t); this._raf = requestAnimationFrame(loop); };
      this._raf = requestAnimationFrame(loop);
      // rAF stops while the window is hidden/minimized; keep physics and sync
      // running so the partner's table doesn't freeze.
      this._bg = setInterval(() => { if (document.hidden) this._tick(now()); }, 33);
    }

    // ---------- setup ----------
    _build() {
      const r = this.root;
      r.classList.add('ct-root');
      r.innerHTML = '';
      this.tableEl = document.createElement('div');
      this.tableEl.className = 'ct-table';
      this.layer = document.createElement('div');
      this.layer.className = 'ct-layer';
      this.layer.style.width = W + 'px';
      this.layer.style.height = H + 'px';
      this.layer.innerHTML =
        '<div class="ct-wood"></div>' +
        '<div class="ct-stain"></div>' +
        `<div class="ct-mug" style="left:${MUG.x - 62}px;top:${MUG.y - 62}px"><div class="ct-coffee"></div></div>` +
        '<div class="ct-items"></div>';
      this.itemsEl = this.layer.querySelector('.ct-items');
      this.tableEl.appendChild(this.layer);
      r.appendChild(this.tableEl);
      this.scale = 1;
      this._fit();
      this._ro = new ResizeObserver(() => this._fit());
      this._ro.observe(r);
      window.addEventListener('pointermove', e => this._onMove(e));
      window.addEventListener('pointerup', e => this._onUp(e));
      window.addEventListener('pointercancel', e => this._onUp(e));
    }

    _fit() {
      const cw = this.root.clientWidth, ch = this.root.clientHeight;
      if (!cw || !ch) return;
      const pad = 32;
      const s = Math.max(0.1, Math.min((cw - pad * 2) / W, (ch - pad * 2) / H));
      this.scale = s;
      this.tableEl.style.width = W * s + 'px';
      this.tableEl.style.height = H * s + 'px';
      this.tableEl.style.left = (cw - W * s) / 2 + 'px';
      this.tableEl.style.top = (ch - H * s) / 2 + 'px';
      this.layer.style.transform = `scale(${s})`;
    }

    // ---------- public API ----------
    setLink({ connected, host, peerId }) {
      const wasAuth = this._authority();
      this.link = { connected: !!connected, host: !!host, peerId: peerId || this.link.peerId };
      const auth = this._authority();
      for (const it of this.items.values()) {
        if (!this.link.connected && it.holder === 'peer') it.holder = null;
        if (auth && !wasAuth) { it.vx = it.vy = it.av = 0; }
        if (!auth) { it.tx = it.x; it.ty = it.y; it.ta = it.a; }
        it.sent = null;
        this._renderHeld(it);
      }
    }

    onConnected() {
      if (!this.link.connected || !this.link.host) return;
      const s = [...this.items.values()].map(it => this._stateRow(it));
      this.o.send && this.o.send({ type: 'table-sync', s });
      for (const it of this.items.values()) it.sent = [it.x, it.y, it.a, this._holderCode(it)];
    }

    addItem(meta, { animate = true } = {}) {
      if (!meta || !meta.id) return null;
      if (this.items.has(meta.id)) { this.updateItem(meta.id, meta); return this.items.get(meta.id); }
      const x = Number.isFinite(meta.x) ? meta.x : W / 2 + (Math.random() - 0.5) * 240;
      const y = Number.isFinite(meta.y) ? meta.y : H / 2 + (Math.random() - 0.5) * 160;
      const a = Number.isFinite(meta.a) ? meta.a : (Math.random() - 0.5) * 0.3;
      const m = { ...meta }; delete m.x; delete m.y; delete m.a;
      const it = {
        id: meta.id, meta: m,
        x: clamp(x, RIM + HW, W - RIM - HW), y: clamp(y, RIM + HH, H - RIM - HH), a,
        vx: 0, vy: 0, av: 0, holder: null, sent: null, anim: null, pt: 0,
      };
      it.tx = it.x; it.ty = it.y; it.ta = it.a;
      this._makeEl(it);
      this.items.set(it.id, it);
      it.el.style.zIndex = ++this.z;
      if (animate) { it.el.classList.add('ct-drop'); setTimeout(() => it.el && it.el.classList.remove('ct-drop'), 600); }
      this._place(it);
      this._changed();
      return it;
    }

    updateItem(id, patch) {
      const it = this.items.get(id);
      if (!it || !patch) return;
      const p = { ...patch }; delete p.x; delete p.y; delete p.a; delete p.id;
      const prevState = it.meta.state;
      Object.assign(it.meta, p);
      this._renderMeta(it);
      if (prevState !== it.meta.state) this._changed();
    }

    removeItem(id, { broadcast = true } = {}) {
      const it = this.items.get(id);
      if (!it) return;
      if (this.drag && this.drag.id === id) this.drag = null;
      it.el.remove();
      this.items.delete(id);
      if (!this._loading) this.o.onRemove && this.o.onRemove([id]);
      if (broadcast && this.link.connected) this.o.send && this.o.send({ type: 'table-remove', id });
      this._changed();
    }

    clear({ broadcast = true } = {}) {
      this.drag = null;
      if (!this._loading && this.items.size) this.o.onRemove && this.o.onRemove([...this.items.keys()]);
      for (const it of this.items.values()) it.el.remove();
      this.items.clear();
      if (broadcast && this.link.connected) this.o.send && this.o.send({ type: 'table-clear' });
      this._changed();
    }

    clientToTable(cx, cy) {
      const r = this.tableEl.getBoundingClientRect();
      const s = this.scale || 1;
      const x = (cx - r.left) / s, y = (cy - r.top) / s;
      const inside = x >= 0 && y >= 0 && x <= W && y <= H;
      return { x: clamp(x, RIM + HW, W - RIM - HW), y: clamp(y, RIM + HH, H - RIM - HH), inside };
    }

    serialize() {
      return [...this.items.values()].map(it => ({ ...it.meta, id: it.id, x: Math.round(it.x), y: Math.round(it.y), a: +it.a.toFixed(3) }));
    }

    load(arr) {
      this._loading = true;
      try {
        this.clear({ broadcast: false });
        for (const m of arr || []) this.addItem(m, { animate: false });
      } finally { this._loading = false; }
    }

    // Host: push every card's position to the partner.
    syncPositions() { this.onConnected(); }

    tidy() {
      if (this.link.connected && !this.link.host) { this.o.send && this.o.send({ type: 'table-tidy' }); return; }
      const list = [...this.items.values()];
      const gapX = CW + 26, gapY = CH + 26;
      const left = RIM + HW + 30, top = RIM + HH + 30;
      const cols = Math.max(1, Math.floor((W - 2 * RIM - 60 - CW) / gapX) + 1);
      const t0 = now();
      let slot = 0;
      for (const it of list) {
        let tx, ty;
        // skip slots under the mug
        do {
          tx = left + (slot % cols) * gapX;
          ty = top + Math.floor(slot / cols) * gapY;
          slot++;
        } while (Math.hypot(tx - MUG.x, ty - MUG.y) < MUG.r + R + 10);
        ty = Math.min(ty, H - RIM - HH);
        it.anim = { fx: it.x, fy: it.y, fa: it.a, tx, ty, ta: 0, t0, dur: 650 };
        it.vx = it.vy = it.av = 0;
      }
      this._changed();
    }

    handleMessage(msg) {
      if (!msg || typeof msg.type !== 'string') return;
      const auth = this._authority();
      switch (msg.type) {
        case 'table-grab': {
          if (!auth) return;
          const it = this.items.get(msg.id);
          if (it && it.holder !== 'me') { it.holder = 'peer'; it.anim = null; it.vx = it.vy = it.av = 0; it.pt = now(); this._renderHeld(it); }
          return;
        }
        case 'table-move': {
          if (!auth) return;
          const it = this.items.get(msg.id);
          if (!it || it.holder === 'me') return;
          it.holder = 'peer'; it.anim = null;
          const t = now(), dt = Math.max(0.008, (t - (it.pt || t)) / 1000);
          if (it.pt) { it.vx = clamp((msg.x - it.x) / dt, -MAX_V, MAX_V); it.vy = clamp((msg.y - it.y) / dt, -MAX_V, MAX_V); }
          it.pt = t;
          it.x = clamp(+msg.x, RIM + HW, W - RIM - HW); it.y = clamp(+msg.y, RIM + HH, H - RIM - HH);
          if (Number.isFinite(+msg.a)) it.a = +msg.a;
          this._renderHeld(it);
          return;
        }
        case 'table-release': {
          if (!auth) return;
          const it = this.items.get(msg.id);
          if (!it || it.holder !== 'peer') return;
          it.holder = null; it.pt = 0;
          if (Number.isFinite(+msg.x)) { it.x = clamp(+msg.x, RIM + HW, W - RIM - HW); it.y = clamp(+msg.y, RIM + HH, H - RIM - HH); }
          if (Number.isFinite(+msg.a)) it.a = +msg.a;
          it.vx = clamp(+msg.vx || 0, -MAX_V, MAX_V); it.vy = clamp(+msg.vy || 0, -MAX_V, MAX_V); it.av = clamp(+msg.av || 0, -12, 12);
          this._renderHeld(it);
          return;
        }
        case 'table-state':
        case 'table-sync': {
          if (auth) return;
          for (const row of msg.s || []) {
            const [id, x, y, a, h] = row;
            const it = this.items.get(id);
            if (!it) continue;
            if (h === 'h') {
              if (it.holder === 'me') { if (this.drag && this.drag.id === id) this.drag = null; }
              it.holder = 'peer';
            } else if (h === 'g') {
              if (it.holder !== 'me') continue; // stale echo of my own drag
            } else if (it.holder === 'peer') it.holder = null;
            if (it.holder !== 'me') { it.tx = +x; it.ty = +y; it.ta = +a; if (msg.type === 'table-sync') { it.x = it.tx; it.y = it.ty; it.a = it.ta; } }
            this._renderHeld(it);
          }
          if (msg.type === 'table-sync') this._changed();
          return;
        }
        case 'table-remove': this.removeItem(msg.id, { broadcast: false }); return;
        case 'table-clear': this.clear({ broadcast: false }); return;
        case 'table-tidy': if (auth) this.tidy(); return;
      }
    }

    // ---------- internals ----------
    _authority() { return !this.link.connected || this.link.host; }
    _isGuest() { return this.link.connected && !this.link.host; }
    _holderCode(it) { if (!it.holder) return 0; const hostHolds = (it.holder === 'me') === this.link.host; return hostHolds ? 'h' : 'g'; }
    _stateRow(it) { return [it.id, Math.round(it.x * 10) / 10, Math.round(it.y * 10) / 10, Math.round(it.a * 1000) / 1000, this._holderCode(it)]; }

    _changed() {
      clearTimeout(this.changeTimer);
      this.changeTimer = setTimeout(() => this.o.onChange && this.o.onChange(), 400);
    }

    _makeEl(it) {
      const el = document.createElement('div');
      el.className = 'ct-item';
      el.dataset.id = it.id;
      el.innerHTML =
        '<div class="ct-card"><div class="ct-stripe"></div>' +
        '<div class="ct-icon"></div><div class="ct-name"></div><div class="ct-meta"></div>' +
        '<div class="ct-prog"><i></i></div><div class="ct-owner"></div></div>';
      it.el = el;
      it.card = el.firstChild;
      el.addEventListener('pointerdown', e => this._onDown(e, it));
      el.addEventListener('dblclick', e => { e.preventDefault(); this.o.onOpen && this.o.onOpen(this._ser(it)); });
      el.addEventListener('contextmenu', e => { e.preventDefault(); this.o.onContextMenu && this.o.onContextMenu(this._ser(it), e.clientX, e.clientY); });
      this.itemsEl.appendChild(el);
      this._renderMeta(it);
    }

    _ser(it) { return { ...it.meta, id: it.id, x: it.x, y: it.y, a: it.a }; }

    _renderMeta(it) {
      const m = it.meta, el = it.el;
      const name = String(m.name || 'file');
      const ext = m.isDir ? '' : (name.includes('.') ? name.split('.').pop().slice(0, 4) : 'file');
      const icon = el.querySelector('.ct-icon');
      if (m.isDir) { if (!icon.classList.contains('dir')) { icon.className = 'ct-icon dir'; icon.innerHTML = FOLDER_SVG; } }
      else { icon.className = 'ct-icon'; icon.textContent = ext.toUpperCase(); }
      el.querySelector('.ct-name').textContent = name;
      const size = fmtSize(m.size || 0);
      const pct = m.size ? Math.min(100, Math.round((m.done || 0) / m.size * 100)) : (m.state === 'done' ? 100 : 0);
      let meta;
      switch (m.state) {
        case 'waiting': meta = 'Waiting…'; break;
        case 'moving': meta = `${pct}% · ${size}`; break;
        case 'failed': meta = 'Failed'; break;
        default: meta = m.isDir ? `${m.count || 0} file${m.count === 1 ? '' : 's'} · ${size}` : size;
      }
      el.querySelector('.ct-meta').textContent = meta;
      el.querySelector('.ct-prog i').style.width = pct + '%';
      const owner = m.owner || {};
      const oc = (this.o.colorFor && this.o.colorFor(owner.id)) || '#5b8cff';
      it.card.style.setProperty('--oc', oc);
      const ob = el.querySelector('.ct-owner');
      ob.textContent = owner.avatar || (owner.name ? owner.name[0].toUpperCase() : '?');
      ob.title = `Dropped by ${owner.name || 'someone'}`;
      el.title = `${name}\nDropped by ${owner.name || 'someone'}${m.state === 'done' && m.path ? '\nDouble-click to open' : ''}`;
      el.classList.toggle('ct-waiting', m.state === 'waiting' || m.state === 'moving');
      el.classList.toggle('ct-failed', m.state === 'failed');
    }

    _renderHeld(it) {
      const held = !!it.holder;
      it.el.classList.toggle('ct-held', held);
      if (held) {
        const hid = it.holder === 'me' ? this.myId : this.link.peerId;
        it.card.style.setProperty('--hc', (this.o.colorFor && this.o.colorFor(hid)) || '#5b8cff');
        it.el.style.zIndex = ++this.z;
      }
    }

    _place(it) {
      const k = `${it.x.toFixed(1)},${it.y.toFixed(1)},${it.a.toFixed(3)}`;
      if (k === it._k) return;
      it._k = k;
      it.el.style.transform = `translate(${it.x - HW}px, ${it.y - HH}px) rotate(${it.a}rad)`;
    }

    // ---------- pointer ----------
    _onDown(e, it) {
      if (e.button !== 0 || it.holder === 'peer') return;
      e.preventDefault();
      try { it.el.setPointerCapture(e.pointerId); } catch {}
      const p = this.clientToTable(e.clientX, e.clientY);
      this.drag = { id: it.id, pid: e.pointerId, ox: p.x - it.x, oy: p.y - it.y, sx: e.clientX, sy: e.clientY, moved: false, baseA: it.a, samples: [{ t: now(), x: it.x, y: it.y }], lastSend: 0 };
      it.holder = 'me'; it.anim = null; it.vx = it.vy = it.av = 0;
      this._renderHeld(it);
      if (this._isGuest()) this.o.send && this.o.send({ type: 'table-grab', id: it.id });
    }

    _onMove(e) {
      const d = this.drag;
      if (!d || e.pointerId !== d.pid) return;
      const it = this.items.get(d.id);
      if (!it || it.holder !== 'me') { this.drag = null; return; }
      if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return;
      d.moved = true;
      const p = this.clientToTable(e.clientX, e.clientY);
      const t = now();
      it.x = clamp(p.x - d.ox, RIM + HW, W - RIM - HW);
      it.y = clamp(p.y - d.oy, RIM + HH, H - RIM - HH);
      d.samples.push({ t, x: it.x, y: it.y });
      while (d.samples.length > 2 && t - d.samples[0].t > 100) d.samples.shift();
      const v = this._estV(d);
      it.vx = v.vx; it.vy = v.vy;
      const tilt = clamp(v.vx * 0.00012, -0.22, 0.22);
      it.a += (d.baseA + tilt - it.a) * 0.35;
      if (this._isGuest() && t - d.lastSend > SEND_MS) {
        d.lastSend = t;
        this.o.send && this.o.send({ type: 'table-move', id: it.id, x: Math.round(it.x * 10) / 10, y: Math.round(it.y * 10) / 10, a: Math.round(it.a * 1000) / 1000 });
      }
    }

    _estV(d) {
      const s = d.samples, a = s[0], b = s[s.length - 1];
      const dt = (b.t - a.t) / 1000;
      if (dt < 0.005) return { vx: 0, vy: 0 };
      return { vx: clamp((b.x - a.x) / dt, -MAX_V, MAX_V), vy: clamp((b.y - a.y) / dt, -MAX_V, MAX_V) };
    }

    _onUp(e) {
      const d = this.drag;
      if (!d || e.pointerId !== d.pid) return;
      this.drag = null;
      const it = this.items.get(d.id);
      if (!it || it.holder !== 'me') return;
      // if the pointer paused before letting go, don't throw
      const t = now();
      const lastT = d.samples[d.samples.length - 1].t;
      let v = d.moved && t - lastT < 80 ? this._estV(d) : { vx: 0, vy: 0 };
      it.holder = null;
      it.vx = v.vx; it.vy = v.vy;
      it.av = clamp((it.a - d.baseA) * 6 + v.vx * 0.0006, -8, 8);
      this._renderHeld(it);
      if (this._isGuest()) {
        it.tx = it.x; it.ty = it.y; it.ta = it.a;
        this.o.send && this.o.send({ type: 'table-release', id: it.id, x: it.x, y: it.y, a: it.a, vx: it.vx, vy: it.vy, av: it.av });
        it.vx = it.vy = it.av = 0;
      }
      this._changed();
    }

    // ---------- simulation ----------
    _tick(t) {
      let dt = (t - this._last) / 1000;
      this._last = t;
      if (!(dt > 0)) return;
      dt = Math.min(dt, 0.05);
      let active = false;
      if (this._authority()) {
        const steps = dt > 0.02 ? 2 : 1;
        for (let i = 0; i < steps; i++) active = this._step(dt / steps, t) || active;
      } else {
        const k = 1 - Math.exp(-dt * 18);
        for (const it of this.items.values()) {
          if (it.holder === 'me') { active = true; continue; }
          const dx = it.tx - it.x, dy = it.ty - it.y, da = angDiff(it.a, it.ta);
          if (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05 || Math.abs(da) > 0.0005) {
            it.x += dx * k; it.y += dy * k; it.a += da * k; active = true;
          } else { it.x = it.tx; it.y = it.ty; it.a = it.ta; }
        }
      }
      for (const it of this.items.values()) this._place(it);
      if (this._authority() && this.link.connected) this._broadcast(t, !active && this.active);
      if (this.active && !active) this._changed();
      this.active = active;
    }

    _step(dt, t) {
      let active = false;
      const list = [...this.items.values()];
      for (const it of list) {
        if (it.anim) {
          const an = it.anim, p = Math.min(1, (t - an.t0) / an.dur), e = 1 - Math.pow(1 - p, 3);
          it.x = an.fx + (an.tx - an.fx) * e;
          it.y = an.fy + (an.ty - an.fy) * e;
          it.a = an.fa + angDiff(an.fa, an.ta) * e;
          if (p >= 1) it.anim = null;
          active = true;
          continue;
        }
        if (it.holder) {
          active = true;
          // decay stale velocity of a held card that stopped moving
          if (it.holder === 'peer' && now() - it.pt > 120) { it.vx *= 0.5; it.vy *= 0.5; }
          continue;
        }
        if (it.vx || it.vy || it.av) {
          active = true;
          it.x += it.vx * dt; it.y += it.vy * dt; it.a += it.av * dt;
          const f = Math.exp(-FRICTION * dt);
          it.vx *= f; it.vy *= f; it.av *= Math.exp(-ANG_DAMP * dt);
          if (Math.hypot(it.vx, it.vy) < 6) it.vx = it.vy = 0;
          if (Math.abs(it.av) < 0.03) it.av = 0;
        }
        // walls
        const L = RIM + HW, Rr = W - RIM - HW, T = RIM + HH, B = H - RIM - HH;
        if (it.x < L) { it.x = L; if (it.vx < 0) { it.vx = -it.vx * WALL_E; it.av += it.vy * 0.002; } }
        if (it.x > Rr) { it.x = Rr; if (it.vx > 0) { it.vx = -it.vx * WALL_E; it.av -= it.vy * 0.002; } }
        if (it.y < T) { it.y = T; if (it.vy < 0) { it.vy = -it.vy * WALL_E; it.av -= it.vx * 0.002; } }
        if (it.y > B) { it.y = B; if (it.vy > 0) { it.vy = -it.vy * WALL_E; it.av += it.vx * 0.002; } }
      }
      // collisions
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        this._collide(a, { x: MUG.x, y: MUG.y, vx: 0, vy: 0, av: 0, fixed: true }, R + MUG.r - 40);
        for (let j = i + 1; j < list.length; j++) this._collide(a, list[j], R * 2 - 18);
      }
      return active;
    }

    _collide(a, b, minD) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= minD * minD) return;
      let d = Math.sqrt(d2), nx, ny;
      if (d < 0.001) { nx = 1; ny = 0; d = 0.001; } else { nx = dx / d; ny = dy / d; }
      const ima = (a.fixed || a.holder || a.anim) ? 0 : 1;
      const imb = (b.fixed || b.holder || b.anim) ? 0 : 1;
      if (ima + imb === 0) return;
      const overlap = minD - d;
      const corr = overlap / (ima + imb) * 0.8;
      a.x -= nx * corr * ima; a.y -= ny * corr * ima;
      b.x += nx * corr * imb; b.y += ny * corr * imb;
      const rvx = (b.vx || 0) - (a.vx || 0), rvy = (b.vy || 0) - (a.vy || 0);
      const vn = rvx * nx + rvy * ny;
      if (vn > 0) return;
      const j = -(1 + HIT_E) * vn / (ima + imb);
      if (ima) { a.vx -= j * nx; a.vy -= j * ny; }
      if (imb) { b.vx += j * nx; b.vy += j * ny; }
      const vt = rvx * -ny + rvy * nx;
      if (ima) a.av = clamp(a.av - vt * 0.004, -10, 10);
      if (imb) b.av = clamp(b.av + vt * 0.004, -10, 10);
    }

    _broadcast(t, settling) {
      if (!settling && t - this.lastSend < SEND_MS) return;
      const thr = settling ? 0.01 : 0.3;
      const s = [];
      for (const it of this.items.values()) {
        const h = this._holderCode(it);
        const p = it.sent;
        if (!p || p[3] !== h || Math.abs(p[0] - it.x) > thr || Math.abs(p[1] - it.y) > thr || Math.abs(p[2] - it.a) > thr * 0.01) {
          s.push(this._stateRow(it));
          it.sent = [it.x, it.y, it.a, h];
        }
      }
      if (!s.length) return;
      this.lastSend = t;
      this.o.send && this.o.send({ type: 'table-state', s });
    }
  }

  CoffeeTable.W = W;
  CoffeeTable.H = H;
  window.CoffeeTable = CoffeeTable;
})();
