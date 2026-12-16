// Screen sharing over WebRTC. Signalling goes through the Table Share link.
// One connection per direction: "send" carries my screen, "recv" theirs.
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

  async startShare(pick) {
    this.pick = pick;
    await window.api.invoke('pick-source', pick);
    let stream;
    const video = { frameRate: { ideal: 30, max: 30 } };
    try { stream = await navigator.mediaDevices.getDisplayMedia({ video, audio: !!pick.audio }); }
    catch (e) {
      if (!pick.audio) throw e;
      stream = await navigator.mediaDevices.getDisplayMedia({ video, audio: false });
    }
    this.stopShare(true);
    this.localStream = stream;
    const vt = stream.getVideoTracks()[0];
    if (vt) { vt.contentHint = 'detail'; vt.onended = () => this.stopShare(); }
    this.send({ type: 'share-start', name: pick.name || '' });
    await this.offer();
    return stream;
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

  stopShare(silent) {
    if (this.localStream) this.localStream.getTracks().forEach(t => { t.onended = null; t.stop(); });
    this.localStream = null;
    if (this.sendPC) { this.sendPC.close(); this.sendPC = null; }
    if (!silent) { this.send({ type: 'share-stop' }); this.onLocalEnded && this.onLocalEnded(); }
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
