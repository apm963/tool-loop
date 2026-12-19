import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/**
 * A tool's photo is a small thumbnail kept outside the event log. The log
 * holds only its SHA-256, so photos never weigh on handovers or sync, and any
 * copy can be checked against the owner's signed event no matter who passed
 * it on.
 */
export const MAX_PHOTO_BYTES = 100_000;

/** The value a tool event's `photo` field holds for these bytes. */
export function photoId(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

/** The image formats the app produces and will display, recognised by their leading bytes. */
export function photoType(bytes: Uint8Array): 'image/webp' | 'image/jpeg' | null {
  const ascii = (from: number, text: string) => [...text].every((c, i) => bytes[from + i] === c.charCodeAt(0));
  if (bytes.length >= 12 && ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}

/** True if these bytes are acceptable as the photo with the given ID: right hash, sane size, known format. */
export function isPhoto(id: string, bytes: Uint8Array): boolean {
  return bytes.length > 0 && bytes.length <= MAX_PHOTO_BYTES && photoType(bytes) !== null && photoId(bytes) === id;
}
