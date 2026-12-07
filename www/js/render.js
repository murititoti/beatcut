/*
 * Frame renderer: draws one 1080x1920 video frame for a given time.
 * Everything is a pure function of (scene, t, spectrum), so preview and export are identical.
 */
(function () {
  'use strict';

  const W = 1080;
  const H = 1920;
  const FONT = 'system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

  const STYLES = {
    vinyl: { name: 'Vinyl', draw: drawVinyl },
    pulse: { name: 'Pulse', draw: drawPulse },
    poster: { name: 'Poster', draw: drawPoster },
  };

  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const easeOutBack = (k) => 1 + 2.7 * Math.pow(k - 1, 3) + 1.7 * Math.pow(k - 1, 2);

  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  /** Last beat at or before t, and how "hot" it still is (1 right on the beat, decaying after). */
  function beatState(beats, t) {
    let lo = 0;
    let hi = beats.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (beats[mid] <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (idx < 0) return { index: -1, pulse: 0, since: Infinity };
    const since = t - beats[idx];
    return { index: idx, pulse: Math.exp(-since * 7), since };
  }

  /** Draw an image scaled to cover a box (like CSS object-fit: cover). */
  function drawCover(ctx, img, x, y, w, h, zoom = 1) {
    const s = Math.max(w / img.width, h / img.height) * zoom;
    const dw = img.width * s;
    const dh = img.height * s;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /**
   * Heavy blur by down- then up-sampling. Unlike ctx.filter this works in every browser
   * (older Safari has no canvas filters) and never fades to grey at the edges.
   */
  function softBlur(img, w, h) {
    let src = canvas(w, h);
    drawCover(src.getContext('2d'), img, 0, 0, w, h);
    // Halve step by step (like mipmaps) so every source pixel is averaged in; a single
    // 128x downscale would skip most pixels and leave blocky fragments of the cover visible.
    for (const f of [2, 4, 8, 16, 32, 64, 128]) {
      const next = canvas(Math.ceil(w / f), Math.ceil(h / f));
      const n = next.getContext('2d');
      n.imageSmoothingEnabled = true;
      n.imageSmoothingQuality = 'high';
      n.drawImage(src, 0, 0, next.width, next.height);
      src = next;
    }
    // Doubling back up in small steps approximates a Gaussian; one big upscale would look blocky.
    for (const f of [64, 32, 16, 8, 4, 2, 1]) {
      const next = canvas(Math.ceil(w / f), Math.ceil(h / f));
      const n = next.getContext('2d');
      n.imageSmoothingEnabled = true;
      n.imageSmoothingQuality = 'high';
      n.drawImage(src, 0, 0, next.width, next.height);
      src = next;
    }
    return src;
  }

  /** Expensive layers that don't change per frame are rendered once per cover. */
  function prepare(scene) {
    const blur = softBlur(scene.cover, W, H);
    const b = blur.getContext('2d');
    b.fillStyle = 'rgba(5, 6, 12, 0.5)';
    b.fillRect(0, 0, W, H);

    const disc = canvas(800, 800);
    const d = disc.getContext('2d');
    d.translate(400, 400);
    d.fillStyle = '#0b0b0f';
    d.beginPath();
    d.arc(0, 0, 400, 0, Math.PI * 2);
    d.fill();
    for (let r = 175; r < 395; r += 5) {
      d.strokeStyle = `rgba(255,255,255,${0.03 + 0.03 * Math.sin(r * 0.7)})`;
      d.lineWidth = 1.5;
      d.beginPath();
      d.arc(0, 0, r, 0, Math.PI * 2);
      d.stroke();
    }
    // Sheen
    const sheen = d.createLinearGradient(-400, -400, 400, 400);
    sheen.addColorStop(0.3, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0.10)');
    sheen.addColorStop(0.7, 'rgba(255,255,255,0)');
    d.fillStyle = sheen;
    d.beginPath();
    d.arc(0, 0, 400, 0, Math.PI * 2);
    d.fill();
    // Label = cover art
    d.save();
    d.beginPath();
    d.arc(0, 0, 165, 0, Math.PI * 2);
    d.clip();
    drawCover(d, scene.cover, -165, -165, 330, 330);
    d.restore();
    d.fillStyle = '#0b0b0f';
    d.beginPath();
    d.arc(0, 0, 12, 0, Math.PI * 2);
    d.fill();

    return { ...scene, layers: { blur, disc } };
  }

  /* ---------- text ---------- */

  function wrapWords(ctx, words, maxWidth) {
    const rows = [];
    let row = [];
    let width = 0;
    const space = ctx.measureText(' ').width;
    for (const w of words) {
      const ww = ctx.measureText(w.text).width;
      if (row.length && width + space + ww > maxWidth) {
        rows.push({ words: row, width });
        row = [];
        width = 0;
      }
      row.push({ ...w, width: ww });
      width += (row.length > 1 ? space : 0) + ww;
    }
    if (row.length) rows.push({ words: row, width });
    return { rows, space };
  }

  /** Caption line, revealed word by word with a small "pop" on each beat. */
  function drawCaption(ctx, line, t, o) {
    if (!line) return;
    const fadeOut = clamp((line.end - t) / 0.15);
    ctx.save();
    ctx.textBaseline = 'middle';
    const words = line.words.map((w) => ({ ...w, text: o.upper ? w.text.toUpperCase() : w.text }));
    // Shrink the font until the longest word fits on one row.
    let size = o.size;
    const setFont = () => { ctx.font = `${o.weight || 800} ${size}px ${FONT}`; };
    setFont();
    const longest = Math.max(...words.map((w) => ctx.measureText(w.text).width));
    if (longest > o.maxWidth) {
      size = Math.max(28, Math.floor((size * o.maxWidth) / longest));
      setFont();
    }
    o = { ...o, size };
    const { rows, space } = wrapWords(ctx, words, o.maxWidth);
    const lh = o.size * 1.18;
    const top = o.y - ((rows.length - 1) * lh) / 2;
    let latest = -1;
    words.forEach((w, i) => { if (t >= w.at) latest = i; });
    let k = 0;
    rows.forEach((row, r) => {
      let x = o.align === 'left' ? o.x : o.x - row.width / 2;
      const y = top + r * lh;
      for (const w of row.words) {
        const age = t - w.at;
        if (age >= 0) {
          const p = clamp(age / 0.14);
          const s = 0.75 + 0.25 * easeOutBack(p);
          const current = k === latest;
          ctx.save();
          ctx.globalAlpha = p * fadeOut;
          ctx.translate(x + w.width / 2, y);
          ctx.scale(s, s);
          if (current && o.highlight) {
            ctx.fillStyle = o.accent;
            roundRect(ctx, -w.width / 2 - 14, -o.size * 0.62, w.width + 28, o.size * 1.24, 14);
            ctx.fill();
            ctx.fillStyle = o.highlightText || '#000';
          } else {
            ctx.fillStyle = current ? o.accent : o.color;
          }
          if (o.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 24; }
          ctx.textAlign = 'center';
          ctx.fillText(w.text, 0, 2);
          ctx.restore();
        }
        x += w.width + space;
        k++;
      }
    });
    ctx.restore();
  }

  function drawTitle(ctx, scene, x, y, o = {}) {
    ctx.save();
    ctx.textAlign = o.align || 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = o.artistColor || 'rgba(255,255,255,0.75)';
    ctx.font = `600 ${o.artistSize || 38}px ${FONT}`;
    if (o.artistFirst !== false) {
      ctx.fillText((scene.artist || '').toUpperCase(), x, y, W - 160);
      ctx.fillStyle = o.titleColor || '#fff';
      ctx.font = `800 ${o.titleSize || 72}px ${FONT}`;
      ctx.fillText(scene.title || '', x, y + (o.titleSize || 72) + 6, W - 160);
    }
    ctx.restore();
  }

  function drawProgress(ctx, t, duration, color, y = H - 90) {
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    roundRect(ctx, 120, y, W - 240, 8, 4);
    ctx.fill();
    ctx.fillStyle = color;
    roundRect(ctx, 120, y, Math.max(8, (W - 240) * clamp(t / duration)), 8, 4);
    ctx.fill();
  }

  /* ---------- styles ---------- */

  function drawVinyl(ctx, s, t, spec) {
    const { pulse } = beatState(s.beats, t);
    ctx.drawImage(s.layers.blur, 0, 0);
    // Dark vignette at the top and bottom keeps the title and captions readable on any cover.
    const v = ctx.createLinearGradient(0, 0, 0, H);
    v.addColorStop(0, 'rgba(0,0,0,0.55)');
    v.addColorStop(0.25, 'rgba(0,0,0,0)');
    v.addColorStop(0.7, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,0.45)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, W, H);

    drawTitle(ctx, s, W / 2, 230);

    // Radial spectrum around the record.
    const cx = W / 2;
    const cy = 950;
    const bars = 96;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = s.palette.accent;
    ctx.lineCap = 'round';
    ctx.lineWidth = 12;
    for (let i = 0; i < bars; i++) {
      const v = spec[Math.floor((i < bars / 2 ? i : bars - i) * (spec.length / (bars / 2)) * 0.8)] || 0;
      const a = (i / bars) * Math.PI * 2 - Math.PI / 2;
      const r0 = 430 + pulse * 10;
      const r1 = r0 + 14 + v * 150;
      ctx.globalAlpha = 0.55 + 0.45 * v;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // The record: 33 1/3 rpm, bumping on the beat.
    const scale = 0.96 + 0.04 * pulse;
    ctx.rotate(t * ((33.333 / 60) * Math.PI * 2));
    ctx.scale(scale, scale);
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 60;
    ctx.drawImage(s.layers.disc, -400, -400);
    ctx.restore();

    const line = s.activeLine(t);
    drawCaption(ctx, line, t, { x: W / 2, y: 1590, maxWidth: W - 160, size: 76, color: '#fff', accent: s.palette.accent, shadow: true });
    drawProgress(ctx, t, s.duration, s.palette.accent);
  }

  function drawPulse(ctx, s, t, spec) {
    const { pulse, index, since } = beatState(s.beats, t);
    const bass = (spec[1] + spec[2] + spec[3]) / 3 || 0;

    // Blurred backdrop, then the full square cover with a slow zoom and a kick on every beat.
    ctx.drawImage(s.layers.blur, 0, 0);
    const zoom = 1 + 0.04 * (t / s.duration) + 0.05 * pulse;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 170, W, W);
    ctx.clip();
    drawCover(ctx, s.cover, 0, 170, W, W, zoom);
    ctx.restore();

    // Glitch slices on the first beat of every bar.
    if (index >= 0 && index % 4 === 0 && since < 0.12) {
      let seed = index * 9301 + 49297;
      const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
      for (let i = 0; i < 7; i++) {
        const y = rnd() * H;
        const h = 30 + rnd() * 140;
        const dx = (rnd() - 0.5) * 120 * (1 - since / 0.12);
        ctx.drawImage(ctx.canvas, 0, y, W, h, dx, y, W, h);
      }
      ctx.fillStyle = s.palette.accent;
      ctx.globalAlpha = 0.18 * (1 - since / 0.12);
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }

    // Readability gradient.
    const g = ctx.createLinearGradient(0, 900, 0, H);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.35, 'rgba(0,0,0,0.55)');
    g.addColorStop(1, 'rgba(0,0,0,0.85)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // Bass-driven frame.
    ctx.strokeStyle = s.palette.accent;
    ctx.globalAlpha = 0.35 + 0.65 * bass;
    ctx.lineWidth = 10 + 18 * bass;
    ctx.strokeRect(40, 40, W - 80, H - 80);
    ctx.globalAlpha = 1;

    const line = s.activeLine(t);
    drawCaption(ctx, line, t, {
      x: W / 2, y: 1420, maxWidth: W - 180, size: 96, color: '#fff', accent: s.palette.accent,
      upper: true, weight: 900, highlight: true, highlightText: s.palette.dark, shadow: false,
    });

    ctx.save();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fff';
    ctx.font = `800 64px ${FONT}`;
    ctx.fillText(s.title || '', 110, H - 230, W - 220);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = `600 40px ${FONT}`;
    ctx.fillText((s.artist || '').toUpperCase(), 110, H - 290, W - 220);
    ctx.restore();
    drawProgress(ctx, t, s.duration, s.palette.accent, H - 150);
  }

  function drawPoster(ctx, s, t, spec) {
    const { pulse } = beatState(s.beats, t);
    const g = ctx.createLinearGradient(0, 0, W * 0.4, H);
    g.addColorStop(0, s.palette.base);
    g.addColorStop(1, s.palette.dark);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // Soft accent glow that breathes with the beat (a radial gradient: cheap on phones).
    const r = 520 + 60 * pulse;
    const glow = ctx.createRadialGradient(W * 0.8, 380, 0, W * 0.8, 380, r);
    glow.addColorStop(0, s.palette.accent + '55');
    glow.addColorStop(1, s.palette.accent + '00');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    // Cover with shadow, lifting slightly on every beat.
    const size = 780;
    const x = (W - size) / 2;
    const y = 300 - 14 * pulse;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 80;
    ctx.shadowOffsetY = 30;
    roundRect(ctx, x, y, size, size, 36);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.restore();
    ctx.save();
    roundRect(ctx, x, y, size, size, 36);
    ctx.clip();
    drawCover(ctx, s.cover, x, y, size, size);
    ctx.restore();

    // Title block under the cover.
    ctx.save();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fff';
    ctx.font = `800 70px ${FONT}`;
    ctx.fillText(s.title || '', x, 1180, size);
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.font = `600 40px ${FONT}`;
    ctx.fillText(s.artist || '', x, 1240, size);
    ctx.restore();

    // Mirrored equalizer.
    const bars = 32;
    const bw = size / bars;
    for (let i = 0; i < bars; i++) {
      const v = spec[Math.floor((i / bars) * spec.length * 0.75)] || 0;
      const h = 6 + v * 100;
      ctx.fillStyle = s.palette.accent;
      ctx.globalAlpha = 0.5 + 0.5 * v;
      roundRect(ctx, x + i * bw + 3, 1415 - h, bw - 6, h * 2, Math.min(8, (bw - 6) / 2));
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    const line = s.activeLine(t);
    drawCaption(ctx, line, t, { x, y: 1650, maxWidth: size, size: 66, color: '#fff', accent: s.palette.accent, align: 'left' });
    drawProgress(ctx, t, s.duration, s.palette.accent, H - 150);
  }

  function draw(ctx, scene, t, spectrum) {
    ctx.save();
    STYLES[scene.style].draw(ctx, scene, t, spectrum);
    ctx.restore();
  }

  window.BeatRender = { W, H, STYLES, prepare, draw, beatState };
})();
