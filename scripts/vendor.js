#!/usr/bin/env node
/*
 * Downloads the speech-recognition runtime (Transformers.js + ONNX Runtime Web) into www/vendor,
 * pinned to exact versions and checked against SHA-256 hashes, so the app serves it itself
 * instead of loading code from a CDN. Only needed for auto-subtitles. Run with: npm run vendor
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const OUT = path.join(__dirname, '..', 'www', 'vendor');
const TRANSFORMERS = '4.3.2';
// The ONNX Runtime build bundled inside transformers.min.js; its WebAssembly must match it exactly.
const ORT = '1.31.0-dev.20260911-2a43ec07e';

const FILES = [
  {
    name: 'transformers.min.js',
    url: `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${TRANSFORMERS}/dist/transformers.min.js`,
    sha256: '8b5a3171f8876bab2b1820a7d65eb87628e3d30bb5ea85b9dd398e76eb34decb',
  },
  {
    name: 'ort-wasm-simd-threaded.mjs',
    url: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT}/dist/ort-wasm-simd-threaded.mjs`,
    sha256: 'e13f7f94fc51b4ca72b12faeb1ee95f4ace6dfbc8939bc718aabdc0a27c4299b',
  },
  {
    name: 'ort-wasm-simd-threaded.wasm',
    url: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT}/dist/ort-wasm-simd-threaded.wasm`,
    sha256: 'c57320cbf74beed1a760f6d1a9d2778c7f47f255814c943931a7760fd3bc7f25',
  },
];

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of FILES) {
    const dest = path.join(OUT, f.name);
    if (fs.existsSync(dest) && sha256(fs.readFileSync(dest)) === f.sha256) {
      console.log(`ok       ${f.name}`);
      continue;
    }
    const res = await fetch(f.url);
    if (!res.ok) throw new Error(`${f.url}: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const got = sha256(buf);
    if (got !== f.sha256) throw new Error(`${f.name}: checksum mismatch (got ${got})`);
    fs.writeFileSync(dest, buf);
    console.log(`fetched  ${f.name} (${(buf.length / 1048576).toFixed(1)} MB)`);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
