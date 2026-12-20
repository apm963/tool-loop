import { describe, expect, it } from 'vitest';
import { isOverdue, overdueLoans, reduceTool } from '../src/reducer';
import type { ToolId, ToolUpdated } from '../src/events';
import { EventLog } from '../src/log';
import { signEvent } from '../src/sign';
import { alice, bob, carol, dave, reasonFor, World } from './helpers';

describe('tool creation', () => {
  it('starts at home with its owner', () => {
    const w = new World();
    const tool = w.tool(alice, 'Ladder');
    const view = w.view(tool);
    expect(view).toMatchObject({ tool, owner: alice.publicKey, name: 'Ladder', status: 'home' });
    expect(view.current).toMatchObject({ head: tool, holder: alice.publicKey, loans: [], pendingOffers: [] });
    expect(view.rejected).toEqual([]);
    expect(view.orphans).toEqual([]);
  });
});

describe('reduceTool', () => {
  it('ignores other tools\' creation events and returns null without its own', () => {
    const w = new World();
    const drill = w.tool(alice, 'Drill');
    const saw = w.tool(alice, 'Saw');
    expect(reduceTool(drill, [...w.log.eventsOf(drill), ...w.log.eventsOf(saw)])?.name).toBe('Drill');
    expect(reduceTool(saw, w.log.eventsOf(drill))).toBeNull();
  });
});

describe('loan and return', () => {
  it('does not move the tool on an offer alone', () => {
    const w = new World();
    const tool = w.tool(alice);
    const offer = w.offer(alice, tool, bob, { due: 50_000 });
    const view = w.view(tool);
    expect(view.status).toBe('home');
    expect(view.current?.head).toBe(tool);
    expect(view.current?.holder).toBe(alice.publicKey);
    expect(view.current?.pendingOffers).toEqual([
      { id: offer.id, from: alice.publicKey, to: bob.publicKey, due: 50_000, allowReshare: false },
    ]);
  });

  it('moves the tool once the receiver countersigns', () => {
    const w = new World();
    const tool = w.tool(alice);
    const accept = w.lend(alice, tool, bob, { due: 50_000 });
    const view = w.view(tool);
    expect(view.status).toBe('onLoan');
    expect(view.current).toMatchObject({
      head: accept.id,
      holder: bob.publicKey,
      allowReshare: false,
      pendingOffers: [],
      loans: [{ holder: bob.publicKey, lender: alice.publicKey, due: 50_000, accept: accept.id }],
    });
  });

  it('shows when a loan is said to have really begun, without that changing who has it', () => {
    const w = new World();
    const tool = w.tool(alice);
    const plain = w.tool(alice);
    w.lend(alice, tool, bob, { since: 7 });
    w.lend(alice, plain, bob);
    expect(w.view(tool).history.at(-1)).toMatchObject({ kind: 'transfer', to: bob.publicKey, since: 7 });
    expect('since' in w.view(plain).history.at(-1)!).toBe(false);
    expect(w.view(tool).current?.holder).toBe(bob.publicKey);
  });

  it('returns home when the borrower hands it back and the owner accepts', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob);
    w.lend(bob, tool, alice);
    expect(w.view(tool)).toMatchObject({ status: 'home', current: { holder: alice.publicKey, loans: [] } });
  });

  it('rejects an accept signed by someone other than the named receiver', () => {
    const w = new World();
    const tool = w.tool(alice);
    const offer = w.offer(alice, tool, bob);
    const accept = w.accept(carol, tool, offer.id);
    const view = w.view(tool);
    expect(reasonFor(view, accept.id)).toBe('accept-wrong-author');
    expect(view.status).toBe('home');
    expect(view.current?.pendingOffers).toHaveLength(1);
  });

  it('rejects an offer from someone who does not hold the tool', () => {
    const w = new World();
    const tool = w.tool(alice);
    const offer = w.offer(carol, tool, bob);
    expect(reasonFor(w.view(tool), offer.id)).toBe('giver-not-holder');
  });

  it('rejects an offer from the owner while the tool is out on loan', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob);
    const offer = w.offer(alice, tool, carol);
    expect(reasonFor(w.view(tool), offer.id)).toBe('giver-not-holder');
  });

  it('rejects an offer to oneself', () => {
    const w = new World();
    const tool = w.tool(alice);
    const offer = w.offer(alice, tool, alice);
    expect(reasonFor(w.view(tool), offer.id)).toBe('self-transfer');
  });

  it('rejects everything built on a rejected event', () => {
    const w = new World();
    const tool = w.tool(alice);
    const offer = w.offer(carol, tool, bob);
    const accept = w.accept(bob, tool, offer.id);
    const next = w.offer(bob, tool, dave, { prev: accept.id });
    const reclaim = w.reclaim(alice, tool, 'returned', [accept.id]);
    const view = w.view(tool);
    expect(reasonFor(view, accept.id)).toBe('ancestor-rejected');
    expect(reasonFor(view, next.id)).toBe('ancestor-rejected');
    expect(reasonFor(view, reclaim.id)).toBe('ancestor-rejected');
    expect(view.status).toBe('home');
  });

  it('rejects structurally misplaced events', () => {
    const w = new World();
    const tool = w.tool(alice);
    const offer = w.offer(alice, tool, bob);
    const offerOnOffer = w.offer(alice, tool, carol, { prev: offer.id });
    const acceptOnCommitted = w.accept(bob, tool, tool);
    const reclaimOnOffer = w.reclaim(alice, tool, 'returned', [offer.id]);
    const view = w.view(tool);
    expect(reasonFor(view, offerOnOffer.id)).toBe('offer-prev-not-committed');
    expect(reasonFor(view, acceptOnCommitted.id)).toBe('accept-prev-not-offer');
    expect(reasonFor(view, reclaimOnOffer.id)).toBe('reclaim-prev-not-committed');
  });

  it('gives a doomed reclaim the same reason whichever parent arrives first', () => {
    const source = new World();
    const tool = source.tool(alice);
    const offer = source.offer(alice, tool, bob);
    const bad = source.offer(carol, tool, bob);
    const reclaim = source.reclaim(alice, tool, 'returned', [offer.id, bad.id]);
    const root = source.log.get(tool)!;
    for (const order of [[root, offer, reclaim, bad], [root, bad, reclaim, offer], [reclaim, bad, offer, root]]) {
      const log = new EventLog();
      for (const e of order) log.add(e);
      expect(reasonFor(log.view(tool)!, reclaim.id)).toBe('ancestor-rejected');
    }
  });

  it('lets a holder re-offer to someone else without forking', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.offer(alice, tool, bob);
    const second = w.offer(alice, tool, carol);
    expect(w.view(tool).current?.pendingOffers).toHaveLength(2);
    w.accept(carol, tool, second.id);
    const view = w.view(tool);
    expect(view.status).toBe('onLoan');
    expect(view.current?.holder).toBe(carol.publicKey);
    expect(view.current?.pendingOffers).toEqual([]);
  });

  it('treats accepting the same offer twice as one event', () => {
    const w = new World();
    const tool = w.tool(alice);
    const offer = w.offer(alice, tool, bob);
    const first = w.accept(bob, tool, offer.id);
    const second = w.accept(bob, tool, offer.id);
    expect(second.id).toBe(first.id);
    expect(w.view(tool).status).toBe('onLoan');
  });
});

describe('sub-loans', () => {
  it('rejects a sub-loan when the owner did not allow re-sharing', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob);
    const offer = w.offer(bob, tool, carol);
    expect(reasonFor(w.view(tool), offer.id)).toBe('reshare-not-allowed');
  });

  it('allows a sub-loan, and a further one, when the owner allowed re-sharing', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob, { allowReshare: true, due: 10 });
    w.lend(bob, tool, carol, { due: 5 });
    w.lend(carol, tool, dave);
    const view = w.view(tool);
    expect(view.rejected).toEqual([]);
    expect(view.current).toMatchObject({ holder: dave.publicKey, allowReshare: true });
    expect(view.current?.loans.map((l) => [l.lender, l.holder, l.due])).toEqual([
      [alice.publicKey, bob.publicKey, 10],
      [bob.publicKey, carol.publicKey, 5],
      [carol.publicKey, dave.publicKey, undefined],
    ]);
  });

  it('rejects a non-owner setting allowReshare', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob, { allowReshare: true });
    const offer = w.offer(bob, tool, carol, { allowReshare: true });
    expect(reasonFor(w.view(tool), offer.id)).toBe('reshare-flag-not-owner');
  });

  it('returns to the immediate lender', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob, { allowReshare: true });
    w.lend(bob, tool, carol);
    w.lend(carol, tool, bob);
    const view = w.view(tool);
    expect(view.status).toBe('onLoan');
    expect(view.current?.holder).toBe(bob.publicKey);
    expect(view.current?.loans).toHaveLength(1);
    expect(view.current?.allowReshare).toBe(true);
  });

  it('returns to an intermediate lender, unwinding the chain to them', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob, { allowReshare: true, due: 10 });
    w.lend(bob, tool, carol);
    w.lend(carol, tool, dave);
    w.lend(dave, tool, bob);
    const view = w.view(tool);
    expect(view.current?.holder).toBe(bob.publicKey);
    expect(view.current?.loans).toMatchObject([{ holder: bob.publicKey, due: 10 }]);
  });

  it('closes the whole chain on a return straight to the owner', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob, { allowReshare: true });
    w.lend(bob, tool, carol);
    w.lend(carol, tool, alice);
    expect(w.view(tool)).toMatchObject({
      status: 'home',
      current: { holder: alice.publicKey, loans: [], allowReshare: false },
    });
  });

  it('allows a return even when re-sharing is not allowed', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob);
    w.lend(bob, tool, alice);
    expect(w.view(tool).rejected).toEqual([]);
  });

  it('rejects a due date on a return', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob);
    const offer = w.offer(bob, tool, alice, { due: 5 });
    expect(reasonFor(w.view(tool), offer.id)).toBe('due-on-return');
  });

  it('does not carry allowReshare over to the next loan', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob, { allowReshare: true });
    w.lend(bob, tool, alice);
    w.lend(alice, tool, bob);
    const offer = w.offer(bob, tool, carol);
    expect(reasonFor(w.view(tool), offer.id)).toBe('reshare-not-allowed');
  });
});

describe('owner reclaim', () => {
  it('marks a tool as back without the holder signing', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob, { allowReshare: true });
    const reclaim = w.reclaim(alice, tool, 'returned');
    expect(w.view(tool)).toMatchObject({
      status: 'home',
      current: { head: reclaim.id, holder: alice.publicKey, loans: [], allowReshare: false },
    });
  });

  it('marks a tool as lost, which blocks transfers until it is reclaimed as returned', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob);
    w.reclaim(alice, tool, 'lost');
    expect(w.view(tool)).toMatchObject({ status: 'lost', current: { holder: null, loans: [] } });

    const fromBob = w.offer(bob, tool, carol);
    const fromAlice = w.offer(alice, tool, carol);
    expect(reasonFor(w.view(tool), fromBob.id)).toBe('tool-lost');
    expect(reasonFor(w.view(tool), fromAlice.id)).toBe('tool-lost');

    w.reclaim(alice, tool, 'returned');
    w.lend(alice, tool, carol);
    expect(w.view(tool).current?.holder).toBe(carol.publicKey);
  });

  it('rejects a reclaim by anyone but the owner', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob);
    const reclaim = w.reclaim(bob, tool, 'returned');
    const view = w.view(tool);
    expect(reasonFor(view, reclaim.id)).toBe('reclaim-not-owner');
    expect(view.current?.holder).toBe(bob.publicKey);
  });

  it('kills offers that were pending when the owner reclaimed', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob, { allowReshare: true });
    w.offer(bob, tool, carol);
    w.reclaim(alice, tool, 'returned');
    expect(w.view(tool).current?.pendingOffers).toEqual([]);
  });
});

describe('forks', () => {
  it('reports a fork when two receivers accept from the same head', () => {
    const w = new World();
    const tool = w.tool(alice);
    const toBob = w.offer(alice, tool, bob);
    const toCarol = w.offer(alice, tool, carol);
    const a = w.accept(bob, tool, toBob.id);
    const b = w.accept(carol, tool, toCarol.id);
    const view = w.view(tool);
    expect(view.status).toBe('forked');
    expect(view.current).toBeNull();
    expect(view.branches.map((x) => x.head).sort()).toEqual([a.id, b.id].sort());
    expect(view.branches.map((x) => x.holder).sort()).toEqual([bob.publicKey, carol.publicKey].sort());
    expect(view.rejected).toEqual([]);
  });

  it('reports a fork when a late accept of a stale offer arrives', () => {
    const w = new World();
    const tool = w.tool(alice);
    const stale = w.offer(alice, tool, bob);
    w.lend(alice, tool, carol);
    w.lend(carol, tool, alice);
    expect(w.view(tool).status).toBe('home');
    w.accept(bob, tool, stale.id);
    expect(w.view(tool).status).toBe('forked');
  });

  it('reports a fork when a reclaim races a transfer', () => {
    const w = new World();
    const tool = w.tool(alice);
    const loan = w.lend(alice, tool, bob, { allowReshare: true });
    const sub = w.lend(bob, tool, carol);
    const reclaim = w.reclaim(alice, tool, 'returned', [loan.id]);
    const view = w.view(tool);
    expect(view.status).toBe('forked');
    expect(view.branches.map((b) => b.head).sort()).toEqual([sub.id, reclaim.id].sort());
  });

  it('lets a branch be extended while the tool stays forked', () => {
    const w = new World();
    const tool = w.tool(alice);
    const toBob = w.offer(alice, tool, bob);
    const toCarol = w.offer(alice, tool, carol);
    const a = w.accept(bob, tool, toBob.id);
    w.accept(carol, tool, toCarol.id);
    const back = w.lend(bob, tool, alice, { prev: a.id });
    const view = w.view(tool);
    expect(view.status).toBe('forked');
    expect(view.rejected).toEqual([]);
    expect(view.branches.map((b) => b.head)).toContain(back.id);
    expect(view.branches.map((b) => b.head)).not.toContain(a.id);
  });

  it('is resolved by an owner reclaim that names every head', () => {
    const w = new World();
    const tool = w.tool(alice);
    const toBob = w.offer(alice, tool, bob);
    const toCarol = w.offer(alice, tool, carol);
    w.accept(bob, tool, toBob.id);
    w.accept(carol, tool, toCarol.id);
    const reclaim = w.reclaim(alice, tool, 'returned');
    expect(reclaim.event.prev).toHaveLength(2);
    expect(w.view(tool)).toMatchObject({
      status: 'home',
      current: { head: reclaim.id, holder: alice.publicKey },
    });
    w.lend(alice, tool, dave);
    expect(w.view(tool).current?.holder).toBe(dave.publicKey);
  });

  it('stays forked after a reclaim that names only one head', () => {
    const w = new World();
    const tool = w.tool(alice);
    const toBob = w.offer(alice, tool, bob);
    const toCarol = w.offer(alice, tool, carol);
    const a = w.accept(bob, tool, toBob.id);
    const b = w.accept(carol, tool, toCarol.id);
    const reclaim = w.reclaim(alice, tool, 'returned', [a.id]);
    const view = w.view(tool);
    expect(view.status).toBe('forked');
    expect(view.branches.map((x) => x.head).sort()).toEqual([b.id, reclaim.id].sort());
  });

  it('cannot be resolved by a non-owner', () => {
    const w = new World();
    const tool = w.tool(alice);
    const toBob = w.offer(alice, tool, bob);
    const toCarol = w.offer(alice, tool, carol);
    w.accept(bob, tool, toBob.id);
    w.accept(carol, tool, toCarol.id);
    w.reclaim(bob, tool, 'returned');
    expect(w.view(tool).status).toBe('forked');
  });
});

describe('overdue', () => {
  it('is true only for a loan past its due date', () => {
    const w = new World();
    const tool = w.tool(alice);
    expect(isOverdue(w.view(tool), 1_000_000)).toBe(false);
    w.lend(alice, tool, bob, { due: 500_000 });
    expect(isOverdue(w.view(tool), 499_999)).toBe(false);
    expect(isOverdue(w.view(tool), 500_001)).toBe(true);
  });

  it('is false for a loan without a due date and for a forked tool', () => {
    const w = new World();
    const tool = w.tool(alice);
    const toBob = w.offer(alice, tool, bob, { due: 1 });
    const toCarol = w.offer(alice, tool, carol);
    w.accept(carol, tool, toCarol.id);
    expect(isOverdue(w.view(tool), 1_000_000)).toBe(false);
    w.accept(bob, tool, toBob.id);
    expect(isOverdue(w.view(tool), 1_000_000)).toBe(false);
  });

  it('counts every link of a sub-loan chain, not just the current holder', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob, { allowReshare: true, due: 100 });
    w.lend(bob, tool, carol, { due: 900_000 });
    expect(overdueLoans(w.view(tool), 50)).toEqual([]);
    expect(overdueLoans(w.view(tool), 500_000).map((l) => l.holder)).toEqual([bob.publicKey]);
    expect(isOverdue(w.view(tool), 500_000)).toBe(true);
  });
});

describe('tool updates', () => {
  const update = (w: World, who: typeof alice, tool: ToolId, rev: number, fields: Partial<ToolUpdated> = {}) =>
    w.add(
      signEvent<ToolUpdated>(
        { type: 'tool.updated', author: who.publicKey, tool, ts: w.now(), rev, name: 'Drill', listing: 'listed', ...fields },
        who.secretKey,
      ),
    );

  it('starts listed at revision 0', () => {
    const w = new World();
    expect(w.view(w.tool(alice))).toMatchObject({ listing: 'listed', rev: 0 });
  });

  it('replaces the details and listing with the owner\'s latest update', () => {
    const w = new World();
    const tool = w.tool(alice);
    update(w, alice, tool, 1, { name: 'Hammer drill', category: 'Power', notes: 'SDS bits only', listing: 'paused' });
    expect(w.view(tool)).toMatchObject({
      name: 'Hammer drill',
      category: 'Power',
      notes: 'SDS bits only',
      listing: 'paused',
      rev: 1,
      rejected: [],
      orphans: [],
    });
  });

  it('is a full snapshot: fields left out are cleared', () => {
    const w = new World();
    const tool = w.tool(alice);
    update(w, alice, tool, 1, { category: 'Power', notes: 'x', photo: 'ab'.repeat(32) });
    update(w, alice, tool, 2);
    const view = w.view(tool);
    expect(view.category).toBeUndefined();
    expect(view.notes).toBeUndefined();
    expect(view.photo).toBeUndefined();
  });

  it('takes the highest revision whatever order updates arrive in, even with gaps', () => {
    const source = new World();
    const tool = source.tool(alice);
    const first = update(source, alice, tool, 1, { name: 'One' });
    const fifth = update(source, alice, tool, 5, { name: 'Five' });
    for (const order of [[first, fifth], [fifth, first], [fifth]]) {
      const log = new EventLog();
      log.add(source.log.get(tool)!);
      for (const e of order) log.add(e);
      expect(log.view(tool)).toMatchObject({ name: 'Five', rev: 5 });
    }
  });

  it('breaks a tie between equal revisions by event id, the same way on every device', () => {
    const w = new World();
    const tool = w.tool(alice);
    const a = update(w, alice, tool, 1, { name: 'A' });
    const b = update(w, alice, tool, 1, { name: 'B' });
    expect(w.view(tool).name).toBe(a.id > b.id ? 'A' : 'B');
  });

  it('rejects an update from anyone but the owner', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob);
    const bad = update(w, bob, tool, 1, { name: 'Mine now' });
    const view = w.view(tool);
    expect(reasonFor(view, bad.id)).toBe('update-not-owner');
    expect(view).toMatchObject({ name: 'Drill', rev: 0 });
  });

  it('does not touch custody or cause a fork', () => {
    const w = new World();
    const tool = w.tool(alice);
    const loan = w.lend(alice, tool, bob);
    update(w, alice, tool, 1, { listing: 'retired' });
    update(w, alice, tool, 2, { listing: 'listed' });
    expect(w.view(tool)).toMatchObject({ status: 'onLoan', current: { head: loan.id, holder: bob.publicKey } });
  });

  it('is held as a stray until the tool is known', () => {
    const source = new World();
    const tool = source.tool(alice);
    const change = update(source, alice, tool, 1, { name: 'Renamed' });
    const log = new EventLog();
    log.add(change);
    expect(log.strays()).toEqual([change.id]);
    log.add(source.log.get(tool)!);
    expect(log.view(tool)?.name).toBe('Renamed');
  });
});

describe('history', () => {
  it('tells the story of a tool in chain order', () => {
    const w = new World();
    const tool = w.tool(alice);
    const loan = w.lend(alice, tool, bob, { allowReshare: true, due: 50 });
    const sub = w.lend(bob, tool, carol);
    const back = w.lend(carol, tool, bob);
    const lost = w.reclaim(alice, tool, 'lost');
    const found = w.reclaim(alice, tool, 'returned');
    w.offer(alice, tool, dave); // an unaccepted offer is not history
    w.offer(dave, tool, bob); // nor is a rejected one

    expect(w.view(tool).history).toMatchObject([
      { kind: 'created', id: tool, by: alice.publicKey },
      { kind: 'transfer', id: loan.id, from: alice.publicKey, to: bob.publicKey, due: 50, isReturn: false, onward: false },
      { kind: 'transfer', id: sub.id, from: bob.publicKey, to: carol.publicKey, isReturn: false, onward: true },
      { kind: 'transfer', id: back.id, from: carol.publicKey, to: bob.publicKey, isReturn: true, onward: false },
      { kind: 'reclaim', id: lost.id, by: alice.publicKey, outcome: 'lost', settledDispute: false },
      { kind: 'reclaim', id: found.id, outcome: 'returned', settledDispute: false },
    ]);
    expect(w.view(tool).history).toHaveLength(6);
    expect('due' in w.view(tool).history[2]!).toBe(false);
  });

  it('uses the offer time for a transfer and marks a reclaim that settles a dispute', () => {
    const w = new World();
    const tool = w.tool(alice);
    const toBob = w.offer(alice, tool, bob);
    const toCarol = w.offer(alice, tool, carol);
    const a = w.accept(bob, tool, toBob.id);
    w.accept(carol, tool, toCarol.id);
    const settle = w.reclaim(alice, tool, 'returned');
    const history = w.view(tool).history;
    expect(history.find((h) => h.id === a.id)?.at).toBe(toBob.event.ts);
    expect(history.at(-1)).toMatchObject({ id: settle.id, settledDispute: true });
    // Both branches appear, before the reclaim that merges them.
    expect(history.filter((h) => h.kind === 'transfer')).toHaveLength(2);
  });
});
