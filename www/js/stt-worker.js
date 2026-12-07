/*
 * Speech to text with Whisper, running entirely in this worker (WebAssembly).
 * The model is downloaded from Hugging Face the first time and cached by the browser;
 * the audio itself never leaves the device.
 */
import { pipeline, env } from '../vendor/transformers.min.js';

env.allowLocalModels = false;
env.useBrowserCache = true;
// Serve the runtime from this site instead of a CDN, single-threaded (no cross-origin isolation needed).
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL('../vendor/ort-wasm-simd-threaded.mjs', import.meta.url).href,
  wasm: new URL('../vendor/ort-wasm-simd-threaded.wasm', import.meta.url).href,
};
env.backends.onnx.wasm.numThreads = 1;

let current = null; // { model, pipe }

async function load(model, id) {
  if (current && current.model === model) return current.pipe;
  current = null;
  const files = new Map();
  const pipe = await pipeline('automatic-speech-recognition', model, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: (p) => {
      if (p.status !== 'progress' || !p.total) return;
      files.set(p.file, [p.loaded, p.total]);
      let loaded = 0;
      let total = 0;
      for (const [l, t] of files.values()) { loaded += l; total += t; }
      self.postMessage({ id, progress: { loaded, total } });
    },
  });
  current = { model, pipe };
  return pipe;
}

self.onmessage = async ({ data }) => {
  const { id, model, audio, language } = data;
  try {
    const pipe = await load(model, id);
    self.postMessage({ id, stage: 'transcribing' });
    const out = await pipe(audio, {
      task: 'transcribe',
      language: language || null,
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
    });
    const chunks = (out.chunks || []).map((c) => ({
      start: c.timestamp[0] ?? 0,
      end: c.timestamp[1] ?? null,
      text: c.text,
    }));
    self.postMessage({ id, result: { text: out.text, chunks } });
  } catch (err) {
    self.postMessage({ id, error: err && err.message ? err.message : String(err) });
  }
};
