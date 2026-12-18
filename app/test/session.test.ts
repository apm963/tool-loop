import { createTool, generateIdentity } from '@toolloop/core';
import { MemoryStore, type Persistence, type Store } from '@toolloop/storage';
import { frameCount } from '@toolloop/transport';
import { describe, expect, it } from 'vitest';
import { openSession, type Incoming, type Session, type SessionDeps } from '../src/session';

let clock = 1_000;
function deps(overrides: Partial<SessionDeps> = {}): SessionDeps {
  return {
    now: () => (clock += 1_000),
    checkPersistence: async () => 'best-effort',
    requestPersistence: async () => 'persistent',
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

/** Alice creates a circle, Bob joins by invite, and they sync both ways. */
async function pair(a: Session, b: Session, circleName = 'Elm Street') {
  const circle = await a.createCircle(circleName);
  const invite = expectKind(await b.receive(a.inviteMessage(circle)), 'invite');
  await b.join(invite.invite);
  expectKind(await a.receive(b.syncMessage(circle)), 'synced');
  expectKind(await b.receive(a.syncMessage(circle)), 'synced');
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

    const fromBob = expectKind(await alice.receive(bob.syncMessage(circle)), 'synced');
    expect(fromBob.added).toBeGreaterThan(0);
    expect(names(alice.circles()[0]!.members)).toEqual(['Alice', 'Bob']);
    expect(alice.catalog().map((g) => [g.owner.name, g.tools.map((t) => t.name)])).toEqual([['Bob', ['Saw']]]);

    expectKind(await bob.receive(alice.syncMessage(circle)), 'synced');
    // Retired tools are not advertised.
    expect(bob.catalog().map((g) => [g.owner.name, g.tools.map((t) => t.name)])).toEqual([['Alice', ['Drill']]]);

    // Receiving the same thing again changes nothing.
    expect(expectKind(await bob.receive(alice.syncMessage(circle)), 'synced').added).toBe(0);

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
    expect(names(alice.recipients(alice.tool(drill)!))).toEqual(['Bob']);

    // 1. Alice offers. Nothing has moved yet.
    const offerMessage = await alice.offer(drill, bobKey, { due: 9_999_999 });
    // A first handover, and its confirmation, each fit one QR code.
    expect(frameCount(offerMessage)).toBe(1);
    expect(alice.tool(drill)).toMatchObject({ status: 'home' });
    expect(alice.tool(drill)?.current?.pendingOffers).toHaveLength(1);

    // 2. Bob reviews and accepts.
    const offer = expectKind(await bob.receive(offerMessage), 'offer');
    expect(offer).toMatchObject({ from: { name: 'Alice' }, tool: { name: 'Drill' }, offer: { due: 9_999_999 } });
    const acceptMessage = await bob.accept(drill, offer.offer.id);
    expect(frameCount(acceptMessage)).toBe(1);
    expect(bob.borrowed().map((t) => t.name)).toEqual(['Drill']);

    // 3. Alice scans Bob's confirmation.
    const done = expectKind(await alice.receive(acceptMessage), 'transferred');
    expect(done.holder?.name).toBe('Bob');
    expect(alice.tool(drill)).toMatchObject({ status: 'onLoan', current: { holder: bobKey } });
    expect(alice.recipients(alice.tool(drill)!)).toEqual([]);

    // Return: the same in the other direction.
    expect(names(bob.recipients(bob.tool(drill)!))).toEqual(['Alice']);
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
    expect(offer.tool.name).toBe('Ladder');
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
    await bob.receive(alice.syncMessage(alice.circles()[0]!.id));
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
