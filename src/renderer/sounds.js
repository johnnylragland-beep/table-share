// Soft synthesized notification tones (no audio files needed).
const Sounds = (() => {
  let ctx = null, enabled = true;
  const ac = () => (ctx ||= new AudioContext());
  function tone(freq, at, dur = .14, vol = .12, type = 'sine') {
    const c = ac(), o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, at);
    g.gain.setValueAtTime(.0001, at);
    g.gain.exponentialRampToValueAtTime(vol, at + .01);
    g.gain.exponentialRampToValueAtTime(.0001, at + dur);
    o.connect(g).connect(c.destination); o.start(at); o.stop(at + dur + .02);
  }
  const play = fn => { if (enabled) { try { fn(ac().currentTime); } catch {} } };
  return {
    setEnabled(v) { enabled = !!v; },
    knock: () => play(t => { tone(880, t); tone(1320, t + .09, .18); }),      // incoming message
    tick: () => play(t => tone(1200, t, .06, .05)),                           // sent
    slide: () => play(t => { tone(660, t, .1, .08); tone(990, t + .07, .14, .08); }), // file
    dice: () => play(t => { tone(523, t); tone(659, t + .1); tone(784, t + .2, .25); }), // connected
    leave: () => play(t => { tone(659, t); tone(440, t + .12, .25); }),       // disconnected
  };
})();
