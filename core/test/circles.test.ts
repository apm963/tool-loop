import { describe, expect, it } from 'vitest';
import { joinCircle, updateProfile, updateTool } from '../src/author';
import { chainDependencies, circleIdOf, circleScope, liveRoomOf, newCircleKey } from '../src/circles';
import { unseal, seal } from '../src/envelope';
import { EventLog } from '../src/log';
import { alice, bob, carol, dave, World } from './helpers';

const key = new Uint8Array(32).fill(7);
const circle = circleIdOf(key);

describe('circle keys', () => {
  it('derives a stable 16-byte id that differs per key and does not reveal the key', () => {
    expect(circle).toMatch(/^[0-9a-f]{32}$/);
    expect(circleIdOf(key)).toBe(circle);
    const other = newCircleKey();
    expect(other).toHaveLength(32);
    expect(circleIdOf(other)).not.toBe(circle);
    expect(circle).not.toContain('0707');
  });
});

describe('live room', () => {
  it('derives a stable room and password that reveal neither the key nor the circle id', () => {
    const room = liveRoomOf(key);
    expect(liveRoomOf(key)).toEqual(room);
    expect(liveRoomOf(newCircleKey())).not.toEqual(room);
    expect(room.roomId).toMatch(/^[0-9a-f]{32}$/);
    expect(room.password).toMatch(/^[0-9a-f]{64}$/);
    expect(room.roomId).not.toBe(circle);
    expect(room.password.startsWith(room.roomId)).toBe(false);
  });
});

describe('profiles and membership', () => {
  it('keeps the highest profile revision whatever the arrival order', () => {
    const first = updateProfile(alice, undefined, 'Alice', 1);
    const second = updateProfile(alice, first, 'Alice B', 2);
    expect(second.event.rev).toBe(2);
    for (const order of [[first, second], [second, first]]) {
      const log = new EventLog();
      for (const e of order) log.add(e);
      expect(log.profile(alice.publicKey)?.event.name).toBe('Alice B');
    }
    expect(new EventLog().profile(alice.publicKey)).toBeUndefined();
  });

  it('breaks a profile revision tie by event id', () => {
    const a = updateProfile(alice, undefined, 'A', 1);
    const b = updateProfile(alice, undefined, 'B', 2);
    const winner = a.id > b.id ? 'A' : 'B';
    for (const order of [[a, b], [b, a]]) {
      const log = new EventLog();
      for (const e of order) log.add(e);
      expect(log.profile(alice.publicKey)?.event.name).toBe(winner);
    }
  });

  it('lists who has joined each circle, once each', () => {
    const log = new EventLog();
    const j1 = joinCircle(alice, circle, 1);
    const j2 = joinCircle(alice, circle, 2);
    log.add(j1);
    log.add(j2);
    log.add(joinCircle(bob, circle, 3));
    expect(log.members(circle)).toEqual([alice.publicKey, bob.publicKey].sort());
    expect(log.joinEvents(circle)).toHaveLength(2);
    expect(log.joinEvents(circle).map((e) => e.id)).toContain(j1.id < j2.id ? j1.id : j2.id);
    expect(log.circleIds()).toEqual([circle]);
    expect(log.members(circleIdOf(newCircleKey()))).toEqual([]);
  });
});

describe('circleScope', () => {
  it('contains joins, member profiles, and every event of tools owned by members, and nothing else', () => {
    const w = new World();
    const aliceProfile = w.add(updateProfile(alice, undefined, 'Alice', 1));
    const carolProfile = w.add(updateProfile(carol, undefined, 'Carol', 1));
    const daveProfile = w.add(updateProfile(dave, undefined, 'Dave', 1));
    const joinA = w.add(joinCircle(alice, circle, 1));
    const joinB = w.add(joinCircle(bob, circle, 1));
    const drill = w.tool(alice, 'Drill');
    const loan = w.lend(alice, drill, carol);
    const rename = w.add(updateTool(alice, w.view(drill), { name: 'Big drill' }, 5));
    const carolsSaw = w.tool(carol, 'Saw');
    const elsewhere = w.add(joinCircle(carol, circleIdOf(newCircleKey()), 1));

    const ids = circleScope(w.log, circle).map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining([aliceProfile.id, joinA.id, joinB.id, drill, loan.id, rename.id]));
    expect(ids).toContain(loan.event.prev);
    // Carol holds Alice's drill but is not a member. Her name is shared, so Alice's
    // circle can see who has the drill; her own tools are not.
    expect(ids).toContain(carolProfile.id);
    expect(ids).not.toContain(carolsSaw);
    expect(ids).not.toContain(elsewhere.id);
    expect(ids).not.toContain(daveProfile.id);
  });

  it('covers a tool passed between two members even when its owner is not one', () => {
    const w = new World();
    for (const who of [bob, carol]) w.add(joinCircle(who, circle, 1));
    const aliceProfile = w.add(updateProfile(alice, undefined, 'Alice', 1));
    const drill = w.tool(alice, 'Drill');
    const saw = w.tool(alice, 'Saw');
    w.lend(alice, drill, bob, { allowReshare: true });
    w.lend(alice, saw, bob);
    const scope = () => circleScope(w.log, circle).map((e) => e.id);
    // Bob having borrowed them does not bring them into his circle: only his own
    // signatures on them travel, which name nothing.
    expect(scope()).not.toContain(drill);
    expect(scope()).not.toContain(aliceProfile.id);
    // Handing one on to Carol, a fellow member, does bring it in, with its owner's name.
    const offer = w.offer(bob, drill, carol);
    expect(scope()).toContain(offer.id);
    expect(scope()).not.toContain(drill);
    w.accept(carol, drill, offer.id);
    expect(scope()).toEqual(expect.arrayContaining([drill, offer.id, aliceProfile.id]));
    expect(scope()).not.toContain(saw);
    // And it stays in after she hands it back.
    w.lend(carol, drill, bob);
    expect(scope()).toContain(drill);
    expect(new Set(scope()).size).toBe(scope().length);
  });

  it('is empty for an unknown circle', () => {
    expect(circleScope(new World().log, circle)).toEqual([]);
  });
});

describe('chainDependencies', () => {
  it('gives a stranger exactly what they need to validate an offer', () => {
    const w = new World();
    const drill = w.tool(alice, 'Drill');
    w.lend(alice, drill, bob, { allowReshare: true });
    w.lend(bob, drill, alice);
    w.add(updateTool(alice, w.view(drill), { name: 'Old name' }, 5));
    w.add(updateTool(alice, w.view(drill), { name: 'Big drill' }, 6));
    const stale = w.offer(alice, drill, dave);
    w.lend(alice, drill, bob, { allowReshare: true });
    const offer = w.offer(bob, drill, carol);
    w.tool(alice, 'Unrelated saw');

    const deps = chainDependencies(w.log, offer.id);
    expect(deps.map((e) => e.id)).not.toContain(stale.id);
    expect(deps.filter((e) => e.event.type === 'tool.updated')).toHaveLength(1);

    const fresh = new EventLog();
    for (const e of deps) fresh.add(e);
    const view = fresh.view(drill)!;
    expect(view).toMatchObject({ name: 'Big drill', rejected: [], orphans: [] });
    expect(view.current?.holder).toBe(bob.publicKey);
    expect(view.current?.pendingOffers.map((o) => o.id)).toEqual([offer.id]);
  });

  it('follows every parent of a reclaim', () => {
    const w = new World();
    const drill = w.tool(alice);
    const toBob = w.offer(alice, drill, bob);
    const toCarol = w.offer(alice, drill, carol);
    w.accept(bob, drill, toBob.id);
    w.accept(carol, drill, toCarol.id);
    const reclaim = w.reclaim(alice, drill, 'returned');
    const fresh = new EventLog();
    for (const e of chainDependencies(w.log, reclaim.id)) fresh.add(e);
    expect(fresh.view(drill)).toMatchObject({ status: 'home', orphans: [] });
  });

  it('is empty for unknown and non-tool events, and just the tool for its creation', () => {
    const w = new World();
    const drill = w.tool(alice);
    const join = w.add(joinCircle(alice, circle, 1));
    expect(chainDependencies(w.log, join.id)).toEqual([]);
    expect(chainDependencies(new EventLog(), drill)).toEqual([]);
    expect(chainDependencies(w.log, drill).map((e) => e.id)).toEqual([drill]);
  });
});

describe('envelope', () => {
  const context = new Uint8Array([1, 2, 3]);
  const message = new TextEncoder().encode('lend the drill to bob');

  it('round-trips and uses a fresh nonce each time', () => {
    const a = seal(key, message, context);
    const b = seal(key, message, context);
    expect(a).not.toEqual(b);
    expect(a.length).toBe(message.length + 24 + 16);
    expect(unseal(key, a, context)).toEqual(message);
  });

  it('refuses the wrong key, the wrong context, altered or truncated data', () => {
    const sealed = seal(key, message, context);
    expect(unseal(newCircleKey(), sealed, context)).toBeNull();
    expect(unseal(key, sealed, new Uint8Array([9]))).toBeNull();
    const altered = sealed.slice();
    altered[30] = altered[30]! ^ 1;
    expect(unseal(key, altered, context)).toBeNull();
    expect(unseal(key, sealed.slice(0, 10), context)).toBeNull();
    expect(unseal(key, sealed.slice(0, 30), context)).toBeNull();
  });
});
