import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { Plugin } from 'vite';

/**
 * The text-recognition models the label reader runs: PaddleOCR's PP-OCRv6
 * "tiny" detection and recognition models (Apache-2.0), converted for ONNX
 * Runtime by the ppu-paddle-ocr project. They are not in this repository or in
 * any npm package, so a build with the reader fetches them once, checks each
 * against the hash recorded here, and keeps them in `.label-models`.
 */
const SOURCE = 'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main';
const MODELS = [
  {
    file: 'PP-OCRv6_tiny_det.ort',
    from: 'detection/ort/PP-OCRv6_tiny_det.ort',
    sha256: '2816e82d26a09d6af722492f80f3059d458377c084eca88f34d84ddf9b385580',
  },
  {
    file: 'PP-OCRv6_tiny_rec.ort',
    from: 'recognition/ort/PP-OCRv6_tiny_rec.ort',
    sha256: 'efc46adf1bde1e05b58748268abb0e71791bfa8616c435676bbca13d1ea47767',
  },
  {
    file: 'ppocrv6_tiny_dict.txt',
    from: 'recognition/ppocrv6_tiny_dict.txt',
    sha256: '2f3717bbd530b681b6db3be35cc485e8a41a932b9558b833986bf0894eb21f2d',
  },
];

const RUNTIME = ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function fetchModels(cache: string): Promise<void> {
  mkdirSync(cache, { recursive: true });
  for (const model of MODELS) {
    const path = join(cache, model.file);
    if (existsSync(path) && sha256(readFileSync(path)) === model.sha256) continue;
    const response = await fetch(`${SOURCE}/${model.from}`);
    if (!response.ok) throw new Error(`Could not download ${model.file}: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (sha256(bytes) !== model.sha256) throw new Error(`${model.file} is not the file this build expects. Refusing to use it.`);
    writeFileSync(path, bytes);
  }
}

/** Build only, and only when the reader is switched on: puts the models and their runtime beside the app, at `ocr/`. */
export function labelReaderModels(): Plugin {
  let cache = '';
  let outDir = '';
  return {
    name: 'toolloop-label-reader',
    apply: 'build',
    configResolved(config) {
      cache = resolve(config.root, '.label-models');
      outDir = resolve(config.root, config.build.outDir);
    },
    async buildStart() {
      await fetchModels(cache);
    },
    closeBundle() {
      mkdirSync(join(outDir, 'ocr'), { recursive: true });
      for (const model of MODELS) copyFileSync(join(cache, model.file), join(outDir, 'ocr', model.file));
      // The WebAssembly runtime the models run on, from the installed package, served from the
      // same place. The bundler also emits a copy under a hashed name that nothing asks for.
      const runtime = dirname(createRequire(import.meta.url).resolve('onnxruntime-web'));
      for (const file of RUNTIME) copyFileSync(join(runtime, file), join(outDir, 'ocr', file));
      for (const file of readdirSync(join(outDir, 'assets'))) {
        if (/^ort-wasm.*\.wasm$/.test(file)) rmSync(join(outDir, 'assets', file));
      }
    },
  };
}
