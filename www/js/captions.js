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

  const MAX_WORDS_ON_SCREEN = 7;

  // Phrases speech recognition (Whisper) is known to invent over music or silence, learned from video subtitles.
  const PHANTOM = /^(thank you( (so|very) much)?( for watching)?|thanks for watching|you|bye|subtitles? by .*|.*amara\.org.*|mul[țţt]umesc( frumos)?|v[ăa] mul[țţt]umesc|gracias|merci|danke)[.!…\s]*$/i;

  /** Removes what speech recognition writes for non-speech: [Music], (applause), ♪, and phantom phrases. */
  function cleanTranscript(text) {
    const clean = String(text || '')
      .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return PHANTOM.test(clean) ? '' : clean;
  }

  /**
   * Turns timed text (from speech recognition) into lines for transcribed text.
   * @param {{start:number,end:number,text:string}[]} segments  times relative to the clip start
   * @param {number} duration  clip length; nothing is shown past it
   * @returns lines like schedule(): words appear at the pace they were spoken
   */
  function timed(segments, duration) {
    const lines = [];
    for (const seg of segments) {
      const text = cleanTranscript(seg.text).slice(0, 200);
      const start = Math.max(0, seg.start);
      const end = Math.min(duration, seg.end > start ? seg.end : start + 2);
      if (!text || end - start < 0.05) continue;
      // Long sentences are split into screen-sized lines, each getting time in proportion to its words.
      const words = text.split(' ');
      const parts = Math.ceil(words.length / MAX_WORDS_ON_SCREEN);
      const per = Math.ceil(words.length / parts);
      for (let p = 0; p < parts; p++) {
        const chunk = words.slice(p * per, (p + 1) * per);
        const s = start + ((end - start) * p * per) / words.length;
        const e = start + ((end - start) * Math.min(words.length, (p + 1) * per)) / words.length;
        lines.push({
          text: chunk.join(' '),
          start: s,
          end: e,
          words: chunk.map((w, k) => ({ text: w, at: s + ((e - s) * 0.85 * k) / chunk.length })),
        });
      }
    }
    // Overlapping timestamps would show two lines at once; the later one wins.
    for (let i = 0; i < lines.length - 1; i++) lines[i].end = Math.min(lines[i].end, lines[i + 1].start);
    return lines.filter((l) => l.end > l.start);
  }

  /**
   * Lines for a text box that may hold edited recognition results: while the box keeps one line
   * per recognized segment, the user's wording is shown at the recognized times.
   * Returns null when the lines no longer match, so the caller can fall back to schedule().
   */
  function withTiming(text, segments, duration) {
    if (!segments || !segments.length) return null;
    const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length !== segments.length) return null;
    return timed(segments.map((s, i) => ({ ...s, text: lines[i] })), duration);
  }

  return { splitLines, schedule, activeLine, cleanTranscript, timed, withTiming, MAX_LINES };
});
