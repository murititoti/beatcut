<p align="center">
  <img src="www/icon.svg" width="88" alt="Beatcut logo">
</p>

<h1 align="center">Beatcut</h1>

<p align="center">
  <strong>Song in. Vertical clips out.</strong><br>
  Drop a track and your own videos: Beatcut finds the song's best 15 seconds, cuts your clips together on the beat and subtitles them, either the lyrics or what people say, recognized on your device.<br>
  Everything runs in the browser. No uploads, no server, no API keys.
</p>

<p align="center">
  <a href="https://murititoti.github.io/beatcut/?demo"><strong>▶ Try the live demo</strong></a>
  &nbsp;·&nbsp;
  <a href="../../actions/workflows/ci.yml"><img src="../../actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/npm%20dependencies-0-brightgreen" alt="Zero npm dependencies">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license">
</p>

<p align="center">
  <img src="docs/clips.png" alt="Your own clips cut on the beat, with the voice in the selfie video subtitled automatically" width="900">
</p>

## Why

Every release needs a dozen short vertical videos, and each one is usually cut by hand in an editor: find the hook, line the footage up with the beat, type the subtitles. Beatcut does that whole loop in the browser, so an artist, a label or anyone with a phone full of videos can make a clip per song in a couple of minutes.

## What it does

| | |
|---|---|
| 🎯 **Finds the hook** | Scores every beat of the song as a possible start for loudness, rhythmic density and "drop" contrast, and starts the clip right on the drop. Drag the waveform (mouse or touch) or use the arrow keys to move it; it snaps to the start of a bar. |
| 🎞️ **Cuts your clips on the beat** | Add up to 12 videos or photos. Cuts land on every beat, every bar, every 2 bars, or once per clip, and each clip continues where it left off. Landscape footage is shown whole over a blurred copy of itself; photos get a slow Ken Burns drift. |
| 💬 **Subtitles itself, from one source at a time** | Pick **the song** (type the lyrics, or let Whisper recognize them) or **the voices in your clips** (recognized from the clips' own sound, timed to the speech). Only one source is active, so the two never overlap. Recognized text stays editable. |
| 🔊 **Mixes the sound** | The song plus, if you want, the clips' own sound, cut exactly like the picture. Choosing voice subtitles turns the song down and the voices up for you. |
| 🎨 **Or a cover-art clip** | No footage? Three styles built from the cover: **Vinyl** (spinning record, radial spectrum), **Pulse** (beat zoom, glitch on the downbeat), **Poster** (clean cover + equalizer). |
| 📦 **Exports real video** | 1080×1920 MP4 (or WebM) with sound, at 30 fps. |
| 🔒 **Private by design** | Songs and videos never leave the device. A strict Content-Security-Policy blocks every network request except downloading the speech model, once, if you ask for automatic subtitles. |

<p align="center">
  <img src="docs/styles.png" alt="Three cover-art styles: Vinyl, Pulse and Poster">
</p>

## How it works

```
 song ──► decodeAudioData ──► Web Worker: STFT ─► onset envelope ─► tempo ─► beats (Ellis 2007 DP) ─► hook
                                                                                   │
 your clips ──► <video> / photos ──► montage plan: cuts on beats / bars ◄──────────┘
                     │                    │
                     │                    └─► clip sound track, cut like the picture (6 ms fades, no clicks)
                     ▼
              Canvas 2D renderer, 1080×1920 per frame  ◄── subtitles: typed lines on the beat,
                     │                                     or Whisper timestamps (song or clip sound)
                     ▼
 canvas.captureStream + MediaStreamDestination ──► MediaRecorder ──► .mp4 / .webm
```

**Audio analysis.** Downsample to ~22 kHz, STFT (Hann 1024, hop 256, radix-2 FFT), log-magnitude spectral flux minus its local mean as the onset envelope, tempo from its autocorrelation with a log-Gaussian prior at 120 BPM, beats from a dynamic-programming tracker. The tests check tempo within ±1.5 BPM from 90 to 150 BPM, beats within 30 ms (measured: about 1 ms), and that the clip starts on the first loud beat even after an off-beat intro (on the demo track it lands within 6 ms of the drop).

**Montage.** A pure, tested planner turns the beat grid into segments: which clip is on screen, from when, and from where inside the clip. During playback the current video plays and the next one is already seeked to its first frame, so cuts are instant; the last good frame is held while a video seeks, so there are no black flashes.

**Speech recognition.** [Whisper](https://github.com/openai/whisper) (base or tiny, 8-bit) runs in a Web Worker through [Transformers.js](https://github.com/huggingface/transformers.js) and ONNX Runtime WebAssembly. The runtime is served by the app itself (pinned versions, SHA-256 checked by `npm run vendor`); the model weights are downloaded from Hugging Face on first use and cached by the browser. Audio is resampled to 16 kHz on the device and never sent anywhere. Phrases Whisper is known to invent over music ("Thank you.", "Thanks for watching!") are filtered out.

**No copyrighted demo content.** The demo song is synthesized in the browser with an `OfflineAudioContext` (intro, build, drop, at 124 BPM) and the demo cover is drawn procedurally, so the repo contains no audio or artwork.

## Tech

- **Vanilla JavaScript, HTML and CSS.** Zero npm dependencies, no build step.
- **Web Audio API** for decoding, mixing, the live spectrum and the offline demo synth.
- **Canvas 2D** for rendering; **MediaRecorder** for H.264/AAC MP4 export (WebM fallback).
- **Web Workers** so beat analysis and speech recognition never block the UI.
- **Transformers.js + ONNX Runtime Web** for on-device Whisper, loaded only when subtitles are requested.
- **Node's built-in test runner**, run in CI on every push; the live demo deploys to GitHub Pages after the tests pass.

## Run it locally

```bash
git clone https://github.com/murititoti/beatcut.git
cd beatcut
npm test         # 35 unit tests, no install needed
npm run vendor   # once: fetches the speech-recognition runtime (~14 MB), only needed for auto-subtitles
npm start        # http://localhost:5173/?demo
```

Tested in current Chrome and Edge on desktop, and in mobile and tablet viewports (touch drag, clips, export). Export uses MP4 where the browser can record it and falls back to WebM otherwise. Speech recognition is heavier on phones: the "Fast" model is the better choice there.

## Project structure

```
www/
├── index.html          # UI (strict CSP: only this site, plus the speech model download)
├── css/style.css       # dark UI, themed from the cover's or the first clip's palette
└── js/
    ├── audio.js        # FFT, onset envelope, tempo, beat tracking, hook detection   (pure, tested)
    ├── montage.js      # cuts on the beat, clip sound track                          (pure, tested)
    ├── captions.js     # beat-synced and speech-timed subtitles                      (pure, tested)
    ├── color.js        # median-cut palette, WCAG contrast                           (pure, tested)
    ├── worker.js       # runs audio.js off the main thread
    ├── stt-worker.js   # Whisper speech recognition, off the main thread
    ├── render.js       # the cover styles and the clip montage
    ├── demo.js         # synthesized demo track + procedural cover
    └── app.js          # state, clips, playback, subtitles, export
tests/                  # node --test, synthetic signals with known answers
scripts/serve.js        # tiny static server for local dev
scripts/vendor.js       # downloads and hash-checks the speech-recognition runtime
```

## Roadmap

- [ ] Word-level timestamps for karaoke-style subtitles
- [ ] Trim handles per clip
- [ ] Automatic lyric timing from a pasted .lrc file
- [ ] Batch mode: a whole EP to clips in one go

## License

[MIT](LICENSE). Speech recognition uses Transformers.js (Apache-2.0), ONNX Runtime Web (MIT) and OpenAI's Whisper weights (MIT), downloaded at build or run time and not included in this repository.
