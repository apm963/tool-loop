import { describe, expect, it } from 'vitest';
import { isPhoto, MAX_PHOTO_BYTES, photoId, photoType } from '../src/photo';

const jpeg = (size = 20) => Uint8Array.from({ length: size }, (_, i) => [0xff, 0xd8, 0xff][i] ?? i & 0xff);
const webp = Uint8Array.from([...'RIFF'].map((c) => c.charCodeAt(0)).concat([1, 2, 3, 4], [...'WEBP'].map((c) => c.charCodeAt(0)), [9, 9]));

describe('photos', () => {
  it('identifies a photo by the SHA-256 of its bytes', () => {
    expect(photoId(jpeg())).toMatch(/^[0-9a-f]{64}$/);
    expect(photoId(jpeg())).toBe(photoId(jpeg()));
    expect(photoId(jpeg())).not.toBe(photoId(webp));
  });

  it('recognises the two formats the app produces, and nothing else', () => {
    expect(photoType(jpeg())).toBe('image/jpeg');
    expect(photoType(webp)).toBe('image/webp');
    expect(photoType(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeNull();
    expect(photoType(Uint8Array.of(0x89, 0x50, 0x4e, 0x47))).toBeNull();
    expect(photoType(new Uint8Array(0))).toBeNull();
    expect(photoType(new TextEncoder().encode('RIFFxxxxWAVE'))).toBeNull();
  });

  it('accepts bytes as a photo only if the hash, size and format all check out', () => {
    const photo = jpeg();
    expect(isPhoto(photoId(photo), photo)).toBe(true);
    expect(isPhoto(photoId(webp), photo)).toBe(false);
    expect(isPhoto(photoId(new Uint8Array(0)), new Uint8Array(0))).toBe(false);
    const huge = jpeg(MAX_PHOTO_BYTES + 1);
    expect(isPhoto(photoId(huge), huge)).toBe(false);
    const text = new TextEncoder().encode('not an image');
    expect(isPhoto(photoId(text), text)).toBe(false);
  });
});
