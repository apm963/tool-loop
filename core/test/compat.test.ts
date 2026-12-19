import { hexToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { AuthoringError, joinCircle, offerTransfer, reclaimTool, updateTool } from '../src/author';
import { circleIdOf, circleScope } from '../src/circles';
import type { SignedEvent, ToolId } from '../src/events';
import { admit } from '../src/limits';
import { EventLog } from '../src/log';
import { missingFor, summarize } from '../src/sync';
import { alice, bob, carol, dave, fromTheFuture, World } from './helpers';

const circle = circleIdOf(new Uint8Array(32).fill(7));

/** An event of a kind this version has never heard of, attached to a tool. */
const futureOn = (who: typeof alice, tool: ToolId, code: number, prev?: string) =>
  fromTheFuture(who, (f) => {
    f.set(1, code).set(3, hexToBytes(tool)).set(5, 99).set(51, 'something new');
    if (prev) f.set(4, hexToBytes(prev));
  });

describe('living with newer versions', () => {
  it('shows extra details from a newer version without being disturbed by them', () => {
    const w = new World();
    const tool = w.tool(alice);
    const update = updateTool(alice, w.view(tool), { name: 'Drill', make: 'DeWalt', model: 'DCD771' }, 5);
    w.add(fromTheFuture(alice, (f) => f.set(41, 'brushless').set(43, 18), update));
    expect(w.view(tool)).toMatchObject({
      name: 'Drill',
      make: 'DeWalt',
      model: 'DCD771',
      extra: { '41': 'brushless', '43': 18 },
      needsUpdate: false,
      unrecognised: [],
      rejected: [],
    });
    // A later update from this version replaces them, as with any other detail.
    w.add(updateTool(alice, w.view(tool), { name: 'Drill' }, 6));
    expect(w.view(tool).extra).toBeUndefined();
    expect(w.view(tool).make).toBeUndefined();
  });

  it('keeps and lists an ignorable unknown event, and carries on as normal', () => {
    const w = new World();
    const tool = w.tool(alice);
    const future = w.add(futureOn(carol, tool, 99));
    w.lend(alice, tool, bob);
    const view = w.view(tool);
    expect(view).toMatchObject({ status: 'onLoan', needsUpdate: false, rejected: [], orphans: [] });
    expect(view.unrecognised).toEqual([
      { id: future.id, author: carol.publicKey, critical: false, ts: 99, fields: { '51': 'something new' } },
    ]);
  });

  it('stops recording custody changes once someone with standing uses something it must understand', () => {
    const w = new World();
    const tool = w.tool(alice);
    const loan = w.lend(alice, tool, bob);
    w.add(futureOn(bob, tool, 8, loan.id));
    const view = w.view(tool);
    expect(view.needsUpdate).toBe(true);
    // What it does understand is still shown.
    expect(view.current?.holder).toBe(bob.publicKey);
    for (const attempt of [
      () => offerTransfer(bob, view, { to: alice.publicKey }, 1),
      () => reclaimTool(alice, view, { outcome: 'returned' }, 1),
    ]) {
      expect(attempt).toThrow(AuthoringError);
      expect(attempt).toThrow('needs-update');
    }
    // Describing the tool is unaffected.
    expect(() => updateTool(alice, view, { name: 'Renamed' }, 1)).not.toThrow();
  });

  it('does not let a bystander freeze someone else\'s tool', () => {
    const w = new World();
    const tool = w.tool(alice);
    w.lend(alice, tool, bob);
    w.add(futureOn(dave, tool, 8));
    expect(w.view(tool)).toMatchObject({ needsUpdate: false });
    expect(w.view(tool).unrecognised).toHaveLength(1);
    // Someone the tool is merely on offer to does have standing.
    w.lend(bob, tool, alice);
    w.offer(alice, tool, carol);
    w.add(futureOn(carol, tool, 8));
    expect(w.view(tool).needsUpdate).toBe(true);
  });

  it('holds back events that build on one it cannot interpret', () => {
    const w = new World();
    const tool = w.tool(alice);
    const future = w.add(futureOn(alice, tool, 8, tool));
    const after = w.offer(alice, tool, bob, { prev: future.id });
    expect(w.view(tool)).toMatchObject({ status: 'home', needsUpdate: true, orphans: [after.id], rejected: [] });
  });

  it('gives the same view whatever order known and unknown events arrive in', () => {
    const source = new World();
    const tool = source.tool(alice);
    const loan = source.lend(alice, tool, bob);
    source.add(futureOn(bob, tool, 8, loan.id));
    source.add(futureOn(carol, tool, 99));
    const events = source.log.events();
    const reversed = new EventLog();
    for (const e of [...events].reverse()) reversed.add(e);
    expect(reversed.view(tool)).toEqual(source.view(tool));
  });

  it('passes unknown events on to other members, tool-related or not', () => {
    const w = new World();
    w.add(joinCircle(alice, circle, 1));
    w.add(joinCircle(bob, circle, 1));
    const tool = w.tool(alice);
    const onTool = w.add(futureOn(bob, tool, 8));
    const loose = w.add(fromTheFuture(bob, (f) => f.set(1, 11).set(31, 'hello')));
    const outsider = w.add(fromTheFuture(dave, (f) => f.set(1, 11).set(31, 'spam')));

    const scope = circleScope(w.log, circle).map((e) => e.id);
    expect(scope).toEqual(expect.arrayContaining([onTool.id, loose.id]));
    expect(scope).not.toContain(outsider.id);

    // And reconciliation carries them: a device without them is sent them.
    const behind = new EventLog();
    for (const e of w.log.events()) if (e.id !== onTool.id && e.id !== loose.id) behind.add(e);
    const sent = missingFor(w.log, circle, summarize(behind, circle)).map((e) => e.id);
    expect(sent).toEqual(expect.arrayContaining([onTool.id, loose.id]));
  });

  it('admits unknown events, counting tool ones against the tool\'s cap', () => {
    const w = new World();
    const tool = w.tool(alice);
    const incoming: SignedEvent[] = [futureOn(bob, tool, 99), futureOn(carol, tool, 99), fromTheFuture(bob, (f) => f.set(1, 11))];
    expect(admit(w.log, incoming, { toolsPerOwner: 5, eventsPerTool: 2 })).toMatchObject({ refused: 1 });
    expect(admit(w.log, incoming).refused).toBe(0);
  });
});
