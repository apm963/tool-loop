import { loadImage } from '../ui/thumbnail';
import { suggest, type LabelSuggestion, type ReadLine } from './parse';
import { readPhoto } from './pipeline';
import type { Reply, Request } from './worker';
import workerUrl from './worker.ts?worker&url';

let worker: Worker | undefined;
let nextId = 1;
const waiting = new Map<number, { resolve(lines: ReadLine[]): void; reject(error: Error): void }>();

function recognise(jpeg: ArrayBuffer): Promise<ReadLine[]> {
  if (!worker) {
    // Started from a blob that does nothing but import the real script. A worker
    // loaded straight from a file answers only to security headers sent with that
    // file, and a static host sends none; one started from a blob inherits this
    // page's policy, so the reader's code can reach nothing but the app's own address.
    const source = `import ${JSON.stringify(new URL(workerUrl, document.baseURI).href)};`;
    worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })), { type: 'module' });
    worker.onmessage = (event: MessageEvent<Reply>) => {
      const asked = waiting.get(event.data.id);
      waiting.delete(event.data.id);
      if ('error' in event.data) asked?.reject(new Error(event.data.error));
      else asked?.resolve(event.data.lines);
    };
    worker.onerror = () => {
      for (const asked of waiting.values()) asked.reject(new Error('the label reader could not start'));
      waiting.clear();
      worker = undefined;
    };
  }
  const id = nextId++;
  const request: Request = { id, models: new URL('ocr/', document.baseURI).href, jpeg };
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker!.postMessage(request, [jpeg]);
  });
}

/** The text found in a photo, before any guessing about what it means. */
export async function readLines(photo: Blob, onProgress?: (early: ReadLine[]) => void): Promise<ReadLine[]> {
  const image = await loadImage(photo);
  try {
    return await readPhoto(image, recognise, onProgress);
  } finally {
    image.close();
  }
}

/**
 * Reads whatever is printed on the tool in a photo and guesses its make, model
 * and name. Entirely on this device. `onProgress` gets early guesses.
 */
export async function readLabel(photo: Blob, onProgress?: (early: LabelSuggestion) => void): Promise<LabelSuggestion> {
  return suggest(await readLines(photo, (lines) => onProgress?.(suggest(lines))));
}
