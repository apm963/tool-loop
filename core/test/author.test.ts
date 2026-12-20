import { describe, expect, it } from 'vitest';
import { acceptTransfer, acceptUnverified, AuthoringError, createTool, offerTransfer, reclaimTool, updateTool } from '../src/author';
import { alice, bob, carol, World } from './helpers';

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    if (e instanceof AuthoringError) return e.code;
    throw e;
  }
  return undefined;
};

describe('authoring', () => {
  it('creates tools with a fresh nonce, so identical details give distinct tools', () => {
    const a = createTool(alice, { name: 'Drill' }, { now: 1 });
    const b = createTool(alice, { name: 'Drill' }, { now: 1 });
    expect(a.id).not.toBe(b.id);
    expect(a.event).toMatchObject({ type: 'tool.created', author: alice.publicKey, name: 'Drill', ts: 1 });
  });

  it('carries optional tool details', () => {
    const tool = createTool(
      alice,
      { name: 'Drill', category: 'Power', notes: 'Chuck key in case', photo: 'cd'.repeat(32) },
      { now: 1 },
    );
    expect(tool.event).toMatchObject({ category: 'Power', notes: 'Chuck key in case', photo: 'cd'.repeat(32) });
  });

  it('runs a full loan and return through the guarded API', () => {
    const w = new World();
    const tool = w.tool(alice);
    const offer = w.add(
      offerTransfer(alice, w.view(tool), { to: bob.publicKey, due: 9, since: 2, allowReshare: true }, w.now()),
    );
    expect(offer.event).toMatchObject({ prev: tool, to: bob.publicKey, due: 9, since: 2, allowReshare: true });
    w.add(acceptTransfer(bob, w.view(tool), offer.id));
    expect(w.view(tool).current?.holder).toBe(bob.publicKey);

    const back = w.add(offerTransfer(bob, w.view(tool), { to: alice.publicKey }, w.now()));
    w.add(acceptTransfer(alice, w.view(tool), back.id));
    expect(w.view(tool)).toMatchObject({ status: 'home', rejected: [] });
  });

  it('refuses to author an offer the rules would reject', () => {
    const w = new World();
    const tool = w.tool(alice);
    expect(code(() => offerTransfer(bob, w.view(tool), { to: carol.publicKey }, 1))).toBe('giver-not-holder');
    expect(code(() => offerTransfer(alice, w.view(tool), { to: alice.publicKey }, 1))).toBe('self-transfer');
    w.lend(alice, tool, bob);
    expect(code(() => offerTransfer(bob, w.view(tool), { to: carol.publicKey }, 1))).toBe('reshare-not-allowed');
  });

  it('refuses to accept an offer that is stale, unknown or meant for someone else', () => {
    const w = new World();
    const tool = w.tool(alice);
    const stale = w.offer(alice, tool, bob);
    expect(code(() => acceptTransfer(carol, w.view(tool), stale.id))).toBe('offer-not-for-you');
    w.lend(alice, tool, carol);
    expect(code(() => acceptTransfer(bob, w.view(tool), stale.id))).toBe('offer-not-pending');
    expect(code(() => acceptTransfer(bob, w.view(tool), tool))).toBe('offer-not-pending');
  });

  it('refuses transfers on a forked tool', () => {
    const w = new World();
    const tool = w.tool(alice);
    const toBob = w.offer(alice, tool, bob);
    const toCarol = w.offer(alice, tool, carol);
    w.accept(bob, tool, toBob.id);
    w.accept(carol, tool, toCarol.id);
    expect(code(() => offerTransfer(bob, w.view(tool), { to: alice.publicKey }, 1))).toBe('tool-forked');
    expect(code(() => acceptTransfer(bob, w.view(tool), toBob.id))).toBe('tool-forked');
  });

  it('reclaims across every head, resolving a fork', () => {
    const w = new World();
    const tool = w.tool(alice);
    const toBob = w.offer(alice, tool, bob);
    const toCarol = w.offer(alice, tool, carol);
    w.accept(bob, tool, toBob.id);
    w.accept(carol, tool, toCarol.id);
    const reclaim = w.add(reclaimTool(alice, w.view(tool), { outcome: 'lost', note: 'Nobody has it' }, w.now()));
    expect(reclaim.event.prev).toHaveLength(2);
    expect(reclaim.event.note).toBe('Nobody has it');
    expect(w.view(tool).status).toBe('lost');
  });

  it('refuses a reclaim by a non-owner', () => {
    const w = new World();
    const tool = w.tool(alice);
    expect(code(() => reclaimTool(bob, w.view(tool), { outcome: 'returned' }, 1))).toBe('reclaim-not-owner');
  });
});

describe('updateTool', () => {
  it('signs the next revision with the new details', () => {
    const w = new World();
    const tool = w.tool(alice);
    const first = w.add(updateTool(alice, w.view(tool), { name: 'Big drill', listing: 'paused' }, w.now()));
    expect(first.event).toMatchObject({ type: 'tool.updated', tool, rev: 1, name: 'Big drill', listing: 'paused' });
    const second = w.add(updateTool(alice, w.view(tool), { name: 'Big drill', notes: 'Back soon' }, w.now()));
    // Listing is kept unless the caller changes it.
    expect(second.event).toMatchObject({ rev: 2, listing: 'paused', notes: 'Back soon' });
    expect(w.view(tool)).toMatchObject({ name: 'Big drill', notes: 'Back soon', listing: 'paused', rev: 2 });
  });

  it('refuses an update by a non-owner', () => {
    const w = new World();
    const tool = w.tool(alice);
    expect(code(() => updateTool(bob, w.view(tool), { name: 'x' }, 1))).toBe('update-not-owner');
  });
});

describe('acceptUnverified', () => {
  it('signs the same acceptance a verified one would, so the giver cannot tell the difference', () => {
    const w = new World();
    const tool = w.tool(alice);
    const offer = w.offer(alice, tool, bob);
    const unverified = acceptUnverified(bob, offer);
    expect(unverified.id).toBe(acceptTransfer(bob, w.view(tool), offer.id).id);
    w.add(unverified);
    expect(w.view(tool).current?.holder).toBe(bob.publicKey);
  });

  it('refuses an offer addressed to someone else', () => {
    const w = new World();
    const offer = w.offer(alice, w.tool(alice), bob);
    expect(code(() => acceptUnverified(carol, offer))).toBe('offer-not-for-you');
  });

  it('is shown as not matching once the history arrives and disagrees', () => {
    const source = new World();
    const tool = source.tool(alice);
    source.lend(alice, tool, carol);
    // Alice no longer holds it, but offers it to Bob anyway.
    const offer = source.offer(alice, tool, bob);
    const accept = source.add(acceptUnverified(bob, offer));
    const view = source.view(tool);
    expect(view.current?.holder).toBe(carol.publicKey);
    expect(view.rejected.map((r) => r.id).sort()).toEqual([offer.id, accept.id].sort());
  });
});
