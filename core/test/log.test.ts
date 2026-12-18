import { describe, expect, it } from 'vitest';
import { createTool } from '../src/author';
import { EventLog } from '../src/log';
import { encodeSigned } from '../src/sign';
import { alice, bob, carol, World } from './helpers';

describe('EventLog', () => {
  it('reports whether an event was new', () => {
    const log = new EventLog();
    const tool = createTool(alice, { name: 'Saw' }, { now: 1 });
    expect(log.add(tool)).toBe(true);
    expect(log.add(tool)).toBe(false);
    expect(log.size).toBe(1);
    expect(log.has(tool.id)).toBe(true);
    expect(log.get(tool.id)).toBe(tool);
  });

  it('refuses events that did not come from signEvent or openEvent', () => {
    const log = new EventLog();
    const tool = createTool(alice, { name: 'Saw' }, { now: 1 });
    expect(() => log.add({ ...tool })).toThrow(/verified/);
  });

  it('ingests wire bytes and reports failures without storing them', () => {
    const log = new EventLog();
    const tool = createTool(alice, { name: 'Saw' }, { now: 1 });
    expect(log.addWire(encodeSigned(tool))).toMatchObject({ ok: true, added: true });
    expect(log.addWire(encodeSigned(tool))).toMatchObject({ ok: true, added: false });
    expect(log.addWire(new Uint8Array([1, 2, 3]))).toMatchObject({ ok: false, reason: 'malformed' });
    expect(log.size).toBe(1);
  });

  it('holds events as orphans until their parents arrive', () => {
    const source = new World();
    const tool = source.tool(alice);
    const offer = source.offer(alice, tool, bob);
    const accept = source.accept(bob, tool, offer.id);

    const log = new EventLog();
    log.add(source.log.get(tool)!);
    log.add(accept);
    expect(log.view(tool)).toMatchObject({ status: 'home', orphans: [accept.id], rejected: [] });

    log.add(offer);
    expect(log.view(tool)).toMatchObject({ status: 'onLoan', orphans: [] });
  });

  it('holds a reclaim as an orphan until every parent it names is known', () => {
    const source = new World();
    const tool = source.tool(alice);
    const toBob = source.offer(alice, tool, bob);
    const toCarol = source.offer(alice, tool, carol);
    const a = source.accept(bob, tool, toBob.id);
    const b = source.accept(carol, tool, toCarol.id);
    const reclaim = source.reclaim(alice, tool, 'returned', [a.id, b.id]);

    const log = new EventLog();
    for (const e of [source.log.get(tool)!, toBob, a, reclaim]) log.add(e);
    expect(log.view(tool)).toMatchObject({ status: 'onLoan', orphans: [reclaim.id] });
    log.add(toCarol);
    log.add(b);
    expect(log.view(tool)).toMatchObject({ status: 'home', orphans: [] });
  });

  it('keeps events for a tool it has not seen created, and applies them later', () => {
    const source = new World();
    const tool = source.tool(alice);
    const accept = source.lend(alice, tool, bob);

    const log = new EventLog();
    for (const e of source.log.events()) if (e.id !== tool) log.add(e);
    expect(log.view(tool)).toBeNull();
    expect(log.views()).toEqual([]);
    expect(log.strays()).toHaveLength(2);

    log.add(source.log.get(tool)!);
    expect(log.strays()).toEqual([]);
    expect(log.view(tool)?.current?.head).toBe(accept.id);
  });

  it('treats events that name a non-tool event as their tool as strays', () => {
    const w = new World();
    const tool = w.tool(alice);
    const offer = w.offer(alice, tool, bob);
    const bogus = w.offer(alice, offer.id, bob, { prev: offer.id });
    expect(w.log.view(offer.id)).toBeNull();
    expect(w.log.strays()).toEqual([bogus.id]);
  });

  it('has no view for a tool it has never heard of', () => {
    const other = new World();
    expect(new EventLog().view(other.tool(alice))).toBeNull();
  });

  it('exposes the tool details from tool.created on the view', () => {
    const log = new EventLog();
    const tool = createTool(
      alice,
      { name: 'Saw', category: 'Hand tools', notes: 'Sharp', photo: 'ef'.repeat(32) },
      { now: 42 },
    );
    log.add(tool);
    expect(log.view(tool.id)).toMatchObject({
      name: 'Saw',
      category: 'Hand tools',
      notes: 'Sharp',
      photo: 'ef'.repeat(32),
      createdAt: 42,
    });
  });

  it('lists a view per tool and refreshes it after new events', () => {
    const w = new World();
    const drill = w.tool(alice, 'Drill');
    const saw = w.tool(bob, 'Saw');
    expect(w.log.views().map((v) => v.name).sort()).toEqual(['Drill', 'Saw']);
    expect(w.log.toolIds().sort()).toEqual([drill, saw].sort());
    const before = w.view(drill);
    expect(w.view(drill)).toBe(before);
    w.lend(alice, drill, bob);
    expect(w.view(drill).status).toBe('onLoan');
    expect(w.view(saw).status).toBe('home');
  });
});
