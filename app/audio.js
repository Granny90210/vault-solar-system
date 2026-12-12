// All sounds are synthesized live with WebAudio: no samples, nothing borrowed.
import { store } from './store.js';

let ctx = null, master = null, fx = null, music = null, reverb = null, analyser = null, noise = null;
// Pitch follows the camera: lower near the sun, higher far away. Every sound, including notes already playing, glides with it.
let pitchCents = 0;
const live = new Set();
let ambientTimer = null, ambientNodes = [];

function init() {
  if (ctx) return ctx;
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  master = ctx.createGain(); master.connect(ctx.destination);
  fx = ctx.createGain(); fx.connect(master);
  music = ctx.createGain(); music.gain.value = 0.55;
  analyser = ctx.createAnalyser(); analyser.fftSize = 256; analyser.smoothingTimeConstant = 0.75;
  music.connect(analyser); analyser.connect(master);
  noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  { const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  // small synthetic reverb: decaying noise impulse
  reverb = ctx.createConvolver();
  const len = ctx.sampleRate * 2.6, ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3); }
  reverb.buffer = ir;
  const wet = ctx.createGain(); wet.gain.value = 0.35;
  reverb.connect(wet); wet.connect(master);
  applyVolume();
  return ctx;
}
function applyVolume() {
  if (!master) return;
  const s = store.data.sound;
  master.gain.setTargetAtTime(s.enabled ? s.volume : 0, ctx.currentTime, 0.05);
}
const midi = n => 440 * Math.pow(2, (n - 69) / 12);

function tone({ freq, type = 'sine', t = 0, dur = 0.3, vol = 0.2, attack = 0.005, release = 0.25, to = null, dest = fx, wet = true, detune = 0, filter = null }) {
  if (!ctx || !store.data.sound.enabled) return;
  const now = ctx.currentTime + t;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, now); o.detune.value = detune + pitchCents; o._base = detune;
  live.add(o); o.onended = () => live.delete(o);
  if (to) o.frequency.exponentialRampToValueAtTime(to, now + dur);
  g.gain.setValueAtTime(0, now);
  g.gain.linearRampToValueAtTime(vol, now + attack);
  g.gain.setTargetAtTime(0, now + dur, release / 4);
  let node = o;
  if (filter) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = filter; o.connect(f); node = f; }
  node.connect(g); g.connect(dest);
  if (wet) g.connect(reverb);
  o.start(now); o.stop(now + dur + release + 0.1);
}

export const sfx = {
  unlock() { init(); if (ctx.state === 'suspended') ctx.resume(); },
  startup() {
    this.unlock();
    // dreamy Fmaj9 arpeggio + soft pad swell
    [65, 69, 72, 76, 79, 84].forEach((n, i) => tone({ freq: midi(n), type: 'triangle', t: i * 0.12, dur: 1.6, vol: 0.09, release: 1.6 }));
    [53, 60, 64].forEach(n => tone({ freq: midi(n), type: 'sawtooth', t: 0.1, dur: 2.2, vol: 0.035, attack: 0.6, release: 1.5, filter: 1100, detune: 6 }));
  },
  click() { tone({ freq: 1400, type: 'square', dur: 0.015, vol: 0.025, release: 0.02, wet: false }); },
  open() { tone({ freq: midi(76), type: 'triangle', dur: 0.08, vol: 0.06 }); tone({ freq: midi(83), type: 'triangle', t: 0.06, dur: 0.12, vol: 0.05 }); },
  select() { tone({ freq: midi(84), dur: 0.12, vol: 0.06 }); tone({ freq: midi(91), t: 0.07, dur: 0.25, vol: 0.05, release: 0.6 }); },
  whoosh() { tone({ freq: 180, type: 'sawtooth', dur: 0.9, vol: 0.03, to: 900, filter: 1400, attack: 0.3, release: 0.5 }); },
  launch() { tone({ freq: 220, type: 'sawtooth', dur: 0.7, vol: 0.05, to: 1760, filter: 2400, release: 0.4 }); [79, 84, 88].forEach((n, i) => tone({ freq: midi(n), t: 0.5 + i * 0.08, dur: 0.3, vol: 0.05 })); },
  error() { tone({ freq: 196, type: 'square', dur: 0.12, vol: 0.06, filter: 1200, wet: false }); tone({ freq: 147, type: 'square', t: 0.13, dur: 0.22, vol: 0.06, filter: 1000, wet: false }); },
  ding() { tone({ freq: midi(88), dur: 0.5, vol: 0.06, release: 1 }); },
  setVolume: applyVolume,
  get pitch() { return pitchCents; },
  setPitch(cents) {
    pitchCents = cents;
    if (!ctx) return;
    for (const o of live) o.detune.setTargetAtTime(o._base + cents, ctx.currentTime, 0.12);
  },
  // old name kept for the tray + settings: music on/off
  ambient(on) { if (on) player.play(); else player.stop(); },
  player: null,
};

// ---------------------------------------------------------------- the Synth Player: original procedural synthwave
// Each track: tempo, a 4-chord loop (MIDI notes), an arpeggio pattern (indexes into the chord, +12 = octave up),
// drums on or off, and a length in bars. Nothing sampled, nothing borrowed.
export const TRACKS = [
  { name: 'Plaza After Hours', bpm: 84, bars: 24, drums: false, lead: 'triangle',
    chords: [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 59]], arp: [12, 13, 14, 15, 14, 13, 15, 26] },
  { name: 'Neon Freeway', bpm: 112, bars: 32, drums: true, lead: 'square',
    chords: [[45, 48, 52, 55], [41, 45, 48, 52], [43, 47, 50, 53], [40, 44, 47, 50]], arp: [12, 14, 16, 14, 12, 14, 16, 26] },
  { name: 'Marble Atrium', bpm: 72, bars: 20, drums: false, lead: 'sine',
    chords: [[50, 54, 57, 61], [47, 50, 54, 57], [43, 47, 50, 54], [45, 49, 52, 55]], arp: [24, 15, 14, 13, 24, 13, 14, 15] },
  { name: 'Tidal Grid', bpm: 98, bars: 28, drums: true, lead: 'triangle',
    chords: [[48, 52, 55, 59], [45, 48, 52, 55], [41, 45, 48, 52], [43, 47, 50, 55]], arp: [12, 15, 14, 15, 12, 15, 26, 15] },
];
let pl = { i: 0, playing: false, timer: null, bar: 0, next: 0, startedAt: 0, offset: 0 };
const barLen = t => (60 / t.bpm) * 4;
function hat(t0) {
  if (!ctx) return;
  const now = ctx.currentTime + t0, src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = noise; f.type = 'highpass'; f.frequency.value = 7000;
  g.gain.setValueAtTime(0.025, now); g.gain.exponentialRampToValueAtTime(0.0005, now + 0.06);
  src.connect(f); f.connect(g); g.connect(music); src.start(now); src.stop(now + 0.08);
}
function schedule() {
  const tr = TRACKS[pl.i], beat = 60 / tr.bpm, bar = beat * 4;
  while (pl.next < ctx.currentTime + 1.5) {
    if (pl.bar >= tr.bars) { player.next(); return; }
    const ch = tr.chords[pl.bar % 4], t0 = pl.next - ctx.currentTime;
    ch.forEach(n => { for (const d of [-7, 7]) tone({ freq: midi(n), type: 'sawtooth', t: t0, dur: bar * 0.95, vol: 0.02, attack: tr.drums ? 0.3 : 1.2, release: 1.5, filter: 900, detune: d, dest: music }); });
    tone({ freq: midi(ch[0] - 12), type: 'triangle', t: t0, dur: bar * 0.9, vol: 0.06, attack: 0.05, release: 0.5, dest: music, wet: false });
    if (tr.drums) for (let k = 0; k < 8; k++) tone({ freq: midi(ch[0] - 12), type: 'sawtooth', t: t0 + k * beat / 2, dur: beat * 0.3, vol: 0.03, release: 0.1, filter: 500, dest: music, wet: false });
    tr.arp.forEach((o, k) => { const n = ch[o % 12 % 4] + Math.floor(o / 12) * 12; tone({ freq: midi(n), type: tr.lead, t: t0 + k * beat / 2, dur: beat * 0.35, vol: tr.lead === 'square' ? 0.014 : 0.03, release: 0.35, dest: music }); });
    if (tr.drums) for (let k = 0; k < 4; k++) {
      tone({ freq: 120, type: 'sine', t: t0 + k * beat, dur: 0.16, vol: 0.2, to: 42, release: 0.08, dest: music, wet: false });   // kick
      hat(t0 + k * beat + beat / 2);
      if (k % 2) tone({ freq: 190, type: 'triangle', t: t0 + k * beat, dur: 0.08, vol: 0.05, to: 120, release: 0.05, dest: music });  // snare-ish blip
    }
    pl.next += bar; pl.bar++;
  }
  pl.timer = setTimeout(schedule, 400);
}
const spectrum = new Uint8Array(128);
export const player = {
  get tracks() { return TRACKS; },
  get index() { return pl.i; },
  get playing() { return pl.playing; },
  get elapsed() { return pl.offset + (pl.playing && ctx ? ctx.currentTime - pl.startedAt : 0); },
  get length() { return TRACKS[pl.i].bars * barLen(TRACKS[pl.i]); },
  play(i = pl.i) {
    sfx.unlock();
    if (i !== pl.i) { this.stop(true); pl.i = (i + TRACKS.length) % TRACKS.length; }
    if (pl.playing) return;
    pl.playing = true;
    music.gain.cancelScheduledValues(ctx.currentTime);
    music.gain.setTargetAtTime(0.55, ctx.currentTime, 0.05);
    pl.startedAt = ctx.currentTime;
    pl.next = ctx.currentTime + 0.1;
    schedule();
    if (!store.data.sound.ambient) store.set('sound.ambient', true);
    store.set('player.track', pl.i);
    listeners.forEach(f => f());
  },
  pause() {
    if (!pl.playing) return;
    clearTimeout(pl.timer);
    pl.offset += ctx.currentTime - pl.startedAt;
    pl.playing = false;
    music.gain.setTargetAtTime(0, ctx.currentTime, 0.05);       // already-scheduled notes fade out
    listeners.forEach(f => f());
  },
  stop(keepFlag) {
    clearTimeout(pl.timer);
    if (ctx) music.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
    pl.playing = false; pl.bar = 0; pl.offset = 0;
    if (!keepFlag && store.data.sound.ambient) store.set('sound.ambient', false);
    listeners.forEach(f => f());
  },
  next() { const was = pl.playing || store.data.sound.ambient; this.stop(true); pl.i = (pl.i + 1) % TRACKS.length; if (was) this.play(); else listeners.forEach(f => f()); },
  prev() { const was = pl.playing; this.stop(true); pl.i = (pl.i - 1 + TRACKS.length) % TRACKS.length; if (was) this.play(); else listeners.forEach(f => f()); },
  // 0..255 per band; the sun pulses to bass()
  spectrum() { if (analyser && pl.playing) analyser.getByteFrequencyData(spectrum); else spectrum.fill(0); return spectrum; },
  bass() { const s = this.spectrum(); return (s[1] + s[2] + s[3] + s[4]) / (4 * 255); },
  on(f) { listeners.add(f); },
};
const listeners = new Set();
sfx.player = player;
pl.i = Math.min(TRACKS.length - 1, store.data.player?.track | 0);

store.on(path => {
  if (!path.startsWith('sound')) return;
  applyVolume();
  const want = store.data.sound.enabled && store.data.sound.ambient;
  if (ctx && want !== pl.playing) want ? player.play() : player.pause();
});
// Browsers need a user gesture before audio can start.
const firstGesture = () => {
  removeEventListener('pointerdown', firstGesture, true); removeEventListener('keydown', firstGesture, true);
  sfx.unlock();
  if (!window.__vssChimed) { window.__vssChimed = true; sfx.startup(); }
  if (store.data.sound.ambient) sfx.ambient(true);
};
addEventListener('pointerdown', firstGesture, true);
addEventListener('keydown', firstGesture, true);
