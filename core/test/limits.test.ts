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

  it('refuses names and joins that change nothing', () => {
    const w = new World();
    const current = w.add(updateProfile(alice, undefined, 'Alice', 1));
    w.add(joinCircle(alice, circle, 1));
    const stale = updateProfile(alice, undefined, 'Old Alice', 2);
    const newer = updateProfile(alice, current, 'Alice B', 3);
    const rejoin = joinCircle(alice, circle, 5);
    const bobJoin = joinCircle(bob, circle, 5);
    const bobName = updateProfile(bob, undefined, 'Bob', 5);
    const result = admit(w.log, [stale, newer, rejoin, bobJoin, bobName]);
    expect(result.accepted.map((e) => e.id)).toEqual([newer.id, bobJoin.id, bobName.id]);
    expect(result.refused).toBe(2);
  });
});
