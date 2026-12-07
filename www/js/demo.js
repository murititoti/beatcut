/*
 * Demo content, generated on the fly so the repo ships no copyrighted audio or art:
 *  - a 46-second synth-pop track (intro -> build -> drop) rendered with OfflineAudioContext
 *  - a generated cover, also used when the user doesn't upload one
 */
(function () {
  'use strict';

  const BPM = 124;
  const BEAT = 60 / BPM;
  const BAR = BEAT * 4;
  const BARS = 24;
  const SR = 44100;

  // A minor - F - C - G
  const CHORDS = [
    [220.0, 261.63, 329.63],
    [174.61, 220.0, 261.63],
    [261.63, 329.63, 392.0],
    [196.0, 246.94, 293.66],
  ];
  const ROOTS = [55.0, 43.65, 65.41, 49.0];

  async function demoTrack() {
    const ctx = new OfflineAudioContext(2, Math.ceil(SR * (BARS * BAR + 1)), SR);
    const master = ctx.createDynamicsCompressor();
    master.threshold.value = -14;
    master.ratio.value = 4;
    const out = ctx.createGain();
    out.gain.value = 0.8;
    master.connect(out).connect(ctx.destination);

    const noise = ctx.createBuffer(1, SR, SR);
    const nd = noise.getChannelData(0);
    let seed = 7;
    for (let i = 0; i < nd.length; i++) nd[i] = ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;

    const env = (g, t, peak, attack, decay) => {
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    };

    const kick = (t, v = 1) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.setValueAtTime(150, t);
      o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
      env(g, t, 0.9 * v, 0.003, 0.32);
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + 0.4);
    };

    const noiseHit = (t, { hp, peak, decay }) => {
      const s = ctx.createBufferSource();
      s.buffer = noise;
      const f = ctx.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = hp;
      const g = ctx.createGain();
      env(g, t, peak, 0.002, decay);
      s.connect(f).connect(g).connect(master);
      s.start(t, (t * 0.618) % 0.5); // different slice of the noise each hit, but deterministic
      s.stop(t + decay + 0.05);
    };

    const tone = (t, freq, dur, { type = 'sawtooth', cutoff = 1200, peak = 0.12, attack = 0.01, detune = 0 }) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq;
      o.detune.value = detune;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = cutoff;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + attack);
      g.gain.setValueAtTime(peak, t + Math.max(attack, dur - 0.05));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.08);
      o.connect(f).connect(g).connect(master);
      o.start(t);
      o.stop(t + dur + 0.1);
    };

    for (let bar = 0; bar < BARS; bar++) {
      const t0 = bar * BAR;
      const c = bar % 4;
      const intro = bar < 8;
      const build = bar >= 8 && bar < 12;
      const drop = bar >= 12;

      // Pad: soft in the intro, brighter in the drop.
      for (const f of CHORDS[c]) {
        for (const d of [-8, 8]) tone(t0, f, BAR - 0.02, { cutoff: drop ? 2600 : 900, peak: intro ? 0.035 : 0.05, attack: 0.25, detune: d });
      }

      for (let b = 0; b < 4; b++) {
        const t = t0 + b * BEAT;
        if (!intro) kick(t, build ? 0.7 : 1);
        if (drop && (b === 1 || b === 3)) noiseHit(t, { hp: 1800, peak: 0.45, decay: 0.16 });
        // Hats: off-beats from the start, 8ths from the build on.
        noiseHit(t + BEAT / 2, { hp: 7500, peak: intro ? 0.05 : 0.12, decay: 0.05 });
        if (!intro) noiseHit(t, { hp: 8000, peak: 0.06, decay: 0.03 });
      }

      // Build: snare roll that speeds up into the drop.
      if (build) {
        const steps = bar === 11 ? 16 : 8;
        for (let i = 0; i < steps; i++) noiseHit(t0 + (i * BAR) / steps, { hp: 2000, peak: 0.08 + 0.2 * ((bar - 8) / 4), decay: 0.07 });
      }

      if (drop) {
        // Bass on 8ths with an octave bounce.
        for (let i = 0; i < 8; i++) tone(t0 + (i * BEAT) / 2, ROOTS[c] * (i % 2 ? 2 : 1), BEAT / 2 - 0.03, { cutoff: 520, peak: 0.22 });
        // Arpeggiated lead on 16ths.
        for (let i = 0; i < 16; i++) {
          const f = CHORDS[c][i % 3] * (i % 8 < 6 ? 2 : 4);
          tone(t0 + (i * BEAT) / 4, f, BEAT / 4 - 0.02, { type: 'square', cutoff: 3200, peak: 0.045, attack: 0.004 });
        }
      }
    }
    return ctx.startRendering();
  }

  /** Square cover art drawn from a seed string, used for the demo and as a fallback. */
  function generatedCover(title, artist, size = 1080) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    let h = 0;
    for (const ch of `${title}|${artist}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const hue = h % 360;
    const bg = g.createLinearGradient(0, 0, size, size);
    bg.addColorStop(0, `hsl(${hue}, 70%, 14%)`);
    bg.addColorStop(1, `hsl(${(hue + 50) % 360}, 75%, 32%)`);
    g.fillStyle = bg;
    g.fillRect(0, 0, size, size);

    // Sun + horizon lines, synthwave style.
    const sun = g.createLinearGradient(0, size * 0.2, 0, size * 0.62);
    sun.addColorStop(0, `hsl(${(hue + 320) % 360}, 95%, 66%)`);
    sun.addColorStop(1, `hsl(${(hue + 20) % 360}, 95%, 58%)`);
    g.fillStyle = sun;
    g.beginPath();
    g.arc(size / 2, size * 0.5, size * 0.27, Math.PI, 0);
    g.fill();
    g.fillStyle = bg;
    for (let i = 0; i < 6; i++) g.fillRect(0, size * (0.39 + i * 0.022), size, 4 + i * 2.2);
    g.strokeStyle = `hsla(${(hue + 320) % 360}, 95%, 70%, 0.55)`;
    g.lineWidth = 2;
    for (let i = 0; i < 9; i++) {
      const y = size * 0.5 + Math.pow(i / 8, 1.8) * size * 0.5;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(size, y);
      g.stroke();
    }
    for (let i = -8; i <= 8; i++) {
      g.beginPath();
      g.moveTo(size / 2 + i * size * 0.02, size * 0.5);
      g.lineTo(size / 2 + i * size * 0.16, size);
      g.stroke();
    }

    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.font = `800 ${size * 0.085}px system-ui, "Segoe UI", sans-serif`;
    g.fillText(String(title || 'Untitled').toUpperCase(), size / 2, size * 0.16, size * 0.9);
    g.font = `600 ${size * 0.04}px system-ui, "Segoe UI", sans-serif`;
    g.globalAlpha = 0.8;
    g.fillText(String(artist || '').toUpperCase(), size / 2, size * 0.22, size * 0.9);
    return c;
  }

  window.BeatDemo = {
    demoTrack,
    generatedCover,
    meta: {
      title: 'Midnight Signal',
      artist: 'Beatcut Demo',
      captions: 'lights go down, the city wakes\nwe run on neon, no brakes\nturn it up and let it ring\nmidnight signal, everything',
    },
  };
})();
