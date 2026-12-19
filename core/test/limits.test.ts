import { describe, expect, it } from 'vitest';
import { createTool, joinCircle, updateProfile } from '../src/author';
import { circleIdOf } from '../src/circles';
import { admit } from '../src/limits';
import { alice, bob, World } from './helpers';

const limits = { toolsPerOwner: 2, eventsPerTool: 4 };
const circle = circleIdOf(new Uint8Array(32).fill(7));

describe('admit', () => {
  it('accepts normal traffic untouched', () => {
    const source = new World();
    const tool = source.tool(alice);
    source.lend(alice, tool, bob);
    const events = source.log.events();
    expect(admit(new World().log, events)).toEqual({ accepted: events, refused: 0 });
  });

  it('refuses tools beyond the per-owner cap, counting ones already held', () => {
    const w = new World();
    w.tool(alice);
    const incoming = [1, 2, 3].map((n) => createTool(alice, { name: `Tool ${n}` }, { now: n }));
    const bobs = createTool(bob, { name: 'Saw' }, { now: 1 });
    const result = admit(w.log, [...incoming, bobs], limits);
    expect(result.accepted.map((e) => e.id)).toEqual([incoming[0]!.id, bobs.id]);
    expect(result.refused).toBe(2);
  });

  it('refuses events beyond the per-tool cap, counting ones already held', () => {
    const source = new World();
    const tool = source.tool(alice);
    source.lend(alice, tool, bob);
    source.lend(bob, tool, alice);
    const events = source.log.events(); // 1 created + 4 chain events
    const partial = new World();
    partial.log.add(events[0]!);
    partial.log.add(events[1]!);
    const result = admit(partial.log, events.slice(2), limits);
    expect(result.accepted).toHaveLength(2);
    expect(result.refused).toBe(1);
  });

  it('passes through events it already has, whatever the caps', () => {
    const w = new World();
    w.tool(alice);
    w.tool(alice);
    const events = w.log.events();
    expect(admit(w.log, events, { toolsPerOwner: 0, eventsPerTool: 0 })).toEqual({ accepted: events, refused: 0 });
  });

  it('accepts a name or join that the log would prefer, so two devices settle on the same one', () => {
    // Two devices each hold a different first profile, and a different join, for the same person.
    const p1 = updateProfile(alice, undefined, 'Alice', 1);
    const p2 = updateProfile(alice, undefined, 'Alice M', 2);
    const j1 = joinCircle(alice, circle, 1);
    const j2 = joinCircle(alice, circle, 2);
    const [profileWinner, profileLoser] = p1.id > p2.id ? [p1, p2] : [p2, p1];
    const [joinWinner, joinLoser] = j1.id < j2.id ? [j1, j2] : [j2, j1];

    const holdsLosers = new World();
    holdsLosers.add(profileLoser);
    holdsLosers.add(joinLoser);
    expect(admit(holdsLosers.log, [profileWinner, joinWinner])).toEqual({ accepted: [profileWinner, joinWinner], refused: 0 });

    const holdsWinners = new World();
    holdsWinners.add(profileWinner);
    holdsWinners.add(joinWinner);
    expect(admit(holdsWinners.log, [profileLoser, joinLoser])).toEqual({ accepted: [], refused: 2 });

    // After each takes what it admits, both show the same name and the same join.
    for (const e of admit(holdsLosers.log, [profileWinner, joinWinner]).accepted) holdsLosers.add(e);
    expect(holdsLosers.log.profile(alice.publicKey)?.id).toBe(holdsWinners.log.profile(alice.publicKey)?.id);
    expect(holdsLosers.log.joinEvents(circle).map((e) => e.id)).toEqual(holdsWinners.log.joinEvents(circle).map((e) => e.id));
  });

  it('refuses names and joins that change nothing', () => {
    const w = new World();
    const current = w.add(updateProfile(alice, undefined, 'Alice', 1));
    w.add(joinCircle(alice, circle, 1));
    const stale = updateProfile(alice, undefined, 'Old Alice', 2);
    const newer = updateProfile(alice, current, 'Alice B', 3);
    // A second join is only worth keeping if the log would prefer it (lower id); pick one it would not.
    const held = w.log.joinEvents(circle)[0]!;
    const rejoin = [5, 6, 7, 8, 9].map((t) => joinCircle(alice, circle, t)).find((j) => j.id > held.id)!;
    const bobJoin = joinCircle(bob, circle, 5);
    const bobName = updateProfile(bob, undefined, 'Bob', 5);
    const result = admit(w.log, [stale, newer, rejoin, bobJoin, bobName]);
    expect(result.accepted.map((e) => e.id)).toEqual([newer.id, bobJoin.id, bobName.id]);
    expect(result.refused).toBe(2);
  });
});
