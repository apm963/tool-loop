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
 */
export async function loadImage(file: Blob): Promise<ImageBitmap> {
  return createImageBitmap(file, { imageOrientation: 'from-image' });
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
