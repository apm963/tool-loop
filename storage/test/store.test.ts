import { circleIdOf, createTool, encodeSigned, EventLog, generateIdentity, newCircleKey, updateTool } from '@toolloop/core';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { IndexedDbStore } from '../src/indexeddb';
import { openLog } from '../src/load';
import { MemoryStore } from '../src/memory';
import type { BorrowedNote, LentNote, Store, StoredCircle, StoredIdentity } from '../src/store';

const me = generateIdentity();
const stored: StoredIdentity = { secretKey: me.secretKey, displayName: 'Adam', createdAt: 123 };

/** Each case gets a factory that can reopen the same underlying data, as a page reload would. */
const implementations: [string, () => () => Store][] = [
  ['MemoryStore', () => { const s = new MemoryStore(); return () => s; }],
  ['IndexedDbStore', () => { const idb = new IDBFactory(); return () => new IndexedDbStore('test', idb); }],
];

describe.each(implementations)('%s', (_name, make) => {
  it('starts empty', async () => {
    const store = make()();
    expect(await store.loadIdentity()).toBeNull();
    expect(await store.loadEvents()).toEqual([]);
  });

  it('keeps the identity across a reopen', async () => {
    const open = make();
    await open().saveIdentity(stored);
    const loaded = await open().loadIdentity();
    expect(loaded).toEqual(stored);
    expect(loaded?.secretKey).toBeInstanceOf(Uint8Array);
  });

  it('allows re-saving the same identity, for example to change the display name', async () => {
    const store = make()();
    await store.saveIdentity(stored);
    await store.saveIdentity({ ...stored, displayName: 'Adam M' });
    expect((await store.loadIdentity())?.displayName).toBe('Adam M');
  });

  it('refuses to overwrite the identity with a different key', async () => {
    const store = make()();
    await store.saveIdentity(stored);
    const other = { ...stored, secretKey: generateIdentity().secretKey };
    await expect(store.saveIdentity(other)).rejects.toThrow(/different identity/);
    expect(await store.loadIdentity()).toEqual(stored);
  });

  it('keeps events across a reopen and ignores duplicates', async () => {
    const open = make();
    const tool = createTool(me, { name: 'Drill' }, { now: 1 });
    const other = createTool(me, { name: 'Saw' }, { now: 2 });
    await open().appendEvents([tool]);
    await open().appendEvents([tool, other]);
    const wires = await open().loadEvents();
    expect(wires).toHaveLength(2);
    expect(wires.map((w) => Array.from(w)).sort()).toEqual(
      [tool, other].map((e) => Array.from(encodeSigned(e))).sort(),
    );
  });

  it('keeps circles across a reopen and replaces one saved again', async () => {
    const open = make();
    const key = newCircleKey();
    const circle: StoredCircle = { id: circleIdOf(key), name: 'Elm Street', key, joinedAt: 5 };
    expect(await open().loadCircles()).toEqual([]);
    await open().saveCircle(circle);
    await open().saveCircle({ ...circle, name: 'Elm St' });
    const loaded = await open().loadCircles();
    expect(loaded).toEqual([{ ...circle, name: 'Elm St' }]);
    expect(loaded[0]?.key).toBeInstanceOf(Uint8Array);
  });

  it('keeps settings across a reopen, defaulting to live sync off', async () => {
    const open = make();
    const defaults = { liveSync: false, backupReminderDays: 14 };
    expect(await open().loadSettings()).toEqual(defaults);
    await open().saveSettings({ liveSync: true, backupReminderDays: 30 });
    expect(await open().loadSettings()).toEqual({ liveSync: true, backupReminderDays: 30 });
    await open().clear();
    expect(await open().loadSettings()).toEqual(defaults);
  });

  it('keeps photos across a reopen, by id, and forgets them when deleted or cleared', async () => {
    const open = make();
    const a = Uint8Array.of(0xff, 0xd8, 0xff, 1);
    const b = Uint8Array.of(0xff, 0xd8, 0xff, 2);
    expect(await open().getPhoto('aa')).toBeNull();
    await open().putPhoto('aa', a);
    await open().putPhoto('bb', b);
    await open().putPhoto('aa', a);
    expect(await open().getPhoto('aa')).toEqual(a);
    expect((await open().getPhoto('aa'))).toBeInstanceOf(Uint8Array);
    expect((await open().photoIds()).sort()).toEqual(['aa', 'bb']);
    await open().deletePhoto('aa');
    expect(await open().photoIds()).toEqual(['bb']);
    await open().clear();
    expect(await open().photoIds()).toEqual([]);
  });

  it('holds messages that arrive while the app is closed, and hands them over once, in order', async () => {
    const open = make();
    expect(await open().takeInbox()).toEqual([]);
    await open().addInbox(Uint8Array.of(1));
    await open().addInbox(Uint8Array.of(2, 2));
    const taken = await open().takeInbox();
    expect(taken).toEqual([Uint8Array.of(1), Uint8Array.of(2, 2)]);
    expect(taken[0]).toBeInstanceOf(Uint8Array);
    expect(await open().takeInbox()).toEqual([]);
    await open().addInbox(Uint8Array.of(3));
    await open().clear();
    expect(await open().takeInbox()).toEqual([]);
  });

  it('remembers when the last backup was made', async () => {
    const open = make();
    expect(await open().lastBackup()).toBeNull();
    await open().recordBackup({ at: 777, events: 12, circles: 2 });
    expect(await open().lastBackup()).toEqual({ at: 777, events: 12, circles: 2 });
  });

  it('erases everything on clear, after which a different identity can be saved', async () => {
    const open = make();
    const key = newCircleKey();
    await open().saveIdentity(stored);
    await open().appendEvents([createTool(me, { name: 'Drill' }, { now: 1 })]);
    await open().saveCircle({ id: circleIdOf(key), name: 'Elm', key, joinedAt: 1 });
    await open().recordBackup({ at: 5, events: 1, circles: 1 });
    await open().clear();
    const store = open();
    expect(await store.loadIdentity()).toBeNull();
    expect(await store.loadEvents()).toEqual([]);
    expect(await store.loadCircles()).toEqual([]);
    expect(await store.lastBackup()).toBeNull();
    await store.saveIdentity({ ...stored, secretKey: generateIdentity().secretKey });
  });

  it('accepts an empty append', async () => {
    const store = make()();
    await store.appendEvents([]);
    expect(await store.loadEvents()).toEqual([]);
  });
});

describe('openLog', () => {
  it('rebuilds the log, re-verifying every stored event', async () => {
    const store = new MemoryStore();
    const tool = createTool(me, { name: 'Drill' }, { now: 1 });
    const log = new EventLog();
    log.add(tool);
    const renamed = updateTool(me, log.view(tool.id)!, { name: 'Big drill' }, 2);
    await store.appendEvents([tool, renamed]);

    const opened = await openLog(store);
    expect(opened.skipped).toBe(0);
    expect(opened.log.size).toBe(2);
    expect(opened.log.view(tool.id)?.name).toBe('Big drill');
  });

  it('skips and counts stored events that no longer verify', async () => {
    const tool = createTool(me, { name: 'Drill' }, { now: 1 });
    const wire = encodeSigned(tool);
    const corrupt = wire.slice();
    corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 1;
    const store: Store = {
      loadIdentity: async () => null,
      saveIdentity: async () => {},
      appendEvents: async () => {},
      loadEvents: async () => [wire, corrupt],
      loadCircles: async () => [],
      saveCircle: async () => {},
      addInbox: async () => {},
      takeInbox: async () => [],
      putPhoto: async () => {},
      getPhoto: async () => null,
      photoIds: async () => [],
      deletePhoto: async () => {},
      loadNotes: async () => [],
      saveNote: async () => {},
      deleteNote: async () => {},
      loadSettings: async () => ({ liveSync: false, backupReminderDays: 14 }),
      saveSettings: async () => {},
      lastBackup: async () => null,
      recordBackup: async () => {},
      clear: async () => {},
    };
    const opened = await openLog(store);
    expect(opened.skipped).toBe(1);
    expect(opened.log.size).toBe(1);
  });
});

describe('IndexedDbStore upgrade', () => {
  it('keeps the identity and events of a database created before circles existed', async () => {
    const idb = new IDBFactory();
    const tool = createTool(me, { name: 'Drill' }, { now: 1 });
    // Build a version-1 database by hand, as Phase 2 created it.
    await new Promise<void>((resolve, reject) => {
      const request = idb.open('test', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('meta');
        request.result.createObjectStore('events', { keyPath: 'id' });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction(['meta', 'events'], 'readwrite');
        tx.objectStore('meta').put(stored, 'identity');
        tx.objectStore('events').put({ id: tool.id, wire: encodeSigned(tool) });
        tx.oncomplete = () => {
          request.result.close();
          resolve();
        };
      };
    });

    const store = new IndexedDbStore('test', idb);
    expect(await store.loadIdentity()).toEqual(stored);
    expect(await store.loadEvents()).toHaveLength(1);
    expect(await store.loadCircles()).toEqual([]);
    expect(await store.photoIds()).toEqual([]);
    await store.putPhoto('aa', Uint8Array.of(1));
    expect(await store.getPhoto('aa')).toEqual(Uint8Array.of(1));
    await store.addInbox(Uint8Array.of(9));
    expect(await store.takeInbox()).toEqual([Uint8Array.of(9)]);
  });
});

describe('IndexedDbStore values written by earlier versions', () => {
  const seed = (idb: IDBFactory, key: string, value: unknown) =>
    new Promise<void>((resolve, reject) => {
      const request = idb.open('test', 4);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('meta');
        request.result.createObjectStore('events', { keyPath: 'id' });
        request.result.createObjectStore('circles', { keyPath: 'id' });
        request.result.createObjectStore('photos');
        request.result.createObjectStore('inbox', { autoIncrement: true });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction('meta', 'readwrite');
        tx.objectStore('meta').put(value, key);
        tx.oncomplete = () => {
          request.result.close();
          resolve();
        };
      };
    });

  it('reads a backup time stored as a bare number, treating its contents as unknown', async () => {
    const idb = new IDBFactory();
    await seed(idb, 'lastBackupAt', 12345);
    expect(await new IndexedDbStore('test', idb).lastBackup()).toEqual({ at: 12345, events: -1, circles: -1 });
  });

  it('fills in settings that did not exist when they were saved', async () => {
    const idb = new IDBFactory();
    await seed(idb, 'settings', { liveSync: true });
    expect(await new IndexedDbStore('test', idb).loadSettings()).toEqual({ liveSync: true, backupReminderDays: 14 });
  });
});

describe('IndexedDbStore failures', () => {
  /** A factory whose open request fires the given handler instead of succeeding. */
  const failingFactory = (handler: 'onerror' | 'onblocked', error: Error | null) =>
    ({
      open() {
        const request = { error } as unknown as IDBOpenDBRequest;
        queueMicrotask(() => request[handler]?.(new Event('x') as IDBVersionChangeEvent));
        return request;
      },
    }) as unknown as IDBFactory;

  it('rejects when the database cannot be opened', async () => {
    const store = new IndexedDbStore('test', failingFactory('onerror', new Error('storage disabled')));
    await expect(store.loadIdentity()).rejects.toThrow('storage disabled');
  });

  it('rejects when another tab blocks the upgrade', async () => {
    const store = new IndexedDbStore('test', failingFactory('onblocked', null));
    await expect(store.loadEvents()).rejects.toThrow(/blocked/);
  });

  it('rejects an append whose transaction fails, and stores none of it', async () => {
    const idb = new IDBFactory();
    const store = new IndexedDbStore('test', idb);
    const good = createTool(me, { name: 'Drill' }, { now: 1 });
    // A row IndexedDB cannot store: structured clone refuses functions.
    const bad = { ...good, id: 'bad', payload: good.payload, sig: good.sig } as typeof good;
    Object.defineProperty(bad, 'id', { get: () => () => 'not cloneable' });
    await expect(store.appendEvents([good, bad])).rejects.toThrow();
    expect(await new IndexedDbStore('test', idb).loadEvents()).toEqual([]);
  });
});

describe.each(implementations)('%s: private notes', (_name, make) => {
  const tool = createTool(me, { name: 'Drill' }, { now: 1 });
  const borrowed: BorrowedNote = {
    kind: 'borrowed',
    id: 'aa',
    person: 'Bob next door',
    details: { name: 'Ladder', notes: 'The tall one' },
    since: 10,
    due: 20,
    updatedAt: 11,
  };
  const lent: LentNote = { kind: 'lent', id: 'bb', person: 'Dave', tool: tool.id, since: 5, paused: true, updatedAt: 6 };

  it('keeps notes across a reopen, replaces one saved again, and deletes one', async () => {
    const open = make();
    await open().saveNote(borrowed);
    await open().saveNote(lent);
    await open().saveNote({ ...borrowed, person: 'Bob' });
    const byId = (notes: { id: string }[]) => [...notes].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(await open().loadNotes())).toEqual([{ ...borrowed, person: 'Bob' }, lent]);
    await open().deleteNote('aa');
    expect(await open().loadNotes()).toEqual([lent]);
  });

  it('erases notes along with everything else', async () => {
    const open = make();
    await open().saveNote(borrowed);
    await open().clear();
    expect(await open().loadNotes()).toEqual([]);
  });
});
