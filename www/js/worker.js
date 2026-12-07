/* Runs the audio analysis off the main thread so the UI never freezes. */
/* global BeatAudio */
importScripts('audio.js');

self.onmessage = (e) => {
  const { id, channels, sampleRate, clipSeconds } = e.data;
  try {
    const result = BeatAudio.analyze(channels, sampleRate, { clipSeconds });
    self.postMessage({ id, result }, [result.overview.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};
