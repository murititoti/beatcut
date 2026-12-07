/* Beatcut UI: load a song, analyze it in a worker, cut clips to it, subtitle, preview and export. */
/* global BeatAudio, BeatCaptions, BeatColor, BeatMontage, BeatRender, BeatDemo */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const MAX_AUDIO_BYTES = 80 * 1024 * 1024;
  const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
  const MAX_CLIPS = 12;
  const MAX_SOUND_DECODE_BYTES = 400 * 1024 * 1024; // bigger videos are used without their own sound
  const SOUND_RATE = 44100;
  const SPECTRUM_BINS = 64;

  const state = {
    audio: null,      // AudioBuffer
    analysis: null,   // { bpm, beats, hook, overview, duration, barPhase }
    start: 0,
    clipSeconds: 15,
    visual: 'cover',  // 'cover' | 'clips'
    style: 'vinyl',
    cover: null,      // square canvas
    userCover: false,
    palette: null,
    clipPalette: null,
    layers: null,
    clips: [],        // { id, name, kind: 'video'|'image', el, url, duration, audio, thumb }
    cut: 'bar',
    cutTouched: false,
    fill: false,
    musicVol: 1,
    clipVol: 0,
    volTouched: false,
    subs: 'song',     // 'none' | 'song' | 'voice': exactly one source of subtitles
    timing: { song: null, voice: null },
    playing: null,    // { source, voice, analyser, startedAt }
    exporting: false,
    transcribing: false,
  };

  let ctx = null;
  const audioCtx = () => (ctx ||= new AudioContext());
  const preview = $('preview');
  const pctx = preview.getContext('2d');
  const hold = document.createElement('canvas'); // last good picture of the clips, shown while a video seeks
  hold.width = BeatRender.W;
  hold.height = BeatRender.H;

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

  /* ---------- loading the song ---------- */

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
    state.timing.song = null; // recognized lyrics belonged to the previous song
    status(`Analyzed ${fmt(buffer.duration)} of audio in ${Math.round(performance.now() - t0)} ms.`);
    $('songName').textContent = name;
    for (const id of ['clipStep', 'detailsStep', 'subsStep', 'exportStep', 'playBtn']) $(id).hidden = false;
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

  function paletteOf(drawable, w, h) {
    const small = document.createElement('canvas');
    small.width = small.height = 64;
    const sctx = small.getContext('2d', { willReadFrequently: true });
    const s = Math.min(w, h);
    sctx.drawImage(drawable, (w - s) / 2, (h - s) / 2, s, s, 0, 0, 64, 64);
    return BeatColor.palette(sctx.getImageData(0, 0, 64, 64).data);
  }

  function setCover(canvas, fromUser) {
    state.cover = canvas;
    state.userCover = fromUser;
    state.palette = paletteOf(canvas, canvas.width, canvas.height);
    state.layers = BeatRender.prepare({ cover: canvas }).layers;
    applyTheme();
    $('swatches').replaceChildren(...[state.palette.dark, state.palette.base, state.palette.accent, state.palette.light].map((hex) => {
      const s = document.createElement('span');
      s.style.background = hex;
      s.title = hex;
      return s;
    }));
  }

  /** The palette in use: the cover's, or the first clip's when the video shows clips. */
  function activePalette() {
    return (state.visual === 'clips' && state.clipPalette) || state.palette;
  }

  function applyTheme() {
    const p = activePalette();
    if (p) document.documentElement.style.setProperty('--accent', p.accent);
  }

  /* ---------- the user's clips ---------- */

  let clipSeq = 0;
  const isImageFile = (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|avif|heic)$/i.test(f.name);
  const isVideoFile = (f) => f.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|3gp)$/i.test(f.name);

  async function addClips(files) {
    if (state.exporting) return;
    const list = [...files].filter((f) => isImageFile(f) || isVideoFile(f));
    if (!list.length) return clipStatus('Those files are not videos or photos.');
    let failed = 0;
    for (const file of list) {
      if (state.clips.length >= MAX_CLIPS) { clipStatus(`That's the maximum of ${MAX_CLIPS} clips.`); break; }
      clipStatus(`Adding ${file.name}…`);
      try {
        const clip = isVideoFile(file) && !isImageFile(file) ? await loadVideoClip(file) : await loadPhotoClip(file);
        state.clips.push(clip);
        clipsChanged();
      } catch {
        failed++;
      }
    }
    const total = state.clips.length;
    clipStatus(failed
      ? `${failed === 1 ? 'One file' : `${failed} files`} couldn't be opened by this browser. MP4 (H.264) and JPG work everywhere.`
      : total ? `${total} clip${total === 1 ? '' : 's'}, cut on the beat. Drag the song's waveform to change the part used.` : '');
  }

  async function loadPhotoClip(file) {
    if (file.size > MAX_IMAGE_BYTES) throw new Error('too big');
    const bmp = await createImageBitmap(file);
    // Large photos are scaled down: the video is 1080x1920 anyway, and phones have little memory.
    const scale = Math.min(1, 2160 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return { id: ++clipSeq, name: file.name, kind: 'image', el: c, duration: Infinity, audio: null, thumb: thumbOf(c, c.width, c.height) };
  }

  function loadVideoClip(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const v = document.createElement('video');
      v.muted = true;
      v.defaultMuted = true;
      v.playsInline = true;
      v.setAttribute('playsinline', '');
      v.preload = 'auto';
      $('videoPool').append(v);
      let settled = false;
      const fail = () => {
        if (settled) return;
        settled = true;
        v.remove();
        URL.revokeObjectURL(url);
        reject(new Error('unreadable video'));
      };
      const timer = setTimeout(fail, 20000);
      v.onerror = fail;
      v.onloadeddata = async () => {
        v.onloadeddata = null;
        try {
          await knownDuration(v);
          if (!(v.duration > 0) || !v.videoWidth) throw new Error('no picture');
          // A frame a little in avoids the black first frame many phone videos start with.
          await seekTo(v, Math.min(0.5, v.duration / 3));
          const thumb = thumbOf(v, v.videoWidth, v.videoHeight);
          await seekTo(v, 0);
          const audio = await soundOf(file);
          clearTimeout(timer);
          if (settled) return;
          settled = true;
          v.onerror = null;
          v.addEventListener('seeked', scheduleStill);
          resolve({ id: ++clipSeq, name: file.name, kind: 'video', el: v, url, duration: v.duration, audio, thumb });
        } catch {
          clearTimeout(timer);
          fail();
        }
      };
      v.src = url;
    });
  }

  /** Videos recorded in a browser often report an infinite duration until the end has been seen once. */
  function knownDuration(v) {
    if (Number.isFinite(v.duration)) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        if (!Number.isFinite(v.duration)) return;
        v.removeEventListener('durationchange', done);
        v.removeEventListener('timeupdate', done);
        resolve();
      };
      v.addEventListener('durationchange', done);
      v.addEventListener('timeupdate', done);
      v.currentTime = 1e7;
    });
  }

  function seekTo(v, t) {
    return new Promise((resolve) => {
      if (Math.abs(v.currentTime - t) < 0.01 && v.readyState >= 2) return resolve();
      const done = () => { v.removeEventListener('seeked', done); resolve(); };
      v.addEventListener('seeked', done);
      v.currentTime = t;
      setTimeout(done, 3000);
    });
  }

  function thumbOf(drawable, w, h) {
    const c = document.createElement('canvas');
    c.width = 80;
    c.height = 112;
    const s = Math.max(80 / w, 112 / h);
    c.getContext('2d').drawImage(drawable, (80 - w * s) / 2, (112 - h * s) / 2, w * s, h * s);
    return c.toDataURL('image/jpeg', 0.7);
  }

  /** The clip's own sound as mono samples, or null if it has none (or is too big to decode). */
  async function soundOf(file) {
    if (file.size > MAX_SOUND_DECODE_BYTES) return null;
    try {
      const buf = await new OfflineAudioContext(1, 1, SOUND_RATE).decodeAudioData(await file.arrayBuffer());
      const out = new Float32Array(buf.length);
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < out.length; i++) out[i] += d[i] / buf.numberOfChannels;
      }
      let peak = 0;
      for (let i = 0; i < out.length; i += 64) peak = Math.max(peak, Math.abs(out[i]));
      return peak > 0.001 ? out : null;
    } catch {
      return null; // no audio track
    }
  }

  function removeClip(i) {
    const [clip] = state.clips.splice(i, 1);
    if (clip.kind === 'video') {
      clip.el.pause();
      clip.el.removeAttribute('src');
      clip.el.load();
      clip.el.remove();
      URL.revokeObjectURL(clip.url);
    }
    clipsChanged();
  }

  function moveClip(i, d) {
    const j = i + d;
    if (j < 0 || j >= state.clips.length) return;
    [state.clips[i], state.clips[j]] = [state.clips[j], state.clips[i]];
    clipsChanged();
  }

  function clipsChanged() {
    stop();
    if (!state.clips.length) hold.ready = false;
    const first = state.clips[0];
    const p = first ? paletteOf(first.el, first.el.videoWidth || first.el.width, first.el.videoHeight || first.el.height) : null;
    // The accent sits behind white text in the UI and the video; a pale one would make that text vanish.
    state.clipPalette = p && BeatColor.contrast(BeatColor.hexToRgb(p.accent), [255, 255, 255]) >= 2.4 ? p : null;
    applyTheme();
    renderClipList();
    updateSubsUI();
    refresh();
  }

  function renderClipList() {
    const n = state.clips.length;
    $('clipList').replaceChildren(...state.clips.map((c, i) => {
      const li = document.createElement('li');
      const img = document.createElement('img');
      img.src = c.thumb;
      img.alt = '';
      const info = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = c.name;
      const meta = document.createElement('small');
      meta.textContent = c.kind === 'image' ? 'Photo' : `${fmt(c.duration)}${c.audio ? '' : ' · no sound'}`;
      info.append(name, meta);
      const tools = document.createElement('div');
      tools.className = 'clip-tools';
      const tool = (label, text, onClick, disabled) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.setAttribute('aria-label', `${label} ${c.name}`);
        b.disabled = disabled || state.exporting;
        b.addEventListener('click', onClick);
        return b;
      };
      tools.append(
        tool('Move up', '↑', () => moveClip(i, -1), i === 0),
        tool('Move down', '↓', () => moveClip(i, 1), i === n - 1),
        tool('Remove', '✕', () => removeClip(i), false),
      );
      li.append(img, info, tools);
      return li;
    }));
  }

  function clipStatus(msg) {
    $('clipStatus').textContent = msg;
  }

  /* ---------- montage ---------- */

  let montageCache = { key: '', segments: [] };
  function montage() {
    const { start, end } = clipRange();
    const key = [start.toFixed(3), end.toFixed(3), state.cut, ...state.clips.map((c) => c.id)].join('|');
    if (montageCache.key === key) return montageCache.segments;
    const rel = (list) => list.filter((b) => b >= start - 1e-6 && b < end).map((b) => b - start);
    const beats = rel(state.analysis.beats);
    const bars = rel(BeatAudio.barStarts(state.analysis.beats, state.analysis.barPhase));
    const segments = BeatMontage.plan(state.clips, { duration: end - start, beats, bars, cut: state.cut });
    montageCache = { key, segments };
    return segments;
  }

  let soundCache = { key: '', buffer: null };
  /** The clips' own sound, cut like the picture (null when no clip has sound). */
  function clipSound() {
    if (!state.clips.some((c) => c.audio)) return null;
    const segments = montage();
    if (soundCache.key === montageCache.key) return soundCache.buffer;
    const { start, end } = clipRange();
    const data = BeatMontage.assembleSound(segments, state.clips.map((c) => c.audio), SOUND_RATE, end - start);
    const buffer = audioCtx().createBuffer(1, Math.max(1, data.length), SOUND_RATE);
    buffer.copyToChannel(data, 0);
    soundCache = { key: montageCache.key, buffer };
    return buffer;
  }

  /**
   * Returns what to show at time t, and keeps the video elements in step:
   * the current clip plays (or is parked on the right frame when paused) and
   * the next clip is already seeked to where it will start, so cuts are instant.
   */
  function frameSource(segments, live) {
    return (t) => {
      if (!segments.length) return null;
      const i = BeatMontage.segmentAt(segments, t);
      const seg = segments[i];
      const clip = state.clips[seg.clip];
      if (!clip) return null;
      if (clip.kind === 'video') {
        const v = clip.el;
        const want = BeatMontage.sourceTime(seg, t, clip.duration);
        if (live) {
          if (!v.seeking && Math.abs(v.currentTime - want) > 0.25) v.currentTime = want;
          if (v.paused) v.play().catch(() => { /* shown paused; the hold frame covers it */ });
        } else {
          if (!v.paused) v.pause();
          if (!v.seeking && Math.abs(v.currentTime - want) > 0.05) v.currentTime = want;
        }
      }
      const next = segments[i + 1];
      state.clips.forEach((c, k) => {
        if (c.kind !== 'video' || k === seg.clip) return;
        if (!c.el.paused) c.el.pause();
        if (next && next.clip === k && !c.el.seeking && Math.abs(c.el.currentTime - next.from) > 0.05) c.el.currentTime = next.from;
      });
      const ready = clip.kind === 'image' || clip.el.readyState >= 2;
      return { img: ready ? clip.el : null, segIndex: i, segStart: seg.start, still: clip.kind === 'image' };
    };
  }

  function pauseVideos() {
    for (const c of state.clips) if (c.kind === 'video' && !c.el.paused) c.el.pause();
  }

  // A paused preview shows the right frame once the video has finished seeking to it.
  let stillQueued = false;
  function scheduleStill() {
    if (stillQueued || state.playing || state.exporting || state.visual !== 'clips') return;
    stillQueued = true;
    requestAnimationFrame(() => { stillQueued = false; drawStill(); });
  }

  /* ---------- subtitles ---------- */

  function captionLines(start, end, beats) {
    const len = end - start;
    if (state.subs === 'none') return [];
    if (state.subs === 'voice') {
      const text = $('voiceText').value;
      const timing = state.timing.voice;
      return (timing && BeatCaptions.withTiming(text, timing.segments, len))
        || BeatCaptions.schedule(BeatCaptions.splitLines(text), { start, end, beats });
    }
    const text = $('captions').value;
    const timing = state.timing.song;
    // Recognized lyrics are kept in song time, so they stay right when the clip is moved.
    const rel = timing && timing.segments.map((s) => ({ ...s, start: s.start - start, end: s.end - start }));
    return (rel && BeatCaptions.withTiming(text, rel, len))
      || BeatCaptions.schedule(BeatCaptions.splitLines(text), { start, end, beats });
  }

  const voiceAvailable = () => state.visual === 'clips' && state.clips.some((c) => c.kind === 'video');

  function setSubs(kind) {
    if (kind === 'voice' && !voiceAvailable()) return;
    state.subs = kind;
    if (kind === 'voice') {
      // Speech needs to be heard and not chopped mid-sentence, unless the user already chose otherwise.
      if (!state.volTouched) setVolumes(0.3, 1);
      if (!state.cutTouched) { state.cut = 'sequence'; $('cut').value = 'sequence'; }
    } else if (!state.volTouched) {
      setVolumes(1, 0);
      if (!state.cutTouched) { state.cut = 'bar'; $('cut').value = 'bar'; }
    }
    updateSubsUI();
    restartIfPlaying();
    refresh();
  }

  function setVolumes(music, clip) {
    state.musicVol = music;
    state.clipVol = clip;
    $('musicVol').value = String(Math.round(music * 100));
    $('clipVol').value = String(Math.round(clip * 100));
  }

  function updateSubsUI() {
    if (state.subs === 'voice' && !voiceAvailable()) state.subs = 'song';
    for (const b of $('subsPick').children) {
      b.setAttribute('aria-checked', String(b.dataset.subs === state.subs));
      b.disabled = state.exporting || (b.dataset.subs === 'voice' && !voiceAvailable());
    }
    $('songSubs').hidden = state.subs !== 'song';
    $('voiceSubs').hidden = state.subs !== 'voice';
    $('sttOptions').hidden = state.subs === 'none';
    $('subsHint').textContent = {
      none: 'No subtitles.',
      song: 'Subtitles show the song’s lyrics: type them, or let Beatcut recognize them.',
      voice: 'Subtitles show what people say in your clips. The song plays quieter so voices come through.',
    }[state.subs] + (voiceAvailable() ? '' : ' To subtitle what’s said in your own videos, pick “Your clips” in step 3 and add some.');
    for (const id of ['transcribeSong', 'transcribeVoice']) $(id).disabled = state.transcribing || state.exporting;
    staleTimingHint();
  }

  /** Tells the user when the clip changed after recognition, so the timing may be off. */
  function staleTimingHint() {
    if (state.transcribing || !state.analysis) return;
    let msg = '';
    if (state.subs === 'voice' && state.timing.voice && state.clips.length && state.timing.voice.key !== (montage(), montageCache.key)) {
      msg = 'Your clips or cuts changed after the voices were recognized. Press “Subtitle the voices” again to re-time them.';
    } else if (state.subs === 'song' && state.timing.song) {
      const { start, end } = clipRange();
      const [a, b] = state.timing.song.range;
      if (Math.abs(a - start) > 0.01 || Math.abs(b - end) > 0.01) msg = 'Only the part that was recognized has subtitles. Press “Write the lyrics for me” again for this part.';
    }
    if (msg || $('sttStatus').dataset.stale) {
      $('sttStatus').textContent = msg;
      $('sttStatus').dataset.stale = msg ? '1' : '';
    }
  }

  let stt = null;
  let sttJob = 0;
  function sttStatus(msg) {
    $('sttStatus').textContent = msg;
    $('sttStatus').dataset.stale = '';
  }

  /** Audio at 16 kHz mono, what speech recognition expects. */
  async function to16k(buffer, offset, seconds) {
    const oac = new OfflineAudioContext(1, Math.max(1, Math.ceil(seconds * 16000)), 16000);
    const src = oac.createBufferSource();
    src.buffer = buffer;
    src.connect(oac.destination);
    src.start(0, offset, seconds);
    return (await oac.startRendering()).getChannelData(0);
  }

  async function transcribe(kind) {
    if (state.transcribing || state.exporting || !state.analysis) return;
    const { start, end } = clipRange();
    const len = end - start;
    const song = state.audio;
    let pcm;
    if (kind === 'song') {
      pcm = await to16k(song, start, len);
    } else {
      const sound = clipSound();
      if (!sound) return sttStatus('Your clips have no sound to subtitle. Videos with sound work; photos don’t.');
      pcm = await to16k(sound, 0, len);
    }
    let energy = 0;
    for (let i = 0; i < pcm.length; i += 16) energy = Math.max(energy, Math.abs(pcm[i]));
    if (energy < 0.005) return sttStatus('That part is silent, so there is nothing to subtitle.');
    const montageKey = montageCache.key;

    state.transcribing = true;
    document.body.classList.add('busy');
    updateSubsUI();
    sttStatus('Starting speech recognition…');
    const id = ++sttJob;
    try {
      stt ||= new Worker('js/stt-worker.js', { type: 'module' });
      const result = await new Promise((resolve, reject) => {
        stt.onmessage = (e) => {
          const d = e.data;
          if (d.id !== id) return;
          if (d.progress) {
            sttStatus(`Downloading the speech model, first time only: ${mb(d.progress.loaded)} of ${mb(d.progress.total)} MB…`);
          } else if (d.stage) {
            sttStatus(kind === 'song' ? 'Listening to the song… (this can take a little while on phones)' : 'Listening to your clips… (this can take a little while on phones)');
          } else if (d.error) {
            reject(new Error(d.error));
          } else {
            resolve(d.result);
          }
        };
        stt.onerror = () => {
          stt = null; // a broken worker is recreated next time
          reject(new Error('Speech recognition could not start in this browser.'));
        };
        stt.postMessage({ id, model: $('model').value, language: $('lang').value, audio: pcm }, [pcm.buffer]);
      });
      if (state.audio !== song) return; // a different song was loaded meanwhile
      const segments = result.chunks
        .map((c) => ({ start: c.start, end: c.end ?? len, text: BeatCaptions.cleanTranscript(c.text) }))
        .filter((s) => s.text && s.start < len);
      if (!segments.length) {
        sttStatus(kind === 'song' ? 'No words were recognized. Instrumental parts have no lyrics to show.' : 'No speech was recognized in your clips.');
        return;
      }
      const lines = segments.map((s) => s.text).join('\n');
      if (kind === 'song') {
        state.timing.song = { segments: segments.map((s) => ({ ...s, start: s.start + start, end: s.end + start })), range: [start, end] };
        $('captions').value = lines;
      } else {
        state.timing.voice = { segments, key: montageKey };
        $('voiceText').value = lines;
      }
      sttStatus(`Done: ${segments.length} line${segments.length === 1 ? '' : 's'}. Fix any word you like; keep one line per subtitle to keep the timing.`);
    } catch (err) {
      sttStatus(`${err.message || 'Speech recognition failed.'} You can still type the subtitles yourself.`);
    } finally {
      state.transcribing = false;
      document.body.classList.remove('busy');
      updateSubsUI();
      refresh();
    }
  }

  const mb = (bytes) => Math.round(bytes / 1048576);

  /* ---------- scene ---------- */

  function clipRange() {
    const dur = state.audio.duration;
    const len = Math.min(state.clipSeconds, dur);
    const start = Math.max(0, Math.min(state.start, dur - len));
    return { start, end: start + len };
  }

  function currentStyle() {
    return state.visual === 'clips' ? 'clips' : state.style;
  }

  function buildScene(style = currentStyle(), live = false) {
    const { start, end } = clipRange();
    const beats = state.analysis.beats;
    const lines = captionLines(start, end, beats);
    const scene = {
      style,
      cover: state.cover,
      layers: state.layers,
      palette: style === 'clips' ? activePalette() : state.palette,
      title: $('title').value.trim(),
      artist: $('artist').value.trim(),
      duration: end - start,
      beats: beats.filter((b) => b >= start && b < end).map((b) => b - start),
      activeLine: (t) => BeatCaptions.activeLine(lines, t),
    };
    if (style === 'clips') {
      scene.hold = hold;
      scene.fill = state.fill;
      scene.frameAt = state.clips.length ? frameSource(montage(), live) : null;
    }
    return scene;
  }

  /** A believable, static spectrum for still frames (thumbnails, paused preview). */
  const IDLE_SPECTRUM = Float32Array.from({ length: SPECTRUM_BINS }, (_, i) =>
    Math.max(0, 0.85 * Math.exp(-i / 22) + 0.18 * Math.sin(i * 1.7) * Math.exp(-i / 40)));

  function idleTime(scene) {
    // A moment where the first caption is fully on screen.
    const first = scene.activeLine(0) || scene.activeLine(0.5);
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
    if (!state.analysis || state.visual !== 'cover') return;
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
    staleTimingHint();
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
    const accent = (activePalette() || {}).accent || '#ff3d81';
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

  /**
   * Plays the clip (the song, plus the clips' own sound when used) into `destination`,
   * calling onFrame(t, spectrum) every frame.
   */
  function startClip(destination, onFrame, onEnd) {
    const ac = audioCtx();
    const { start, end } = clipRange();
    const clipsMode = state.visual === 'clips';
    const source = ac.createBufferSource();
    source.buffer = state.audio;
    const analyser = ac.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.6;
    const music = ac.createGain();
    music.gain.value = clipsMode ? state.musicVol : 1;
    const fade = ac.createGain();
    const startedAt = ac.currentTime + 0.05;
    const len = end - start;
    fade.gain.setValueAtTime(0, startedAt);
    fade.gain.linearRampToValueAtTime(1, startedAt + 0.03);
    fade.gain.setValueAtTime(1, startedAt + len - 0.25);
    fade.gain.linearRampToValueAtTime(0, startedAt + len);
    source.connect(music).connect(fade);
    fade.connect(analyser).connect(destination);
    source.start(startedAt, start, len);

    let voice = null;
    let voiceGain = null;
    const sound = clipsMode && state.clipVol > 0 ? clipSound() : null;
    if (sound) {
      voice = ac.createBufferSource();
      voice.buffer = sound;
      voiceGain = ac.createGain();
      voiceGain.gain.value = state.clipVol;
      voice.connect(voiceGain).connect(fade);
      voice.start(startedAt, 0, len);
    }

    const spec = new Float32Array(SPECTRUM_BINS);
    const run = { source, voice, music, voiceGain, analyser, startedAt, raf: 0, done: false };
    const tick = () => {
      if (run.done) return;
      const t = Math.max(0, ac.currentTime - startedAt);
      onFrame(Math.min(t, len), spectrumFrom(analyser, spec));
      run.raf = requestAnimationFrame(tick);
    };
    source.onended = () => {
      run.done = true;
      cancelAnimationFrame(run.raf);
      pauseVideos();
      onEnd();
    };
    tick();
    return run;
  }

  function play() {
    if (!state.analysis || state.exporting) return;
    audioCtx().resume();
    const scene = buildScene(undefined, true);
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
    for (const node of [p.source, p.voice]) {
      try { if (node) node.stop(); } catch { /* already stopped */ }
    }
    pauseVideos();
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

      const scene = buildScene(style, true);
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
    if (state.transcribing) return status('Wait for the subtitles to finish first.');
    if (styles.includes('clips') && !state.clips.length) return status('Add at least one video or photo in step 3 first.');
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
        const name = style === 'clips' ? 'Clips' : BeatRender.STYLES[style].name;
        const label = styles.length > 1 ? `Recording ${name} (${i + 1}/${styles.length})` : 'Recording';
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
    const ids = ['exportBtn', 'exportAllBtn', 'length', 'demoBtn', 'playBtn', 'audioInput', 'coverInput',
      'clipInput', 'cut', 'fill', 'musicVol', 'clipVol', 'lang', 'model'];
    for (const id of ids) $(id).disabled = locked;
    for (const b of $('visualPick').children) b.disabled = locked;
    document.body.classList.toggle('locked', locked);
    renderClipList();
    updateSubsUI();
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

  function setVisual(v) {
    if (state.exporting) return;
    stop();
    state.visual = v;
    for (const b of $('visualPick').children) b.setAttribute('aria-checked', String(b.dataset.visual === v));
    $('coverPanel').hidden = v !== 'cover';
    $('clipsPanel').hidden = v !== 'clips';
    $('exportAllBtn').hidden = v !== 'cover';
    $('exportBtn').textContent = v === 'clips' ? 'Export video' : 'Export this clip';
    if (v === 'cover') pauseVideos();
    applyTheme();
    updateSubsUI();
    refresh();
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
    $('clipInput').addEventListener('change', (e) => { addClips(e.target.files); e.target.value = ''; });
    $('demoBtn').addEventListener('click', loadDemo);
    $('playBtn').addEventListener('click', () => (state.playing ? stop() : play()));
    $('autoBtn').addEventListener('click', () => { state.start = state.analysis.hook.start; restartIfPlaying(); refresh(); });
    $('exportBtn').addEventListener('click', () => exportStyles([currentStyle()]));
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

    for (const b of $('visualPick').children) b.addEventListener('click', () => setVisual(b.dataset.visual));
    for (const b of $('subsPick').children) b.addEventListener('click', () => setSubs(b.dataset.subs));
    $('cut').addEventListener('change', (e) => { state.cut = e.target.value; state.cutTouched = true; restartIfPlaying(); refresh(); });
    $('fill').addEventListener('change', (e) => { state.fill = e.target.checked; refresh(); });
    for (const id of ['musicVol', 'clipVol']) {
      $(id).addEventListener('input', (e) => {
        state.volTouched = true;
        const v = Number(e.target.value) / 100;
        if (id === 'musicVol') state.musicVol = v; else state.clipVol = v;
        const p = state.playing;
        if (p && id === 'musicVol') p.music.gain.value = v;
        if (p && id === 'clipVol' && p.voiceGain) p.voiceGain.gain.value = v;
      });
      // Turning the clips' sound up from zero needs a restart to start playing it.
      $(id).addEventListener('change', () => { if (state.playing && !state.playing.voice && state.clipVol > 0) restartIfPlaying(); });
    }
    $('transcribeSong').addEventListener('click', () => transcribe('song'));
    $('transcribeVoice').addEventListener('click', () => transcribe('voice'));

    let coverTimer = 0;
    for (const id of ['title', 'artist', 'captions', 'voiceText']) {
      $(id).addEventListener('input', () => {
        // The generated cover shows the title; rebuilding it is heavy, so wait until typing pauses.
        if (!state.userCover && state.analysis && (id === 'title' || id === 'artist')) {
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

    const dropTarget = (el, onFiles) => {
      for (const ev of ['dragenter', 'dragover']) el.addEventListener(ev, (e) => { e.preventDefault(); el.classList.add('over'); });
      for (const ev of ['dragleave', 'drop']) el.addEventListener(ev, () => el.classList.remove('over'));
      el.addEventListener('drop', (e) => { e.preventDefault(); onFiles([...e.dataTransfer.files]); });
    };
    dropTarget($('dropZone'), (files) => {
      const file = files.find((f) => f.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(f.name));
      if (file) loadFile(file);
    });
    dropTarget($('clipDrop'), (files) => addClips(files));
    // Dropping files anywhere else: videos and photos become clips in clip mode, an image becomes the cover otherwise.
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => {
      if ($('dropZone').contains(e.target) || $('clipDrop').contains(e.target)) return;
      e.preventDefault();
      const files = [...e.dataTransfer.files];
      if (state.visual === 'clips' && state.analysis) return addClips(files);
      const img = files.find((f) => f.type.startsWith('image/'));
      if (img) loadCover(img);
    });

    document.addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || /INPUT|TEXTAREA|SELECT|BUTTON/.test(e.target.tagName)) return;
      e.preventDefault();
      state.playing ? stop() : play();
    });

    updateSubsUI();
    if (params.has('demo')) loadDemo();
  }

  init();
})();
