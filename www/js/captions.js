/*
 * Beat-synced captions: spreads caption lines over the clip's bars and
 * reveals each line word by word on the beat. Pure functions (tested in Node).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BeatCaptions = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_LINES = 8;
  const MAX_LINE_LENGTH = 60;

  function splitLines(text) {
    return String(text || '')
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_LENGTH))
      .filter(Boolean)
      .slice(0, MAX_LINES);
  }

  /**
   * @param {string[]} lines
   * @param {{start:number,end:number,beats:number[]}} clip  absolute times in seconds
   * @returns {{text:string,start:number,end:number,words:{text:string,at:number}[]}[]}
   *          times relative to the clip start
   */
  function schedule(lines, { start, end, beats = [] }) {
    if (!lines.length || end <= start) return [];
    const length = end - start;
    const inClip = beats.filter((b) => b >= start - 1e-6 && b < end).map((b) => b - start);

    // Line boundaries: evenly spaced beats if we have enough of them, otherwise even time slices.
    const bounds = [];
    if (inClip.length >= lines.length * 2) {
      const per = inClip.length / lines.length;
      for (let i = 0; i < lines.length; i++) bounds.push(i === 0 ? 0 : inClip[Math.round(i * per)]);
    } else {
      for (let i = 0; i < lines.length; i++) bounds.push((i * length) / lines.length);
    }
    bounds.push(length);

    return lines.map((text, i) => {
      const s = bounds[i];
      const e = bounds[i + 1];
      const words = text.split(' ');
      // Reveal words on the beats inside the first ~60% of the line, falling back to even spacing.
      const revealEnd = s + (e - s) * 0.6;
      const lineBeats = inClip.filter((b) => b >= s && b <= revealEnd);
      const times = lineBeats.length >= words.length
        ? words.map((_, w) => lineBeats[Math.floor((w * lineBeats.length) / words.length)])
        : words.map((_, w) => s + ((revealEnd - s) * w) / words.length);
      return { text, start: s, end: e, words: words.map((w, k) => ({ text: w, at: times[k] })) };
    });
  }

  /** The caption line active at time t (relative to the clip start), or null. */
  function activeLine(scheduled, t) {
    for (const line of scheduled) if (t >= line.start && t < line.end) return line;
    return null;
  }

  return { splitLines, schedule, activeLine, MAX_LINES };
});
