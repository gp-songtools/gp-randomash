// Checks analyze.js on synthetic audio with known answers (no API calls): node tools/analyze-check.js
const A = require('../analyze.js'), assert = require('assert');
const sr = 44100;
function track(bpm, off, secs, chords) {
  const n = sr * secs, L = new Float32Array(n), beat = 60 / bpm; let k = 0;
  for (let t = off - 4 * beat; t < secs; t += beat, k++) {
    if (t < 0) continue; const s = Math.round(t * sr), down = (k % 4) === 0;
    for (let i = 0; i < sr * 0.12 && s + i < n; i++) { const e = Math.exp(-i / (sr * 0.03)); L[s + i] += (down ? 0.8 : 0.25) * e * Math.sin(2 * Math.PI * (down ? 55 : 60) * i / sr); }
    // hat on every beat (broadband)
    for (let i = 0; i < sr * 0.02 && s + i < n; i++) L[s + i] += 0.15 * Math.exp(-i / (sr * 0.004)) * (Math.random() * 2 - 1);
  }
  if (chords) for (let i = 0; i < n; i++) { const t = i / sr; let v = 0; for (const f of chords) v += Math.sin(2 * Math.PI * f * t); L[i] += 0.04 * v; }
  return [L, L.slice()];
}
// A minor: A C E plus bass A2
const am = [110, 220, 261.63, 329.63, 440];
for (const [bpm, off] of [[123, 0.37], [92, 1.1], [174, 0.05], [70, 0.6]]) {
  const ch = track(bpm, off, 40, am);
  const t0 = Date.now(), r = A.tempo(ch, sr);
  const err = Math.abs(r.bpm - bpm), dt = Math.abs(((r.downbeat - off) % r.bar + r.bar * 1.5) % r.bar - r.bar / 2);
  console.log(bpm, 'got', r.bpm.toFixed(2), 'downbeat', r.downbeat.toFixed(3), 'want', off, 'conf', r.confidence.toFixed(2), r.downbeatConfidence.toFixed(2), (Date.now() - t0) + 'ms');
  assert(err < 0.3, 'bpm ' + bpm); assert(dt < 0.015, 'downbeat ' + bpm + ' off by ' + dt);
}
let k = A.key(track(120, 0, 30, am), sr); console.log('key', k.label, k.score.toFixed(2), k.margin.toFixed(3), k.clear); assert.equal(k.root, 'A'); assert.equal(k.mode, 'minor');
k = A.key(track(120, 0, 30, [98, 196, 246.94, 293.66, 392]), sr); console.log('key', k.label); assert.equal(k.root, 'G'); assert.equal(k.mode, 'major');
assert.equal(A.keyMatch({ root: 'C', mode: 'major' }, { root: 'A', key: 'minor' }).kind, 'relative');
assert.equal(A.tempoMatch(240, 120).kind, 'double'); assert.equal(A.tempoMatch(121, 120).kind, 'same'); assert.equal(A.tempoMatch(100, 120).kind, 'differs');
// loudness: -20 dBFS 997 Hz sine, mono = -23.01 LUFS; stereo = -20.0
const sine = (amp, f, secs, ph = 0) => { const x = new Float32Array(sr * secs); for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin(2 * Math.PI * f * i / sr + ph); return x; };
let m = A.loudness([sine(0.1, 997, 10)], sr); console.log('mono', m.lufs.toFixed(2)); assert(Math.abs(m.lufs + 23.01) < 0.1);
m = A.loudness([sine(0.1, 997, 10), sine(0.1, 997, 10)], sr); console.log('stereo', m.lufs.toFixed(2)); assert(Math.abs(m.lufs + 20.0) < 0.1);
// true peak: fs/4 sine at 45 degrees has sample peak 0.707, true peak 1.0
m = A.loudness([sine(1, sr / 4, 2, Math.PI / 4)], sr); console.log('sp', m.samplePeakDb.toFixed(2), 'tp', m.truePeakDb.toFixed(2), 'clipped', m.clipped); assert(Math.abs(m.samplePeakDb + 3.01) < 0.05 && Math.abs(m.truePeakDb) < 0.2);
assert.equal(A.loudness([new Float32Array(sr).fill(1)], sr).clipped, sr);
assert(Math.abs(A.matchGain({ lufs: -20, truePeakDb: -6 }, -14, -1) - 5) < 1e-9); assert(Math.abs(A.matchGain({ lufs: -20, truePeakDb: -3 }, -14, -1) - 2) < 1e-9);
// loop: a ramp has a jump at the wrap; after the crossfade the wrap step is small
const x = new Float32Array(sr * 4); for (let i = 0; i < x.length; i++) x[i] = Math.sin(2 * Math.PI * 3.3 * i / sr);
const s0 = sr, s1 = sr * 3 + 777; const lp = A.loop([x], sr, s0, s1, 0.024).channels[0];
const step = Math.abs(lp[0] - lp[lp.length - 1]), raw = Math.abs(x[s0] - x[s1 - 1]);
console.log('wrap step raw', raw.toFixed(4), 'looped', step.toFixed(5), A.loop([x], sr, s0, s1).how); assert(step < 0.002 && raw > 0.1);
assert.equal(lp[0], x[s0], 'the downbeat sample itself is untouched');
assert.equal(A.loop([x], sr, 0, sr * 2).how, 'after'); assert.equal(A.loop([x], sr, 0, x.length).how, 'fades');
console.log('ALL OK');
