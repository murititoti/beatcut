/*
 * Montage planning: decides which of the user's clips is on screen at every moment,
 * cutting on the beat, and builds the matching "clip sound" track.
 * Pure functions (tested in Node).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BeatMontage = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CUTS = {
    beat: 'Every beat',
    bar: 'Every bar',
    bar2: 'Every 2 bars',
    sequence: 'One after another',
  };
  const MIN_SEGMENT = 0.25; // seconds; shorter flashes look like glitches, not cuts

  /** Cut times inside (0, duration), at least MIN_SEGMENT apart and away from both ends. */
  function cutPoints(duration, { beats = [], bars = [], cut = 'bar', clipCount = 1 }) {
    let points;
    if (cut === 'sequence') {
      // Equal shares per clip, each boundary moved to the nearest bar (or beat) so cuts stay on the rhythm.
      const grid = bars.length >= clipCount ? bars : beats;
      points = [];
      for (let k = 1; k < clipCount; k++) {
        const ideal = (k * duration) / clipCount;
        points.push(grid.length ? grid.reduce((a, b) => (Math.abs(b - ideal) < Math.abs(a - ideal) ? b : a)) : ideal);
      }
    } else if (cut === 'beat') points = beats.slice();
    else if (cut === 'bar2') points = bars.filter((_, i) => i % 2 === 0);
    else points = bars.slice();
    // Fall back to beats when the song has too few bars detected, and to even slices without any beats.
    if (!points.length && cut !== 'sequence') points = beats.slice();

    const out = [];
    for (const p of points.sort((a, b) => a - b)) {
      if (p < MIN_SEGMENT || p > duration - MIN_SEGMENT) continue;
      if (out.length && p - out[out.length - 1] < MIN_SEGMENT) continue;
      out.push(p);
    }
    return out;
  }

  /**
   * @param {{duration:number}[]} clips  duration in seconds (Infinity for photos)
   * @param {{duration:number, beats?:number[], bars?:number[], cut?:string}} opts  times relative to the clip start
   * @returns {{clip:number,start:number,end:number,from:number}[]} segments covering [0, duration];
   *          `from` is where in the source clip the segment starts.
   */
  function plan(clips, { duration, beats = [], bars = [], cut = 'bar' }) {
    if (!clips.length || !(duration > 0)) return [];
    const points = cutPoints(duration, { beats, bars, cut, clipCount: clips.length });
    const bounds = [0, ...points, duration];
    const cursor = clips.map(() => 0);
    const segments = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      const start = bounds[i];
      const end = bounds[i + 1];
      const len = end - start;
      // Round-robin through the clips, or one clip per share in sequence mode.
      const clip = cut === 'sequence' ? Math.min(i, clips.length - 1) : i % clips.length;
      const dur = clips[clip].duration;
      // Each clip keeps playing from where it left off, and starts over when it runs out.
      if (Number.isFinite(dur) && cursor[clip] + len > dur) cursor[clip] = 0;
      segments.push({ clip, start, end, from: Number.isFinite(dur) ? cursor[clip] : 0 });
      cursor[clip] += len;
    }
    return segments;
  }

  /** Index of the segment playing at time t (binary search). */
  function segmentAt(segments, t) {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segments[mid].start <= t) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  /** Where the source clip of a segment should be at time t (loops short clips). */
  function sourceTime(segment, t, clipDuration) {
    const s = segment.from + Math.max(0, t - segment.start);
    return Number.isFinite(clipDuration) && clipDuration > 0 ? s % clipDuration : s;
  }

  /**
   * The clips' own sound, cut exactly like the picture.
   * @param {object[]} segments  from plan()
   * @param {(Float32Array|null)[]} audio  mono samples per clip (null: no sound)
   * @returns {Float32Array}
   */
  function assembleSound(segments, audio, sampleRate, duration) {
    const out = new Float32Array(Math.round(duration * sampleRate));
    const fade = Math.round(0.006 * sampleRate); // a few ms of fade at each cut avoids clicks
    for (const seg of segments) {
      const src = audio[seg.clip];
      if (!src || !src.length) continue;
      const o0 = Math.round(seg.start * sampleRate);
      const o1 = Math.min(out.length, Math.round(seg.end * sampleRate));
      let s = Math.round(seg.from * sampleRate);
      const n = o1 - o0;
      for (let i = 0; i < n; i++, s++) {
        if (s >= src.length) s = 0; // the picture loops a short clip, so the sound does too
        const g = Math.min(1, i / fade, (n - 1 - i) / fade);
        out[o0 + i] = src[s] * g;
      }
    }
    return out;
  }

  return { CUTS, MIN_SEGMENT, cutPoints, plan, segmentAt, sourceTime, assembleSound };
});
