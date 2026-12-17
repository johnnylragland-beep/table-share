// Screen sharing over WebRTC. Signalling goes through the Table Share link.
// One ScreenLink per partner, one connection per direction: "send" carries my
// screen, "recv" theirs.
class ScreenLink {
  constructor({ send, onRemoteStream, onRemoteEnded, onRemoteProblem, iceServers }) {
    this.send = send;
    this.iceServers = iceServers || (() => []);
    this.onRemoteStream = onRemoteStream;
    this.onRemoteEnded = onRemoteEnded;
    this.onRemoteProblem = onRemoteProblem || (() => {});
    this.localStream = null;
    this.sendPC = null;
    this.recvPC = null;
    this.pick = null;
  }

  get sharing() { return !!this.localStream; }

  _newPC(role) {
    // Tailscale IPs reach each other directly; STUN helps on direct-IP links.
    let servers = [];
    try { servers = this.iceServers() || []; } catch {}
    const pc = new RTCPeerConnection({ iceServers: servers });
    pc._q = [];
    pc.onicecandidate = e => { if (e.candidate) this.send({ type: 'rtc', from: role, candidate: e.candidate.toJSON() }); };
    return pc;
  }

  async _addCandidate(pc, c) {
    if (!pc) return;
    if (pc.remoteDescription) { try { await pc.addIceCandidate(c); } catch {} }
    else pc._q.push(c);
  }

  async _flush(pc) { const q = pc._q; pc._q = []; for (const c of q) { try { await pc.addIceCandidate(c); } catch {} } }

  // Send `stream` (one capture shared by every link) to this partner.
  async share(stream, name) {
    this.localStream = stream;
    this.send({ type: 'share-start', name: name || '' });
    await this.offer();
  }

  // (Re)send my screen, e.g. after the partner reconnects.
  async offer() {
    if (!this.localStream) return;
    if (this.sendPC) this.sendPC.close();
    const pc = this.sendPC = this._newPC('sharer');
    for (const t of this.localStream.getTracks()) pc.addTrack(t, this.localStream);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.send({ type: 'rtc', from: 'sharer', sdp: pc.localDescription.toJSON() });
    for (const sender of pc.getSenders()) {
      if (!sender.track || sender.track.kind !== 'video') continue;
      try {
        const p = sender.getParameters();
        if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].maxBitrate = 12_000_000;
        p.encodings[0].maxFramerate = 30;
        p.degradationPreference = 'maintain-resolution';
        await sender.setParameters(p);
      } catch {}
    }
  }

  // Swap the video being sent without renegotiating ("follow my mouse" moves between monitors).
  replaceVideo(track) {
    const s = this.sendPC && this.sendPC.getSenders().find(x => x.track && x.track.kind === 'video');
    return s ? s.replaceTrack(track) : Promise.resolve();
  }

  // Stop sending to this partner (the capture itself is stopped by the caller).
  unshare(silent) {
    this.localStream = null;
    if (this.sendPC) { this.sendPC.close(); this.sendPC = null; }
    if (!silent) this.send({ type: 'share-stop' });
  }

  closeRemote() {
    if (this.recvPC) { this.recvPC.close(); this.recvPC = null; }
  }

  async handle(msg) {
    if (msg.type === 'share-stop') { this.closeRemote(); this.onRemoteEnded(); return; }
    if (msg.type !== 'rtc') return;
    if (msg.from === 'sharer') {
      if (msg.sdp) {
        this.closeRemote();
        const pc = this.recvPC = this._newPC('viewer');
        pc.ontrack = e => this.onRemoteStream(e.streams[0] || new MediaStream([e.track]));
        pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') this.onRemoteProblem(); };
        await pc.setRemoteDescription(msg.sdp);
        await this._flush(pc);
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        this.send({ type: 'rtc', from: 'viewer', sdp: pc.localDescription.toJSON() });
      } else if (msg.candidate) await this._addCandidate(this.recvPC, msg.candidate);
    } else if (msg.from === 'viewer') {
      const pc = this.sendPC;
      if (!pc) return;
      if (msg.sdp) { await pc.setRemoteDescription(msg.sdp); await this._flush(pc); }
      else if (msg.candidate) await this._addCandidate(pc, msg.candidate);
    }
  }
}
