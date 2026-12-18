import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { acceptTransfer, AuthoringError, offerTransfer, reclaimTool, updateTool } from '../src/author';
import type { SignedEvent, ToolUpdated } from '../src/events';
import { EventLog } from '../src/log';
import { signEvent } from '../src/sign';
import { alice, bob, carol, dave, World } from './helpers';

const people = [alice, bob, carol, dave];

/** One step of a random history: [action, actor index, target index, flag]. */
const step = fc.tuple(fc.integer({ min: 0, max: 4 }), fc.nat(3), fc.nat(3), fc.boolean());

/**
 * Plays random steps through the guarded authoring API against one shared log,
 * as honest users on fully synced devices would. Steps the guards refuse are skipped.
 */
function honestHistory(steps: [number, number, number, boolean][]): World {
  const w = new World();
  const tool = w.tool(alice);
  for (const [action, a, b, flag] of steps) {
    const actor = people[a]!;
    const view = w.view(tool);
    try {
      if (action === 0 || action === 1) {
        w.add(offerTransfer(actor, view, { to: people[b]!.publicKey, allowReshare: flag && actor === alice }, w.now()));
      } else if (action === 2) {
        const offer = view.current?.pendingOffers[b % (view.current.pendingOffers.length || 1)];
        if (offer) w.add(acceptTransfer(people.find((p) => p.publicKey === offer.to)!, view, offer.id));
      } else if (action === 3) {
        w.add(reclaimTool(alice, view, { outcome: flag ? 'returned' : 'lost' }, w.now()));
      } else {
        w.add(updateTool(alice, view, { name: `Drill ${b}`, listing: flag ? 'listed' : 'paused' }, w.now()));
      }
    } catch (e) {
      if (!(e instanceof AuthoringError)) throw e;
    }
  }
  return w;
}

/** Signs random, mostly invalid events on random parents to exercise rejects, forks and orphans. */
function chaoticHistory(steps: [number, number, number, boolean][]): World {
  const w = new World();
  const tool = w.tool(alice);
  const ids = [tool];
  for (const [action, a, b, flag] of steps) {
    const prev = ids[(a * 7 + b * 3 + (flag ? 1 : 0)) % ids.length]!;
    if (action === 0 || action === 1) ids.push(w.offer(people[a]!, tool, people[b]!, { prev, allowReshare: flag }).id);
    else if (action === 2) ids.push(w.accept(people[b]!, tool, prev).id);
    else if (action === 3) {
      ids.push(w.reclaim(people[flag ? 0 : a]!, tool, flag ? 'returned' : 'lost', [prev, ids[b % ids.length]!]).id);
    } else {
      const update: ToolUpdated = {
        type: 'tool.updated',
        author: people[flag ? 0 : a]!.publicKey,
        tool,
        ts: w.now(),
        rev: b + 1,
        name: `Drill ${a}`,
        listing: 'listed',
      };
      w.add(signEvent(update, people[flag ? 0 : a]!.secretKey));
    }
  }
  return w;
}

function replay(events: SignedEvent[]): EventLog {
  const log = new EventLog();
  for (const e of events) log.add(e);
  return log;
}

// The default of 100 runs let an order-dependence bug through once; these are cheap.
fc.configureGlobal({ numRuns: 1000 });

describe('properties', () => {
  it('honest, synced histories never fork, reject or orphan anything', () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
        const w = honestHistory(steps);
        const [view] = w.log.views();
        expect(view?.status).not.toBe('forked');
        expect(view?.rejected).toEqual([]);
        expect(view?.orphans).toEqual([]);
      }),
    );
  });

  it('gives the same state for any delivery order', () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 30 }), fc.boolean(), fc.array(fc.nat(), { minLength: 32, maxLength: 32 }), (steps, honest, keys) => {
        const w = honest ? honestHistory(steps) : chaoticHistory(steps);
        const shuffled = w.log
          .events()
          .map((event, i) => ({ event, key: keys[i % keys.length]! }))
          .sort((x, y) => x.key - y.key)
          .map((x) => x.event);
        expect(replay(shuffled).views()).toEqual(w.log.views());
        expect(replay(shuffled).strays()).toEqual(w.log.strays());
      }),
    );
  });

  it('is idempotent: delivering events twice changes nothing', () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 30 }), (steps) => {
        const w = chaoticHistory(steps);
        const events = w.log.events();
        expect(replay([...events, ...events]).views()).toEqual(w.log.views());
      }),
    );
  });

  it('converges after a partial delivery is completed', () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 30 }), fc.infiniteStream(fc.boolean()), (steps, keep) => {
        const w = chaoticHistory(steps);
        const events = w.log.events();
        const first = events.filter(() => keep.next().value);
        const log = replay(first);
        log.views();
        for (const e of events) log.add(e);
        expect(log.views()).toEqual(w.log.views());
      }),
    );
  });

  it('keeps branch invariants under arbitrary input', () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 30 }), (steps) => {
        const w = chaoticHistory(steps);
        const [view] = w.log.views();
        expect(view).toBeDefined();
        if (!view) return;
        const rejected = new Set(view.rejected.map((r) => r.id));
        for (const id of view.orphans) expect(rejected.has(id)).toBe(false);
        expect(view.branches.length).toBeGreaterThan(0);
        expect(view.status === 'forked').toBe(view.branches.length > 1);
        for (const branch of view.branches) {
          expect(rejected.has(branch.head)).toBe(false);
          expect(branch.holder === null).toBe(branch.status === 'lost');
          expect(branch.loans.length > 0).toBe(branch.status === 'onLoan');
        }
      }),
    );
  });
});
