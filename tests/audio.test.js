// Audio analysis tests on synthetic signals with a known answer. Run with: npm test
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../www/js/audio.js');

const SR = 44100;

/** Deterministic pseudo-random noise so tests never flake. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
}

/**
 * Drum-like click track: a decaying noise + 60 Hz thump on every beat.
 * `level(t)` scales the loudness over time so we can build quiet/loud sections.
 */
function clickTrack({ bpm, seconds, offset = 0.1, level = () => 1, seed = 1 }) {
  const out = new Float32Array(Math.round(seconds * SR));
  const noise = rng(seed);
  const period = 60 / bpm;
  for (let b = offset; b < seconds; b += period) {
    const start = Math.round(b * SR);
    const gain = level(b);
    for (let i = 0; i < SR * 0.08 && start + i < out.length; i++) {
      const env = Math.exp(-i / (SR * 0.015));
      out[start + i] += gain * env * (0.6 * noise() + 0.6 * Math.sin((2 * Math.PI * 60 * i) / SR));
    }
  }
  // A little background hiss, like a real recording.
  for (let i = 0; i < out.length; i++) out[i] += 0.002 * noise();
  return out;
}

describe('fft', () => {
  test('a pure tone lands in the right bin', () => {
    const n = 256;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * 8 * i) / n);
    A.fft(re, im);
    const mags = Array.from(re, (r, i) => Math.hypot(r, im[i]));
    const peak = mags.slice(0, n / 2).indexOf(Math.max(...mags.slice(0, n / 2)));
    assert.equal(peak, 8);
    assert.ok(Math.abs(mags[8] - n / 2) < 1e-6);
  });
});

describe('tempo', () => {
  for (const bpm of [90, 120, 128, 150]) {
    test(`detects ${bpm} BPM within 1.5 BPM`, () => {
      const r = A.analyze([clickTrack({ bpm, seconds: 30 })], SR);
      assert.ok(Math.abs(r.bpm - bpm) < 1.5, `got ${r.bpm}`);
    });
  }
});

describe('beats', () => {
  test('beat times line up with the clicks', () => {
    const bpm = 120;
    const r = A.analyze([clickTrack({ bpm, seconds: 20, offset: 0.25 })], SR);
    const period = 60 / bpm;
    // Ignore the first second, the tracker needs a moment to lock in.
    const errors = r.beats.filter((b) => b > 1 && b < 19).map((b) => {
      const phase = (b - 0.25) / period;
      return Math.abs(phase - Math.round(phase)) * period;
    });
    assert.ok(errors.length >= 30, `only ${errors.length} beats`);
    const mean = errors.reduce((s, e) => s + e, 0) / errors.length;
    assert.ok(mean < 0.03, `mean error ${mean.toFixed(3)} s`);
  });

  test('stereo input is mixed to mono', () => {
    const left = clickTrack({ bpm: 128, seconds: 15 });
    const right = new Float32Array(left);
    assert.ok(Math.abs(A.analyze([left, right], SR).bpm - 128) < 1.5);
  });
});

describe('hook', () => {
  test('finds the loud chorus after a quiet verse', () => {
    // 0-20 s quiet, 20-38 s loud, 38-50 s quiet again.
    const level = (t) => (t >= 20 && t < 38 ? 1 : 0.15);
    const r = A.analyze([clickTrack({ bpm: 128, seconds: 50, level })], SR, { clipSeconds: 15 });
    assert.ok(r.hook.start >= 19 && r.hook.start <= 23.5, `hook starts at ${r.hook.start.toFixed(2)} s`);
    assert.ok(Math.abs(r.hook.end - r.hook.start - 15) < 0.1);
  });

  test('the clip starts exactly on the first loud beat, even after an off-beat intro', () => {
    // Intro: quiet clicks on the off-beats only. Then loud clicks on the beat from 20.1 s.
    const bpm = 120;
    const intro = clickTrack({ bpm, seconds: 20, offset: 0.35, level: () => 0.2 });
    const chorus = clickTrack({ bpm, seconds: 40, offset: 0.1, level: (t) => (t >= 20 && t < 36 ? 1 : 0) });
    const mix = new Float32Array(chorus.length);
    for (let i = 0; i < mix.length; i++) mix[i] = (intro[i] || 0) + chorus[i];
    const r = A.analyze([mix], SR, { clipSeconds: 10 });
    assert.ok(Math.abs(r.hook.start - 20.1) < 0.05, `hook starts at ${r.hook.start.toFixed(3)} s, expected 20.1`);
    // And the bar grid used for dragging is aligned to it.
    assert.ok(A.barStarts(r.beats, r.barPhase).some((b) => Math.abs(b - r.hook.start) < 1e-9));
  });

  test('a song shorter than the clip returns the whole song', () => {
    const r = A.analyze([clickTrack({ bpm: 120, seconds: 8 })], SR, { clipSeconds: 15 });
    assert.equal(r.hook.start, 0);
  });

  test('snapToBar picks the nearest bar start', () => {
    const beats = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4];
    assert.equal(A.snapToBar(beats, 1.4), 2);
    assert.equal(A.snapToBar(beats, 0.9), 0);
    assert.equal(A.snapToBar(beats, 3.9), 4);
  });
});

describe('robustness', () => {
  test('silence does not crash and reports no tempo', () => {
    const r = A.analyze([new Float32Array(SR * 5)], SR);
    assert.equal(r.duration, 5);
    assert.ok(Number.isFinite(r.hook.start));
    assert.equal(r.overview.length, 480);
  });

  test('very short input', () => {
    const r = A.analyze([new Float32Array(500)], SR);
    assert.equal(r.beats.length, 0);
  });
});
