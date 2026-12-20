import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { joinCircle, updateProfile } from '../src/author';
import { circleIdOf, newCircleKey } from '../src/circles';
import { deflateSync } from 'fflate';
import { createTool } from '../src/author';
import { decodeCanonical, encodeCanonical } from '../src/codec';
import { seal } from '../src/envelope';
import type { CircleId, SignedEvent } from '../src/events';
import { decodeMessage, encodeBundle, encodeInvite, openClaim, openRequest, signClaim, signRequest } from '../src/message';
import { encodeSigned } from '../src/sign';
import { alice, bob, World } from './helpers';

const key = new Uint8Array(32).fill(7);
const circle = circleIdOf(key);
const keyOf = (id: CircleId) => (id === circle ? key : undefined);
const noKeys = () => undefined;
const ids = (events: SignedEvent[]) => events.map((e) => e.id);

function sample() {
  const w = new World();
  const tool = w.tool(alice);
  const offer = w.offer(alice, tool, bob);
  return { w, tool, offer, events: [w.log.get(tool)!, offer, updateProfile(alice, undefined, 'Alice', 1)] };
}

describe('invite', () => {
  it('round-trips the circle name, key and bootstrap events without needing any key', () => {
    const events = [joinCircle(alice, circle, 1), updateProfile(alice, undefined, 'Alice', 1)];
    const decoded = decodeMessage(encodeInvite({ name: 'Elm Street', key, events }), noKeys);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok || decoded.message.kind !== 'invite') throw new Error('expected an invite');
    expect(decoded.message).toMatchObject({ name: 'Elm Street', circle, key });
    expect(ids(decoded.message.events)).toEqual(ids(events));
    expect(decoded.dropped).toBe(0);
  });

  it.each([
    ['empty name', ['', key, []]],
    ['over-long name', ['x'.repeat(41), key, []]],
    ['short key', ['Elm', new Uint8Array(16), []]],
    ['events not a list', ['Elm', key, 7]],
    ['extra field', ['Elm', key, [], 1]],
  ])('rejects an invite with %s', (_name, body) => {
    expect(decodeMessage(encodeCanonical([1, 1, ...body]), noKeys)).toEqual({ ok: false, reason: 'malformed' });
  });
});

describe('bundle', () => {
  it('round-trips events, focus and a borrow request for a member', () => {
    const { tool, offer, events } = sample();
    const request = signRequest(bob, { tool, ts: 9, note: ' For Saturday ' });
    const decoded = decodeMessage(encodeBundle(key, { events, focus: offer.id, request }), keyOf);
    if (!decoded.ok || decoded.message.kind !== 'bundle') throw new Error('expected a bundle');
    expect(decoded.message.circle).toBe(circle);
    expect(ids(decoded.message.events)).toEqual(ids(events));
    expect(decoded.message.focus).toBe(offer.id);
    expect(decoded.message.request).toEqual({ tool, from: bob.publicKey, ts: 9, note: 'For Saturday' });
  });

  it('leaves focus and request absent when not given', () => {
    const decoded = decodeMessage(encodeBundle(key, { events: sample().events }), keyOf);
    if (!decoded.ok || decoded.message.kind !== 'bundle') throw new Error('expected a bundle');
    expect('focus' in decoded.message).toBe(false);
    expect('request' in decoded.message).toBe(false);
  });

  it('cannot be read without the circle key, and does not expose its contents', () => {
    const { events, tool } = sample();
    const bytes = encodeBundle(key, { events });
    expect(decodeMessage(bytes, noKeys)).toEqual({ ok: false, reason: 'unknown-circle' });
    expect(decodeMessage(bytes, () => newCircleKey())).toEqual({ ok: false, reason: 'cannot-decrypt' });
    const hex = bytesToHex(bytes);
    expect(hex).not.toContain(tool);
    expect(hex).not.toContain(alice.publicKey);
  });

  it('drops events that fail verification and counts them', () => {
    const { events } = sample();
    const forged = encodeSigned(events[0]!).slice();
    forged[forged.length - 1] = forged[forged.length - 1]! ^ 1;
    // Build the sealed payload by hand, as a malicious member holding the key could.
    const circleBytes = hexToBytes(circle);
    const context = concatBytes(utf8ToBytes('toolloop/v1/bundle'), circleBytes);
    const inner = encodeCanonical([[encodeSigned(events[1]!), forged, 'junk'], null, null, null, null, null, null, null, null, 'from the future']);
    const bytes = encodeCanonical([1, 2, circleBytes, seal(key, inner, context)]);
    const decoded = decodeMessage(bytes, keyOf);
    if (!decoded.ok) throw new Error(decoded.reason);
    expect(ids(decoded.message.events)).toEqual([events[1]!.id]);
    expect(decoded.dropped).toBe(2);
  });

  it('carries a label, and compresses text without changing anything', () => {
    const w = new World();
    const notes = 'Two batteries and the charger are in the case. Please return it with both charged. '.repeat(5);
    const tool = w.add(createTool(alice, { name: 'Cordless drill', notes }, { now: 1 }));
    const offer = w.offer(alice, tool.id, bob);
    const bytes = encodeBundle(key, { events: [tool, offer], focus: offer.id, label: 'Cordless drill' });
    // Smaller than the events alone, despite the encryption overhead on top.
    expect(bytes.length).toBeLessThan(encodeSigned(tool).length + encodeSigned(offer).length);
    const decoded = decodeMessage(bytes, keyOf);
    if (!decoded.ok || decoded.message.kind !== 'bundle') throw new Error('expected a bundle');
    expect(ids(decoded.message.events)).toEqual([tool.id, offer.id]);
    expect(decoded.message.events[0]!.payload).toEqual(tool.payload);
    expect(decoded.message.label).toBe('Cordless drill');
  });

  it('carries photo requests and photos', () => {
    const photo = Uint8Array.of(0xff, 0xd8, 0xff, 1, 2, 3);
    const wants = ['ab'.repeat(32), 'cd'.repeat(32)];
    const decoded = decodeMessage(encodeBundle(key, { events: [], wants, photos: [photo] }), keyOf);
    if (!decoded.ok || decoded.message.kind !== 'bundle') throw new Error('expected a bundle');
    expect(decoded.message.wants).toEqual(wants);
    const answered = decodeMessage(encodeBundle(key, { events: [], seen: Uint8Array.of(1, 2, 3) }), keyOf);
    expect(answered.ok && answered.message.kind === 'bundle' && answered.message.seen).toEqual(Uint8Array.of(1, 2, 3));
    expect(decoded.message.photos).toEqual([photo]);

    const plain = decodeMessage(encodeBundle(key, { events: [], wants: [], photos: [] }), keyOf);
    if (!plain.ok || plain.message.kind !== 'bundle') throw new Error('expected a bundle');
    expect('wants' in plain.message || 'photos' in plain.message).toBe(false);
  });

  it('rejects malformed photo requests and photos', () => {
    const circleBytes = hexToBytes(circle);
    const context = concatBytes(utf8ToBytes('toolloop/v1/bundle'), circleBytes);
    const wrap = (inner: unknown[]) => encodeCanonical([1, 2, circleBytes, seal(key, encodeCanonical(inner), context)]);
    for (const tail of [[[new Uint8Array(5)], null], ['x', null], [null, ['not bytes']], [null, 7], [null, null, 'not bytes']]) {
      expect(decodeMessage(wrap([[], null, null, null, null, ...tail]), keyOf)).toEqual({ ok: false, reason: 'malformed' });
    }
    expect(decodeMessage(wrap([[], null, null, null]), keyOf)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('leaves a bundle uncompressed when compressing would not help', () => {
    const kindOf = (bytes: Uint8Array) => (decodeCanonical(bytes) as unknown[])[1];
    // Random bytes stand in for an image, which is already compressed.
    const noise = newCircleKey();
    const dense = encodeBundle(key, { events: [], photos: [concatBytes(noise, noise.slice().reverse(), newCircleKey())] });
    expect(kindOf(dense)).toBe(2);
    expect(decodeMessage(dense, keyOf).ok).toBe(true);
    const wordy = createTool(alice, { name: 'Drill', notes: 'again and again and '.repeat(20) }, { now: 1 });
    expect(kindOf(encodeBundle(key, { events: [wordy] }))).toBe(3);
  });

  it('refuses a compressed bundle that is corrupt or expands without limit', () => {
    const circleBytes = hexToBytes(circle);
    const context = concatBytes(utf8ToBytes('toolloop/v1/bundle'), circleBytes);
    const wrap = (plain: Uint8Array) => encodeCanonical([1, 3, circleBytes, seal(key, plain, context)]);
    expect(decodeMessage(wrap(new Uint8Array([1, 2, 3, 4])), keyOf)).toEqual({ ok: false, reason: 'malformed' });
    const bomb = deflateSync(new Uint8Array(9 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(20_000);
    expect(decodeMessage(wrap(bomb), keyOf)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('rejects other versions and kinds', () => {
    expect(decodeMessage(encodeCanonical([2, 1, 'Elm', key, []]), noKeys)).toEqual({
      ok: false,
      reason: 'unsupported-version',
    });
    expect(decodeMessage(encodeCanonical([1, 9]), noKeys)).toEqual({ ok: false, reason: 'malformed' });
    expect(decodeMessage(encodeCanonical('hello'), noKeys)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('never throws on arbitrary bytes or on corruption of a real bundle', () => {
    const bytes = encodeBundle(key, { events: sample().events });
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 200 }), (junk) => {
        expect(decodeMessage(junk, keyOf).ok).toBe(false);
      }),
    );
    fc.assert(
      fc.property(fc.nat(bytes.length - 1), fc.integer({ min: 1, max: 255 }), (index, xor) => {
        const corrupt = bytes.slice();
        corrupt[index] = corrupt[index]! ^ xor;
        expect(decodeMessage(corrupt, keyOf).ok).toBe(false);
      }),
    );
  });
});

describe('borrow request', () => {
  const tool = sample().tool;

  it('round-trips, with and without a note', () => {
    expect(openRequest(signRequest(bob, { tool, ts: 5 }))).toEqual({ tool, from: bob.publicKey, ts: 5 });
    expect(openRequest(signRequest(bob, { tool, ts: 5, note: 'Please' }))?.note).toBe('Please');
    expect(openRequest(signRequest(bob, { tool, ts: 5, note: '   ' }))).toEqual({ tool, from: bob.publicKey, ts: 5 });
  });

  it('rejects any corruption, so nobody can alter who is asking or for what', () => {
    const wire = signRequest(bob, { tool, ts: 5, note: 'Please' });
    fc.assert(
      fc.property(fc.nat(wire.length - 1), fc.integer({ min: 1, max: 255 }), (index, xor) => {
        const corrupt = wire.slice();
        corrupt[index] = corrupt[index]! ^ xor;
        expect(openRequest(corrupt)).toBeNull();
      }),
    );
    expect(openRequest(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(openRequest(encodeCanonical([new Uint8Array(1), new Uint8Array(64)]))).toBeNull();
    expect(openRequest(encodeCanonical(['x']))).toBeNull();
  });
});

describe('loan claim', () => {
  const full = {
    to: alice.publicKey,
    ts: 5,
    name: 'Ladder',
    category: 'Access',
    make: 'Werner',
    model: 'D6228',
    notes: 'The tall one',
    since: 2,
    due: 9,
  };

  it('round-trips, with and without its optional details', () => {
    expect(openClaim(signClaim(bob, full))).toEqual({ ...full, from: bob.publicKey });
    const bare = { to: alice.publicKey, ts: 5, name: 'Ladder', since: 2 };
    expect(openClaim(signClaim(bob, bare))).toEqual({ ...bare, from: bob.publicKey });
  });

  it('travels in a bundle, which a reader that stops at the fields it knows still accepts', () => {
    const claim = signClaim(bob, full);
    const decoded = decodeMessage(encodeBundle(key, { events: [], claim }), keyOf);
    if (!decoded.ok || decoded.message.kind !== 'bundle') throw new Error('expected a bundle');
    expect(decoded.message.claim).toEqual({ ...full, from: bob.publicKey });
    expect('claim' in (decodeMessage(encodeBundle(key, { events: [] }), keyOf) as { message: object }).message).toBe(false);
  });

  it('refuses to sign details no tool could have', () => {
    expect(() => signClaim(bob, { ...full, name: '' })).toThrow(/out of range/);
    expect(() => signClaim(bob, { ...full, name: 'x'.repeat(101) })).toThrow(/out of range/);
    expect(() => signClaim(bob, { ...full, notes: 'x'.repeat(501) })).toThrow(/out of range/);
    expect(() => signClaim(bob, { ...full, since: -1 })).toThrow();
  });

  it('rejects any corruption, so nobody can alter who claims what of whom', () => {
    const wire = signClaim(bob, full);
    fc.assert(
      fc.property(fc.nat(wire.length - 1), fc.integer({ min: 1, max: 255 }), (index, xor) => {
        const corrupt = wire.slice();
        corrupt[index] = corrupt[index]! ^ xor;
        expect(openClaim(corrupt)).toBeNull();
      }),
    );
    expect(openClaim(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(openClaim(encodeCanonical([new Uint8Array(1), new Uint8Array(64)]))).toBeNull();
    expect(openClaim(signRequest(bob, { tool: sample().tool, ts: 5 }))).toBeNull();
  });

  it('rejects a bundle whose claim is not one', () => {
    const inner = encodeCanonical([[], null, null, null, null, null, null, null, new Uint8Array([1])]);
    const circleBytes = hexToBytes(circle);
    const sealed = seal(key, inner, concatBytes(utf8ToBytes('toolloop/v1/bundle'), circleBytes));
    expect(decodeMessage(encodeCanonical([1, 2, circleBytes, sealed]), keyOf)).toEqual({ ok: false, reason: 'malformed' });
  });
});
