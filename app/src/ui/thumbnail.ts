import { MAX_PHOTO_BYTES } from '@toolloop/core';
import type { Crop } from './crop';

/** Side of the stored thumbnail, in pixels. */
export const THUMBNAIL_SIZE = 256;
/** What a thumbnail should come in under. Well below the hard limit, so photos stay cheap to pass around. */
const TARGET_BYTES = 40_000;

/**
 * Decodes a photo the user picked. The result is upright: the camera's
 * rotation hint is applied to the pixels here, so nothing depends on metadata
 * after this point.
 *
 * Three attempts, because no single route opens everything everywhere:
 *
 * 1. The browser's own decoder, which covers JPEG, PNG and WebP on all
 *    browsers, and HEIC on Safari.
 * 2. An <img> element, for browsers whose direct decoder is fussier than
 *    their image element.
 * 3. A HEIC decoder in JavaScript, for iPhone photos opened in browsers that
 *    cannot read HEIC themselves (Chrome, Firefox). It is several megabytes,
 *    so it is downloaded only when a file actually needs it.
 */
export async function loadImage(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // Fall through to the next attempt.
  }
  try {
    return await viaImageElement(file);
  } catch {
    // Fall through to the next attempt.
  }
  if (await looksLikeHeic(file)) {
    // The build of the library that runs under a strict Content-Security-Policy: no eval, no WebAssembly.
    const { heicTo } = await import('heic-to/csp');
    const jpeg = await heicTo({ blob: file, type: 'image/jpeg', quality: 0.92 });
    return createImageBitmap(jpeg, { imageOrientation: 'from-image' });
  }
  throw new Error('unsupported image');
}

async function viaImageElement(file: Blob): Promise<ImageBitmap> {
  const url = URL.createObjectURL(file);
  try {
    const element = new Image();
    element.src = url;
    await element.decode();
    return await createImageBitmap(element);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** HEIC and HEIF files announce themselves with an `ftyp` box naming one of these brands. */
async function looksLikeHeic(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const text = String.fromCharCode(...head);
  return text.slice(4, 8) === 'ftyp' && /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)$/.test(text.slice(8, 12));
}

/**
 * Draws the cropped region as a small square image and encodes it afresh.
 *
 * Because the output is drawn from pixels, nothing from the original file
 * survives except what can be seen: no location, no camera details, no
 * capture time. Colours are converted to standard sRGB on the way.
 */
export async function renderThumbnail(image: ImageBitmap, crop: Crop): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = THUMBNAIL_SIZE;
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  // White behind transparent images, since JPEG has no transparency.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);
  context.drawImage(image, crop.x, crop.y, crop.size, crop.size, 0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);

  // WebP where the browser can write it, otherwise JPEG; step the quality down until it is small enough.
  let smallest: Uint8Array | null = null;
  for (const type of ['image/webp', 'image/jpeg']) {
    for (const quality of [0.82, 0.7, 0.55, 0.4]) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
      // A browser that cannot write the requested type silently hands back PNG instead.
      if (!blob || blob.type !== type) break;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (!smallest || bytes.length < smallest.length) smallest = bytes;
      if (bytes.length <= TARGET_BYTES) return bytes;
    }
  }
  if (!smallest || smallest.length > MAX_PHOTO_BYTES) throw new Error('That photo could not be made small enough.');
  return smallest;
}
