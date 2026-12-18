import { MemoryStore, type Persistence, type Store } from '@toolloop/storage';
import { describe, expect, it } from 'vitest';
import { openSession, type SessionDeps } from '../src/session';

function deps(overrides: Partial<SessionDeps> = {}): SessionDeps {
  let clock = 1_000;
  return {
    now: () => (clock += 1_000),
    checkPersistence: async () => 'best-effort',
    requestPersistence: async () => 'persistent',
    ...overrides,
  };
}

describe('session', () => {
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
    expect(profile).toMatchObject({ displayName: 'Adam' });
    expect(profile?.fingerprint).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/);
    expect(session.persistence()).toBe('persistent');

    const reopened = await openSession(store, deps());
    expect(reopened.profile()).toEqual(profile);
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
    const session = await openSession(store, deps());
    await session.createIdentity('Adam');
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
    const session = await openSession(store, deps());
    await session.createIdentity('Adam');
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
    const failing: Store = {
      loadIdentity: () => backing.loadIdentity(),
      saveIdentity: (i) => backing.saveIdentity(i),
      loadEvents: () => backing.loadEvents(),
      appendEvents: async () => {
        throw new Error('disk full');
      },
    };
    const session = await openSession(failing, deps());
    await session.createIdentity('Adam');
    await expect(session.addTool({ name: 'Drill' })).rejects.toThrow('disk full');
    expect(session.tools()).toEqual([]);
  });

  it('only lists tools this identity owns', async () => {
    const store = new MemoryStore();
    const first = await openSession(store, deps());
    await first.createIdentity('Adam');
    await first.addTool({ name: 'Drill' });

    // Same events, different identity: as if these arrived from a friend.
    const other = new MemoryStore();
    const { createTool, generateIdentity } = await import('@toolloop/core');
    await other.appendEvents([createTool(generateIdentity(), { name: 'Friend\'s saw' }, { now: 1 })]);
    const session = await openSession(other, deps());
    await session.createIdentity('Eve');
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
