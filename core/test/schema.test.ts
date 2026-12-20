import { hexToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { decodeCanonical, encodeCanonical } from '../src/codec';
import type {
  CircleId,
  CircleJoined,
  EventId,
  LogEvent,
  OwnerReclaim,
  ProfileUpdated,
  ToolCreated,
  ToolUpdated,
  TransferAccept,
  TransferOffer,
} from '../src/events';
import { decodePayload, encodePayload, SchemaError } from '../src/schema';
import { alice, bob } from './helpers';

const id = (byte: string) => byte.repeat(32) as EventId;

const created: ToolCreated = {
  type: 'tool.created',
  author: alice.publicKey,
  ts: 1_700_000_000_000,
  nonce: '00'.repeat(16),
  name: 'Cordless drill',
  category: 'Power tools',
  make: 'DeWalt',
  model: 'DCD771',
  notes: 'Two batteries in the case',
  photo: 'ab'.repeat(32),
};
const offer: TransferOffer = {
  type: 'transfer.offer',
  author: alice.publicKey,
  tool: id('11'),
  prev: id('11'),
  ts: 5,
  to: bob.publicKey,
  due: 99,
  since: 3,
  allowReshare: true,
};
const accept: TransferAccept = { type: 'transfer.accept', author: bob.publicKey, tool: id('11'), prev: id('22') };
const reclaim: OwnerReclaim = {
  type: 'owner.reclaim',
  author: alice.publicKey,
  tool: id('11'),
  prev: [id('22'), id('33')],
  ts: 6,
  outcome: 'lost',
  note: 'Left at the allotment',
};

const updated: ToolUpdated = {
  type: 'tool.updated',
  author: alice.publicKey,
  tool: id('11'),
  ts: 7,
  rev: 3,
  name: 'Cordless drill (18V)',
  category: 'Power tools',
  make: 'DeWalt',
  model: 'DCD771C2',
  notes: 'One battery is dead',
  photo: 'cd'.repeat(32),
  listing: 'paused',
};

const profile: ProfileUpdated = { type: 'profile.updated', author: alice.publicKey, ts: 8, rev: 2, name: 'Alice' };
const joined: CircleJoined = {
  type: 'circle.joined',
  author: alice.publicKey,
  circle: 'c1'.repeat(16) as CircleId,
  ts: 9,
};

/** Decode to the raw integer-keyed map, let the test tamper with it, re-encode. */
function tamper(event: LogEvent, change: (fields: Map<number, unknown>) => void): Uint8Array {
  const fields = rawFields(encodePayload(event));
  change(fields);
  return encodeCanonical(fields);
}

function rawFields(bytes: Uint8Array): Map<number, unknown> {
  return decodeCanonical(bytes) as Map<number, unknown>;
}

// Wire keys, duplicated here on purpose: changing them is a format break.
const K = { v: 0, type: 1, author: 2, tool: 3, prev: 4, ts: 5, nonce: 6, name: 7, to: 11, due: 12, allowReshare: 13, outcome: 14, rev: 16, listing: 17, circle: 18 };

describe('schema', () => {
  it.each([
    ['tool.created', created],
    ['transfer.offer', offer],
    ['transfer.accept', accept],
    ['owner.reclaim', reclaim],
    ['tool.updated', updated],
    ['profile.updated', profile],
    ['circle.joined', joined],
  ])('round-trips %s', (_name, event) => {
    expect(decodePayload(encodePayload(event))).toEqual(event);
  });

  it('round-trips events without their optional fields', () => {
    const { category: _c, notes: _n, photo: _p, make: _mk, model: _md, ...bareTool } = created;
    const { due: _d, ...bareOffer } = { ...offer, allowReshare: false };
    const { note: _note, ...bareReclaim } = reclaim;
    expect(decodePayload(encodePayload(bareTool))).toEqual(bareTool);
    expect(decodePayload(encodePayload(bareOffer))).toEqual(bareOffer);
    expect(decodePayload(encodePayload(bareReclaim))).toEqual(bareReclaim);
    const { category: _uc, notes: _un, photo: _up, make: _umk, model: _umd, ...bareUpdate } = { ...updated, listing: 'retired' as const };
    expect(decodePayload(encodePayload(bareUpdate))).toEqual(bareUpdate);
  });

  it('keeps offers and accepts small enough for one QR frame', () => {
    expect(encodePayload(offer).length + 64).toBeLessThan(260);
    expect(encodePayload(accept).length + 64).toBeLessThan(190);
  });

  it('sorts and de-duplicates reclaim parents so one set has one encoding', () => {
    const a = encodePayload({ ...reclaim, prev: [id('33'), id('22'), id('33')] });
    expect(a).toEqual(encodePayload(reclaim));
  });

  it('gives an accept no timestamp, so accepting twice yields the same bytes', () => {
    expect(encodePayload(accept)).toEqual(encodePayload({ ...accept }));
    expect(rawFields(encodePayload(accept)).has(K.ts)).toBe(false);
  });

  it.each<[string, LogEvent, (f: Map<number, unknown>) => void]>([
    ['unknown version', created, (f) => f.set(K.v, 2)],
    ['missing author', created, (f) => f.delete(K.author)],
    ['author of wrong length', created, (f) => f.set(K.author, new Uint8Array(31))],
    ['author not bytes', created, (f) => f.set(K.author, 'alice')],
    ['missing name', created, (f) => f.delete(K.name)],
    ['empty name', created, (f) => f.set(K.name, '')],
    ['overlong name', created, (f) => f.set(K.name, 'x'.repeat(101))],
    ['name not a string', created, (f) => f.set(K.name, 7)],
    ['nonce of wrong length', created, (f) => f.set(K.nonce, new Uint8Array(8))],
    ['negative timestamp', created, (f) => f.set(K.ts, -1)],
    ['fractional timestamp', created, (f) => f.set(K.ts, 1.5)],
    ['tool.created with a tool field', created, (f) => f.set(K.tool, new Uint8Array(32))],
    ['offer missing receiver', offer, (f) => f.delete(K.to)],
    ['offer missing prev', offer, (f) => f.delete(K.prev)],
    ['offer with a list prev', offer, (f) => f.set(K.prev, [new Uint8Array(32)])],
    ['offer with allowReshare false on the wire', offer, (f) => f.set(K.allowReshare, false)],
    ['offer with non-integer due', offer, (f) => f.set(K.due, 'tomorrow')],
    ['accept with a timestamp', accept, (f) => f.set(K.ts, 1)],
    ['reclaim with unknown outcome', reclaim, (f) => f.set(K.outcome, 3)],
    ['reclaim with empty prev', reclaim, (f) => f.set(K.prev, [])],
    ['reclaim with single prev not in a list', reclaim, (f) => f.set(K.prev, new Uint8Array(32))],
    [
      'reclaim with unsorted prev',
      reclaim,
      (f) => f.set(K.prev, [new Uint8Array(32).fill(0x33), new Uint8Array(32).fill(0x22)]),
    ],
    [
      'reclaim with duplicate prev',
      reclaim,
      (f) => f.set(K.prev, [new Uint8Array(32).fill(0x22), new Uint8Array(32).fill(0x22)]),
    ],
    ['update with revision 0', updated, (f) => f.set(K.rev, 0)],
    ['update missing revision', updated, (f) => f.delete(K.rev)],
    ['update with unknown listing', updated, (f) => f.set(K.listing, 9)],
    ['update missing listing', updated, (f) => f.delete(K.listing)],
    ['update missing tool', updated, (f) => f.delete(K.tool)],
    ['update with a prev', updated, (f) => f.set(K.prev, new Uint8Array(32))],
    ['an over-long make', created, (f) => f.set(19, 'x'.repeat(41))],
    ['an over-long model', updated, (f) => f.set(21, 'x'.repeat(61))],
    ['make on an event that has none', offer, (f) => f.set(19, 'DeWalt')],
    ['a since that is not a time', offer, (f) => f.set(29, 'March')],
    ['since on an event that has none', created, (f) => f.set(29, 3)],
    ['profile with revision 0', profile, (f) => f.set(K.rev, 0)],
    ['profile with an over-long name', profile, (f) => f.set(K.name, 'x'.repeat(41))],
    ['profile with a tool field', profile, (f) => f.set(K.tool, new Uint8Array(32))],
    ['join with a circle id of the wrong length', joined, (f) => f.set(K.circle, new Uint8Array(32))],
    ['join without a circle', joined, (f) => f.delete(K.circle)],
    ['reclaim with malformed prev entry', reclaim, (f) => f.set(K.prev, [new Uint8Array(3)])],
  ])('rejects %s', (_name, event, change) => {
    expect(() => decodePayload(tamper(event, change))).toThrow(SchemaError);
  });

  it('rejects payloads that are not a map', () => {
    expect(() => decodePayload(encodeCanonical([1, 2]))).toThrow(SchemaError);
  });

  it('rejects non-canonical payload bytes', () => {
    expect(() => decodePayload(Uint8Array.from([0xa1, 0x18, 0x00, 0x01]))).toThrow(SchemaError);
  });

  it('rejects map keys that are not integers', () => {
    expect(() => decodePayload(encodeCanonical(new Map([['v', 1]])))).toThrow(SchemaError);
  });
});

describe('events from newer versions', () => {
  const unknownOf = (bytes: Uint8Array) => {
    const event = decodePayload(bytes);
    if (event.type !== 'unknown') throw new Error(`expected unknown, got ${event.type}`);
    return event;
  };

  it('keeps an unknown odd field on a known event, and otherwise reads it as normal', () => {
    const decoded = decodePayload(tamper(created, (f) => f.set(41, 'cordless').set(43, new Uint8Array([1, 2]))));
    expect(decoded).toEqual({ ...created, extra: { '41': 'cordless', '43': '0102' } });
  });

  it('treats a known event with an unknown even field as not understood, and critical', () => {
    const event = unknownOf(tamper(offer, (f) => f.set(40, 7)));
    expect(event).toMatchObject({
      type: 'unknown',
      code: 2,
      critical: true,
      author: offer.author,
      tool: offer.tool,
      prev: [offer.prev],
      ts: offer.ts,
    });
    // Everything outside the envelope is there to be shown, known fields included.
    expect(event.fields).toMatchObject({ '11': bob.publicKey, '12': 99, '13': true, '40': 7 });
  });

  it('reads the envelope of an unknown kind of event: odd codes can be ignored, even ones cannot', () => {
    const fields = (code: number) =>
      new Map<number, unknown>([
        [K.v, 1],
        [K.type, code],
        [K.author, hexToBytes(alice.publicKey)],
        [K.tool, new Uint8Array(32).fill(0x11)],
        [K.prev, [new Uint8Array(32).fill(0x22), new Uint8Array(32).fill(0x33)]],
        [K.ts, 77],
        [50, new Map<unknown, unknown>([[1, 'nested'], ['k', [new Uint8Array([255])]]])],
      ]);
    expect(unknownOf(encodeCanonical(fields(99)))).toEqual({
      type: 'unknown',
      code: 99,
      critical: false,
      author: alice.publicKey,
      tool: id('11'),
      prev: [id('22'), id('33')],
      ts: 77,
      fields: { '50': { '1': 'nested', k: ['ff'] } },
    });
    expect(unknownOf(encodeCanonical(fields(8))).critical).toBe(true);
  });

  it('accepts an unknown kind of event that is about no tool', () => {
    const bytes = encodeCanonical(new Map<number, unknown>([[K.v, 1], [K.type, 11], [K.author, hexToBytes(alice.publicKey)], [31, 'hello']]));
    const event = unknownOf(bytes);
    expect(event).toEqual({ type: 'unknown', code: 11, critical: false, author: alice.publicKey, fields: { '31': 'hello' } });
    expect('tool' in event).toBe(false);
  });

  it('still insists on a sound envelope', () => {
    const base = () => new Map<number, unknown>([[K.v, 1], [K.type, 9], [K.author, hexToBytes(alice.publicKey)]]);
    const cases: ((f: Map<number, unknown>) => void)[] = [
      (f) => f.set(K.tool, new Uint8Array(5)),
      (f) => f.set(K.prev, 'not an id'),
      (f) => f.set(K.prev, []),
      (f) => f.set(K.ts, -1),
      (f) => f.set(K.author, 'alice'),
      (f) => f.set(K.v, 2),
    ];
    for (const change of cases) {
      const f = base();
      change(f);
      expect(() => decodePayload(encodeCanonical(f))).toThrow(SchemaError);
    }
  });

  it('refuses payloads over the size cap, so ignored fields cannot be used to bloat storage', () => {
    const big = tamper(created, (f) => f.set(41, 'x'.repeat(5000)));
    expect(() => decodePayload(big)).toThrow(/too large/);
    expect(decodePayload(tamper(created, (f) => f.set(41, 'x'.repeat(2000)))).type).toBe('tool.created');
  });

  it('refuses to write an event it does not understand', () => {
    const event = unknownOf(tamper(offer, (f) => f.set(40, 7)));
    expect(() => encodePayload(event)).toThrow(SchemaError);
  });
});
