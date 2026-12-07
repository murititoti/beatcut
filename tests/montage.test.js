// Montage planning and transcribed captions. Run with: npm test
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../www/js/montage.js');
const C = require('../www/js/captions.js');

// 120 BPM for 15 s: a beat every 0.5 s, a bar every 2 s.
const beats = Array.from({ length: 30 }, (_, i) => i * 0.5);
const bars = beats.filter((_, i) => i % 4 === 0);

function covers(segments, duration) {
  assert.equal(segments[0].start, 0);
  assert.equal(segments[segments.length - 1].end, duration);
  for (let i = 1; i < segments.length; i++) assert.equal(segments[i].start, segments[i - 1].end);
}

describe('montage plan', () => {
  test('cuts on every bar and rotates through the clips', () => {
    const s = M.plan([{ duration: 20 }, { duration: 20 }, { duration: 20 }], { duration: 15, beats, bars, cut: 'bar' });
    covers(s, 15);
    assert.deepEqual(s.map((x) => x.start), [0, 2, 4, 6, 8, 10, 12, 14]);
    assert.deepEqual(s.map((x) => x.clip), [0, 1, 2, 0, 1, 2, 0, 1]);
    // A clip continues where it left off instead of replaying its first seconds.
    assert.deepEqual(s.filter((x) => x.clip === 0).map((x) => x.from), [0, 2, 4]);
  });

  test('every cut is on a beat', () => {
    for (const cut of ['beat', 'bar', 'bar2', 'sequence']) {
      const s = M.plan([{ duration: 9 }, { duration: 4 }], { duration: 15, beats, bars, cut });
      covers(s, 15);
      for (const seg of s.slice(1)) assert.ok(beats.includes(seg.start), `${cut}: cut at ${seg.start}`);
    }
  });

  test('one after another gives each clip one share, snapped to bars', () => {
    const s = M.plan([{ duration: 30 }, { duration: 30 }, { duration: 30 }], { duration: 15, beats, bars, cut: 'sequence' });
    assert.deepEqual(s.map((x) => x.clip), [0, 1, 2]);
    assert.deepEqual(s.map((x) => x.start), [0, 4, 10]);
    assert.ok(s.every((x) => x.from === 0));
  });

  test('a short clip starts over instead of running out', () => {
    const s = M.plan([{ duration: 3 }], { duration: 15, beats, bars, cut: 'bar' });
    for (const seg of s) assert.ok(seg.from + (seg.end - seg.start) <= 3 + 1e-9);
  });

  test('photos have no length limit', () => {
    const s = M.plan([{ duration: Infinity }], { duration: 15, beats, bars, cut: 'bar' });
    assert.ok(s.every((x) => x.from === 0));
  });

  test('no beats still gives one segment per clip in sequence mode', () => {
    const s = M.plan([{ duration: 10 }, { duration: 10 }], { duration: 10, cut: 'sequence' });
    assert.deepEqual(s.map((x) => [x.start, x.end]), [[0, 5], [5, 10]]);
  });

  test('segmentAt and sourceTime', () => {
    const s = M.plan([{ duration: 20 }, { duration: 3 }], { duration: 15, beats, bars, cut: 'bar' });
    assert.equal(M.segmentAt(s, 0), 0);
    assert.equal(M.segmentAt(s, 2.01), 1);
    assert.equal(M.segmentAt(s, 14.99), s.length - 1);
    assert.equal(M.sourceTime({ start: 2, from: 1 }, 4.5, 3), 0.5);
  });
});

describe('clip sound', () => {
  test('follows the cuts of the picture', () => {
    const sr = 100;
    const a = new Float32Array(1000).fill(0.5);   // clip 0: constant 0.5
    const b = new Float32Array(1000).fill(-0.25); // clip 1: constant -0.25
    const segments = [{ clip: 0, start: 0, end: 2, from: 0 }, { clip: 1, start: 2, end: 4, from: 0 }];
    const out = M.assembleSound(segments, [a, b], sr, 4);
    assert.equal(out.length, 400);
    assert.equal(out[100], 0.5);
    assert.equal(out[300], -0.25);
    assert.equal(out[0], 0); // faded in, no click
  });

  test('a clip without sound leaves silence', () => {
    const out = M.assembleSound([{ clip: 0, start: 0, end: 1, from: 0 }], [null], 100, 1);
    assert.ok(out.every((v) => v === 0));
  });
});

describe('transcribed captions', () => {
  test('cleans non-speech tags', () => {
    assert.equal(C.cleanTranscript(' [Music] hello (laughs) world ♪ '), 'hello world');
  });

  test('drops phrases recognition invents over music, keeps real ones', () => {
    for (const phantom of [' Thank you.', 'Thanks for watching!', 'you', 'Mulțumesc!', 'Subtitles by the Amara.org community']) {
      assert.equal(C.cleanTranscript(phantom), '', phantom);
    }
    assert.equal(C.cleanTranscript('Thank you for coming tonight'), 'Thank you for coming tonight');
  });

  test('words appear inside their segment, long sentences are split', () => {
    const lines = C.timed([
      { start: 1, end: 3, text: ' Hello there' },
      { start: 4, end: 10, text: 'one two three four five six seven eight nine ten' },
    ], 15);
    assert.equal(lines[0].text, 'Hello there');
    assert.ok(lines[0].words.every((w) => w.at >= 1 && w.at < 3));
    assert.equal(lines.length, 3);
    assert.ok(lines.slice(1).every((l) => l.words.length <= 7));
    assert.equal(C.activeLine(lines, 0.5), null);
    assert.equal(C.activeLine(lines, 2).text, 'Hello there');
  });

  test('edited text keeps the recognized timing while the line count matches', () => {
    const segs = [{ start: 0, end: 2, text: 'helo' }, { start: 2, end: 4, text: 'wrld' }];
    const lines = C.withTiming('hello\nworld', segs, 15);
    assert.deepEqual(lines.map((l) => [l.text, l.start]), [['hello', 0], ['world', 2]]);
    assert.equal(C.withTiming('one line only', segs, 15), null);
  });

  test('nothing is shown past the end of the clip', () => {
    const lines = C.timed([{ start: 14, end: 20, text: 'late words' }, { start: 16, end: 18, text: 'gone' }], 15);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].end, 15);
  });
});
