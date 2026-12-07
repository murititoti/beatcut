<p align="center">
  <img src="www/icon.svg" width="88" alt="Beatcut logo">
</p>

<h1 align="center">Beatcut</h1>

<p align="center">
  <strong>Song in. Vertical clips out.</strong><br>
  Drop a track and Beatcut finds its best 15 seconds, locks onto the beat and renders TikTok / Reels / Shorts clips with beat-synced captions.<br>
  Everything runs in the browser. No uploads, no server, no API keys.
</p>

<p align="center">
  <a href="https://murititoti.github.io/beatcut/?demo"><strong>▶ Try the live demo</strong></a>
  &nbsp;·&nbsp;
  <a href="../../actions/workflows/ci.yml"><img src="../../actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="Zero dependencies">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license">
</p>

<p align="center">
  <img src="docs/styles.png" alt="Three clip styles: Vinyl, Pulse and Poster">
</p>

## Why

Every release needs a dozen short vertical videos, and each one is usually cut by hand in an editor: find the hook, line it up with the beat, add the cover, type the lyrics. Beatcut does that whole loop in seconds, so an artist or label can make one clip per style, per song, before lunch.

## What it does

| | |
|---|---|
| 🎯 **Finds the hook** | Scores every beat of the song as a possible start for loudness, rhythmic density and "drop" contrast, and starts the clip right on the drop. Drag the waveform (mouse or touch) or use the arrow keys to move it; it snaps to the start of a bar. |
| 🥁 **Locks onto the beat** | Detects the tempo and every beat, so zooms, glitches and captions hit exactly on the rhythm. |
| 💬 **Beat-synced captions** | Type a few lines of lyrics. Lines are spread across the clip's bars and revealed word by word on the beat. |
| 🎨 **Matches the release** | Pulls a palette from the cover art (median-cut quantization) and themes the whole clip and the app with it. |
| 🎬 **Three styles** | **Vinyl** (spinning record, radial spectrum), **Pulse** (beat zoom, glitch on the downbeat), **Poster** (clean cover + equalizer). Live thumbnails of all three. |
| 📦 **Exports real video** | 1080×1920 MP4 (or WebM) with the audio, at 30 fps. One clip, or all three styles in a row. |
| 🔒 **Private by design** | The song never leaves the device. A strict Content-Security-Policy blocks every network request the app didn't ship with. |

<p align="center">
  <img src="docs/app.png" alt="The Beatcut editor with the demo track loaded" width="900">
</p>

## How it works

```
 audio file ──► decodeAudioData ──► Web Worker ──────────────────────────────────────────────┐
                                    • downsample to ~22 kHz                                   │
                                    • STFT: Hann window 1024, hop 256, radix-2 FFT            │
                                    • RMS loudness + spectral flux (log magnitude)            │
                                    • onset envelope = flux − local mean, half-wave rectified │
                                    • tempo  = autocorrelation × log-Gaussian prior @120 BPM, │
                                               parabolic peak interpolation                   │
                                    • beats  = dynamic-programming beat tracker (Ellis 2007)  │
                                    • hook   = argmax over beats of loudness + density + drop │
                                                                                              ▼
 cover image ──► median-cut palette ──► scene ──► Canvas 2D renderer (1080×1920, per frame) ◄── live FFT (AnalyserNode)
                                                        │
                                                        ▼
                                  canvas.captureStream + MediaStreamDestination ──► MediaRecorder ──► .mp4 / .webm
```

**Accuracy.** On synthetic click tracks the tests check tempo within ±1.5 BPM from 90 to 150 BPM and beat positions within 30 ms (measured: about 1 ms after calibrating the analysis window's latency). They also check that a loud chorus is found after a quiet verse, and that the clip starts on the first loud beat even after an off-beat intro (on the demo track it lands within 6 ms of the drop).

**No copyrighted demo content.** The demo song is synthesized in the browser with an `OfflineAudioContext` (intro, build, drop, at 124 BPM) and the demo cover is drawn procedurally, so the repo contains no audio or artwork.

## Tech

- **Vanilla JavaScript, HTML and CSS.** Zero runtime and zero dev dependencies. About 1,700 lines.
- **Web Audio API** for decoding, playback, the live spectrum and the offline demo synth.
- **Canvas 2D** for rendering; **MediaRecorder** for H.264/AAC MP4 export (WebM fallback).
- **Web Worker** so analysis never blocks the UI.
- **Node's built-in test runner**, run in CI on every push; the live demo deploys to GitHub Pages after the tests pass.

## Run it locally

```bash
git clone https://github.com/murititoti/beatcut.git
cd beatcut
npm test     # 21 unit tests, no install needed
npm start    # http://localhost:5173/?demo
```

Tested in current Chrome and Edge on desktop, and in mobile and tablet viewports (touch drag, export). Export uses MP4 where the browser can record it and falls back to WebM otherwise.

## Project structure

```
www/
├── index.html          # UI (strict CSP: no remote code, no network)
├── css/style.css       # dark UI, themed from the cover's palette
└── js/
    ├── audio.js        # FFT, onset envelope, tempo, beat tracking, hook detection   (pure, tested)
    ├── captions.js     # beat-synced caption timing                                  (pure, tested)
    ├── color.js        # median-cut palette, WCAG contrast                           (pure, tested)
    ├── worker.js       # runs audio.js off the main thread
    ├── render.js       # the three visual styles
    ├── demo.js         # synthesized demo track + procedural cover
    └── app.js          # state, playback, export
tests/                  # node --test, synthetic signals with known answers
scripts/serve.js        # tiny static server for local dev
```

## Roadmap

- [ ] Automatic lyric timing from a pasted .lrc file
- [ ] Chorus detection with a chroma self-similarity matrix
- [ ] Batch mode: a whole EP to clips in one go
- [ ] More styles (lyric video, split-screen, waveform-only)

## License

[MIT](LICENSE)
