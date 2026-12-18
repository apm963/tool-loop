import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { decodeCanonical, encodeCanonical } from './codec';
import type { EventId, LogEvent, SignedEvent } from './events';
import { decodePayload, encodePayload } from './schema';

/**
 * Prefixed to the payload before signing, so a signature made here can never
 * be valid for any other kind of message signed with the same key.
 */
const DOMAIN = utf8ToBytes('toolloop/v1/event');

const SIGNATURE_LENGTH = 64;

/** Events this module has signed or verified itself. `EventLog` accepts nothing else. */
const verified = new WeakSet<SignedEvent>();

export function isVerified(event: SignedEvent): boolean {
  return verified.has(event);
}

/** The ID covers the payload only, so it cannot be altered by re-signing the same content. */
export function eventId(payload: Uint8Array): EventId {
  return bytesToHex(sha256(payload)) as EventId;
}

export function signEvent<E extends LogEvent>(event: E, secretKey: Uint8Array): SignedEvent<E> {
  if (bytesToHex(ed25519.getPublicKey(secretKey)) !== event.author) {
    throw new Error('event author does not match the signing key');
  }
  const payload = encodePayload(event);
  const sig = signBytes(DOMAIN, payload, secretKey);
  // Re-decode so `event` is exactly what any other device will read from the bytes.
  const signed: SignedEvent<E> = { id: eventId(payload), payload, sig, event: decodePayload(payload) as E };
  verified.add(signed);
  return signed;
}

/** Wire form: a CBOR array of [payload bytes, signature]. */
export function encodeSigned(event: SignedEvent): Uint8Array {
  return encodeCanonical([event.payload, event.sig]);
}

export type OpenFailure = 'malformed' | 'schema' | 'bad-signature';
export type OpenResult = { ok: true; event: SignedEvent } | { ok: false; reason: OpenFailure };

/** Parses and verifies untrusted wire bytes. Never throws. */
export function openEvent(wire: Uint8Array): OpenResult {
  let outer: unknown;
  try {
    outer = decodeCanonical(wire);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!Array.isArray(outer) || outer.length !== 2) return { ok: false, reason: 'malformed' };
  const [payload, sig] = outer as unknown[];
  if (!(payload instanceof Uint8Array) || !(sig instanceof Uint8Array) || sig.length !== SIGNATURE_LENGTH) {
    return { ok: false, reason: 'malformed' };
  }

  let event: LogEvent;
  try {
    event = decodePayload(payload);
  } catch {
    return { ok: false, reason: 'schema' };
  }
  if (!verifyBytes(DOMAIN, payload, sig, hexToBytes(event.author))) return { ok: false, reason: 'bad-signature' };

  const signed: SignedEvent = { id: eventId(payload), payload, sig, event };
  verified.add(signed);
  return { ok: true, event: signed };
}

/** Signs `domain || message`. Every kind of signed thing gets its own domain. */
export function signBytes(domain: Uint8Array, message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  return ed25519.sign(concatBytes(domain, message), secretKey);
}

export function verifyBytes(domain: Uint8Array, message: Uint8Array, sig: Uint8Array, publicKey: Uint8Array): boolean {
  try {
    // zip215: false selects strict RFC 8032 verification.
    return ed25519.verify(sig, concatBytes(domain, message), publicKey, { zip215: false });
  } catch {
    // Defensive: noble 2.5.0 returns false for bad keys of the right length, but
    // callers promise never to throw on untrusted input.
    return false;
  }
}
