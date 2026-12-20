import {
  circleIdOf,
  createTool,
  encodeBundle,
  encodeInvite,
  generateIdentity,
  joinCircle,
  newCircleKey,
  signClaim,
  signEvent,
  signRequest,
  updateProfile,
  type Identity,
  type SignedEvent,
  type TransferOffer,
} from '@toolloop/core';
import { MemoryStore } from '@toolloop/storage';
import { describe, expect, it } from 'vitest';
import { receivePush } from '../src/notices';

const key = newCircleKey();
const circle = circleIdOf(key);

/** A device belonging to "me", in a circle with Alice, who owns a drill. */
async function setup() {
  const me = generateIdentity();
  const alice = generateIdentity();
  const store = new MemoryStore();
  await store.saveIdentity({ secretKey: me.secretKey, displayName: 'Me', createdAt: 1 });
  await store.saveCircle({ id: circle, name: 'Elm Street', key, joinedAt: 1 });
  const drill = createTool(alice, { name: 'Drill' }, { now: 1 });
  const aliceName = updateProfile(alice, undefined, 'Alice', 1);
  const offer = (to: Identity): SignedEvent<TransferOffer> =>
    signEvent(
      { type: 'transfer.offer', author: alice.publicKey, tool: drill.id, prev: drill.id, ts: 2, to: to.publicKey, allowReshare: false },
      alice.secretKey,
    );
  return { me, alice, store, drill, aliceName, offer };
}

describe('receivePush', () => {
  it('words an offer from what the message carries, without the device having met the tool before', async () => {
    const { me, store, drill, aliceName, offer } = await setup();
    const signed = offer(me);
    const message = encodeBundle(key, { events: [signed, drill, aliceName], focus: signed.id });
    expect(await receivePush(store, message)).toEqual({
      title: 'Alice wants to hand you Drill',
      body: 'Open ToolLoop to accept.',
      tag: signed.id,
    });
  });

  it('keeps the message for the app, and writes nothing to the log itself', async () => {
    const { me, store, drill, aliceName, offer } = await setup();
    const signed = offer(me);
    const message = encodeBundle(key, { events: [signed, drill, aliceName], focus: signed.id });
    await receivePush(store, message);
    expect(await store.loadEvents()).toEqual([]);
    expect(await store.takeInbox()).toEqual([message]);
  });

  it('falls back on the label, and on "Someone", when names did not fit in the message', async () => {
    const { me, store, offer } = await setup();
    const signed = offer(me);
    const notice = await receivePush(store, encodeBundle(key, { events: [signed], focus: signed.id, label: 'Big drill' }));
    expect(notice.title).toBe('Someone wants to hand you Big drill');
  });

  it('words an acceptance, a reclaim, a new member and a borrow request', async () => {
    const { me, alice, store, drill, aliceName, offer } = await setup();
    await store.appendEvents([drill, aliceName]);

    const mine = offer(alice); // stands in for an offer; only its id matters below
    const accept = signEvent({ type: 'transfer.accept', author: alice.publicKey, tool: drill.id, prev: mine.id }, alice.secretKey);
    expect((await receivePush(store, encodeBundle(key, { events: [accept], focus: accept.id }))).title).toBe('Alice accepted Drill');

    for (const [outcome, phrase] of [['returned', 'as back with them'], ['lost', 'as lost']] as const) {
      const reclaim = signEvent(
        { type: 'owner.reclaim', author: alice.publicKey, tool: drill.id, prev: [drill.id], ts: 3, outcome },
        alice.secretKey,
      );
      const notice = await receivePush(store, encodeBundle(key, { events: [reclaim], focus: reclaim.id }));
      expect(notice.title).toBe(`Alice marked Drill ${phrase}`);
    }

    const carol = generateIdentity();
    const join = joinCircle(carol, circle, 4);
    const joined = await receivePush(store, encodeBundle(key, { events: [join, updateProfile(carol, undefined, 'Carol', 4)], focus: join.id }));
    expect(joined.title).toBe('Carol joined Elm Street');

    const request = signRequest(alice, { tool: drill.id, ts: 5, note: 'For Saturday?' });
    expect(await receivePush(store, encodeBundle(key, { events: [], request }))).toMatchObject({
      title: 'Alice would like to borrow Drill',
      body: 'For Saturday?',
    });
    void me;
  });

  it('words a request to have a tool back, from someone who lent it to this user', async () => {
    const { me, alice, store, drill, aliceName, offer } = await setup();
    const offered = offer(me);
    const accept = signEvent({ type: 'transfer.accept', author: me.publicKey, tool: drill.id, prev: offered.id }, me.secretKey);
    await store.appendEvents([drill, aliceName, offered, accept]);
    const request = signRequest(alice, { tool: drill.id, ts: 5 });
    expect(await receivePush(store, encodeBundle(key, { events: [], request }))).toMatchObject({
      title: 'Alice would like Drill back',
      body: 'Open ToolLoop to return it.',
    });
    // From anyone else it is still a request to borrow.
    const other = signRequest(generateIdentity(), { tool: drill.id, ts: 5 });
    expect((await receivePush(store, encodeBundle(key, { events: [], request: other }))).title).toBe('Someone would like to borrow Drill');
  });

  it('words a claim addressed to this user, and not one addressed to someone else', async () => {
    const { me, alice, store, aliceName } = await setup();
    await store.appendEvents([aliceName]);
    const claim = (to: Identity) => signClaim(alice, { to: to.publicKey, ts: 5, name: 'Ladder', since: 2 });
    expect(await receivePush(store, encodeBundle(key, { events: [], claim: claim(me) }))).toMatchObject({
      title: 'Alice says they have your Ladder',
      body: 'Open ToolLoop to confirm.',
    });
    expect((await receivePush(store, encodeBundle(key, { events: [], claim: claim(generateIdentity()) }))).title).toBe('ToolLoop');
  });

  it('does not announce an offer that is for somebody else as if it were for this user', async () => {
    const { store, drill, aliceName, offer } = await setup();
    const signed = offer(generateIdentity());
    const notice = await receivePush(store, encodeBundle(key, { events: [signed, drill, aliceName], focus: signed.id }));
    expect(notice.title).toBe('ToolLoop');
    expect(notice.body).toContain('Elm Street');
  });

  it('always has something to show: for an empty push, rubbish, another circle, an invite, or no identity', async () => {
    const { me, store, offer } = await setup();
    const generic = { title: 'ToolLoop', tag: 'toolloop' };
    expect(await receivePush(store, null)).toMatchObject(generic);
    expect(await receivePush(store, new Uint8Array(0))).toMatchObject(generic);
    expect(await receivePush(store, new Uint8Array([1, 2, 3]))).toMatchObject(generic);
    expect(await receivePush(store, encodeBundle(newCircleKey(), { events: [] }))).toMatchObject(generic);
    expect(await receivePush(store, encodeInvite({ name: 'Other', key: newCircleKey(), events: [] }))).toMatchObject(generic);

    const signed = offer(me);
    const empty = new MemoryStore();
    expect(await receivePush(empty, encodeBundle(key, { events: [signed], focus: signed.id }))).toMatchObject(generic);
    // Unreadable or not, a non-empty message is still kept for the app to look at.
    expect(await empty.takeInbox()).toHaveLength(1);
  });
});
