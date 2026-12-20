import {
  createTool,
  decodeMessage,
  encodeBundle,
  generateIdentity,
  joinCircle,
  signEvent,
  updateProfile,
  type CircleId,
  type ToolId,
} from '@toolloop/core';
import { MemoryStore, type Persistence, type Store } from '@toolloop/storage';
import { frameCount, HANDOVER_FRAME_BYTES } from '@toolloop/transport';
import { describe, expect, it, vi } from 'vitest';
import { openSession, type Incoming, type Session, type SessionDeps } from '../src/session';

let clock = 1_000;
function deps(overrides: Partial<SessionDeps> = {}): SessionDeps {
  return {
    now: () => (clock += 1_000),
    checkPersistence: async () => 'best-effort',
    requestPersistence: async () => 'persistent',
    restart: () => {},
    objectUrl: (bytes) => `blob:test/${bytes.length}`,
    ...overrides,
  };
}

/** A device with an identity already created. */
async function device(name: string, store: Store = new MemoryStore()): Promise<Session> {
  const session = await openSession(store, deps());
  await session.createIdentity(name);
  return session;
}

/** Narrows an incoming result, failing the test with its error message if it is something else. */
function expectKind<K extends Incoming['kind']>(incoming: Incoming, kind: K): Extract<Incoming, { kind: K }> {
  if (incoming.kind !== kind) {
    throw new Error(`expected ${kind}, got ${incoming.kind}${incoming.kind === 'error' ? `: ${incoming.message}` : ''}`);
  }
  return incoming as Extract<Incoming, { kind: K }>;
}

/** Runs a sync exchange started by `a` until neither side has anything left to say. Returns the message count. */
async function sync(a: Session, b: Session, circle: CircleId): Promise<number> {
  let message = a.syncMessage(circle);
  let [to, from] = [b, a];
  for (let count = 1; ; count++) {
    const { reply } = expectKind(await to.receive(message), 'synced');
    if (!reply) return count;
    if (count > 6) throw new Error('sync did not converge');
    message = reply;
    [to, from] = [from, to];
  }
}

/** Alice creates a circle, Bob joins by invite, and they sync. */
async function pair(a: Session, b: Session, circleName = 'Elm Street') {
  const circle = await a.createCircle(circleName);
  const invite = expectKind(await b.receive(a.inviteMessage(circle)), 'invite');
  await b.join(invite.invite);
  await sync(b, a, circle);
  return circle;
}

const names = (people: { name: string }[]) => people.map((p) => p.name);

describe('identity and inventory', () => {
  it('starts with no identity and no tools', async () => {
    const session = await openSession(new MemoryStore(), deps());
    expect(session.profile()).toBeNull();
    expect(session.tools()).toEqual([]);
    expect(session.persistence()).toBe('best-effort');
  });

  it('creates an identity, asks for persistent storage, and keeps both across a restart', async () => {
    const store = new MemoryStore();
    const session = await openSession(store, deps());
    await session.createIdentity('  Adam ');
    const profile = session.profile();
    expect(profile).toMatchObject({ name: 'Adam', isMe: true });
    expect(profile?.fingerprint).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/);
    expect(session.persistence()).toBe('persistent');

    const reopened = await openSession(store, deps());
    expect(reopened.profile()).toEqual(profile);
  });

  it('publishes a profile for an identity created before profiles existed', async () => {
    const store = new MemoryStore();
    const id = generateIdentity();
    await store.saveIdentity({ secretKey: id.secretKey, displayName: 'Old Timer', createdAt: 1 });
    const session = await openSession(store, deps());
    expect(session.profile()?.name).toBe('Old Timer');
    expect(await store.loadEvents()).toHaveLength(1);
    await openSession(store, deps());
    expect(await store.loadEvents()).toHaveLength(1);
  });

  it('rejects a blank or over-long name and a second identity', async () => {
    const session = await openSession(new MemoryStore(), deps());
    await expect(session.createIdentity('   ')).rejects.toThrow(/name/);
    await expect(session.createIdentity('x'.repeat(41))).rejects.toThrow(/name/);
    expect(session.profile()).toBeNull();
    await session.createIdentity('Adam');
    await expect(session.createIdentity('Eve')).rejects.toThrow(/already/);
  });

  it('refuses to add a tool before there is an identity', async () => {
    const session = await openSession(new MemoryStore(), deps());
    await expect(session.addTool({ name: 'Drill' })).rejects.toThrow(/identity/);
  });

  it('adds tools, lists them by name, and keeps them across a restart', async () => {
    const store = new MemoryStore();
    const session = await device('Adam', store);
    await session.addTool({ name: ' Saw ', category: '  ', notes: ' Rip cut ' });
    await session.addTool({ name: 'Drill', category: 'Power' });

    expect(session.tools().map((t) => t.name)).toEqual(['Drill', 'Saw']);
    const saw = session.tools()[1]!;
    expect(saw).toMatchObject({ notes: 'Rip cut', status: 'home', listing: 'listed' });
    expect(saw.category).toBeUndefined();
    expect(saw.owner).toBe(session.profile()?.publicKey);

    const reopened = await openSession(store, deps());
    expect(reopened.tools()).toEqual(session.tools());
    expect(reopened.skippedEvents).toBe(0);
  });

  it('edits a tool\'s details and listing', async () => {
    const store = new MemoryStore();
    const session = await device('Adam', store);
    await session.addTool({ name: 'Drill', notes: 'Old note' });
    const tool = session.tools()[0]!.tool;
    await session.editTool(tool, { name: 'Hammer drill', notes: '', listing: 'paused' });

    expect(session.tools()).toHaveLength(1);
    expect(session.tools()[0]).toMatchObject({ name: 'Hammer drill', listing: 'paused', rev: 1 });
    expect(session.tools()[0]?.notes).toBeUndefined();
    expect((await openSession(store, deps())).tools()[0]?.name).toBe('Hammer drill');
  });

  it('shows nothing it could not store', async () => {
    const backing = new MemoryStore();
    let failing = false;
    const store: Store = {
      loadIdentity: () => backing.loadIdentity(),
      saveIdentity: (i) => backing.saveIdentity(i),
      loadEvents: () => backing.loadEvents(),
      loadCircles: () => backing.loadCircles(),
      saveCircle: (c) => backing.saveCircle(c),
      addInbox: (m) => backing.addInbox(m),
      takeInbox: () => backing.takeInbox(),
      putPhoto: (id, bytes) => backing.putPhoto(id, bytes),
      getPhoto: (id) => backing.getPhoto(id),
      photoIds: () => backing.photoIds(),
      deletePhoto: (id) => backing.deletePhoto(id),
      loadNotes: () => backing.loadNotes(),
      saveNote: (n) => backing.saveNote(n),
      deleteNote: (id) => backing.deleteNote(id),
      loadSettings: () => backing.loadSettings(),
      saveSettings: (s) => backing.saveSettings(s),
      lastBackup: () => backing.lastBackup(),
      recordBackup: (record) => backing.recordBackup(record),
      clear: () => backing.clear(),
      appendEvents: async (events) => {
        if (failing) throw new Error('disk full');
        await backing.appendEvents(events);
      },
    };
    const session = await device('Adam', store);
    failing = true;
    await expect(session.addTool({ name: 'Drill' })).rejects.toThrow('disk full');
    expect(session.tools()).toEqual([]);
  });

  it('reports the persistence answer from the browser', async () => {
    const answers: Persistence[] = ['unsupported', 'best-effort'];
    for (const answer of answers) {
      const session = await openSession(new MemoryStore(), deps({ requestPersistence: async () => answer }));
      await session.createIdentity('Adam');
      expect(session.persistence()).toBe(answer);
    }
  });
});

describe('circles', () => {
  it('creates a circle with its creator as the only member', async () => {
    const alice = await device('Alice');
    const circle = await alice.createCircle(' Elm Street ');
    expect(alice.circles()).toMatchObject([{ id: circle, name: 'Elm Street' }]);
    expect(names(alice.circles()[0]!.members)).toEqual(['Alice']);
    await expect(alice.createCircle('  ')).rejects.toThrow(/name/);
  });

  it('lets someone join by invite, after which both see each other and each other\'s tools', async () => {
    const aliceStore = new MemoryStore();
    const bobStore = new MemoryStore();
    const alice = await device('Alice', aliceStore);
    const bob = await device('Bob', bobStore);
    await alice.addTool({ name: 'Drill' });
    await alice.addTool({ name: 'Old vice' });
    await alice.editTool(alice.tools()[1]!.tool, { name: 'Old vice', listing: 'retired' });
    await bob.addTool({ name: 'Saw' });

    const circle = await alice.createCircle('Elm Street');
    const invite = expectKind(await bob.receive(alice.inviteMessage(circle)), 'invite');
    expect(invite).toMatchObject({ from: ['Alice'], alreadyMember: false });
    expect(invite.invite.name).toBe('Elm Street');
    expect(bob.circles()).toEqual([]);

    await bob.join(invite.invite);
    // Bob knows Alice from the invite; Alice has not heard from Bob yet.
    expect(names(bob.circles()[0]!.members)).toEqual(['Alice', 'Bob']);
    expect(names(alice.circles()[0]!.members)).toEqual(['Alice']);
    expect(bob.catalog()).toEqual([]);

    // Bob shows his code. Even that single scan tells Alice he has joined.
    const first = expectKind(await alice.receive(bob.syncMessage(circle)), 'synced');
    expect(names(alice.circles()[0]!.members)).toEqual(['Alice', 'Bob']);
    expect(first.reply).not.toBeNull();
    // Alice shows hers back: Bob gets the circle's tools.
    const second = expectKind(await bob.receive(first.reply!), 'synced');
    expect(second.added).toBeGreaterThan(0);
    // Retired tools are not advertised.
    expect(bob.catalog().map((g) => [g.owner.name, g.tools.map((t) => t.name)])).toEqual([['Alice', ['Drill']]]);
    // And Bob shows his once more: Alice gets his.
    const third = expectKind(await alice.receive(second.reply!), 'synced');
    expect(third.reply).toBeNull();
    expect(alice.catalog().map((g) => [g.owner.name, g.tools.map((t) => t.name)])).toEqual([['Bob', ['Saw']]]);

    // Once level, a sync is a single small message either way.
    expect(await sync(alice, bob, circle)).toBe(1);
    expect(await sync(bob, alice, circle)).toBe(1);
    expect(alice.syncMessage(circle).length).toBeLessThan(600);

    // Circles and what was learned survive a restart.
    const bobAgain = await openSession(bobStore, deps());
    expect(names(bobAgain.circles()[0]!.members)).toEqual(['Alice', 'Bob']);
    expect(bobAgain.catalog()[0]?.tools[0]?.name).toBe('Drill');
    expect(bobAgain.syncMessage(circle)).toBeInstanceOf(Uint8Array);
  });

  it('reports an invite for a circle already joined, and joining again is harmless', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    const circle = await pair(alice, bob);
    const again = expectKind(await bob.receive(alice.inviteMessage(circle)), 'invite');
    expect(again.alreadyMember).toBe(true);
    await bob.join(again.invite);
    expect(bob.circles()).toHaveLength(1);
    expect(names(bob.circles()[0]!.members)).toEqual(['Alice', 'Bob']);
  });

  it('cannot read another circle\'s messages, and says so plainly', async () => {
    const alice = await device('Alice');
    const eve = await device('Eve');
    const circle = await alice.createCircle('Elm Street');
    const result = expectKind(await eve.receive(alice.syncMessage(circle)), 'error');
    expect(result.message).toMatch(/not joined/);
    expect(expectKind(await eve.receive(new Uint8Array([1, 2, 3])), 'error').message).toMatch(/not a ToolLoop code/);
  });

  it('will not take in a bundle before there is an identity, but will show an invite', async () => {
    const alice = await device('Alice');
    const circle = await alice.createCircle('Elm Street');
    const fresh = await openSession(new MemoryStore(), deps());
    expectKind(await fresh.receive(alice.inviteMessage(circle)), 'invite');
  });
});

describe('lending between two devices', () => {
  async function setup() {
    const alice = await device('Alice');
    const bob = await device('Bob');
    await alice.addTool({ name: 'Drill' });
    await pair(alice, bob);
    return { alice, bob, drill: alice.tools()[0]!.tool };
  }

  it('completes a loan and a return with the three-step handshake each way', async () => {
    const { alice, bob, drill } = await setup();
    const bobKey = bob.profile()!.publicKey;
    const aliceKey = alice.profile()!.publicKey;
    expect(alice.recipients(alice.tool(drill)!)).toMatchObject([{ person: { name: 'Bob' }, isReturn: false }]);

    // 1. Alice offers. Nothing has moved yet.
    const offerMessage = await alice.offer(drill, bobKey, { due: 9_999_999 });
    // A handover and its confirmation each fit one QR code.
    expect(frameCount(offerMessage, HANDOVER_FRAME_BYTES)).toBe(1);
    expect(alice.tool(drill)).toMatchObject({ status: 'home' });
    expect(alice.tool(drill)?.current?.pendingOffers).toHaveLength(1);

    // 2. Bob reviews and accepts.
    const offer = expectKind(await bob.receive(offerMessage), 'offer');
    expect(offer).toMatchObject({ from: { name: 'Alice' }, tool: { name: 'Drill' }, offer: { due: 9_999_999 } });
    const acceptMessage = await bob.accept(drill, offer.offer.id);
    expect(frameCount(acceptMessage, HANDOVER_FRAME_BYTES)).toBe(1);
    expect(bob.borrowed().map((t) => t.name)).toEqual(['Drill']);

    // 3. Alice scans Bob's confirmation.
    const done = expectKind(await alice.receive(acceptMessage), 'transferred');
    expect(done.holder?.name).toBe('Bob');
    expect(alice.tool(drill)).toMatchObject({ status: 'onLoan', current: { holder: bobKey } });
    expect(alice.recipients(alice.tool(drill)!)).toEqual([]);

    // Return: the same in the other direction.
    // Not allowed to lend on, so the only option is to give it back.
    expect(bob.recipients(bob.tool(drill)!)).toMatchObject([{ person: { name: 'Alice' }, isReturn: true }]);
    expect(bob.recipients(bob.tool(drill)!)).toHaveLength(1);
    const returnOffer = expectKind(await alice.receive(await bob.offer(drill, aliceKey)), 'offer');
    const returned = expectKind(await bob.receive(await alice.accept(drill, returnOffer.offer.id)), 'transferred');
    expect(returned.holder?.name).toBe('Alice');
    for (const side of [alice, bob]) expect(side.tool(drill)).toMatchObject({ status: 'home', rejected: [] });
    expect(bob.borrowed()).toEqual([]);
  });

  it('lets a first-time receiver validate the offer without ever having synced the tool', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    await pair(alice, bob);
    // Added after the sync, so Bob has never seen it.
    await alice.addTool({ name: 'Ladder' });
    const ladder = alice.tools()[0]!.tool;
    expect(bob.tool(ladder)).toBeNull();
    const offer = expectKind(await bob.receive(await alice.offer(ladder, bob.profile()!.publicKey)), 'offer');
    // A tool's first loan carries its creation, which is its whole history: fully checkable.
    expect(offer).toMatchObject({ name: 'Ladder', provisional: false, tool: { name: 'Ladder' } });
  });

  it('can show an open offer again, and stops once it is no longer open', async () => {
    const { alice, bob, drill } = await setup();
    const first = await alice.offer(drill, bob.profile()!.publicKey);
    const offerId = alice.tool(drill)!.current!.pendingOffers[0]!.id;
    const again = alice.offerMessage(drill, offerId);
    expect(again).not.toEqual(first); // re-encrypted with a fresh nonce
    const offer = expectKind(await bob.receive(again), 'offer');
    await alice.receive(await bob.accept(drill, offer.offer.id));
    expect(() => alice.offerMessage(drill, offerId)).toThrow(/no longer open/);
    // Scanning the old offer again just reports where the tool is.
    expect(expectKind(await bob.receive(first), 'transferred').holder?.name).toBe('Bob');
  });

  it('refuses an offer meant for someone else', async () => {
    const { alice, bob, drill } = await setup();
    const carol = await device('Carol');
    const circle = alice.circles()[0]!.id;
    await carol.join(expectKind(await carol.receive(alice.inviteMessage(circle)), 'invite').invite);
    await alice.receive(carol.syncMessage(circle));

    const forBob = await alice.offer(drill, bob.profile()!.publicKey);
    // Carol has not met Bob yet, so she sees a key rather than a name.
    expect(expectKind(await carol.receive(forBob), 'error').message).toMatch(/is for .*, not you/);
    await expect(carol.accept(drill, alice.tool(drill)!.current!.pendingOffers[0]!.id)).rejects.toThrow(/someone else/);
  });

  it('refuses to lend what you do not hold, or to someone outside your circles', async () => {
    const { alice, bob, drill } = await setup();
    const stranger = await device('Stranger');
    await expect(alice.offer(drill, stranger.profile()!.publicKey)).rejects.toThrow(/not in a circle together/);
    await expect(bob.offer(drill, alice.profile()!.publicKey)).rejects.toThrow(/do not have this tool/);
    expect(alice.tool(drill)?.current?.pendingOffers).toEqual([]);
  });

  it('lets the owner mark a lent tool as returned or lost without the borrower', async () => {
    const { alice, bob, drill } = await setup();
    const offer = expectKind(await bob.receive(await alice.offer(drill, bob.profile()!.publicKey)), 'offer');
    await alice.receive(await bob.accept(drill, offer.offer.id));

    await alice.reclaim(drill, 'lost');
    expect(alice.tool(drill)?.status).toBe('lost');
    await alice.reclaim(drill, 'returned');
    expect(alice.tool(drill)).toMatchObject({ status: 'home' });
    await expect(bob.reclaim(drill, 'returned')).rejects.toThrow(/Not allowed/);

    // Bob learns of it at the next sync.
    await sync(alice, bob, alice.circles()[0]!.id);
    expect(bob.borrowed()).toEqual([]);
  });

  it('shows a double hand-out as disputed, and lets the owner settle it', async () => {
    const { alice, bob, drill } = await setup();
    const carol = await device('Carol');
    const circle = alice.circles()[0]!.id;
    await carol.join(expectKind(await carol.receive(alice.inviteMessage(circle)), 'invite').invite);
    await alice.receive(carol.syncMessage(circle));

    const toBob = expectKind(await bob.receive(await alice.offer(drill, bob.profile()!.publicKey)), 'offer');
    const toCarol = expectKind(await carol.receive(await alice.offer(drill, carol.profile()!.publicKey)), 'offer');
    await alice.receive(await bob.accept(drill, toBob.offer.id));
    await alice.receive(await carol.accept(drill, toCarol.offer.id));

    expect(alice.tool(drill)?.status).toBe('forked');
    await expect(alice.offer(drill, bob.profile()!.publicKey)).rejects.toThrow(/conflicting records/);
    await alice.reclaim(drill, 'returned');
    expect(alice.tool(drill)?.status).toBe('home');
  });
});

describe('borrow requests', () => {
  it('delivers a signed request the owner can act on', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    await alice.addTool({ name: 'Drill' });
    await pair(alice, bob);
    const drill = alice.tools()[0]!.tool;

    const request = expectKind(await alice.receive(bob.requestMessage(drill, ' For Saturday? ')), 'request');
    expect(request).toMatchObject({ from: { name: 'Bob' }, tool: { name: 'Drill' }, request: { note: 'For Saturday?' } });
    // A request changes nothing by itself.
    expect(alice.tool(drill)).toMatchObject({ status: 'home' });
    expect(alice.tool(drill)?.current?.pendingOffers).toEqual([]);
  });

  it('cannot be sent to an owner you share no circle with', async () => {
    const alice = await device('Alice');
    const stranger = generateIdentity();
    const store = new MemoryStore();
    const theirs = createTool(stranger, { name: 'Saw' }, { now: 1 });
    await store.appendEvents([theirs]);
    const session = await device('Bob', store);
    expect(() => session.requestMessage(theirs.id, '')).toThrow(/not in a circle together/);
    expect(alice.catalog()).toEqual([]);
  });
});

describe('gossip', () => {
  it('notices on a handover that the two devices differ, and offers to level them', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    await alice.addTool({ name: 'Drill' });
    const circle = await pair(alice, bob);
    const drill = alice.tools()[0]!.tool;
    // Things each learns after the sync, which the other has not heard about.
    await alice.addTool({ name: 'Ladder' });
    await bob.addTool({ name: 'Saw' });

    const offer = expectKind(await bob.receive(await alice.offer(drill, bob.profile()!.publicKey)), 'offer');
    const done = expectKind(await alice.receive(await bob.accept(drill, offer.offer.id)), 'transferred');
    expect(done.reply).not.toBeNull();

    const atBob = expectKind(await bob.receive(done.reply!), 'synced');
    expect(bob.catalog()[0]?.tools.map((t) => t.name)).toEqual(['Drill', 'Ladder']);
    const atAlice = expectKind(await alice.receive(atBob.reply!), 'synced');
    expect(atAlice.reply).toBeNull();
    expect(alice.catalog()[0]?.tools.map((t) => t.name)).toEqual(['Saw']);
    expect(await sync(alice, bob, circle)).toBe(1);
  });

  it('says nothing about syncing after a handover between devices that already agree', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    await alice.addTool({ name: 'Drill' });
    await pair(alice, bob);
    const drill = alice.tools()[0]!.tool;
    const offer = expectKind(await bob.receive(await alice.offer(drill, bob.profile()!.publicKey)), 'offer');
    const accepted = await bob.accept(drill, offer.offer.id);
    // Bob's summary now includes his acceptance, which Alice receives in the same message.
    expect(expectKind(await alice.receive(accepted), 'transferred').reply).toBeNull();
  });
});

describe('overdue and activity', () => {
  it('flags a loan once its due date has passed, for lender and borrower', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    await alice.addTool({ name: 'Drill' });
    await pair(alice, bob);
    const drill = alice.tools()[0]!.tool;
    const due = clock + 60_000;
    const offer = expectKind(await bob.receive(await alice.offer(drill, bob.profile()!.publicKey, { due })), 'offer');
    await alice.receive(await bob.accept(drill, offer.offer.id));

    expect(alice.overdue(alice.tool(drill)!)).toBe(false);
    clock = due + 1;
    expect(alice.overdue(alice.tool(drill)!)).toBe(true);
    expect(bob.overdue(bob.tool(drill)!)).toBe(true);
    await alice.reclaim(drill, 'returned');
    expect(alice.overdue(alice.tool(drill)!)).toBe(false);
  });

  it('lists what has happened to visible tools, newest first', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    await alice.addTool({ name: 'Drill' });
    await bob.addTool({ name: 'Saw' });
    const circle = await pair(alice, bob);
    const drill = alice.tools()[0]!.tool;
    const offer = expectKind(await bob.receive(await alice.offer(drill, bob.profile()!.publicKey)), 'offer');
    await alice.receive(await bob.accept(drill, offer.offer.id));
    await sync(alice, bob, circle);

    const feed = alice.activity().map((a) => [a.tool.name, a.entry.kind]);
    expect(feed).toEqual([
      ['Drill', 'transfer'],
      ['Saw', 'created'],
      ['Drill', 'created'],
    ]);
    expect(bob.activity().map((a) => [a.tool.name, a.entry.kind])).toEqual(feed);
  });
});

describe('backup, restore and erase', () => {
  it('moves a whole identity to a new device', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    await alice.addTool({ name: 'Drill' });
    const circle = await pair(alice, bob);
    expect(alice.backupStatus().last).toBeNull();

    const file = await alice.backup('correct horse battery');
    expect(alice.backupStatus().last).not.toBeNull();

    const newPhone = new MemoryStore();
    let restarted = 0;
    const blank = await openSession(newPhone, deps({ restart: () => restarted++ }));
    await expect(blank.restore(file, 'wrong passphrase')).rejects.toThrow(/passphrase does not open/);
    await expect(blank.restore(new Uint8Array([1, 2]), 'correct horse battery')).rejects.toThrow(/not a ToolLoop backup/);
    expect(restarted).toBe(0);
    await blank.restore(file, 'correct horse battery');
    expect(restarted).toBe(1);

    const moved = await openSession(newPhone, deps());
    expect(moved.profile()).toEqual(alice.profile());
    expect(moved.tools().map((t) => t.name)).toEqual(['Drill']);
    expect(names(moved.circles()[0]!.members)).toEqual(['Alice', 'Bob']);
    // The restored device can talk to the circle straight away.
    expect(await sync(moved, bob, circle)).toBe(1);
  });

  it('will not restore over an existing identity', async () => {
    const alice = await device('Alice');
    const file = await alice.backup('correct horse battery');
    const eve = await device('Eve');
    await expect(eve.restore(file, 'correct horse battery')).rejects.toThrow(/already has an identity/);
  });

  it('erases the device', async () => {
    const store = new MemoryStore();
    let restarted = 0;
    const session = await openSession(store, deps({ restart: () => restarted++ }));
    await session.createIdentity('Adam');
    await session.addTool({ name: 'Drill' });
    await session.createCircle('Elm');
    await session.erase();
    expect(restarted).toBe(1);
    const after = await openSession(store, deps());
    expect(after.profile()).toBeNull();
    expect(after.tools()).toEqual([]);
    expect(after.circles()).toEqual([]);
  });
});

describe('lending on', () => {
  /** Alice and Bob share one circle; Bob and Carol share another that Alice is not in. */
  async function setup() {
    const alice = await device('Alice');
    const bob = await device('Bob');
    const carol = await device('Carol');
    await alice.addTool({ name: 'Drill' });
    const elm = await pair(alice, bob, 'Elm Street');
    const club = await pair(bob, carol, 'Climbing club');
    const drill = alice.tools()[0]!.tool;
    const key = (s: Session) => s.profile()!.publicKey;
    return { alice, bob, carol, elm, club, drill, key };
  }

  async function lend(from: Session, to: Session, tool: ToolId, terms: { due?: number; allowReshare?: boolean } = {}) {
    const offer = expectKind(await to.receive(await from.offer(tool, to.profile()!.publicKey, terms)), 'offer');
    expectKind(await from.receive(await to.accept(tool, offer.offer.id)), 'transferred');
    return offer;
  }

  it('lets a borrower lend on only when the owner allowed it', async () => {
    const { alice, bob, carol, drill, key } = await setup();
    await lend(alice, bob, drill);
    expect(bob.recipients(bob.tool(drill)!).map((r) => r.person.name)).toEqual(['Alice']);
    await expect(bob.offer(drill, key(carol))).rejects.toThrow(/not allowed this tool to be lent on/);

    await lend(bob, alice, drill);
    await lend(alice, bob, drill, { allowReshare: true });
    expect(bob.recipients(bob.tool(drill)!)).toMatchObject([
      { person: { name: 'Alice' }, isReturn: true },
      { person: { name: 'Carol' }, isReturn: false },
    ]);
  });

  it('carries a sub-loan into a circle the owner is not in, and back out again', async () => {
    const { alice, bob, carol, elm, club, drill, key } = await setup();
    await lend(alice, bob, drill, { allowReshare: true });

    // Carol has never heard of Alice or the drill. The offer names both, but not the
    // drill's history, so she accepts on Bob's word.
    const offer = await lend(bob, carol, drill, { due: clock + 500_000 });
    expect(offer).toMatchObject({ from: { name: 'Bob' }, name: 'Drill', provisional: true });
    expect(carol.person(offer.tool!.owner).name).toBe('Alice');
    expect(carol.borrowed()).toEqual([]);
    expect(carol.awaitingRecords()).toMatchObject([{ name: 'Drill', from: { name: 'Bob' } }]);
    expect(carol.recipients(carol.tool(drill)!)).toEqual([]);

    // Syncing with Bob in their shared circle brings the history, though Alice is not in it.
    await sync(carol, bob, club);
    expect(carol.awaitingRecords()).toEqual([]);
    expect(carol.borrowed().map((t) => t.name)).toEqual(['Drill']);
    expect(carol.mismatched(carol.tool(drill)!)).toBe(false);
    // Alice's tool does not appear in the club's catalog, and her other tools do not travel at all.
    expect(carol.catalog()).toEqual([]);
    // She can pass it back to Bob, or on to others she knows, but cannot reach Alice directly.
    expect(carol.recipients(carol.tool(drill)!).map((r) => [r.person.name, r.isReturn])).toEqual([['Bob', true]]);

    // Alice finds out, with Carol's name, the next time she syncs with Bob.
    expect(alice.tool(drill)?.current?.holder).toBe(key(bob));
    await sync(alice, bob, elm);
    expect(alice.tool(drill)?.current?.holder).toBe(key(carol));
    expect(alice.person(key(carol)).name).toBe('Carol');
    expect(alice.tool(drill)?.current?.loans.map((l) => alice.person(l.holder).name)).toEqual(['Bob', 'Carol']);
    // But Carol's own circle and tools stay private.
    expect(alice.circles()).toHaveLength(1);

    await lend(carol, bob, drill);
    await lend(bob, alice, drill);
    // Alice had not heard that Carol gave it back to Bob, so she took it on Bob's word...
    expect(alice.awaitingRecords()).toMatchObject([{ name: 'Drill', from: { name: 'Bob' } }]);
    // ...and a sync with him fills in the gap.
    await sync(alice, bob, elm);
    expect(alice.awaitingRecords()).toEqual([]);
    expect(alice.tool(drill)).toMatchObject({ status: 'home', rejected: [] });
    expect(alice.tool(drill)?.history.map((h) => (h.kind === 'transfer' ? [h.isReturn, h.onward] : h.kind))).toEqual([
      'created',
      [false, false],
      [false, true],
      [true, false],
      [true, false],
    ]);
  });

  it('refuses a due date on a return', async () => {
    const { alice, bob, drill, key } = await setup();
    await lend(alice, bob, drill);
    await expect(bob.offer(drill, key(alice), { due: 5 })).rejects.toThrow(/cannot have a due date/);
  });
});

describe('categories', () => {
  it('saves a known category in its known spelling and tidies an unknown one', async () => {
    const session = await device('Adam');
    await session.addTool({ name: 'Drill', category: '  power   TOOLS ' });
    await session.addTool({ name: 'Smoker', category: ' bee  keeping ' });
    const [drill, smoker] = session.tools();
    expect(drill?.category).toBe('Power tools');
    expect(smoker?.category).toBe('bee keeping');
    // Later tools converge on the spelling already in use.
    await session.addTool({ name: 'Veil', category: 'Bee Keeping' });
    expect(session.tools().find((t) => t.name === 'Veil')?.category).toBe('bee keeping');
  });

  it('suggests built-in categories plus those friends use, and resolves one label for each', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    await bob.addTool({ name: 'Smoker', category: 'Beekeeping' });
    expect(alice.categories().some((c) => c.label === 'Beekeeping')).toBe(false);
    await pair(alice, bob);
    expect(alice.categories().find((c) => c.key === 'beekeeping')).toEqual({ key: 'beekeeping', label: 'Beekeeping' });
    expect(alice.categories().find((c) => c.key === 'garden')?.label).toBe('Garden');
    expect(alice.categoryLabel('GARDEN')).toBe('Garden');
    expect(alice.categoryLabel('  bee\tkeeping ')).toBe('bee keeping');
    expect(alice.categoryLabel('BEEKEEPING')).toBe('Beekeeping');
    // Alice's own tool adopts Bob's spelling.
    await alice.addTool({ name: 'Hive tool', category: 'beekeeping' });
    expect(alice.tools()[0]?.category).toBe('Beekeeping');
  });
});

describe('backup reminders', () => {
  const DAY = 24 * 60 * 60 * 1000;

  it('reminds at once when there is something to lose and no backup', async () => {
    const session = await device('Adam');
    expect(session.backupStatus()).toMatchObject({ last: null, due: false, reminderDays: 14 });
    await session.addTool({ name: 'Drill' });
    expect(session.backupStatus()).toMatchObject({ last: null, changed: true, due: true });
  });

  it('reminds again only when the interval has passed and something has changed', async () => {
    const store = new MemoryStore();
    const session = await device('Adam', store);
    await session.addTool({ name: 'Drill' });
    await session.backup('correct horse battery');
    expect(session.backupStatus()).toMatchObject({ changed: false, due: false });

    // Time alone is not a reason to nag.
    clock += 30 * DAY;
    expect(session.backupStatus()).toMatchObject({ changed: false, due: false });

    // A change alone is not either, until the interval has passed.
    await session.backup('correct horse battery');
    await session.addTool({ name: 'Saw' });
    expect(session.backupStatus()).toMatchObject({ changed: true, due: false });
    clock += 13 * DAY;
    expect(session.backupStatus().due).toBe(false);
    clock += 2 * DAY;
    expect(session.backupStatus().due).toBe(true);

    // The state survives a restart, and a fresh backup clears it.
    const reopened = await openSession(store, deps());
    expect(reopened.backupStatus()).toMatchObject({ changed: true, due: true });
    await reopened.backup('correct horse battery');
    expect(reopened.backupStatus()).toMatchObject({ changed: false, due: false });
  });

  it('counts a new circle as a change', async () => {
    const session = await device('Adam');
    await session.backup('correct horse battery');
    await session.createCircle('Elm');
    clock += 15 * DAY;
    expect(session.backupStatus()).toMatchObject({ changed: true, due: true });
  });

  it('lets the interval be changed, within sensible bounds, and remembers it', async () => {
    const store = new MemoryStore();
    const session = await device('Adam', store);
    await session.backup('correct horse battery');
    await session.addTool({ name: 'Drill' });
    clock += 5 * DAY;
    expect(session.backupStatus().due).toBe(false);
    await session.setBackupReminderDays(3);
    expect(session.backupStatus()).toMatchObject({ due: true, reminderDays: 3 });

    await session.setBackupReminderDays(0);
    expect(session.backupStatus().reminderDays).toBe(1);
    await session.setBackupReminderDays(9999);
    expect(session.backupStatus().reminderDays).toBe(365);
    await session.setBackupReminderDays(7.4);
    expect((await openSession(store, deps())).backupStatus().reminderDays).toBe(7);

    // Changing one setting does not undo another.
    await session.setLive(true);
    await session.setBackupReminderDays(21);
    expect(await store.loadSettings()).toEqual({ liveSync: true, backupReminderDays: 21 });
    await session.setLive(false);
    expect(await store.loadSettings()).toEqual({ liveSync: false, backupReminderDays: 21 });
  });
});

describe('one code per handover', () => {
  /** A circle of three in which Carol has joined but never received any tool history. */
  async function setup() {
    const alice = await device('Alice');
    const bob = await device('Bob');
    const carol = await device('Carol');
    await alice.addTool({ name: 'Drill' });
    const circle = await pair(alice, bob);
    const drill = alice.tools()[0]!.tool;
    const key = (s: Session) => s.profile()!.publicKey;
    const lend = async (from: Session, to: Session) => {
      const offer = expectKind(await to.receive(await from.offer(drill, key(to))), 'offer');
      expectKind(await from.receive(await to.accept(drill, offer.offer.id)), 'transferred');
    };
    // Carol joins by invite and tells Alice she exists, but takes nothing in.
    await carol.join(expectKind(await carol.receive(alice.inviteMessage(circle)), 'invite').invite);
    await alice.receive(carol.syncMessage(circle));
    return { alice, bob, carol, circle, drill, key, lend };
  }

  it('stays one code however long the tool\'s history gets', async () => {
    const { alice, bob, drill, key, lend } = await setup();
    const sizes: number[] = [];
    for (let i = 0; i < 12; i++) {
      const message = await alice.offer(drill, key(bob));
      sizes.push(message.length);
      expect(frameCount(message, HANDOVER_FRAME_BYTES)).toBe(1);
      const offer = expectKind(await bob.receive(message), 'offer');
      const accept = await bob.accept(drill, offer.offer.id);
      expect(frameCount(accept, HANDOVER_FRAME_BYTES)).toBe(1);
      await alice.receive(accept);
      await lend(bob, alice);
    }
    expect(alice.tool(drill)?.history.length).toBe(25);
    // Size does not grow with history: the twelfth is within a few bytes of the first
    // (compression makes it wobble), where carrying the history would have added about 10 kB.
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThan(80);
  });

  it('stays one code with every field at its maximum, in a script that does not compress', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    // Distinct characters, three bytes each, so nothing repeats for compression to exploit.
    const full = (n: number, seed = 0) =>
      Array.from({ length: n }, (_, i) => String.fromCodePoint(0x4e00 + ((i * 7919 + seed * 104729) % 20000))).join('');
    await alice.addTool({ name: full(100), category: full(40, 1), make: full(40, 2), model: full(60, 3), notes: full(500, 4) });
    const tool = alice.tools()[0]!;
    await alice.editTool(tool.tool, { name: full(100), make: full(40, 5), model: full(60, 6), notes: full(500, 7), listing: 'listed' });
    await pair(alice, bob);
    // Bob knows the tool; a newcomer does not. Either way the handover is one code.
    const carol = await device('Carol');
    await carol.join(expectKind(await carol.receive(alice.inviteMessage(alice.circles()[0]!.id)), 'invite').invite);
    await alice.receive(carol.syncMessage(alice.circles()[0]!.id));

    const message = await alice.offer(tool.tool, carol.profile()!.publicKey);
    expect(frameCount(message, HANDOVER_FRAME_BYTES)).toBe(1);
    // There was no room for the tool's details, so Carol gets its name as a label.
    const offer = expectKind(await carol.receive(message), 'offer');
    expect(offer).toMatchObject({ name: full(100), tool: null, provisional: true, from: { name: 'Alice' } });
    const accept = await carol.accept(tool.tool, offer.offer.id);
    expect(carol.awaitingRecords()).toMatchObject([{ name: full(100), tool: null, from: { name: 'Alice' } }]);
    expect(expectKind(await alice.receive(accept), 'transferred').holder?.name).toBe('Carol');
  });

  it('lets someone without the history accept on trust, then confirms it at the next sync', async () => {
    const { alice, bob, carol, circle, drill, key, lend } = await setup();
    await lend(alice, bob);
    await lend(bob, alice);

    const offer = expectKind(await carol.receive(await alice.offer(drill, key(carol), { due: clock + 1_000_000 })), 'offer');
    expect(offer).toMatchObject({ name: 'Drill', provisional: true, from: { name: 'Alice' } });
    expect(offer.offer.due).toBeDefined();
    const accept = await carol.accept(drill, offer.offer.id);
    expect(carol.awaitingRecords()).toMatchObject([{ name: 'Drill', from: { name: 'Alice' } }]);
    expect(carol.borrowed()).toEqual([]);

    // Alice has the history, so for her this is an ordinary, fully checked handover.
    const done = expectKind(await alice.receive(accept), 'transferred');
    expect(done.holder?.name).toBe('Carol');
    expect(alice.tool(drill)).toMatchObject({ status: 'onLoan', rejected: [] });

    await sync(carol, alice, circle);
    expect(carol.awaitingRecords()).toEqual([]);
    expect(carol.borrowed().map((t) => t.name)).toEqual(['Drill']);
    expect(carol.mismatched(carol.tool(drill)!)).toBe(false);
    expect(carol.recipients(carol.tool(drill)!).map((r) => r.person.name)).toEqual(['Alice']);
  });

  it('shows a handover accepted on trust as not matching, once the records say the giver did not have it', async () => {
    const { alice, carol, circle, drill, key } = await setup();
    // Mallory is in the circle and claims to be handing over Alice's drill, which she has never held.
    const invite = decodeMessage(alice.inviteMessage(circle), () => undefined);
    if (!invite.ok || invite.message.kind !== 'invite') throw new Error('expected invite');
    const mallory = generateIdentity();
    const offer = signEvent(
      { type: 'transfer.offer', author: mallory.publicKey, tool: drill, prev: drill, ts: 1, to: key(carol), allowReshare: false },
      mallory.secretKey,
    );
    const message = encodeBundle(invite.message.key, {
      events: [joinCircle(mallory, circle, 1), updateProfile(mallory, undefined, 'Mallory', 1), offer],
      focus: offer.id,
      label: 'Drill',
    });

    const review = expectKind(await carol.receive(message), 'offer');
    expect(review).toMatchObject({ name: 'Drill', provisional: true, tool: null, from: { name: 'Mallory' } });
    await carol.accept(drill, review.offer.id);
    expect(carol.awaitingRecords()).toHaveLength(1);

    await sync(carol, alice, circle);
    const view = carol.tool(drill)!;
    expect(view.current?.holder).toBe(key(alice));
    expect(carol.mismatched(view)).toBe(true);
    expect(carol.awaitingRecords()).toEqual([]);
    expect(carol.borrowed()).toEqual([]);
    // Alice, who was not fooled, is unaffected, and sees nothing mismatched of her own.
    expect(alice.tool(drill)).toMatchObject({ status: 'home' });
    expect(alice.mismatched(alice.tool(drill)!)).toBe(false);
  });

  it('turns a stale device handing out a tool twice into a dispute, not a silent overwrite', async () => {
    const { alice, bob, carol, circle, drill, key, lend } = await setup();
    // Alice backs up, lends the drill to Bob, then loses her phone and restores the old backup.
    const backup = await alice.backup('correct horse battery');
    await lend(alice, bob);
    const restoredStore = new MemoryStore();
    await (await openSession(restoredStore, deps())).restore(backup, 'correct horse battery');
    const restored = await openSession(restoredStore, deps());
    expect(restored.tool(drill)).toMatchObject({ status: 'home' });

    // The restored phone, honestly unaware, hands it to Carol, who accepts.
    const offer = expectKind(await carol.receive(await restored.offer(drill, key(carol))), 'offer');
    await restored.receive(await carol.accept(drill, offer.offer.id));

    // When the two stories meet, nobody's record wins quietly.
    await sync(restored, bob, circle);
    expect(restored.tool(drill)?.status).toBe('forked');
    expect(bob.tool(drill)?.status).toBe('forked');
    await restored.reclaim(drill, 'returned');
    expect(restored.tool(drill)?.status).toBe('home');
  });

  it('checks fully, as before, when the receiver already has the history', async () => {
    const { alice, bob, drill, key, lend } = await setup();
    await lend(alice, bob);
    await lend(bob, alice);
    const offer = expectKind(await bob.receive(await alice.offer(drill, key(bob))), 'offer');
    expect(offer.provisional).toBe(false);
  });
});

describe('details', () => {
  it('keeps make and model, tidied, through an edit and a restart', async () => {
    const store = new MemoryStore();
    const session = await device('Adam', store);
    await session.addTool({ name: 'Drill', make: ' DeWalt ', model: ' DCD771 ' });
    expect(session.tools()[0]).toMatchObject({ make: 'DeWalt', model: 'DCD771' });
    await session.editTool(session.tools()[0]!.tool, { name: 'Drill', make: 'DeWalt', model: '', listing: 'listed' });
    const reopened = await openSession(store, deps());
    expect(reopened.tools()[0]?.make).toBe('DeWalt');
    expect(reopened.tools()[0]?.model).toBeUndefined();
  });
});

describe('photos', () => {
  /** Bytes that pass for a small JPEG. The length makes each one distinct. */
  const jpeg = (length: number) => Uint8Array.from({ length }, (_, i) => [0xff, 0xd8, 0xff][i] ?? (i * 7) & 0xff);
  const shown = (session: Session, id: string | undefined) => vi.waitFor(() => expect(session.photoUrl(id)).not.toBeNull());

  it('saves a photo with a tool and shows it, loading it from storage on demand', async () => {
    const store = new MemoryStore();
    const session = await device('Adam', store);
    const id = await session.storePhoto(jpeg(500));
    await session.addTool({ name: 'Drill', photo: id });
    expect(session.tools()[0]?.photo).toBe(id);
    await shown(session, id);
    expect(session.photoUrl(id)).toBe('blob:test/500');
    expect(session.photoUrl(undefined)).toBeNull();
    expect(session.photoUrl('ab'.repeat(32))).toBeNull();
    expect(session.previewUrl(jpeg(40))).toBe('blob:test/40');

    const reopened = await openSession(store, deps());
    expect(reopened.photoUrl(id)).toBeNull(); // not loaded yet
    await shown(reopened, id);
  });

  it('refuses things that are not small images', async () => {
    const session = await device('Adam');
    await expect(session.storePhoto(new TextEncoder().encode('<svg onload=alert(1)>'))).rejects.toThrow(/could not be used/);
    await expect(session.storePhoto(jpeg(100_001))).rejects.toThrow(/could not be used/);
    expect(session.previewUrl(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it('does not send photos with an ordinary sync, but does as a file', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    const id = await alice.storePhoto(jpeg(900));
    await alice.addTool({ name: 'Drill', photo: id });
    await alice.addTool({ name: 'Saw' });
    const circle = await pair(alice, bob);

    // Bob knows the drill has a photo, and that he does not have it.
    expect(bob.catalog()[0]?.tools.find((t) => t.name === 'Drill')?.photo).toBe(id);
    expect(bob.photoUrl(id)).toBeNull();
    expect(alice.syncMessage(circle).length).toBeLessThan(600);
    expect(await bob.photosMessage(circle)).toBeNull();

    const file = await alice.photosMessage(circle);
    expect(file).not.toBeNull();
    const result = expectKind(await bob.receive(file!), 'synced');
    expect(result).toMatchObject({ photos: 1, added: 0, reply: null });
    await shown(bob, id);
    // Bob can now pass it on himself: whoever has a photo can share it.
    expect(await bob.photosMessage(circle)).not.toBeNull();
    // Receiving it again changes nothing.
    expect(expectKind(await bob.receive(file!), 'synced').photos).toBe(0);
  });

  it('keeps only photos that a known tool refers to and that match their fingerprint', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    const id = await alice.storePhoto(jpeg(900));
    await alice.addTool({ name: 'Drill', photo: id });
    const circle = await pair(alice, bob);
    const invite = decodeMessage(alice.inviteMessage(circle), () => undefined);
    if (!invite.ok || invite.message.kind !== 'invite') throw new Error('expected invite');

    const junk = encodeBundle(invite.message.key, {
      events: [],
      photos: [jpeg(901), new TextEncoder().encode('not an image at all'), jpeg(200_000)],
    });
    expect(expectKind(await bob.receive(junk), 'synced').photos).toBe(0);
    expect(await bob.photosMessage(circle)).toBeNull();
  });

  it('drops a replaced photo at the next start, and carries current ones through a backup', async () => {
    const store = new MemoryStore();
    const session = await device('Adam', store);
    const first = await session.storePhoto(jpeg(500));
    await session.addTool({ name: 'Drill', photo: first });
    const second = await session.storePhoto(jpeg(600));
    await session.editTool(session.tools()[0]!.tool, { name: 'Drill', photo: second, listing: 'listed' });
    expect((await store.photoIds()).sort()).toEqual([first, second].sort());

    await openSession(store, deps());
    expect(await store.photoIds()).toEqual([second]);

    const file = await session.backup('correct horse battery');
    const newPhone = new MemoryStore();
    await (await openSession(newPhone, deps())).restore(file, 'correct horse battery');
    const restored = await openSession(newPhone, deps());
    await shown(restored, second);
  });

  it('removes a photo when the tool is saved without one', async () => {
    const session = await device('Adam');
    const id = await session.storePhoto(jpeg(500));
    await session.addTool({ name: 'Drill', photo: id });
    await session.editTool(session.tools()[0]!.tool, { name: 'Drill', listing: 'listed' });
    expect(session.tools()[0]?.photo).toBeUndefined();
  });
});

describe('sync always comes to an end', () => {
  const keyOf = (session: Session, circle: CircleId) => {
    const invite = decodeMessage(session.inviteMessage(circle), () => undefined);
    if (!invite.ok || invite.message.kind !== 'invite') throw new Error('expected invite');
    return invite.message.key;
  };

  it('settles on one name when two devices hold different first profiles for the same person', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    const circle = await pair(alice, bob);
    const key = keyOf(alice, circle);
    // Quinn, a member, has ended up with two competing first profiles: one reached Alice, the other Bob.
    const quinn = generateIdentity();
    const join = joinCircle(quinn, circle, 1);
    await alice.receive(encodeBundle(key, { events: [join, updateProfile(quinn, undefined, 'Quinn', 1)] }));
    await bob.receive(encodeBundle(key, { events: [join, updateProfile(quinn, undefined, 'Quinn R', 2)] }));
    expect(alice.person(quinn.publicKey).name).not.toBe(bob.person(quinn.publicKey).name);

    expect(await sync(alice, bob, circle)).toBeLessThanOrEqual(3);
    expect(alice.person(quinn.publicKey).name).toBe(bob.person(quinn.publicKey).name);
    expect(await sync(bob, alice, circle)).toBe(1);
  });

  /** What a peer would send if it had seen Alice's side and still held to its own, unchanging, view. */
  const stubbornReply = (alice: Session, circle: CircleId, reply: Uint8Array) => {
    const key = keyOf(alice, circle);
    const decoded = decodeMessage(reply, () => key);
    if (!decoded.ok || decoded.message.kind !== 'bundle' || !decoded.message.summary) throw new Error('expected a reply');
    return encodeBundle(key, { events: [], summary: new Uint8Array(8).fill(7), seen: decoded.message.summary });
  };

  it('stops answering a device it cannot converge with, instead of going round forever', async () => {
    const alice = await device('Alice');
    await alice.addTool({ name: 'Drill' });
    const circle = await alice.createCircle('Elm');
    const opening = encodeBundle(keyOf(alice, circle), { events: [], summary: new Uint8Array(8).fill(7) });

    const first = expectKind(await alice.receive(opening), 'synced');
    expect(first).toMatchObject({ stalled: false });
    // The peer has now seen everything Alice has, and comes back exactly as it was.
    const again = stubbornReply(alice, circle, first.reply!);
    expect(expectKind(await alice.receive(again), 'synced')).toMatchObject({ stalled: false });
    expect(expectKind(await alice.receive(again), 'synced')).toMatchObject({ reply: null, stalled: true });

    // Once Alice has something new to say, she tries again.
    await alice.addTool({ name: 'Saw' });
    expect(expectKind(await alice.receive(opening), 'synced')).toMatchObject({ stalled: false });
  });

  it('keeps answering for as long as its replies are going unscanned', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    await alice.addTool({ name: 'Drill' });
    const circle = await alice.createCircle('Elm');
    await bob.join(expectKind(await bob.receive(alice.inviteMessage(circle)), 'invite').invite);
    // Bob shows Alice his code again and again without ever scanning what she shows back.
    for (let i = 0; i < 6; i++) {
      const result = expectKind(await alice.receive(bob.syncMessage(circle)), 'synced');
      expect(result.stalled).toBe(false);
      expect(result.reply).not.toBeNull();
    }
    // When he finally does, it works.
    const reply = expectKind(await alice.receive(bob.syncMessage(circle)), 'synced').reply!;
    expect(expectKind(await bob.receive(reply), 'synced')).toMatchObject({ reply: null, stalled: false });
    expect(bob.catalog()[0]?.tools[0]?.name).toBe('Drill');
  });

  it('does not count an ordinary, successful sync as stalled', async () => {
    const alice = await device('Alice');
    const bob = await device('Bob');
    await alice.addTool({ name: 'Drill' });
    const circle = await pair(alice, bob);
    for (let i = 0; i < 5; i++) {
      const result = expectKind(await bob.receive(alice.syncMessage(circle)), 'synced');
      expect(result).toMatchObject({ reply: null, stalled: false });
    }
  });
});

describe('notes of loans to and from people outside ToolLoop', () => {
  it('keeps a note of something borrowed, private to this device, across a restart', async () => {
    const store = new MemoryStore();
    const alice = await device('Alice', store);
    const bob = await device('Bob');
    const circle = await pair(alice, bob);
    const events = (await store.loadEvents()).length;

    const id = await alice.saveBorrowedNote({
      person: '  Carol next door ',
      details: { name: ' Ladder ', category: 'access', notes: '' },
      since: 500,
      due: 900,
    });
    expect(alice.borrowedNotes()).toMatchObject([{ id, person: 'Carol next door', details: { name: 'Ladder' }, since: 500, due: 900 }]);
    expect(alice.note(id)?.kind).toBe('borrowed');
    // Not a tool, not an event, and nothing a sync would carry.
    expect(alice.borrowed()).toEqual([]);
    expect((await store.loadEvents()).length).toBe(events);
    expect(await sync(alice, bob, circle)).toBe(1);

    await alice.saveBorrowedNote({ id, person: 'Carol', details: { name: 'Tall ladder' }, since: 500 });
    const reopened = await openSession(store, deps());
    expect(reopened.borrowedNotes()).toMatchObject([{ id, person: 'Carol', details: { name: 'Tall ladder' } }]);
    expect(reopened.borrowedNotes()[0]).not.toHaveProperty('due');

    await reopened.removeNote(id);
    expect(reopened.borrowedNotes()).toEqual([]);
    expect(await store.loadNotes()).toEqual([]);
  });

  it('refuses a note with no name or no person, and knows when one is overdue', async () => {
    const alice = await device('Alice');
    await expect(alice.saveBorrowedNote({ person: ' ', details: { name: 'Ladder' }, since: 1 })).rejects.toThrow(/person's name/);
    await expect(alice.saveBorrowedNote({ person: 'Carol', details: { name: ' ' }, since: 1 })).rejects.toThrow(/name/);
    await expect(alice.saveBorrowedNote({ id: 'gone', person: 'Carol', details: { name: 'x' }, since: 1 })).rejects.toThrow(/no longer/);
    const due = await alice.saveBorrowedNote({ person: 'Carol', details: { name: 'Ladder' }, since: 1, due: clock + 5_000 });
    expect(alice.noteOverdue(alice.note(due)!)).toBe(false);
    clock += 10_000;
    expect(alice.noteOverdue(alice.note(due)!)).toBe(true);
  });

  it('keeps the photo of a noted tool, and counts a new note as a reason to back up', async () => {
    const store = new MemoryStore();
    const alice = await device('Alice', store);
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 1, 2, 3);
    const photo = await alice.storePhoto(jpeg);
    expect(alice.backupStatus().due).toBe(false);
    await alice.saveBorrowedNote({ person: 'Carol', details: { name: 'Ladder', photo }, since: 1 });
    expect(alice.backupStatus()).toMatchObject({ last: null, due: true });

    await alice.backup('correct horse battery');
    expect(alice.backupStatus().changed).toBe(false);
    await alice.saveBorrowedNote({ person: 'Dan', details: { name: 'Spade' }, since: 1 });
    expect(alice.backupStatus().changed).toBe(true);

    // Startup clears out photos nothing refers to; a note's photo is referred to.
    await openSession(store, deps());
    expect(await store.photoIds()).toEqual([photo]);
  });

  it('turns a note into a signed loan once the owner has joined and confirms it', async () => {
    const alice = await device('Alice');
    const carol = await device('Carol');
    const dan = await device('Dan');
    const circle = await pair(alice, carol);
    const invite = expectKind(await dan.receive(alice.inviteMessage(circle)), 'invite');
    await dan.join(invite.invite);
    await sync(dan, alice, circle);
    await sync(dan, carol, circle);
    const [aliceKey, carolKey] = [alice.profile()!.publicKey, carol.profile()!.publicKey];

    const id = await alice.saveBorrowedNote({
      person: 'Carol next door',
      details: { name: 'Ladder', make: 'Werner', notes: 'The tall one' },
      since: 500,
      due: 9_999_999_999_999,
    });
    const message = await alice.claimMessage(id, carolKey);
    expect(alice.note(id)).toMatchObject({ sentTo: carolKey });
    expect(alice.notesFrom(carolKey)).toHaveLength(1);
    expect(alice.notesFrom(dan.profile()!.publicKey)).toEqual([]);

    // It means something only to the person it names.
    expect(expectKind(await dan.receive(message), 'error').message).toMatch(/from Alice to Carol, not to you/);

    const claim = expectKind(await carol.receive(message), 'claim');
    expect(claim).toMatchObject({ from: { name: 'Alice' }, claim: { name: 'Ladder', make: 'Werner', since: 500 } });
    expect(carol.tools()).toEqual([]);
    const { tool, message: offerMessage } = await carol.confirmClaim(claim.claim);
    expect(carol.tools()).toMatchObject([{ name: 'Ladder', make: 'Werner', notes: 'The tall one', status: 'home' }]);

    const offer = expectKind(await alice.receive(offerMessage), 'offer');
    expect(offer).toMatchObject({ name: 'Ladder', from: { name: 'Carol' }, offer: { due: 9_999_999_999_999 } });
    expectKind(await carol.receive(await alice.accept(tool, offer.offer.id)), 'transferred');
    await alice.removeNote(id);

    // Now an ordinary loan, which says when the two agree it really began.
    for (const side of [alice, carol]) {
      expect(side.tool(tool)).toMatchObject({ owner: carolKey, status: 'onLoan', current: { holder: aliceKey } });
      expect(side.tool(tool)?.history.at(-1)).toMatchObject({ kind: 'transfer', to: aliceKey, since: 500 });
    }
    expect(alice.borrowed().map((t) => t.name)).toEqual(['Ladder']);
    expect(alice.borrowedNotes()).toEqual([]);
  });

  it('lets the owner answer a claim with a tool they had already listed', async () => {
    const alice = await device('Alice');
    const carol = await device('Carol');
    await pair(alice, carol);
    await carol.addTool({ name: 'Extension ladder' });
    const listed = carol.tools()[0]!.tool;
    const id = await alice.saveBorrowedNote({ person: 'Carol', details: { name: 'Ladder' }, since: 500 });
    const claim = expectKind(await carol.receive(await alice.claimMessage(id, carol.profile()!.publicKey)), 'claim');
    const { tool } = await carol.confirmClaim(claim.claim, listed);
    expect(tool).toBe(listed);
    expect(carol.tools()).toHaveLength(1);
    expect(carol.tool(listed)?.current?.pendingOffers).toMatchObject([{ to: alice.profile()!.publicKey }]);
    // Not someone else's to confirm, and not sendable to a stranger.
    await expect(alice.confirmClaim(claim.claim)).rejects.toThrow(/someone else/);
    const stranger = await device('Eve');
    await expect(alice.claimMessage(id, stranger.profile()!.publicKey)).rejects.toThrow(/not in a circle together/);
    await expect(alice.claimMessage('gone', carol.profile()!.publicKey)).rejects.toThrow(/no longer exists/);
  });

  it('notes a loan of your own tool privately, telling circles only that it is not being lent', async () => {
    const store = new MemoryStore();
    const alice = await device('Alice', store);
    const bob = await device('Bob');
    const circle = await pair(alice, bob);
    await alice.addTool({ name: 'Drill', make: 'DeWalt' });
    const drill = alice.tools()[0]!.tool;

    await alice.noteLent(drill, { person: 'Dave', since: 500, due: clock + 5_000, pause: true });
    expect(alice.lentNote(drill)).toMatchObject({ person: 'Dave', since: 500, paused: true });
    expect(alice.tool(drill)).toMatchObject({ status: 'home', listing: 'paused', make: 'DeWalt' });
    expect(alice.overdue(alice.tool(drill)!)).toBe(false);
    clock += 10_000;
    expect(alice.overdue(alice.tool(drill)!)).toBe(true);

    await sync(alice, bob, circle);
    expect(bob.tool(drill)).toMatchObject({ status: 'home', listing: 'paused' });
    expect(bob.lentNote(drill)).toBeNull();
    expect(bob.overdue(bob.tool(drill)!)).toBe(false);

    // It survives a restart, and removing it puts the tool back on offer.
    const reopened = await openSession(store, deps());
    expect(reopened.lentNote(drill)?.person).toBe('Dave');
    await reopened.removeNote(reopened.lentNote(drill)!.id);
    expect(reopened.lentNote(drill)).toBeNull();
    expect(reopened.tool(drill)?.listing).toBe('listed');
  });

  it('leaves the listing alone unless making the note is what paused it', async () => {
    const alice = await device('Alice');
    await alice.addTool({ name: 'Drill' });
    await alice.addTool({ name: 'Saw' });
    const [drill, saw] = alice.tools().map((t) => t.tool) as [ToolId, ToolId];

    await alice.noteLent(drill, { person: 'Dave', since: 1, pause: false });
    expect(alice.tool(drill)?.listing).toBe('listed');
    // Noting again replaces the note rather than adding a second.
    await alice.noteLent(drill, { person: 'David', since: 2, pause: false });
    expect(alice.lentNote(drill)).toMatchObject({ person: 'David', paused: false });
    await alice.removeNote(alice.lentNote(drill)!.id);
    expect(alice.tool(drill)?.listing).toBe('listed');

    // Paused by the note, then retired by hand: removing the note does not undo the owner's later choice.
    await alice.noteLent(saw, { person: 'Dave', since: 1, pause: true });
    await alice.editTool(saw, { name: 'Saw', listing: 'retired' });
    await alice.removeNote(alice.lentNote(saw)!.id);
    expect(alice.tool(saw)?.listing).toBe('retired');
    await alice.removeNote('gone');
  });

  it('only notes a loan of a tool that is yours and at home', async () => {
    const { alice, bob, drill } = await lent();
    await expect(alice.noteLent(drill, { person: 'Dave', since: 1, pause: true })).rejects.toThrow(/at home/);
    await expect(bob.noteLent(drill, { person: 'Dave', since: 1, pause: true })).rejects.toThrow(/your own tool/);
    await alice.addTool({ name: 'Saw' });
    const saw = alice.tools().find((t) => t.name === 'Saw')!.tool;
    await expect(alice.noteLent(saw, { person: '', since: 1, pause: true })).rejects.toThrow(/person's name/);
    expect(alice.tool(saw)?.listing).toBe('listed');
  });

  it('drops the note once the signed records say where the tool is', async () => {
    const alice = await device('Alice');
    const dave = await device('Dave');
    await alice.addTool({ name: 'Drill' });
    await alice.addTool({ name: 'Saw' });
    const [drill, saw] = alice.tools().map((t) => t.tool) as [ToolId, ToolId];
    await alice.noteLent(drill, { person: 'Dave', since: 500, pause: true });
    await alice.noteLent(saw, { person: 'Dave', since: 500, pause: true });

    // Dave joins. Alice records the loan properly, saying when it really began.
    await pair(alice, dave);
    const daveKey = dave.profile()!.publicKey;
    const offer = expectKind(await dave.receive(await alice.offer(drill, daveKey, { since: 500 })), 'offer');
    expect(alice.lentNote(drill)).not.toBeNull();
    await alice.receive(await dave.accept(drill, offer.offer.id));
    expect(alice.lentNote(drill)).toBeNull();
    expect(alice.tool(drill)).toMatchObject({ status: 'onLoan', listing: 'listed', current: { holder: daveKey } });
    expect(alice.tool(drill)?.history.at(-1)).toMatchObject({ since: 500 });

    // Marking a noted tool as lost settles its note too.
    await alice.reclaim(saw, 'lost');
    expect(alice.lentNote(saw)).toBeNull();
  });
});

/** Alice and Bob in a circle, with Alice's drill on loan to Bob. */
async function lent() {
  const alice = await device('Alice');
  const bob = await device('Bob');
  const circle = await pair(alice, bob);
  await alice.addTool({ name: 'Drill' });
  const drill = alice.tools()[0]!.tool;
  const offer = expectKind(await bob.receive(await alice.offer(drill, bob.profile()!.publicKey, { allowReshare: true })), 'offer');
  await alice.receive(await bob.accept(drill, offer.offer.id));
  return { alice, bob, circle, drill };
}

describe('asking for a tool back', () => {
  it('lets the owner ask the borrower, who sees it as a request to return', async () => {
    const { alice, bob, drill } = await lent();
    expect(alice.canRecall(alice.tool(drill)!)).toBe(true);
    expect(bob.canRecall(bob.tool(drill)!)).toBe(false);

    const asked = expectKind(await bob.receive(alice.recallMessage(drill, ' Need it Saturday ')), 'request');
    expect(asked).toMatchObject({ back: true, from: { name: 'Alice' }, tool: { name: 'Drill' }, request: { note: 'Need it Saturday' } });
    // Only a message: the record changes when Bob hands it back.
    expect(bob.tool(drill)?.current?.holder).toBe(bob.profile()!.publicKey);
    expect(bob.recipients(bob.tool(drill)!)).toMatchObject([{ person: { name: 'Alice' }, isReturn: true }]);
  });

  it('is not confused with a request to borrow', async () => {
    const { alice, bob, drill } = await lent();
    await alice.addTool({ name: 'Saw' });
    const saw = alice.tools().find((t) => t.name === 'Saw')!.tool;
    await sync(alice, bob, alice.circles()[0]!.id);
    expect(expectKind(await alice.receive(bob.requestMessage(saw, '')), 'request').back).toBe(false);
    // Nor can it be sent by someone who did not lend the tool, or about a tool that is at home.
    expect(() => bob.recallMessage(drill, '')).toThrow(/someone you lent it to/);
    expect(() => alice.recallMessage(saw, '')).toThrow(/someone you lent it to/);
    expect(alice.canRecall(alice.tool(saw)!)).toBe(false);
  });

  it('lets anyone the tool passed through ask whoever has it now', async () => {
    const { alice, bob, circle, drill } = await lent();
    const carol = await device('Carol');
    const invite = expectKind(await carol.receive(alice.inviteMessage(circle)), 'invite');
    await carol.join(invite.invite);
    await sync(carol, alice, circle);
    await sync(carol, bob, circle);
    const onward = expectKind(await carol.receive(await bob.offer(drill, carol.profile()!.publicKey)), 'offer');
    await bob.receive(await carol.accept(drill, onward.offer.id));
    await sync(bob, alice, circle);

    for (const lender of [alice, bob]) {
      expect(lender.canRecall(lender.tool(drill)!)).toBe(true);
      expect(expectKind(await carol.receive(lender.recallMessage(drill, '')), 'request').back).toBe(true);
    }
    expect(carol.canRecall(carol.tool(drill)!)).toBe(false);
  });
});
