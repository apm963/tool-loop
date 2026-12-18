import { ed25519 } from '@noble/curves/ed25519.js';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createTool } from '../src/author';
import { decodeCanonical, encodeCanonical } from '../src/codec';
import { fingerprint, generateIdentity, identityFromSecret } from '../src/identity';
import { encodePayload, SchemaError } from '../src/schema';
import { encodeSigned, eventId, isVerified, openEvent, signEvent } from '../src/sign';
import { alice, bob } from './helpers';

const tool = () => createTool(alice, { name: 'Drill' }, { now: 5, nonce: new Uint8Array(16) });

describe('identity', () => {
  it('generates distinct 32-byte keys', () => {
    const a = generateIdentity();
    const b = generateIdentity();
    expect(a.publicKey).toMatch(/^[0-9a-f]{64}$/);
    expect(a.secretKey).toHaveLength(32);
    expect(a.publicKey).not.toBe(b.publicKey);
  });

  it('derives the same public key from the same secret', () => {
    expect(identityFromSecret(alice.secretKey).publicKey).toBe(alice.publicKey);
  });

  it('rejects a secret of the wrong length', () => {
    expect(() => identityFromSecret(new Uint8Array(31))).toThrow();
  });

  it('gives a short, stable fingerprint per key', () => {
    expect(fingerprint(alice.publicKey)).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/);
    expect(fingerprint(alice.publicKey)).toBe(fingerprint(alice.publicKey));
    expect(fingerprint(alice.publicKey)).not.toBe(fingerprint(bob.publicKey));
  });
});

describe('sign and open', () => {
  it('round-trips a signed event through the wire format', () => {
    const signed = tool();
    const opened = openEvent(encodeSigned(signed));
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.event.id).toBe(signed.id);
    expect(opened.event.event).toEqual(signed.event);
    expect(isVerified(opened.event)).toBe(true);
  });

  it('derives the id from the payload only', () => {
    const signed = tool();
    expect(signed.id).toBe(eventId(signed.payload));
    expect(signed.id).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses to sign an event for a different author', () => {
    expect(() => signEvent(tool().event, bob.secretKey)).toThrow(/author/);
  });

  it('refuses to sign an event that fails the schema', () => {
    expect(() => createTool(alice, { name: '' }, { now: 1 })).toThrow();
  });

  it('rejects a signature made by another key', () => {
    const signed = tool();
    const forged = ed25519.sign(signed.payload, bob.secretKey);
    const opened = openEvent(encodeCanonical([signed.payload, forged]));
    expect(opened).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('rejects a signature made without the domain tag', () => {
    const payload = encodePayload(tool().event);
    const sig = ed25519.sign(payload, alice.secretKey);
    expect(openEvent(encodeCanonical([payload, sig]))).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('rejects an author that is not a valid curve point', () => {
    const fields = decodeCanonical(tool().payload) as Map<number, unknown>;
    // y = 2 has no matching x on the curve, so this cannot be a public key.
    fields.set(2, Uint8Array.of(2, ...new Uint8Array(31)));
    const wire = encodeCanonical([encodeCanonical(fields), new Uint8Array(64)]);
    expect(openEvent(wire)).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('refuses to sign fields that are not valid hex', () => {
    expect(() => createTool(alice, { name: 'Drill', photo: 'not hex' }, { now: 1 })).toThrow(SchemaError);
  });

  it('rejects a payload that fails the schema', () => {
    const payload = encodeCanonical(new Map([[0, 1]]));
    const sig = new Uint8Array(64);
    expect(openEvent(encodeCanonical([payload, sig]))).toMatchObject({ ok: false, reason: 'schema' });
  });

  it.each([
    ['not CBOR', new Uint8Array([0xff])],
    ['not an array', encodeCanonical('hello')],
    ['wrong arity', encodeCanonical([new Uint8Array(1)])],
    ['payload not bytes', encodeCanonical(['x', new Uint8Array(64)])],
    ['signature wrong length', encodeCanonical([new Uint8Array(1), new Uint8Array(63)])],
  ])('rejects malformed wire data: %s', (_name, wire) => {
    expect(openEvent(wire)).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('rejects any single-byte corruption of a signed event', () => {
    const wire = encodeSigned(tool());
    fc.assert(
      fc.property(fc.nat(wire.length - 1), fc.integer({ min: 1, max: 255 }), (index, xor) => {
        const corrupt = wire.slice();
        corrupt[index] = corrupt[index]! ^ xor;
        expect(openEvent(corrupt).ok).toBe(false);
      }),
    );
  });

  it('never throws on arbitrary bytes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 300 }), (bytes) => {
        expect(openEvent(bytes).ok).toBe(false);
      }),
    );
  });

  it('does not mark hand-built objects as verified', () => {
    expect(isVerified({ ...tool() })).toBe(false);
  });
});
