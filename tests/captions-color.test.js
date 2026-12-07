// Caption timing and cover palette tests. Run with: npm test
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../www/js/captions.js');
const P = require('../www/js/color.js');

describe('captions', () => {
  test('splitLines trims, drops empty lines and caps the count', () => {
    assert.deepEqual(C.splitLines('  hello   world \n\n second line\r\n'), ['hello world', 'second line']);
    assert.equal(C.splitLines(Array(20).fill('x').join('\n')).length, C.MAX_LINES);
    assert.deepEqual(C.splitLines(null), []);
  });

  test('lines are spread over the clip on the beat and cover it completely', () => {
    const beats = Array.from({ length: 40 }, (_, i) => 10 + i * 0.5); // 120 BPM from 10 s
    const s = C.schedule(['one two three', 'four five'], { start: 10, end: 25, beats });
    assert.equal(s.length, 2);
    assert.equal(s[0].start, 0);
    assert.equal(s[1].end, 15);
    assert.equal(s[0].end, s[1].start);
    for (const line of s) {
      for (const w of line.words) {
        assert.ok(w.at >= line.start && w.at < line.end);
        assert.ok(Number.isInteger(w.at / 0.5), `word at ${w.at} is not on a beat`);
      }
      const times = line.words.map((w) => w.at);
      assert.deepEqual(times, times.slice().sort((a, b) => a - b));
    }
  });

  test('without beats, lines get equal time slices', () => {
    const s = C.schedule(['a', 'b', 'c'], { start: 0, end: 9, beats: [] });
    assert.deepEqual(s.map((l) => [l.start, l.end]), [[0, 3], [3, 6], [6, 9]]);
  });

  test('activeLine', () => {
    const s = C.schedule(['a', 'b'], { start: 0, end: 10, beats: [] });
    assert.equal(C.activeLine(s, 2).text, 'a');
    assert.equal(C.activeLine(s, 7).text, 'b');
    assert.equal(C.activeLine(s, 11), null);
  });
});

describe('palette', () => {
  function image(colors) {
    // Equal-sized blocks of solid colors, as RGBA.
    const per = 500;
    const data = new Uint8ClampedArray(colors.length * per * 4);
    colors.forEach(([r, g, b], c) => {
      for (let i = 0; i < per; i++) data.set([r, g, b, 255], (c * per + i) * 4);
    });
    return data;
  }

  test('finds a dark background and a vivid accent', () => {
    const p = P.palette(image([[10, 10, 30], [10, 10, 30], [10, 10, 30], [255, 40, 120], [200, 200, 210]]));
    const accent = P.hexToRgb(p.accent);
    assert.ok(accent[0] > 200 && accent[1] < 120, `accent ${p.accent}`);
    assert.ok(P.luminance(P.hexToRgb(p.dark)) < 0.02, `dark ${p.dark}`);
  });

  test('accent always contrasts with the dark color, even on a grey cover', () => {
    const p = P.palette(image([[90, 90, 90], [100, 100, 100], [80, 80, 80]]));
    assert.ok(P.contrast(P.hexToRgb(p.accent), P.hexToRgb(p.dark)) >= 3);
  });

  test('transparent images fall back to a default', () => {
    const p = P.palette(new Uint8ClampedArray(400));
    assert.match(p.accent, /^#[0-9a-f]{6}$/);
  });

  test('contrast ratio matches WCAG for black on white', () => {
    assert.ok(Math.abs(P.contrast([0, 0, 0], [255, 255, 255]) - 21) < 0.01);
  });
});
