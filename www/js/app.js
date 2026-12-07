/* Beatcut UI: load a song, analyze it in a worker, preview and export clips. */
/* global BeatAudio, BeatCaptions, BeatColor, BeatRender, BeatDemo */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const MAX_AUDIO_BYTES = 80 * 1024 * 1024;
  const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
  const SPECTRUM_BINS = 64;

  const state = {
    audio: null,      // AudioBuffer
    analysis: null,   // { bpm, beats, hook, overview, duration }
    start: 0,
    clipSeconds: 15,
    style: 'vinyl',
    cover: null,      // square canvas
    userCover: false,
    palette: null,
    layers: null,
    playing: null,    // { source, analyser, startedAt }
    exporting: false,
  };

  let ctx = null;
  const audioCtx = () => (ctx ||= new AudioContext());
  const preview = $('preview');
  const pctx = preview.getContext('2d');

  /* ---------- analysis in a worker ---------- */

  const worker = new Worker('js/worker.js');
  let jobId = 0;
  const pending = new Map();
  worker.onmessage = (e) => {
    const job = pending.get(e.data.id);
    if (!job) return;
    pending.delete(e.data.id);
    e.data.error ? job.reject(new Error(e.data.error)) : job.resolve(e.data.result);
  };
  function analyzeInWorker(buffer, clipSeconds) {
    const id = ++jobId;
    const channels = [];
    for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) channels.push(buffer.getChannelData(c).slice());
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, channels, sampleRate: buffer.sampleRate, clipSeconds }, channels.map((c) => c.buffer));
    });
  }

  /* ---------- loading ---------- */

  let loadId = 0;
  async function loadSong(arrayBuffer, name) {
    if (state.exporting) return status('Wait for the export to finish first.');
    stop();
    status(`Reading ${name}…`);
    $('songName').textContent = name;
    let buffer;
    try {
      // An OfflineAudioContext can decode before the user has tapped anything (autoplay rules).
      buffer = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(arrayBuffer);
    } catch {
      status("Couldn't read that file. Try an MP3, WAV or M4A.");
      return;
    }
    status('Finding the tempo, the beats and the best part…');
    const t0 = performance.now();
    const load = ++loadId;
    let analysis;
    try {
      analysis = await analyzeInWorker(buffer, state.clipSeconds);
    } catch {
      status("Couldn't analyze that file.");
      return;
    }
    if (load !== loadId) return; // another song was dropped in meanwhile; it wins
    if (state.exporting) return status('Wait for the export to finish first.');
    stop();
    state.audio = buffer;
    state.analysis = analysis;
    state.start = analysis.hook.start;
    status(`Analyzed ${fmt(buffer.duration)} of audio in ${Math.round(performance.now() - t0)} ms.`);
    $('songName').textContent = name;
    for (const id of ['clipStep', 'detailsStep', 'exportStep', 'playBtn']) $(id).hidden = false;
    $('empty').hidden = true;
    const firstSong = document.body.classList.contains('no-song');
    document.body.classList.remove('no-song');
    // On phones the preview sits above the controls: bring it into view the first time.
    if (firstSong && matchMedia('(max-width: 860px)').matches) $('preview').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (!state.userCover) setCover(BeatDemo.generatedCover($('title').value, $('artist').value), false);
    refresh();
  }

  async function loadFile(file) {
    if (!file) return;
    if (file.size > MAX_AUDIO_BYTES) return status('That file is over 80 MB. Try a shorter or compressed version.');
    if (!$('title').value) $('title').value = file.name.replace(/\.[^.]+$/, '').slice(0, 40);
    loadSong(await file.arrayBuffer(), file.name);
  }

  async function loadDemo() {
    if (state.exporting) return;
    const m = BeatDemo.meta;
    $('title').value = m.title;
    $('artist').value = m.artist;
    $('captions').value = m.captions;
    state.userCover = false;
    status('Synthesizing the demo track…');
    const buffer = await BeatDemo.demoTrack();
    // Re-encode as WAV so the demo goes through exactly the same path as an uploaded file.
    await loadSong(toWav(buffer), 'Demo track (generated in your browser)');
  }

  function toWav(buffer) {
    const ch = Math.min(2, buffer.numberOfChannels);
    const len = buffer.length;
    const data = new DataView(new ArrayBuffer(44 + len * ch * 2));
    const str = (o, s) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
    str(0, 'RIFF'); data.setUint32(4, 36 + len * ch * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true);
    data.setUint32(24, buffer.sampleRate, true); data.setUint32(28, buffer.sampleRate * ch * 2, true);
    data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true); str(36, 'data'); data.setUint32(40, len * ch * 2, true);
    const chans = Array.from({ length: ch }, (_, c) => buffer.getChannelData(c));
    let o = 44;
    for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++, o += 2) data.setInt16(o, Math.max(-1, Math.min(1, chans[c][i])) * 32767, true);
    return data.buffer;
  }

  async function loadCover(file) {
    if (!file || !file.type.startsWith('image/')) return;
    if (file.size > MAX_IMAGE_BYTES) return status('That image is over 25 MB.');
    try {
      const bmp = await createImageBitmap(file);
      const size = 1080;
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const s = Math.min(bmp.width, bmp.height);
      c.getContext('2d').drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
      bmp.close();
      setCover(c, true);
      refresh();
    } catch {
      status("Couldn't read that image.");
    }
  }

  function setCover(canvas, fromUser) {
    state.cover = canvas;
    state.userCover = fromUser;
    const small = document.createElement('canvas');
    small.width = small.height = 64;
    const sctx = small.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(canvas, 0, 0, 64, 64);
    state.palette = BeatColor.palette(sctx.getImageData(0, 0, 64, 64).data);
    state.layers = BeatRender.prepare({ cover: canvas }).layers;
    document.documentElement.style.setProperty('--accent', state.palette.accent);
    $('swatches').replaceChildren(...[state.palette.dark, state.palette.base, state.palette.accent, state.palette.light].map((hex) => {
      const s = document.createElement('span');
      s.style.background = hex;
      s.title = hex;
      return s;
    }));
  }

  /* ---------- scene ---------- */

  function clipRange() {
    const dur = state.audio.duration;
    const len = Math.min(state.clipSeconds, dur);
    const start = Math.max(0, Math.min(state.start, dur - len));
    return { start, end: start + len };
  }

  function buildScene(style = state.style) {
    const { start, end } = clipRange();
    const beats = state.analysis.beats;
    const lines = BeatCaptions.schedule(BeatCaptions.splitLines($('captions').value), { start, end, beats });
    return {
      style,
      cover: state.cover,
      layers: state.layers,
      palette: state.palette,
      title: $('title').value.trim(),
      artist: $('artist').value.trim(),
      duration: end - start,
      beats: beats.filter((b) => b >= start && b < end).map((b) => b - start),
      activeLine: (t) => BeatCaptions.activeLine(lines, t),
    };
  }

  /** A believable, static spectrum for still frames (thumbnails, paused preview). */
  const IDLE_SPECTRUM = Float32Array.from({ length: SPECTRUM_BINS }, (_, i) =>
    Math.max(0, 0.85 * Math.exp(-i / 22) + 0.18 * Math.sin(i * 1.7) * Math.exp(-i / 40)));

  function idleTime(scene) {
    // A moment where the first caption is fully on screen.
    const first = scene.activeLine(0);
    const last = first && first.words[first.words.length - 1];
    return Math.min(scene.duration * 0.9, last ? last.at + 0.3 : 1.2);
  }

  function drawStill() {
    if (!state.analysis || state.playing || state.exporting) return;
    const scene = buildScene();
    BeatRender.draw(pctx, scene, idleTime(scene), IDLE_SPECTRUM);
  }

  const thumb = document.createElement('canvas');
  thumb.width = BeatRender.W;
  thumb.height = BeatRender.H;
  function drawThumbs() {
    if (!state.analysis) return;
    const tctx = thumb.getContext('2d');
    for (const btn of $('styles').children) {
      const scene = buildScene(btn.dataset.style);
      BeatRender.draw(tctx, scene, idleTime(scene), IDLE_SPECTRUM);
      const c = btn.querySelector('canvas');
      c.getContext('2d').drawImage(thumb, 0, 0, c.width, c.height);
    }
  }

  let refreshTimer = 0;
  function refresh() {
    if (!state.analysis) return;
    const { start, end } = clipRange();
    $('bpm').textContent = state.analysis.bpm ? `${Math.round(state.analysis.bpm)} BPM` : '–';
    $('range').textContent = `${fmt(start)}–${fmt(end)}`;
    wave.setAttribute('aria-valuemin', '0');
    wave.setAttribute('aria-valuemax', String(Math.round(state.analysis.duration)));
    wave.setAttribute('aria-valuenow', String(Math.round(start)));
    wave.setAttribute('aria-valuetext', `Clip from ${fmt(start)} to ${fmt(end)}`);
    drawWave();
    drawStill();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(drawThumbs, 150);
  }

  /* ---------- waveform ---------- */

  const wave = $('wave');
  function drawWave() {
    const w = wave.getContext('2d');
    const { overview, duration, hook } = state.analysis;
    const { start, end } = clipRange();
    const W = wave.width;
    const H = wave.height;
    w.clearRect(0, 0, W, H);
    const accent = state.palette ? state.palette.accent : '#ff3d81';
    const x0 = (start / duration) * W;
    const x1 = (end / duration) * W;
    w.fillStyle = accent + '2a';
    w.fillRect(x0, 0, x1 - x0, H);
    const bw = W / overview.length;
    for (let i = 0; i < overview.length; i++) {
      const x = i * bw;
      const h = Math.max(2, overview[i] * (H - 16));
      w.fillStyle = x >= x0 && x <= x1 ? accent : '#4a5068';
      w.fillRect(x, (H - h) / 2, Math.max(1, bw - 1), h);
    }
    w.fillStyle = accent;
    w.fillRect(x0, 0, 3, H);
    w.fillRect(x1 - 3, 0, 3, H);
    // Marker for the auto-detected hook if the user moved away from it.
    if (Math.abs(hook.start - start) > 0.05) {
      const hx = (hook.start / duration) * W;
      w.fillStyle = '#ffffffaa';
      w.beginPath();
      w.moveTo(hx - 7, 0); w.lineTo(hx + 7, 0); w.lineTo(hx, 10); w.fill();
    }
    if (state.playing) {
      const t = audioCtx().currentTime - state.playing.startedAt;
      const px = ((start + t) / duration) * W;
      w.fillStyle = '#fff';
      w.fillRect(px, 0, 2, H);
    }
  }

  /** Move the clip so it is centered on a point of the waveform (mouse, touch or pen). */
  function moveClipTo(clientX) {
    const r = wave.getBoundingClientRect();
    const t = ((clientX - r.left) / r.width) * state.analysis.duration - state.clipSeconds / 2;
    const next = BeatAudio.snapToBar(state.analysis.beats, Math.max(0, t), state.analysis.barPhase);
    if (Math.abs(next - state.start) < 1e-3) return;
    state.start = next;
    refresh();
  }

  let dragging = false;
  wave.addEventListener('pointerdown', (e) => {
    if (!state.analysis || state.exporting) return;
    dragging = true;
    try { wave.setPointerCapture(e.pointerId); } catch { /* pointer already gone: the drag still works without capture */ }
    moveClipTo(e.clientX);
  });
  wave.addEventListener('pointermove', (e) => { if (dragging) moveClipTo(e.clientX); });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    restartIfPlaying();
  };
  wave.addEventListener('pointerup', endDrag);
  wave.addEventListener('pointercancel', endDrag);

  // Keyboard: arrows move the clip by one bar, Home/End jump to the ends.
  wave.addEventListener('keydown', (e) => {
    if (!state.analysis || state.exporting) return;
    const bars = BeatAudio.barStarts(state.analysis.beats, state.analysis.barPhase);
    if (!bars.length) return;
    const i = bars.findIndex((b) => b >= state.start - 1e-3);
    const cur = i === -1 ? bars.length - 1 : i;
    const moves = { ArrowRight: cur + 1, ArrowLeft: cur - 1, Home: 0, End: bars.length - 1 };
    if (!(e.key in moves)) return;
    e.preventDefault();
    state.start = bars[Math.max(0, Math.min(bars.length - 1, moves[e.key]))];
    restartIfPlaying();
    refresh();
  });

  /* ---------- playback ---------- */

  function spectrumFrom(analyser, out) {
    const raw = (analyser.raw ||= new Uint8Array(analyser.frequencyBinCount));
    analyser.getByteFrequencyData(raw);
    const nyquist = audioCtx().sampleRate / 2;
    for (let i = 0; i < SPECTRUM_BINS; i++) {
      // Log-spaced bands from 30 Hz to 12 kHz, like the ear hears them.
      const f0 = 30 * Math.pow(400, i / SPECTRUM_BINS);
      const f1 = 30 * Math.pow(400, (i + 1) / SPECTRUM_BINS);
      const a = Math.floor((f0 / nyquist) * raw.length);
      const b = Math.max(a + 1, Math.floor((f1 / nyquist) * raw.length));
      let s = 0;
      for (let k = a; k < b; k++) s += raw[k];
      const v = s / (b - a) / 255;
      out[i] = Math.pow(Math.max(0, (v - 0.3) / 0.7), 1.3);
    }
    return out;
  }

  /** Plays the clip through an analyser into `destination`, calling onFrame(t, spectrum) every frame. */
  function startClip(destination, onFrame, onEnd) {
    const ac = audioCtx();
    const { start, end } = clipRange();
    const source = ac.createBufferSource();
    source.buffer = state.audio;
    const analyser = ac.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.6;
    const fade = ac.createGain();
    const startedAt = ac.currentTime + 0.05;
    const len = end - start;
    fade.gain.setValueAtTime(0, startedAt);
    fade.gain.linearRampToValueAtTime(1, startedAt + 0.03);
    fade.gain.setValueAtTime(1, startedAt + len - 0.25);
    fade.gain.linearRampToValueAtTime(0, startedAt + len);
    source.connect(fade).connect(analyser).connect(destination);
    source.start(startedAt, start, len);
    const spec = new Float32Array(SPECTRUM_BINS);
    const run = { source, analyser, startedAt, raf: 0, done: false };
    const tick = () => {
      if (run.done) return;
      const t = Math.max(0, ac.currentTime - startedAt);
      onFrame(Math.min(t, len), spectrumFrom(analyser, spec));
      run.raf = requestAnimationFrame(tick);
    };
    source.onended = () => {
      run.done = true;
      cancelAnimationFrame(run.raf);
      onEnd();
    };
    tick();
    return run;
  }

  function play() {
    if (!state.analysis || state.exporting) return;
    audioCtx().resume();
    const scene = buildScene();
    state.playing = startClip(audioCtx().destination, (t, spec) => {
      BeatRender.draw(pctx, scene, t, spec);
      drawWave();
    }, () => {
      state.playing = null;
      setPlayIcon(false);
      refresh();
    });
    setPlayIcon(true);
  }

  function stop() {
    if (!state.playing) return;
    const p = state.playing;
    state.playing = null;
    p.source.onended = null;
    p.done = true;
    cancelAnimationFrame(p.raf);
    try { p.source.stop(); } catch { /* already stopped */ }
    setPlayIcon(false);
    refresh();
  }

  function restartIfPlaying() {
    if (state.playing) { stop(); play(); }
  }

  function setPlayIcon(playing) {
    $('playIcon').setAttribute('d', playing ? 'M7 5h4v14H7zM13 5h4v14h-4z' : 'M8 5v14l11-7z');
    $('playBtn').setAttribute('aria-label', playing ? 'Pause preview' : 'Play preview');
  }

  /* ---------- export ---------- */

  function pickMime() {
    const options = [
      'video/mp4;codecs=avc1.640028,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm',
    ];
    return options.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  }

  function slug(s) {
    return s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'clip';
  }

  /**
   * Records the canvas + audio in real time with MediaRecorder.
   * Real time keeps audio and video perfectly in sync and needs no encoder library.
   */
  function recordClip(style, label) {
    return new Promise((resolve, reject) => {
      const mime = pickMime();
      if (!mime) return reject(new Error('This browser cannot record video. Try Chrome, Edge or Safari.'));
      const ac = audioCtx();
      const dest = ac.createMediaStreamDestination();
      const video = preview.captureStream(30);
      const stream = new MediaStream([...video.getVideoTracks(), ...dest.stream.getAudioTracks()]);
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 192_000 });
      const chunks = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        resolve({ blob: new Blob(chunks, { type: mime.split(';')[0] }), ext: mime.startsWith('video/mp4') ? 'mp4' : 'webm' });
      };
      rec.onerror = (e) => reject(e.error || new Error('Recording failed.'));

      const scene = buildScene(style);
      const bar = $('progress').firstElementChild;
      rec.start(250);
      startClip(dest, (t, spec) => {
        BeatRender.draw(pctx, scene, t, spec);
        bar.style.width = `${(t / scene.duration) * 100}%`;
        status(`${label}: ${Math.round((t / scene.duration) * 100)}%. Keep this tab in front and the screen on.`);
      }, () => setTimeout(() => rec.stop(), 120));
    });
  }

  async function exportStyles(styles) {
    if (!state.analysis || state.exporting) return;
    stop();
    await audioCtx().resume();
    state.exporting = true;
    hiddenDuringExport = document.hidden;
    setLocked(true);
    $('progress').hidden = false;
    // On phones, show the clip being recorded instead of the export buttons.
    if (matchMedia('(max-width: 860px)').matches) $('preview').scrollIntoView({ behavior: 'smooth', block: 'start' });
    const base = slug(`${$('artist').value} ${$('title').value}`);
    try {
      for (const [i, style] of styles.entries()) {
        const label = styles.length > 1 ? `Recording ${BeatRender.STYLES[style].name} (${i + 1}/${styles.length})` : 'Recording';
        const { blob, ext } = await recordClip(style, label);
        download(blob, `${base}-${style}.${ext}`);
      }
      status(hiddenDuringExport
        ? 'Saved, but the tab was hidden while recording, so the video may have frozen frames. Export again with the tab in front.'
        : `Done. ${styles.length > 1 ? `${styles.length} clips` : 'Your clip'} downloaded.`);
    } catch (err) {
      status(err.message || 'Export failed.');
    } finally {
      state.exporting = false;
      setLocked(false);
      $('progress').hidden = true;
      refresh();
    }
  }

  // Browsers pause rendering in background tabs (and when a phone screen locks), which would freeze the video.
  let hiddenDuringExport = false;
  document.addEventListener('visibilitychange', () => { if (state.exporting && document.hidden) hiddenDuringExport = true; });

  /** Controls that would change the clip are locked while recording. */
  function setLocked(locked) {
    for (const id of ['exportBtn', 'exportAllBtn', 'length', 'demoBtn', 'playBtn', 'audioInput', 'coverInput']) $(id).disabled = locked;
    document.body.classList.toggle('locked', locked);
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  /* ---------- small helpers ---------- */

  function fmt(sec) {
    const s = Math.max(0, Math.round(sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function status(msg) {
    $('status').textContent = msg;
    if (!$('exportStep').hidden) return;
    $('songName').textContent = msg;
  }

  /* ---------- wiring ---------- */

  function buildStylePicker() {
    for (const [key, s] of Object.entries(BeatRender.STYLES)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'style-btn';
      btn.dataset.style = key;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(key === state.style));
      const c = document.createElement('canvas');
      c.width = 180;
      c.height = 320;
      const name = document.createElement('span');
      name.textContent = s.name;
      btn.append(c, name);
      btn.addEventListener('click', () => {
        state.style = key;
        for (const b of $('styles').children) b.setAttribute('aria-checked', String(b === btn));
        restartIfPlaying();
        refresh();
      });
      $('styles').append(btn);
    }
  }

  function init() {
    buildStylePicker();
    if (matchMedia('(hover: none) and (pointer: coarse)').matches) $('songName').textContent = 'Tap to choose a song';
    const params = new URLSearchParams(location.search);
    if (BeatRender.STYLES[params.get('style')]) {
      state.style = params.get('style');
      for (const b of $('styles').children) b.setAttribute('aria-checked', String(b.dataset.style === state.style));
    }

    $('audioInput').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
    $('coverInput').addEventListener('change', (e) => { loadCover(e.target.files[0]); e.target.value = ''; });
    $('demoBtn').addEventListener('click', loadDemo);
    $('playBtn').addEventListener('click', () => (state.playing ? stop() : play()));
    $('autoBtn').addEventListener('click', () => { state.start = state.analysis.hook.start; restartIfPlaying(); refresh(); });
    $('exportBtn').addEventListener('click', () => exportStyles([state.style]));
    $('exportAllBtn').addEventListener('click', () => exportStyles(Object.keys(BeatRender.STYLES)));
    $('length').addEventListener('change', async (e) => {
      if (!state.audio || state.exporting) return;
      state.clipSeconds = Number(e.target.value);
      stop();
      const audio = state.audio;
      const analysis = await analyzeInWorker(audio, state.clipSeconds);
      if (state.audio !== audio) return; // a different song was loaded meanwhile
      state.analysis = analysis;
      state.start = analysis.hook.start;
      refresh();
    });
    let coverTimer = 0;
    for (const id of ['title', 'artist', 'captions']) {
      $(id).addEventListener('input', () => {
        // The generated cover shows the title; rebuilding it is heavy, so wait until typing pauses.
        if (!state.userCover && state.analysis && id !== 'captions') {
          clearTimeout(coverTimer);
          coverTimer = setTimeout(() => {
            if (state.userCover || state.exporting) return;
            setCover(BeatDemo.generatedCover($('title').value, $('artist').value), false);
            refresh();
          }, 350);
        }
        refresh();
      });
    }

    const drop = $('dropZone');
    for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
    for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(f.name));
      if (file) loadFile(file);
    });
    // Dropping an image anywhere sets the cover.
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => {
      if (drop.contains(e.target)) return;
      e.preventDefault();
      const img = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
      if (img) loadCover(img);
    });

    document.addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || /INPUT|TEXTAREA|SELECT|BUTTON/.test(e.target.tagName)) return;
      e.preventDefault();
      state.playing ? stop() : play();
    });

    if (params.has('demo')) loadDemo();
  }

  init();
})();
