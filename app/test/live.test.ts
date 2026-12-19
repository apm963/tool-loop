import type { CircleId } from '@toolloop/core';
import { MemoryStore, type Store } from '@toolloop/storage';
import type { JoinLive, LiveHandlers } from '@toolloop/transport';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openSession, type Session } from '../src/session';

/**
 * An in-memory stand-in for the relays and WebRTC: everyone who joins the same
 * room can message each other. Delivery is asynchronous, and can be made lossy.
 */
class Hub {
  private rooms = new Map<string, Map<string, { password: string; handlers: LiveHandlers }>>();
  private next = 1;
  sent = 0;
  /** Return true to drop a message in transit. */
  drop: () => boolean = () => false;

  join(): JoinLive {
    return async ({ roomId, password }, handlers) => {
      const id = `peer${this.next++}`;
      const room = this.rooms.get(roomId) ?? new Map();
      this.rooms.set(roomId, room);
      // As with the real thing, only peers with the same password find each other.
      for (const [other, entry] of room) {
        if (entry.password !== password) continue;
        queueMicrotask(() => entry.handlers.onPeerJoin(id));
        queueMicrotask(() => handlers.onPeerJoin(other));
      }
      room.set(id, { password, handlers });
      return {
        send: (message, to) => {
          for (const [other, entry] of room) {
            if (other === id || (to && other !== to) || entry.password !== password) continue;
            this.sent++;
            if (!this.drop()) setTimeout(() => entry.handlers.onMessage(message, id), 0);
          }
        },
        leave: () => {
          room.delete(id);
          for (const entry of room.values()) queueMicrotask(() => entry.handlers.onPeerLeave(id));
        },
      };
    };
  }
}

let clock = 5_000_000;
const sessions: Session[] = [];

async function device(name: string, hub: Hub | null, opts: { live?: boolean; store?: Store } = {}): Promise<Session> {
  const session = await openSession(opts.store ?? new MemoryStore(), {
    now: () => (clock += 1_000),
    checkPersistence: async () => 'best-effort',
    requestPersistence: async () => 'best-effort',
    restart: () => {},
    objectUrl: (bytes) => `blob:test/${bytes.length}`,
    ...(hub ? { joinLive: hub.join() } : {}),
  });
  if (!session.profile()) await session.createIdentity(name);
  if (opts.live ?? true) await session.setLive(true);
  sessions.push(session);
  return session;
}

/** Joins `b` to `a`'s circle using only the invite: no manual sync. Live sync has to do the rest. */
async function inviteOnly(a: Session, b: Session, circle: CircleId) {
  const invite = await b.receive(a.inviteMessage(circle));
  if (invite.kind !== 'invite') throw new Error('expected invite');
  await b.join(invite.invite);
}

const toolNames = (s: Session) => s.catalog().flatMap((g) => g.tools.map((t) => t.name));
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 4000, interval: 20 });

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.setLive(false);
});

describe('live sync', () => {
  it('is off until switched on, remembers the choice, and is unavailable without a carrier', async () => {
    const hub = new Hub();
    const store = new MemoryStore();
    const session = await device('Alice', hub, { live: false, store });
    expect(session.live()).toEqual({ available: true, enabled: false });
    expect(session.caughtUp(session.profile()!.publicKey)).toBe(false);
    await session.createCircle('Elm');
    expect(session.circles()[0]?.online).toBeNull();
    expect(hub.sent).toBe(0);

    await session.setLive(true);
    expect(session.circles()[0]?.online).toBe(0);
    await session.setLive(false);
    await session.setLive(true);
    const reopened = await device('Alice', hub, { live: false, store });
    expect(reopened.live().enabled).toBe(true);

    const offline = await device('Bob', null, { live: false });
    expect(offline.live()).toEqual({ available: false, enabled: false });
    await offline.setLive(true); // harmless: nothing to connect with
    await offline.createCircle('Solo');
    expect(offline.circles()[0]?.online).toBe(0);
  });

  it('brings a new member up to date and then keeps both in step, with no manual sync', async () => {
    const hub = new Hub();
    const alice = await device('Alice', hub);
    const bob = await device('Bob', hub);
    await alice.addTool({ name: 'Drill' });
    await bob.addTool({ name: 'Saw' });
    const circle = await alice.createCircle('Elm');
    await inviteOnly(alice, bob, circle);

    await eventually(() => {
      expect(toolNames(bob)).toEqual(['Drill']);
      expect(toolNames(alice)).toEqual(['Saw']);
      expect(alice.circles()[0]).toMatchObject({ online: 1 });
      expect(bob.circles()[0]?.members.map((m) => m.name)).toEqual(['Alice', 'Bob']);
    });

    await alice.addTool({ name: 'Ladder' });
    await eventually(() => expect(toolNames(bob)).toEqual(['Drill', 'Ladder']));

    // Once level, they stop talking.
    await new Promise((r) => setTimeout(r, 400));
    const quiet = hub.sent;
    await new Promise((r) => setTimeout(r, 400));
    expect(hub.sent).toBe(quiet);
  });

  it('lets a loan be offered and accepted remotely, with no codes exchanged', async () => {
    const hub = new Hub();
    const alice = await device('Alice', hub);
    const bob = await device('Bob', hub);
    await alice.addTool({ name: 'Drill' });
    const circle = await alice.createCircle('Elm');
    await inviteOnly(alice, bob, circle);
    await eventually(() => expect(alice.recipients(alice.tools()[0]!)).toHaveLength(1));
    const drill = alice.tools()[0]!.tool;

    await alice.offer(drill, bob.profile()!.publicKey);
    await eventually(() => expect(bob.waiting()).toMatchObject([{ tool: { name: 'Drill' }, from: { name: 'Alice' } }]));
    expect(alice.waiting()).toEqual([]);

    // Alice can tell the offer has reached Bob, so her app need not show a code for it.
    await eventually(() => expect(alice.caughtUp(bob.profile()!.publicKey)).toBe(true));

    await bob.accept(drill, bob.waiting()[0]!.offer.id);
    // Having just recorded something new, Bob is ahead of Alice until she has it...
    expect(bob.caughtUp(alice.profile()!.publicKey)).toBe(false);
    await eventually(() => expect(alice.tool(drill)).toMatchObject({ status: 'onLoan' }));
    // ...and then he can tell that she does.
    await eventually(() => expect(bob.caughtUp(alice.profile()!.publicKey)).toBe(true));
    expect(bob.waiting()).toEqual([]);
    expect(bob.borrowed().map((t) => t.name)).toEqual(['Drill']);
  });

  it('reaches every member online, and nobody in another circle', async () => {
    const hub = new Hub();
    const alice = await device('Alice', hub);
    const bob = await device('Bob', hub);
    const carol = await device('Carol', hub);
    const eve = await device('Eve', hub);
    const circle = await alice.createCircle('Elm');
    await inviteOnly(alice, bob, circle);
    await inviteOnly(alice, carol, circle);
    await eve.createCircle('Elsewhere');
    await eventually(() => expect(alice.circles()[0]?.online).toBe(2));

    await bob.addTool({ name: 'Saw' });
    await eventually(() => {
      expect(toolNames(alice)).toEqual(['Saw']);
      expect(toolNames(carol)).toEqual(['Saw']);
      // Carol and Bob have only ever met through the room.
      expect(carol.circles()[0]?.members.map((m) => m.name)).toEqual(['Alice', 'Bob', 'Carol']);
    });
    expect(toolNames(eve)).toEqual([]);
    expect(eve.circles()[0]?.online).toBe(0);
  });

  it('recovers after messages are lost', async () => {
    const hub = new Hub();
    const alice = await device('Alice', hub);
    const bob = await device('Bob', hub);
    const circle = await alice.createCircle('Elm');
    await inviteOnly(alice, bob, circle);
    await eventually(() => expect(alice.circles()[0]?.members).toHaveLength(2));

    hub.drop = () => true;
    await alice.addTool({ name: 'Drill' });
    await new Promise((r) => setTimeout(r, 500));
    expect(toolNames(bob)).toEqual([]);

    // The network recovers. The next thing either side does carries the missed news with it.
    hub.drop = () => false;
    await bob.addTool({ name: 'Saw' });
    await eventually(() => {
      expect(toolNames(bob)).toEqual(['Drill']);
      expect(toolNames(alice)).toEqual(['Saw']);
    });
  });

  it('converges over a flaky link', async () => {
    const hub = new Hub();
    let n = 0;
    hub.drop = () => n++ % 3 === 0; // every third message vanishes
    const alice = await device('Alice', hub);
    const bob = await device('Bob', hub);
    const circle = await alice.createCircle('Elm');
    await inviteOnly(alice, bob, circle);
    for (const name of ['Drill', 'Ladder', 'Vice', 'Plane']) await alice.addTool({ name });
    for (const name of ['Saw', 'Level']) await bob.addTool({ name });
    await eventually(() => {
      expect(toolNames(bob)).toEqual(['Drill', 'Ladder', 'Plane', 'Vice']);
      expect(toolNames(alice)).toEqual(['Level', 'Saw']);
    });
  });

  it('ignores rubbish from a peer and limits how often it will reply to one', async () => {
    const hub = new Hub();
    const alice = await device('Alice', hub);
    const circle = await alice.createCircle('Elm');
    await alice.addTool({ name: 'Drill' });

    // A hostile peer that knows the room (so, a circle member) and floods it.
    const bob = await device('Bob', null, { live: false });
    await inviteOnly(alice, bob, circle);
    const replies: Uint8Array[] = [];
    const { liveRoomOf } = await import('@toolloop/core');
    const invite = await bob.receive(alice.inviteMessage(circle));
    if (invite.kind !== 'invite') throw new Error('expected invite');
    const room = await hub.join()(liveRoomOf(invite.invite.key), {
      onPeerJoin: () => {},
      onPeerLeave: () => {},
      onMessage: (message) => void replies.push(message),
    });
    await eventually(() => expect(replies.length).toBeGreaterThan(0)); // Alice's greeting

    room.send(new Uint8Array([1, 2, 3]));
    const stale = bob.syncMessage(circle); // Bob is behind, so each of these invites a reply
    for (let i = 0; i < 100; i++) room.send(stale);
    await new Promise((r) => setTimeout(r, 600));
    // At most 30 replies in a minute, plus Alice's greeting and one announcement of what she learned.
    expect(replies.length).toBeLessThanOrEqual(32);
    expect(replies.length).toBeGreaterThan(5);
    expect(alice.tools().map((t) => t.name)).toEqual(['Drill']);
  });

  it('fetches photos from whoever is online and has them, without being asked to', async () => {
    const hub = new Hub();
    const alice = await device('Alice', hub);
    const bob = await device('Bob', hub);
    const carol = await device('Carol', hub, { live: false });
    const photo = Uint8Array.from({ length: 3000 }, (_, i) => [0xff, 0xd8, 0xff][i] ?? (i * 13) & 0xff);
    const id = await alice.storePhoto(photo);
    await alice.addTool({ name: 'Drill', photo: id });
    const circle = await alice.createCircle('Elm');
    await inviteOnly(alice, bob, circle);
    await eventually(() => expect(bob.photoUrl(id)).not.toBeNull());

    // A photo added later arrives too.
    const second = await alice.storePhoto(photo.slice(0, 2000));
    await alice.editTool(alice.tools()[0]!.tool, { name: 'Drill', photo: second, listing: 'listed' });
    await eventually(() => expect(bob.photoUrl(second)).not.toBeNull());

    // Carol comes online after Alice has gone. Bob, who is not the owner, supplies the photo.
    await alice.setLive(false);
    await inviteOnly(alice, carol, circle);
    await carol.setLive(true);
    await eventually(() => expect(carol.photoUrl(second)).not.toBeNull());

    // Once everyone has everything, the room goes quiet.
    await new Promise((r) => setTimeout(r, 400));
    const quiet = hub.sent;
    await new Promise((r) => setTimeout(r, 400));
    expect(hub.sent).toBe(quiet);
  });

  it('leaves its rooms when switched off', async () => {
    const hub = new Hub();
    const alice = await device('Alice', hub);
    const bob = await device('Bob', hub);
    const circle = await alice.createCircle('Elm');
    await inviteOnly(alice, bob, circle);
    await eventually(() => expect(bob.circles()[0]?.online).toBe(1));
    await alice.setLive(false);
    await eventually(() => expect(bob.circles()[0]?.online).toBe(0));
    expect(alice.circles()[0]?.online).toBeNull();
    await alice.addTool({ name: 'Drill' });
    await new Promise((r) => setTimeout(r, 400));
    expect(toolNames(bob)).toEqual([]);
  });
});
