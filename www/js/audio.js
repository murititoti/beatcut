/*
 * Audio analysis: tempo, beats and "the best 15 seconds" of a song.
 * Pure functions on Float32Array samples, so they run in a Web Worker and in Node tests.
 *
 * Pipeline:
 *   samples -> downsample to ~22 kHz -> STFT (Hann, 1024, hop 256)
 *           -> RMS loudness + spectral flux (log magnitude)  = onset strength envelope
 *           -> tempo: weighted autocorrelation of the envelope, parabolic peak refinement
 *           -> beats: dynamic-programming beat tracker (Ellis, 2007)
 *           -> hook: best-scoring window (loudness + rhythmic density + "drop" contrast), snapped to a bar
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BeatAudio = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FRAME = 1024;
  const HOP = 256;

  function mixToMono(channels) {
    if (channels.length === 1) return channels[0];
    const n = channels[0].length;
    const out = new Float32Array(n);
    for (const ch of channels) for (let i = 0; i < n; i++) out[i] += ch[i];
    for (let i = 0; i < n; i++) out[i] /= channels.length;
    return out;
  }

  // Box-filter decimation: cheap, and good enough for rhythm analysis.
  function downsample(samples, factor) {
    if (factor <= 1) return samples;
    const n = Math.floor(samples.length / factor);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = 0; j < factor; j++) s += samples[i * factor + j];
      out[i] = s / factor;
    }
    return out;
  }

  // In-place iterative radix-2 FFT.
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wr = Math.cos(ang);
      const wi = Math.sin(ang);
      const half = len >> 1;
      for (let i = 0; i < n; i += len) {
        let cr = 1;
        let ci = 0;
        for (let k = 0; k < half; k++) {
          const a = i + k;
          const b = a + half;
          const tr = re[b] * cr - im[b] * ci;
          const ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
          const ncr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = ncr;
        }
      }
    }
  }

  function hann(n) {
    const w = new Float32Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    return w;
  }

  /** Short-time features: RMS loudness and spectral flux per frame. */
  function features(samples, sampleRate) {
    const factor = Math.max(1, Math.floor(sampleRate / 22050));
    const x = downsample(samples, factor);
    const sr = sampleRate / factor;
    const frames = x.length >= FRAME ? Math.floor((x.length - FRAME) / HOP) + 1 : 0;
    const rms = new Float32Array(frames);
    const flux = new Float32Array(frames);
    const win = hann(FRAME);
    const re = new Float64Array(FRAME);
    const im = new Float64Array(FRAME);
    const half = FRAME / 2;
    const prev = new Float32Array(half);

    for (let f = 0; f < frames; f++) {
      const off = f * HOP;
      let energy = 0;
      for (let i = 0; i < FRAME; i++) {
        const v = x[off + i];
        energy += v * v;
        re[i] = v * win[i];
        im[i] = 0;
      }
      rms[f] = Math.sqrt(energy / FRAME);
      fft(re, im);
      let s = 0;
      for (let k = 1; k < half; k++) {
        const mag = Math.log1p(100 * Math.hypot(re[k], im[k]));
        const d = mag - prev[k];
        if (d > 0 && f > 0) s += d;
        prev[k] = mag;
      }
      flux[f] = s;
    }
    // Spectral flux peaks about 3/4 of a window after a transient starts (calibrated on click tracks),
    // so frame f describes the moment f * HOP + 0.75 * FRAME.
    return { rms, flux, frameRate: sr / HOP, latency: (0.75 * FRAME) / sr };
  }

  function movingAverage(arr, radius) {
    const n = arr.length;
    const out = new Float32Array(n);
    let sum = 0;
    let lo = 0;
    let hi = -1;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - radius);
      const b = Math.min(n - 1, i + radius);
      while (hi < b) sum += arr[++hi];
      while (lo < a) sum -= arr[lo++];
      out[i] = sum / (hi - lo + 1);
    }
    return out;
  }

  function normalize(arr) {
    let max = 0;
    for (const v of arr) if (v > max) max = v;
    const out = new Float32Array(arr.length);
    if (max > 0) for (let i = 0; i < arr.length; i++) out[i] = arr[i] / max;
    return out;
  }

  /** Onset strength: spectral flux minus its local mean, half-wave rectified, normalized to 0..1. */
  function onsetEnvelope(flux, frameRate) {
    const mean = movingAverage(flux, Math.round(frameRate * 0.25));
    const out = new Float32Array(flux.length);
    for (let i = 0; i < flux.length; i++) out[i] = Math.max(0, flux[i] - mean[i]);
    return normalize(out);
  }

  /**
   * Tempo from the autocorrelation of the onset envelope.
   * A log-Gaussian prior centered on 120 BPM resolves half/double-tempo ambiguity,
   * and parabolic interpolation gives sub-frame lag precision.
   */
  function estimateTempo(env, frameRate, { min = 70, max = 180 } = {}) {
    const n = env.length;
    const minLag = Math.max(1, Math.floor((frameRate * 60) / max));
    const maxLag = Math.min(n - 2, Math.ceil((frameRate * 60) / min));
    if (maxLag <= minLag + 1) return { bpm: 0, period: 0, confidence: 0 };

    // Light smoothing so a period that falls between two integer lags still correlates.
    const sm = movingAverage(env, 1);
    const ac = new Float64Array(maxLag + 2);
    for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
      let s = 0;
      for (let i = 0; i + lag < n; i++) s += sm[i] * sm[i + lag];
      ac[lag] = s / (n - lag);
    }

    let best = -1;
    let bestScore = -Infinity;
    let total = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      const bpm = (60 * frameRate) / lag;
      const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
      const score = ac[lag] * prior;
      total += ac[lag];
      if (score > bestScore) { bestScore = score; best = lag; }
    }

    // Parabolic interpolation around the peak.
    const y0 = ac[best - 1];
    const y1 = ac[best];
    const y2 = ac[best + 1];
    const denom = y0 - 2 * y1 + y2;
    const shift = denom !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom)) : 0;
    const period = best + shift;
    const mean = total / (maxLag - minLag + 1);
    return {
      bpm: (60 * frameRate) / period,
      period,
      confidence: mean > 0 ? Math.min(1, (y1 / mean - 1) / 3) : 0,
    };
  }

  /**
   * Dynamic-programming beat tracker (D. Ellis, "Beat Tracking by Dynamic Programming", 2007).
   * Each frame's score = its onset strength + the best predecessor score, penalizing
   * gaps that differ from the tempo period. Backtracking gives a globally consistent beat grid.
   */
  function trackBeats(env, period, { tightness = 100 } = {}) {
    const n = env.length;
    if (!period || n === 0) return [];
    const score = new Float64Array(n);
    const back = new Int32Array(n).fill(-1);
    const lo = Math.round(period / 2);
    const hi = Math.round(period * 2);

    for (let i = 0; i < n; i++) {
      let best = 0;
      let arg = -1;
      for (let j = i - hi; j <= i - lo; j++) {
        if (j < 0) continue;
        const r = Math.log((i - j) / period);
        const s = score[j] - tightness * r * r;
        if (arg === -1 || s > best) { best = s; arg = j; }
      }
      score[i] = env[i] + (arg >= 0 ? Math.max(0, best) : 0);
      back[i] = arg >= 0 && best > 0 ? arg : -1;
    }

    // Start from the best-scoring frame in the last beat period.
    let end = n - 1;
    for (let i = Math.max(0, n - Math.ceil(period)); i < n; i++) if (score[i] > score[end]) end = i;
    const beats = [];
    for (let i = end; i >= 0; i = back[i]) beats.push(i);
    beats.reverse();

    // The DP can stop early at a silent intro; extend the grid backwards with the tempo.
    while (beats.length && beats[0] - period >= 0) beats.unshift(Math.round(beats[0] - period));
    return beats;
  }

  /**
   * Find the most "postable" window: loud, rhythmically busy, and ideally starting right on a drop.
   * Every beat is a candidate start, so the clip begins exactly where the section changes.
   * (Counting bars from the first beat would be wrong for songs whose intro is off-beat.)
   */
  function findHook(rms, env, frameRate, beatFrames, clipSeconds) {
    const n = rms.length;
    const len = Math.round(clipSeconds * frameRate);
    if (n <= len) return { start: 0, end: n / frameRate, score: 0, beatIndex: 0 };

    const loud = normalize(movingAverage(rms, Math.round(frameRate * 0.5)));
    const busy = movingAverage(env, Math.round(frameRate * 0.5));
    const pre = Math.round(frameRate * 4);
    const head = Math.round(frameRate * 2);

    const prefix = (arr) => {
      const p = new Float64Array(arr.length + 1);
      for (let i = 0; i < arr.length; i++) p[i + 1] = p[i] + arr[i];
      return p;
    };
    const pl = prefix(loud);
    const pb = prefix(busy);
    const mean = (p, a, b) => (b > a ? (p[b] - p[a]) / (b - a) : 0);

    const candidates = beatFrames.slice();
    if (!candidates.length) for (let f = 0; f + len <= n; f += Math.round(frameRate)) candidates.push(f);

    let best = { frame: 0, score: -Infinity, index: 0 };
    for (const [index, f] of candidates.entries()) {
      if (f + len > n) continue;
      const level = mean(pl, f, f + len);
      const density = mean(pb, f, f + len);
      const drop = Math.max(0, mean(pl, f, f + head) - mean(pl, Math.max(0, f - pre), f));
      const score = level + 0.5 * density + 0.6 * drop;
      if (score > best.score) best = { frame: f, score, index };
    }
    if (best.score === -Infinity) best = { frame: Math.max(0, n - len), score: 0, index: 0 };
    return { start: best.frame / frameRate, end: (best.frame + len) / frameRate, score: best.score, beatIndex: best.index };
  }

  /** Peak-per-bucket loudness overview for drawing the waveform. */
  function overview(rms, buckets) {
    const out = new Float32Array(buckets);
    const per = rms.length / buckets;
    for (let b = 0; b < buckets; b++) {
      let m = 0;
      const a = Math.floor(b * per);
      const e = Math.max(a + 1, Math.floor((b + 1) * per));
      for (let i = a; i < e && i < rms.length; i++) if (rms[i] > m) m = rms[i];
      out[b] = m;
    }
    return normalize(out);
  }

  function analyze(channels, sampleRate, { clipSeconds = 15, buckets = 480 } = {}) {
    const mono = mixToMono(channels);
    const { rms, flux, frameRate, latency } = features(mono, sampleRate);
    const env = onsetEnvelope(flux, frameRate);
    const tempo = estimateTempo(env, frameRate);
    const beatFrames = trackBeats(env, tempo.period);
    const hook = findHook(rms, env, frameRate, beatFrames, clipSeconds);
    const time = (f) => f / frameRate + latency;
    const shift = hook.start > 0 ? latency : 0; // keep a clip that starts at 0:00 at 0:00
    return {
      duration: mono.length / sampleRate,
      bpm: Math.round(tempo.bpm * 10) / 10,
      confidence: tempo.confidence,
      beats: beatFrames.map(time),
      hook: { start: hook.start + shift, end: hook.end + shift, score: hook.score },
      // Bars are counted from the hook, which almost always starts on a downbeat.
      barPhase: beatFrames.length ? hook.beatIndex % 4 : 0,
      overview: overview(rms, buckets),
    };
  }

  /** Nearest bar start (every 4th beat, from arPhase) to a time, used when the user moves the clip. */
  function snapToBar(beats, t, barPhase = 0) {
    let best = t;
    let dist = Infinity;
    for (let i = barPhase; i < beats.length; i += 4) {
      const d = Math.abs(beats[i] - t);
      if (d < dist) { dist = d; best = beats[i]; }
    }
    return best;
  }

  /** Bar start times (every 4th beat from barPhase). */
  function barStarts(beats, barPhase = 0) {
    return beats.filter((_, i) => i >= barPhase && (i - barPhase) % 4 === 0);
  }

  return { barStarts, mixToMono, downsample, fft, features, onsetEnvelope, estimateTempo, trackBeats, findHook, overview, analyze, snapToBar };
});
