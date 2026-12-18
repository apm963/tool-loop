import { decode, encode } from 'cborg';

export class CodecError extends Error {}

/** Deterministic CBOR: shortest-form integers and lengths, sorted map keys. */
export function encodeCanonical(value: unknown): Uint8Array {
  return encode(value);
}

/**
 * Decodes CBOR and rejects anything that is not the one canonical encoding of
 * its value, so a given event can only ever have one byte representation.
 */
export function decodeCanonical(bytes: Uint8Array): unknown {
  let value: unknown;
  try {
    value = decode(bytes, {
      strict: true,
      useMaps: true,
      allowIndefinite: false,
      allowUndefined: false,
      allowNaN: false,
      allowInfinity: false,
      allowBigInt: false,
      rejectDuplicateMapKeys: true,
      rejectInvalidUtf8: true,
    });
  } catch (cause) {
    throw new CodecError('invalid CBOR', { cause });
  }
  // cborg's strict mode does not check map key order or float width; re-encoding does.
  if (!bytesEqual(encodeCanonical(value), bytes)) throw new CodecError('non-canonical CBOR');
  return value;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
