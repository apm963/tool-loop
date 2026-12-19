import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodePush, encodePush, MAX_PUSH_BYTES } from '../src/push-text';

describe('push payload text', () => {
  it('round-trips any message as plain text', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 300 }), (message) => {
        const text = encodePush(message);
        expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(decodePush(text)).toEqual(message);
      }),
    );
  });

  it('fits the largest allowed message within what the relay accepts', () => {
    expect(new TextEncoder().encode(encodePush(new Uint8Array(MAX_PUSH_BYTES).fill(255))).length).toBeLessThanOrEqual(3000);
  });

  it('returns null for anything that is not such text', () => {
    expect(decodePush(undefined)).toBeNull();
    expect(decodePush(null)).toBeNull();
    expect(decodePush('')).toBeNull();
    expect(decodePush('{"not":"ours"}')).toBeNull();
    expect(decodePush('a')).toBeNull();
  });
});
