import {
  photoId,
  circleIdOf,
  createTool,
  encodeCanonical,
  encodeSigned,
  generateIdentity,
  newCircleKey,
  seal,
} from '@toolloop/core';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { describe, expect, it } from 'vitest';
import { exportBackup, readBackup, restoreBackup } from '../src/backup';
import { openLog } from '../src/load';
import { MemoryStore } from '../src/memory';
import type { StoredNote } from '../src/store';

const FAST = 8; // scrypt work factor for tests; the real default is far higher
const passphrase = 'correct horse battery';
const photo = Uint8Array.of(0xff, 0xd8, 0xff, 7, 7, 7);

async function populated() {
  const me = generateIdentity();
  const key = newCircleKey();
  const store = new MemoryStore();
  await store.saveIdentity({ secretKey: me.secretKey, displayName: 'Adam', createdAt: 123 });
  await store.saveCircle({ id: circleIdOf(key), name: 'Elm Street', key, joinedAt: 5 });
  const tools = [createTool(me, { name: 'Drill' }, { now: 1 }), createTool(me, { name: 'Saw' }, { now: 2 })];
  await store.appendEvents(tools);
  await store.putPhoto(photoId(photo), photo);
  return { store, me, tools };
}

describe('backup', () => {
  it('restores identity, circles and every event onto an empty device', async () => {
    const { store, tools } = await populated();
    const file = await exportBackup(store, passphrase, FAST);

    const read = await readBackup(file, passphrase);
    if (!read.ok) throw new Error(read.reason);
    const fresh = new MemoryStore();
    expect(await restoreBackup(fresh, read.data)).toEqual({ events: 2, skipped: 0 });

    expect(await fresh.loadIdentity()).toEqual(await store.loadIdentity());
    expect(await fresh.loadCircles()).toEqual(await store.loadCircles());
    const { log } = await openLog(fresh);
    expect(log.views().map((v) => v.name).sort()).toEqual(['Drill', 'Saw']);
    expect(log.has(tools[0]!.id)).toBe(true);
    expect(await fresh.getPhoto(photoId(photo))).toEqual(photo);
  });

  it('reveals nothing without the passphrase', async () => {
    const { store, me } = await populated();
    const file = await exportBackup(store, passphrase, FAST);
    const hex = Buffer.from(file).toString('hex');
    expect(hex).not.toContain(Buffer.from(me.secretKey).toString('hex'));
    expect(hex).not.toContain(me.publicKey);
    expect(Buffer.from(file).toString('latin1')).not.toContain('Elm Street');
    expect(await readBackup(file, 'wrong passphrase')).toEqual({ ok: false, reason: 'wrong-passphrase' });
  });

  it('gives a different file each time, and treats differently-typed forms of a passphrase as the same', async () => {
    const { store } = await populated();
    const composed = 'café au lait';
    const decomposed = 'café au lait';
    const a = await exportBackup(store, composed, FAST);
    const b = await exportBackup(store, composed, FAST);
    expect(a).not.toEqual(b);
    expect((await readBackup(a, decomposed)).ok).toBe(true);
  });

  it('refuses a short passphrase and a device with no identity', async () => {
    const { store } = await populated();
    await expect(exportBackup(store, 'short', FAST)).rejects.toThrow(/at least 8/);
    await expect(exportBackup(new MemoryStore(), passphrase, FAST)).rejects.toThrow(/no identity/);
  });

  it('detects any corruption of the file', async () => {
    const { store } = await populated();
    const file = await exportBackup(store, passphrase, FAST);
    for (const index of [0, 20, 40, file.length - 1]) {
      const corrupt = file.slice();
      corrupt[index] = corrupt[index]! ^ 1;
      expect((await readBackup(corrupt, passphrase)).ok).toBe(false);
    }
  });

  it('rejects things that are not backups', async () => {
    expect(await readBackup(new Uint8Array([1, 2, 3]), passphrase)).toEqual({ ok: false, reason: 'not-a-backup' });
    expect(await readBackup(encodeCanonical(['something-else', 1]), passphrase)).toEqual({ ok: false, reason: 'not-a-backup' });
    expect(await readBackup(encodeCanonical(['toolloop-backup', 2]), passphrase)).toEqual({
      ok: false,
      reason: 'unsupported-version',
    });
    // A file demanding an absurd amount of work is refused before any is done.
    const greedy = encodeCanonical(['toolloop-backup', 1, 40, new Uint8Array(16), new Uint8Array(64)]);
    expect(await readBackup(greedy, passphrase)).toEqual({ ok: false, reason: 'not-a-backup' });
    const noSalt = encodeCanonical(['toolloop-backup', 1, 8, 'salt', new Uint8Array(64)]);
    expect(await readBackup(noSalt, passphrase)).toEqual({ ok: false, reason: 'not-a-backup' });
  });

  it('fails cleanly on a correctly encrypted file with unexpected contents', async () => {
    const salt = new Uint8Array(16);
    const key = await scryptAsync(new TextEncoder().encode(passphrase), salt, { N: 2 ** FAST, r: 8, p: 1, dkLen: 32 });
    const context = new TextEncoder().encode('toolloop/v1/backup');
    for (const contents of [
      ['nonsense'],
      [[1, 2, 3], [], []],
      [[new Uint8Array(32), 'A', 1], [['x', 'y', 1]], []],
      [[new Uint8Array(32), 'A', 1], [], ['x']],
      [[new Uint8Array(32), 'A', 1], [], [], ['not a photo']],
    ]) {
      const file = encodeCanonical(['toolloop-backup', 1, FAST, salt, seal(key, encodeCanonical(contents), context)]);
      expect(await readBackup(file, passphrase)).toEqual({ ok: false, reason: 'not-a-backup' });
    }
  });

  it('reads a backup made before photos existed, and leaves out photos that are not images', async () => {
    const salt = new Uint8Array(16);
    const key = await scryptAsync(new TextEncoder().encode(passphrase), salt, { N: 2 ** FAST, r: 8, p: 1, dkLen: 32 });
    const context = new TextEncoder().encode('toolloop/v1/backup');
    const old = encodeCanonical(['toolloop-backup', 1, FAST, salt, seal(key, encodeCanonical([[new Uint8Array(32).fill(1), 'A', 1], [], []]), context)]);
    const read = await readBackup(old, passphrase);
    expect(read.ok && read.data.photos).toEqual([]);

    const { store } = await populated();
    const current = await readBackup(await exportBackup(store, passphrase, FAST), passphrase);
    if (!current.ok) throw new Error(current.reason);
    const fresh = new MemoryStore();
    await restoreBackup(fresh, { ...current.data, photos: [photo, new TextEncoder().encode('<script>')] });
    expect(await fresh.photoIds()).toEqual([photoId(photo)]);
  });

  it('skips events in the file that fail verification, and will not overwrite another identity', async () => {
    const { store, tools } = await populated();
    const read = await readBackup(await exportBackup(store, passphrase, FAST), passphrase);
    if (!read.ok) throw new Error(read.reason);
    const bad = encodeSigned(tools[0]!).slice();
    bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
    const fresh = new MemoryStore();
    expect(await restoreBackup(fresh, { ...read.data, events: [...read.data.events, bad] })).toEqual({ events: 2, skipped: 1 });

    const occupied = new MemoryStore();
    await occupied.saveIdentity({ secretKey: generateIdentity().secretKey, displayName: 'Eve', createdAt: 1 });
    await expect(restoreBackup(occupied, read.data)).rejects.toThrow(/different identity/);
  });
});

describe('private notes in a backup', () => {
  it('carries both kinds of note to the new device, with every field', async () => {
    const { store, me, tools } = await populated();
    const notes: StoredNote[] = [
      {
        kind: 'borrowed',
        id: 'aa',
        person: 'Bob next door',
        details: { name: 'Ladder', category: 'Access', make: 'Werner', model: 'D6228', notes: 'Tall', photo: photoId(photo) },
        since: 10,
        due: 20,
        sentTo: me.publicKey,
        updatedAt: 11,
      },
      { kind: 'borrowed', id: 'bb', person: 'Carol', details: { name: 'Spade' }, since: 3, updatedAt: 4 },
      { kind: 'lent', id: 'cc', person: 'Dave', tool: tools[0]!.id, since: 5, paused: true, updatedAt: 6 },
    ];
    for (const note of notes) await store.saveNote(note);

    const read = await readBackup(await exportBackup(store, passphrase, FAST), passphrase);
    if (!read.ok) throw new Error(read.reason);
    const fresh = new MemoryStore();
    await restoreBackup(fresh, read.data);
    expect((await fresh.loadNotes()).sort((a, b) => a.id.localeCompare(b.id))).toEqual(notes);
  });

  it('refuses a file whose notes are not notes', async () => {
    const { me } = await populated();
    const salt = new Uint8Array(16);
    const key = await scryptAsync(new TextEncoder().encode(passphrase), salt, { N: 2 ** FAST, r: 8, p: 1, dkLen: 32 });
    const plain = encodeCanonical([[me.secretKey, 'Adam', 1], [], [], [], [[9, 'id', 'who', 1, null, 2]]]);
    const file = encodeCanonical(['toolloop-backup', 1, FAST, salt, seal(key, plain, new TextEncoder().encode('toolloop/v1/backup'))]);
    expect(await readBackup(file, passphrase)).toEqual({ ok: false, reason: 'not-a-backup' });
  });
});
