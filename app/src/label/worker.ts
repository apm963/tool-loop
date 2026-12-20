/// <reference lib="webworker" />
// Runs the text-recognition models, off the page's thread so the app stays
// responsive. Everything it needs is fetched from the app's own address, which
// the page tells it, and nothing leaves the device.
import * as ort from 'onnxruntime-web';
import { PaddleOcrService } from 'ppu-paddle-ocr/web';
import type { ReadLine } from './parse';

declare const self: DedicatedWorkerGlobalScope;

export type Request = { id: number; models: string; jpeg: ArrayBuffer };
export type Reply = { id: number; lines: ReadLine[] } | { id: number; error: string };

let service: Promise<PaddleOcrService> | undefined;

function start(models: string): Promise<PaddleOcrService> {
  // Left to itself the runtime fetches its WebAssembly from a public CDN. Ours is beside the models.
  ort.env.wasm.wasmPaths = models;
  // More than one thread needs headers a plain static host does not send.
  ort.env.wasm.numThreads = 1;
  const made = new PaddleOcrService({
    model: {
      detection: `${models}PP-OCRv6_tiny_det.ort`,
      recognition: `${models}PP-OCRv6_tiny_rec.ort`,
      charactersDictionary: `${models}ppocrv6_tiny_dict.txt`,
    },
    // Plain WebAssembly: it runs everywhere, and these models are small enough not to need a GPU.
    session: { executionProviders: ['wasm'], graphOptimizationLevel: 'all' },
  });
  return made.initialize().then(() => made);
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, models, jpeg } = event.data;
  try {
    service ??= start(models);
    const result = await (await service).recognize(jpeg, { flatten: true });
    const lines: ReadLine[] = result.results.map((item) => ({
      text: item.text,
      confidence: Math.round(item.confidence * 100),
      x: item.box.x,
      y: item.box.y,
      width: item.box.width,
      height: item.box.height,
    }));
    self.postMessage({ id, lines } satisfies Reply);
  } catch (error) {
    service = undefined;
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) } satisfies Reply);
  }
};
