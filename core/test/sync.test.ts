import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { joinCircle, updateProfile, updateTool } from '../src/author';
import { circleIdOf, circleScope } from '../src/circles';
import type { SignedEvent } from '../src/events';
import { EventLog } from '../src/log';
import { inSync, missingFor, summarize, syncReply } from '../src/sync';
import { alice, bob, carol, World } from './helpers';

const circle = circleIdOf(new Uint8Array(32).fill(7));

/** A circle with three members, a few tools and some history. */
function world(): World {
  const w = new World();
  for (const [who, name] of [[alice, 'Alice'], [bob, 'Bob'], [carol, 'Carol']] as const) {
    w.add(updateProfile(who, undefined, name, 1));
    w.add(joinCircle(who, circle, 1));
  }
  const drill = w.tool(alice, 'Drill');
  w.lend(alice, drill, bob, { allowReshare: true });
  w.lend(bob, drill, carol);
  w.add(updateTool(alice, w.view(drill), { name: 'Big drill' }, 9));
  const saw = w.tool(bob, 'Saw');
  w.lend(bob, saw, alice);
  w.tool(carol, 'Ladder');
  return w;
}

const logOf = (events: SignedEvent[]) => {
  const log = new EventLog();
  for (const e of events) log.add(e);
  return log;
};
const ids = (log: EventLog) => circleScope(log, circle).map((e) => e.id).sort();

/** Runs the exchange as two devices would: A opens with a summary, then each replies while it has anything to send. */
function reconcile(a: EventLog, b: EventLog): number {
  let messages = 1;
  let incoming: { events: SignedEvent[]; summary: Uint8Array } = { events: [], summary: summarize(a, circle) };
  let [sender, receiver] = [a, b];
  for (;;) {
    for (const e of incoming.events) receiver.add(e);
    const reply = syncReply(receiver, circle, incoming.summary);
    if (!reply) return messages;
    if (++messages > 12) throw new Error('did not converge');
    incoming = reply;
    [sender, receiver] = [receiver, sender];
  }
}

describe('summaries', () => {
  it('cost 8 bytes per tool plus 8 for people, whatever the history length', () => {
    const w = world();
    expect(summarize(w.log, circle)).toHaveLength(8 * (3 + 1));
    expect(summarize(new EventLog(), circle)).toHaveLength(0);
  });

  it('are equal exactly when two devices hold the same events', () => {
    const w = world();
    const events = w.log.events();
    const same = logOf([...events].reverse());
    expect(inSync(same, circle, summarize(w.log, circle))).toBe(true);
    expect(missingFor(same, circle, summarize(w.log, circle))).toEqual([]);

    const behind = logOf(events.slice(0, -1));
    expect(inSync(behind, circle, summarize(w.log, circle))).toBe(false);
    expect(inSync(new EventLog(), circle, summarize(w.log, circle))).toBe(false);
  });
});

describe('missingFor', () => {
  it('sends everything to a device that has nothing', () => {
    const w = world();
    const missing = missingFor(w.log, circle, new Uint8Array(0));
    expect(missing.map((e) => e.id).sort()).toEqual(ids(w.log));
  });

  it('sends only the groups that differ', () => {
    const w = world();
    const before = logOf(w.log.events());
    const ladder = w.log.views().find((v) => v.name === 'Ladder')!;
    const change = w.add(updateTool(carol, ladder, { name: 'Tall ladder' }, 10));

    const missing = missingFor(w.log, circle, summarize(before, circle));
    expect(missing.map((e) => e.id)).toContain(change.id);
    expect(missing.every((e) => e.id === ladder.tool || ('tool' in e.event && e.event.tool === ladder.tool))).toBe(true);
    // The device that is merely behind has nothing the other lacks, but cannot know that.
    expect(missingFor(before, circle, summarize(w.log, circle)).length).toBeGreaterThan(0);
  });

  it('ignores a trailing partial entry in a damaged summary', () => {
    const w = world();
    const summary = summarize(w.log, circle);
    expect(missingFor(w.log, circle, Uint8Array.of(...summary, 1, 2, 3))).toEqual([]);
  });
});

describe('reconciliation', () => {
  const subset = fc.array(fc.boolean(), { minLength: 40, maxLength: 40 });

  it('brings a device with any part of the log fully up to date from one that has it all', () => {
    const all = world().log.events();
    fc.assert(
      fc.property(subset, fc.boolean(), (keep, fullStarts) => {
        const full = logOf(all);
        const partial = logOf(all.filter((_, i) => keep[i]));
        const messages = fullStarts ? reconcile(full, partial) : reconcile(partial, full);
        expect(messages).toBeLessThanOrEqual(4);
        expect(ids(partial)).toEqual(ids(full));
      }),
      { numRuns: 300 },
    );
  });

  it('always ends with two devices agreeing, whatever fragments each began with', () => {
    // Two devices that each hold only scraps may lack, between them, the proof
    // that some scrap belongs to the circle (see circleScope). So the promise
    // here is agreement and termination, not that every scrap gets shared.
    const all = world().log.events();
    fc.assert(
      fc.property(subset, subset, (keepA, keepB) => {
        const a = logOf(all.filter((_, i) => keepA[i]));
        const b = logOf(all.filter((_, i) => keepB[i]));
        const union = new Set(ids(logOf([...a.events(), ...b.events()])));
        expect(reconcile(a, b)).toBeLessThanOrEqual(8);
        expect(ids(a)).toEqual(ids(b));
        expect(inSync(a, circle, summarize(b, circle))).toBe(true);
        for (const id of ids(a)) expect(union.has(id)).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it('takes one message when already in sync and two when one side is simply behind', () => {
    const all = world().log.events();
    expect(reconcile(logOf(all), logOf(all))).toBe(1);
    // Behind, either way round: the one who is ahead sends, and that settles it.
    const members = all.filter((e) => e.event.type === 'circle.joined' || e.event.type === 'profile.updated');
    expect(reconcile(logOf(members), logOf(all))).toBe(2);
    expect(reconcile(logOf(all), logOf(members))).toBe(3);
  });

  it('takes three messages when each side has something the other lacks', () => {
    const w = world();
    const a = logOf(w.log.events());
    const b = logOf(w.log.events());
    a.add(updateProfile(alice, a.profile(alice.publicKey), 'Alice A', 50));
    const saw = b.views().find((v) => v.name === 'Saw')!;
    b.add(updateTool(bob, saw, { name: 'Rip saw' }, 51));
    expect(reconcile(a, b)).toBe(3);
    expect(ids(a)).toEqual(ids(b));
  });
});
