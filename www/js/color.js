/*
 * Color palette from cover art, so every clip matches the release's look.
 * Median-cut quantization over RGBA pixels. Pure functions (tested in Node).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BeatColor = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function toHex([r, g, b]) {
    return '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  }

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex);
    if (!m) return [0, 0, 0];
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h * 60, s, l];
  }

  function luminance([r, g, b]) {
    const lin = (v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  /** WCAG contrast ratio between two colors. */
  function contrast(a, b) {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  /** Median cut: split the box with the widest channel range until we have k boxes. */
  function medianCut(pixels, k) {
    let boxes = [pixels];
    while (boxes.length < k) {
      let idx = -1;
      let widest = 0;
      let channel = 0;
      boxes.forEach((box, i) => {
        if (box.length < 2) return;
        for (let c = 0; c < 3; c++) {
          let lo = 255;
          let hi = 0;
          for (const p of box) { if (p[c] < lo) lo = p[c]; if (p[c] > hi) hi = p[c]; }
          if (hi - lo > widest) { widest = hi - lo; idx = i; channel = c; }
        }
      });
      if (idx === -1) break;
      const box = boxes[idx].slice().sort((a, b) => a[channel] - b[channel]);
      const mid = box.length >> 1;
      boxes.splice(idx, 1, box.slice(0, mid), box.slice(mid));
    }
    return boxes.map((box) => {
      const sum = [0, 0, 0];
      for (const p of box) { sum[0] += p[0]; sum[1] += p[1]; sum[2] += p[2]; }
      return { rgb: sum.map((s) => s / box.length), count: box.length };
    });
  }

  /**
   * @param {Uint8ClampedArray} data  RGBA pixels (e.g. ImageData.data of a downscaled cover)
   * @returns {{dark:string, base:string, accent:string, light:string, colors:string[]}}
   */
  function palette(data, k = 6) {
    const pixels = [];
    const step = Math.max(1, Math.floor(data.length / 4 / 4000)) * 4; // sample at most ~4000 pixels
    for (let i = 0; i + 3 < data.length; i += step) {
      if (data[i + 3] < 128) continue;
      pixels.push([data[i], data[i + 1], data[i + 2]]);
    }
    if (!pixels.length) pixels.push([40, 40, 60]);

    const swatches = medianCut(pixels, k).sort((a, b) => b.count - a.count);
    const rgbs = swatches.map((s) => s.rgb);
    const byLum = rgbs.slice().sort((a, b) => luminance(a) - luminance(b));
    const dark = byLum[0];
    const light = byLum[byLum.length - 1];
    const base = rgbs[0];

    // Accent: the most saturated, reasonably bright swatch; it must stand out on the dark color.
    const vivid = rgbs
      .map((rgb) => ({ rgb, hsl: rgbToHsl(rgb) }))
      .sort((a, b) => b.hsl[1] * (1 - Math.abs(b.hsl[2] - 0.55)) - a.hsl[1] * (1 - Math.abs(a.hsl[2] - 0.55)));
    let accent = vivid[0].rgb;
    if (contrast(accent, dark) < 3) accent = lighten(accent, 0.45);
    if (contrast(accent, dark) < 3) accent = [255, 255, 255];

    return {
      dark: toHex(darken(dark, 0.35)),
      base: toHex(base),
      accent: toHex(accent),
      light: toHex(light),
      colors: rgbs.map(toHex),
    };
  }

  function lighten(rgb, amount) {
    return rgb.map((v) => v + (255 - v) * amount);
  }

  function darken(rgb, amount) {
    return rgb.map((v) => v * (1 - amount));
  }

  return { palette, contrast, hexToRgb, toHex, rgbToHsl, luminance };
});
