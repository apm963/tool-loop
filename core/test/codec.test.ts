import { describe, expect, it } from 'vitest';
import { CodecError, decodeCanonical, encodeCanonical } from '../src/codec';

const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (b) => parseInt(b, 16));

describe('codec', () => {
  it('round-trips maps with integer keys, bytes, strings and arrays', () => {
    const value = new Map<number, unknown>([
      [0, 1],
      [1, new Uint8Array([1, 2, 3])],
      [2, 'drill'],
      [3, [true, 7]],
    ]);
    expect(decodeCanonical(encodeCanonical(value))).toEqual(value);
  });

  it('encodes the same map identically regardless of insertion order', () => {
    const a = new Map([[1, 'a'], [2, 'b'], [10, 'c']]);
    const b = new Map([[10, 'c'], [2, 'b'], [1, 'a']]);
    expect(encodeCanonical(a)).toEqual(encodeCanonical(b));
  });

  it.each([
    ['integer not in shortest form', '1801'],
    ['length not in shortest form', '5801ff'],
    ['map keys out of order', 'a202000100'],
    ['duplicate map keys', 'a201000100'],
    ['indefinite-length array', '9f01ff'],
    ['integer encoded as float', 'f93c00'],
    ['trailing bytes', '0100'],
    ['tagged value', 'c101'],
    ['undefined', 'f7'],
    ['NaN', 'f97e00'],
    ['truncated input', '5803ff'],
    ['empty input', ''],
  ])('rejects %s', (_name, bytes) => {
    expect(() => decodeCanonical(hex(bytes))).toThrow(CodecError);
  });
});
