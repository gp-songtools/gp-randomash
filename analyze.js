/* Randomash audio analysis: measured tempo, beat grid and first downbeat, key, loudness and peaks,
   and the seamless loop crossfade used by Trim. Pure functions on Float32Array channels, no DOM,
   so the same file runs in the browser (window.Analyze) and in Node (require).
   Methods adapted from music-mashup-studio by UceyL1n (MIT): onset tempo with a regressed beat grid,
   low-band downbeat, bass-weighted chroma key, EBU R128 / BS.1770 loudness, 4x true peak, and
   complementary raised-cosine joins placed just before the beat. */
(function (root) {
  'use strict';

  const ROOTS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];   // same ids as Mix.KEY_ROOTS
  const NAMES = ['C', 'C♯/D♭', 'D', 'D♯/E♭', 'E', 'F', 'F♯/G♭', 'G', 'G♯/A♭', 'A', 'A♯/B♭', 'B'];
  // Krumhansl–Kessler key profiles, C first.
  const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  // ---------- basics ----------
  function mono(channels) {
    const n = channels[0].length, out = new Float32Array(n), k = 1 / channels.length;
    for (const ch of channels) for (let i = 0; i < n; i++) out[i] += ch[i] * k;
    return out;
  }
  /* Down to about 22-24 kHz by averaging (enough for onsets and chroma below 5 kHz). */
  function down(x, sr, maxSeconds) {
    const f = Math.max(1, Math.floor(sr / 22050)), n = Math.floor(Math.min(x.length, maxSeconds ? maxSeconds * sr : x.length) / f);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < f; j++) s += x[i * f + j]; y[i] = s / f; }
    return { x: y, sr: sr / f };
  }
  function hann(n) { const w = new Float32Array(n); for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); return w; }
  /* In-place radix-2 FFT. */
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a), h = len >> 1;
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < h; k++) {
          const p = i + k, q = p + h, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
          re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
  }
  /* Calls fn(frameIndex, magnitudes) for each Hann-windowed frame. */
  function stft(x, n, hop, fn) {
    const w = hann(n), re = new Float32Array(n), im = new Float32Array(n), mag = new Float32Array(n / 2);
    for (let f = 0, s = 0; s + n <= x.length; f++, s += hop) {
      for (let i = 0; i < n; i++) { re[i] = x[s + i] * w[i]; im[i] = 0; }
      fft(re, im);
      for (let i = 0; i < n / 2; i++) mag[i] = Math.hypot(re[i], im[i]);
      fn(f, mag);
    }
  }
  const at = (a, t) => { const i = Math.floor(t); if (i < 0 || i + 1 >= a.length) return 0; const f = t - i; return a[i] * (1 - f) + a[i + 1] * f; };
  function peakNear(a, c, r) {
    let best = -1, bi = -1;
    for (let i = Math.max(1, Math.round(c - r)); i <= Math.min(a.length - 2, Math.round(c + r)); i++) if (a[i] > best) { best = a[i]; bi = i; }
    if (bi < 0) return null;
    const y0 = a[bi - 1], y1 = a[bi], y2 = a[bi + 1], d = y0 - 2 * y1 + y2;
    return { t: bi + (d ? 0.5 * (y0 - y2) / d : 0), v: y1 };
  }

  // ---------- tempo, beat grid, downbeat ----------
  /* Onset envelopes: log-compressed spectral flux (all bins, and below 200 Hz for kick and bass),
     minus a local mean, half-wave rectified. */
  function onsets(x, sr) {
    const N = 1024, HOP = 256, nb = N / 2, low = Math.ceil(200 / (sr / N));
    const frames = Math.max(0, Math.floor((x.length - N) / HOP) + 1);
    const full = new Float32Array(frames), lo = new Float32Array(frames), chroma = new Float32Array(frames * 12);
    const pcs = new Int8Array(nb).fill(-1);
    for (let i = 1; i < nb; i++) { const f = i * sr / N; if (f >= 250 && f <= 2500) pcs[i] = ((Math.round(12 * Math.log2(f / 440)) % 12) + 21) % 12; }
    let prev = new Float32Array(nb), cur = new Float32Array(nb); const pmag = new Float32Array(low + 1);
    stft(x, N, HOP, (f, mag) => {
      let s = 0, sl = 0;
      for (let i = 1; i < nb; i++) { cur[i] = Math.log1p(100 * mag[i]); const d = cur[i] - prev[i]; if (d > 0) s += d; }
      for (let i = 1; i < nb; i++) if (pcs[i] >= 0) chroma[f * 12 + pcs[i]] += mag[i];
      // the low band uses plain magnitudes, so a loud kick counts for more than a quiet one
      for (let i = 1; i < low; i++) { const d = mag[i] - pmag[i]; if (d > 0) sl += d; pmag[i] = mag[i]; }
      full[f] = f ? s : 0; lo[f] = f ? sl : 0;
      const t = prev; prev = cur; cur = t;
    });
    const clean = a => {
      const W = Math.round(0.5 * sr / HOP), out = new Float32Array(a.length); let acc = 0;
      const pre = new Float64Array(a.length + 1); for (let i = 0; i < a.length; i++) pre[i + 1] = pre[i] + a[i];
      for (let i = 0; i < a.length; i++) { const l = Math.max(0, i - W), r = Math.min(a.length, i + W + 1); acc = (pre[r] - pre[l]) / (r - l); out[i] = Math.max(0, a[i] - acc); }
      return out;
    };
    // A frame's flux peaks about when the onset passes the window's centre, between frames f-1 and f:
    // frame f is at (f*HOP + N/2 + HOP/2)/sr (checked on click tracks).
    return { full: clean(full), low: clean(lo), chroma, fps: sr / HOP, lag: (N / 2 + HOP / 2) / sr };
  }

  /* Tempo and grid from one onset envelope. Returns {bpm, t0 (first beat, s), period (s), confidence 0-1, beats}. */
  function grid(env, fps, lo, hi, center) {
    const n = env.length;
    if (n < fps * 4) return null;
    const minL = Math.floor(fps * 60 / hi), maxL = Math.ceil(fps * 60 / lo);
    let best = -Infinity, bestL = 0; const ac = new Float32Array(maxL + 2);
    for (let L = minL; L <= maxL + 1; L++) { let s = 0; for (let i = 0; i + L < n; i++) s += env[i] * env[i + L]; ac[L] = s / (n - L); }
    for (let L = minL; L <= maxL; L++) {
      const bpm = 60 * fps / L, w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / (center || 120)) / 1.2, 2));   // weak prior against octave errors
      const s = ac[L] * w; if (s > best && ac[L] >= ac[L - 1] && ac[L] >= ac[L + 1]) { best = s; bestL = L; }
    }
    if (!bestL) return null;
    const y0 = ac[bestL - 1], y1 = ac[bestL], y2 = ac[bestL + 1], d = y0 - 2 * y1 + y2;
    let P = bestL + (d ? 0.5 * (y0 - y2) / d : 0);
    // phase: comb sum over the whole envelope
    let bp = 0, bs = -1;
    for (let ph = 0; ph < P; ph += 0.25) { let s = 0; for (let t = ph; t < n - 1; t += P) s += at(env, t); if (s > bs) { bs = s; bp = ph; } }
    // regress the grid onto the actual onset peaks (two passes), as the skill does
    let a = bp, b = P, beats = [];
    // later passes look closer to the fitted beat, so a hi-hat or ghost note next to it can't pull the fit
    for (const win of [0.15, 0.08, 0.05]) {
      const pts = [];
      for (let k = 0; a + k * b < n - 1; k++) { const p = peakNear(env, a + k * b, b * win); if (p && p.v > 0) pts.push([k, p.t, p.v]); }
      if (pts.length < 8) break;
      const vs = pts.map(p => p[2]).sort((x, y) => x - y), thr = vs[Math.floor(vs.length * 0.3)];
      let sw = 0, sk = 0, st = 0, skk = 0, skt = 0;
      for (const [k, t, v] of pts) if (v >= thr) { sw += v; sk += v * k; st += v * t; skk += v * k * k; skt += v * k * t; }
      const den = sw * skk - sk * sk; if (!den) break;
      b = (sw * skt - sk * st) / den; a = (st - b * sk) / sw;
      while (a - b >= 0) a -= b; while (a < 0) a += b;
    }
    for (let t = a; t < n - 1; t += b) beats.push(t);
    // confidence: onset strength on the beats against half-way between them
    let on = 0, off = 0;
    for (const t of beats) { on += at(env, t); off += at(env, t + b / 2); }
    const conf = on + off > 0 ? Math.max(0, Math.min(1, (on - off) / (on + off))) : 0;
    return { bpm: 60 * fps / b, t0: a / fps, period: b / fps, confidence: conf, beats: beats.map(t => t / fps) };
  }

  /* Measured tempo and first downbeat of a track (first 120 s). The downbeat is the beat phase (of 4)
     with the strongest low-band onsets (kick and bass land on it most). */
  function tempo(channels, sr, opts) {
    opts = opts || {};
    const d = down(mono(channels), sr, opts.maxSeconds || 120), o = onsets(d.x, d.sr);
    // With the tempo that was asked for (opts.near), search only within about a fifth of it: half and double
    // time are often equally plausible, and the beat grid and downbeat must be counted in the asked octave.
    const near = opts.near > 0 ? opts.near : 0;
    // The free search decides whether the near one is the same pulse (equal, half or double): if not, the song
    // really is at another tempo (a near search would find a cross-rhythm instead), and the better fit wins.
    const free = grid(o.full, o.fps, opts.minBpm || 55, opts.maxBpm || 215);
    let g = free;
    if (near) {
      const ng = grid(o.full, o.fps, near / 1.22, near * 1.22, near);
      const rel = ng && free ? tempoMatch(free.bpm, ng.bpm, 0.02) : null;
      if (ng && (!free || (rel && rel.kind !== 'differs'))) g = ng;   // confidences of different tempos don't compare
    }
    if (!g) return { bpm: null, confidence: 0 };
    // Downbeat: the beat phase (of 4) where the kick and bass hit hardest AND the chords change most
    // (harmony usually changes on beat 1, which tells beat 1 from beat 3 when the kick plays both).
    const F = o.fps, nf = o.full.length, half = g.period * F / 2;
    const chromaAt = (a, b) => { const v = new Float64Array(12); for (let f = Math.max(0, Math.floor(a)); f < Math.min(nf, Math.ceil(b)); f++) for (let c = 0; c < 12; c++) v[c] += o.chroma[f * 12 + c]; return v; };
    const cosd = (x, y) => { let s = 0, a = 0, b = 0; for (let c = 0; c < 12; c++) { s += x[c] * y[c]; a += x[c] * x[c]; b += y[c] * y[c]; } return a && b ? 1 - s / Math.sqrt(a * b) : 0; };
    const kick = [], change = [];
    g.beats.forEach(t => { const f = t * F; kick.push(at(o.low, f)); change.push(cosd(chromaAt(f - 2 * half, f), chromaAt(f, f + 2 * half))); });
    const mean = a => (a.reduce((x, y) => x + y, 0) / (a.length || 1)) || 1, mk = mean(kick), mc = mean(change);
    const sc = [0, 0, 0, 0];
    // a track that holds one chord has only noise here, so the chord cue counts only when chords really change
    const sorted = change.slice().sort((x, y) => x - y), p90 = sorted[Math.floor(sorted.length * 0.9)] || 0;
    const wc = 1.5 * Math.max(0, Math.min(1, (p90 - 0.03) / 0.07));
    g.beats.forEach((t, k) => { sc[k % 4] += kick[k] / mk + wc * change[k] / mc; });
    const order = [0, 1, 2, 3].sort((x, y) => sc[y] - sc[x]);
    const m = order[0], shift = o.lag, bar = 4 * g.period;
    // count back to the earliest downbeat: a beat right at 0:00 has no onset before it to rise from
    let downbeat = g.t0 + m * g.period + shift;
    while (downbeat - bar >= -0.02) downbeat -= bar;
    downbeat = Math.max(0, downbeat);
    return {
      bpm: g.bpm, period: g.period, firstBeat: g.t0 + shift, downbeat,
      bar: 4 * g.period, confidence: g.confidence,
      downbeatConfidence: sc[m] > 0 ? Math.max(0, Math.min(1, (sc[m] - sc[order[1]]) / sc[m])) : 0
    };
  }

  /* How a measured tempo relates to the one asked for: same, half or double time, or different. */
  function tempoMatch(measured, asked, tol) {
    tol = tol || 0.03;
    if (!measured || !asked) return null;
    for (const [f, kind] of [[1, 'same'], [2, 'double'], [0.5, 'half'], [1.5, 'other'], [2 / 3, 'other']]) {
      if (Math.abs(measured / (asked * f) - 1) <= tol) return { kind: kind === 'other' ? 'differs' : kind, ratio: measured / asked, bpmInAskedOctave: measured / f };
    }
    return { kind: 'differs', ratio: measured / asked, bpmInAskedOctave: measured };
  }

  // ---------- key ----------
  function pearson(a, b) {
    const n = a.length; let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
    let s = 0, sa = 0, sb = 0; for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; s += x * y; sa += x * x; sb += y * y; }
    return sa && sb ? s / Math.sqrt(sa * sb) : 0;
  }
  /* Key from the whole track (up to 300 s): chroma 100-2100 Hz plus half-weighted bass chroma 40-250 Hz,
     correlated with the 24 Krumhansl–Kessler profiles. Returns {root, name, mode, label, score, margin, clear}. */
  function key(channels, sr) {
    const d = down(mono(channels), sr, 300), N = 8192, bin = d.sr / N;
    const chroma = new Float64Array(12), bass = new Float64Array(12);
    const pc = new Int8Array(N / 2).fill(-1);
    for (let i = 1; i < N / 2; i++) { const f = i * bin; if (f >= 40 && f <= 2100) pc[i] = ((Math.round(12 * Math.log2(f / 440)) % 12) + 12 + 9) % 12; }
    let energy = 0;
    stft(d.x, N, N, (fr, mag) => {
      for (let i = 1; i < N / 2; i++) {
        const p = pc[i]; if (p < 0) continue;
        const f = i * bin, m = mag[i];
        if (f >= 100) chroma[p] += m; if (f <= 250) bass[p] += m;
        energy += m;
      }
    });
    if (!energy) return { root: null, clear: false };
    const sum = a => a.reduce((s, x) => s + x, 0) || 1, cs = sum(chroma), bs = sum(bass);
    const v = Array.from(chroma, (x, i) => x / cs + 0.5 * bass[i] / bs);
    const scores = [];
    for (let r = 0; r < 12; r++) for (const [mode, prof] of [['major', MAJOR], ['minor', MINOR]]) {
      const rot = prof.map((_, i) => prof[(i - r + 12) % 12]);
      scores.push({ r, mode, s: pearson(v, rot) });
    }
    scores.sort((a, b) => b.s - a.s);
    const top = scores[0], margin = top.s - scores[1].s;
    return {
      root: ROOTS[top.r], name: NAMES[top.r], mode: top.mode, label: NAMES[top.r] + ' ' + top.mode,
      score: top.s, margin, clear: top.s >= 0.55 && margin >= 0.02,
      runnerUp: { root: ROOTS[scores[1].r], mode: scores[1].mode, label: NAMES[scores[1].r] + ' ' + scores[1].mode }
    };
  }
  const relative = (k) => {
    const i = ROOTS.indexOf(k.root); if (i < 0) return null;
    return k.mode === 'major' ? { root: ROOTS[(i + 9) % 12], mode: 'minor' } : { root: ROOTS[(i + 3) % 12], mode: 'major' };
  };
  /* Measured key against what was asked ({root, key: 'major'|'minor'|...}). */
  function keyMatch(measured, asked) {
    if (!measured || !measured.root || !asked) return null;
    const wantMode = asked.key === 'major' || asked.key === 'minor' ? asked.key : null;
    if (!asked.root) return wantMode ? { kind: measured.mode === wantMode ? 'same' : 'differs', modeOnly: true } : null;
    if (measured.root === asked.root && (!wantMode || measured.mode === wantMode)) return { kind: 'same' };
    if (wantMode) { const r = relative(measured); if (r && r.root === asked.root && r.mode === wantMode) return { kind: 'relative' }; }
    if (!wantMode && measured.root === asked.root) return { kind: 'same' };
    return { kind: 'differs' };
  }

  // ---------- loudness and peaks (item 3) ----------
  function biquad(x, b0, b1, b2, a1, a2) {
    const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; }
    return y;
  }
  /* ITU-R BS.1770 K-weighting at any sample rate (coefficients derived as in pyloudnorm). */
  function kWeight(x, sr) {
    let K = Math.tan(Math.PI * 1681.974450955533 / sr), Q = 0.7071752369554196;
    const Vh = Math.pow(10, 3.999843853973347 / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    let a0 = 1 + K / Q + K * K;
    const s1 = biquad(x, (Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0);
    K = Math.tan(Math.PI * 38.13547087602444 / sr); Q = 0.5003270373238773; a0 = 1 + K / Q + K * K;
    return biquad(s1, 1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0);
  }
  /* Integrated loudness (LUFS, gated as in EBU R128), sample peak, 4x true peak (dBTP) and clipped samples. */
  function loudness(channels, sr) {
    const z = channels.map(c => kWeight(c, sr)), n = channels[0].length;
    const blk = Math.round(0.4 * sr), step = Math.round(0.1 * sr), ms = [];
    for (let s = 0; s + blk <= n; s += step) {
      let tot = 0;
      for (const c of z) { let acc = 0; for (let i = s; i < s + blk; i++) acc += c[i] * c[i]; tot += acc / blk; }
      ms.push(tot);
    }
    const L = m => -0.691 + 10 * Math.log10(m);
    const g1 = ms.filter(m => m > 0 && L(m) > -70);
    let lufs = null;
    if (g1.length) {
      const rel = L(g1.reduce((a, b) => a + b, 0) / g1.length) - 10, g2 = g1.filter(m => L(m) > rel);
      if (g2.length) lufs = L(g2.reduce((a, b) => a + b, 0) / g2.length);
    }
    let peak = 0, clipped = 0;
    for (const c of channels) for (let i = 0; i < n; i++) { const a = Math.abs(c[i]); if (a > peak) peak = a; if (a >= 0.999) clipped++; }
    // 4x oversampling with a 32-tap windowed sinc, only near samples that could hold the true peak
    const H = 16, ph = [1, 2, 3].map(p => { const h = []; for (let k = -H + 1; k <= H; k++) { const t = k - p / 4; h.push((t ? Math.sin(Math.PI * t) / (Math.PI * t) : 1) * (0.5 + 0.5 * Math.cos(Math.PI * t / H))); } return h; });
    let tp = peak; const thr = peak * 0.6;
    for (const c of channels) for (let i = H; i < n - H; i++) {
      if (Math.abs(c[i]) < thr && Math.abs(c[i + 1]) < thr) continue;
      for (const h of ph) { let s = 0; for (let k = -H + 1, j = 0; k <= H; k++, j++) s += c[i + k] * h[j]; const a = Math.abs(s); if (a > tp) tp = a; }
    }
    const db = v => v > 0 ? 20 * Math.log10(v) : -Infinity;
    return { lufs, samplePeakDb: db(peak), truePeakDb: db(tp), clipped };
  }
  /* Gain (dB) that brings a track to `target` LUFS without its true peak going over `ceiling` dBTP. */
  function matchGain(m, target, ceiling) {
    if (!m || m.lufs === null || !isFinite(m.truePeakDb)) return 0;
    return Math.min(target - m.lufs, ceiling - m.truePeakDb);
  }

  // ---------- seamless loop (item 2) ----------
  /* The samples s0..s1 of each channel as a loop that wraps without a click: the last `fade` seconds
     are crossfaded with the audio just before s0 (complementary raised cosine, weights sum to 1), so the
     join sits just before beat 1 and the downbeat itself stays untouched. If there is no audio before s0,
     the first `fade` seconds are crossfaded with the audio just after s1 instead; with neither, short
     raised-cosine fades at both edges. */
  function loop(channels, sr, s0, s1, fadeSec) {
    const n = s1 - s0, F = Math.max(1, Math.min(Math.round(sr * (fadeSec || 0.024)), n >> 2)), len = channels[0].length;
    const w = i => 0.5 - 0.5 * Math.cos(Math.PI * (i + 0.5) / F);   // rises 0 to 1
    const how = s0 >= F ? 'before' : s1 + F <= len ? 'after' : 'fades';
    const out = channels.map(c => {
      const x = c.slice(s0, s1);
      if (how === 'before') for (let i = 0; i < F; i++) { const j = n - F + i, g = w(i); x[j] = c[s1 - F + i] * (1 - g) + c[s0 - F + i] * g; }
      else if (how === 'after') for (let i = 0; i < F; i++) { const g = w(i); x[i] = c[s0 + i] * g + c[s1 + i] * (1 - g); }
      else { const E = Math.min(F, Math.round(sr * 0.003)); for (let i = 0; i < E; i++) { const g = 0.5 - 0.5 * Math.cos(Math.PI * (i + 0.5) / E); x[i] *= g; x[n - 1 - i] *= g; } }
      return x;
    });
    return { channels: out, how, fadeSamples: F };
  }

  const api = { ROOTS, NAMES, mono, fft, tempo, tempoMatch, key, keyMatch, relative, loudness, matchGain, loop, kWeight };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Analyze = api;
  // As a Web Worker (new Worker('analyze.js')): {id, channels, sr, what: ['tempo','key','loudness'], opts} in, {id, out} back.
  if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
    root.onmessage = e => {
      const { id, channels, sr, what, opts } = e.data, out = {};
      try { for (const w of what) out[w] = api[w](channels, sr, opts); root.postMessage({ id, out }); }
      catch (err) { root.postMessage({ id, error: String(err && err.message || err) }); }
    };
  }
})(typeof self !== 'undefined' ? self : this);
