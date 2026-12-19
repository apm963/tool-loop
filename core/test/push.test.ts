import { describe, expect, it } from 'vitest';
import { joinCircle, updatePush } from '../src/author';
import { circleIdOf, circleScope } from '../src/circles';
import { decodeCanonical, encodeCanonical } from '../src/codec';
import type { PushTarget } from '../src/events';
import { admit } from '../src/limits';
import { EventLog } from '../src/log';
import { decodePayload, encodePayload, SchemaError } from '../src/schema';
import { alice, bob, carol, World } from './helpers';

const circle = circleIdOf(new Uint8Array(32).fill(7));
const target: PushTarget = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc123:def',
  p256dh: '04' + 'ab'.repeat(64),
  auth: 'cd'.repeat(16),
};

describe('push.updated', () => {
  it('round-trips with and without an address', () => {
    const on = updatePush(alice, undefined, target, 5);
    expect(decodePayload(on.payload)).toEqual({ type: 'push.updated', author: alice.publicKey, ts: 5, rev: 1, target });
    const off = updatePush(alice, on, null, 6);
    expect(decodePayload(off.payload)).toEqual({ type: 'push.updated', author: alice.publicKey, ts: 6, rev: 2 });
  });

  it('uses an odd type code, so versions from before it existed keep and ignore it', () => {
    const fields = decodeCanonical(updatePush(alice, undefined, target, 5).payload) as Map<number, unknown>;
    expect((fields.get(1) as number) % 2).toBe(1);
  });

  it.each<[string, (f: Map<number, unknown>) => void]>([
    ['an address without keys', (f) => f.delete(25)],
    ['keys without an address', (f) => f.delete(23)],
    ['an address that is not https', (f) => f.set(23, 'http://example.com/x')],
    ['an address that is not a URL', (f) => f.set(23, 'javascript:alert(1)')],
    ['an over-long address', (f) => f.set(23, `https://example.com/${'x'.repeat(1024)}`)],
    ['a public key of the wrong length', (f) => f.set(25, new Uint8Array(33))],
    ['an auth secret of the wrong length', (f) => f.set(27, new Uint8Array(8))],
    ['revision 0', (f) => f.set(16, 0)],
  ])('rejects %s', (_name, change) => {
    const fields = decodeCanonical(encodePayload(updatePush(alice, undefined, target, 5).event)) as Map<number, unknown>;
    change(fields);
    expect(() => decodePayload(encodeCanonical(fields))).toThrow(SchemaError);
  });

  it('keeps the highest revision per person, whatever the order', () => {
    const first = updatePush(alice, undefined, target, 1);
    const off = updatePush(alice, first, null, 2);
    for (const order of [[first, off], [off, first]]) {
      const log = new EventLog();
      for (const e of order) log.add(e);
      expect(log.push(alice.publicKey)?.id).toBe(off.id);
      expect(log.push(alice.publicKey)?.event.target).toBeUndefined();
    }
    expect(new EventLog().push(bob.publicKey)).toBeUndefined();
  });

  it('is admitted only when it would replace what is held, by the log\'s own tie-break', () => {
    const a = updatePush(alice, undefined, target, 1);
    const b = updatePush(alice, undefined, { ...target, auth: 'ee'.repeat(16) }, 2);
    const [winner, loser] = a.id > b.id ? [a, b] : [b, a];
    const holdsLoser = new EventLog();
    holdsLoser.add(loser);
    expect(admit(holdsLoser, [winner])).toEqual({ accepted: [winner], refused: 0 });
    const holdsWinner = new EventLog();
    holdsWinner.add(winner);
    expect(admit(holdsWinner, [loser])).toEqual({ accepted: [], refused: 1 });
  });

  it('is shared with fellow members of a circle and nobody else', () => {
    const w = new World();
    w.add(joinCircle(alice, circle, 1));
    w.add(joinCircle(bob, circle, 1));
    const alices = w.add(updatePush(alice, undefined, target, 1));
    const carols = w.add(updatePush(carol, undefined, target, 1));
    // Carol is in the picture only as a borrower of Alice's tool, not as a member.
    w.lend(alice, w.tool(alice), carol);
    const scope = circleScope(w.log, circle).map((e) => e.id);
    expect(scope).toContain(alices.id);
    expect(scope).not.toContain(carols.id);
  });
});
