import {
  circleIdOf,
  decodeCanonical,
  encodeCanonical,
  isPhoto,
  openEvent,
  photoId,
  seal,
  unseal,
  type SignedEvent,
} from '@toolloop/core';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import type { Store, StoredCircle, StoredIdentity } from './store';

/**
 * A backup file is everything on the device (identity key, circle keys, every
 * event, tool photos) encrypted under a key derived from a passphrase.
 *
 * scrypt makes each passphrase guess expensive in both time and memory, which
 * matters because whoever gets the file can guess offline for as long as they
 * like. It cannot rescue a weak passphrase.
 */
const MAGIC = 'toolloop-backup';
const VERSION = 1;
const CONTEXT = utf8ToBytes('toolloop/v1/backup');

/** 2^16 iterations with r=8 uses 64 MB and takes around a second on a phone. */
const DEFAULT_LOG_N = 16;
/** Refuse files asking for absurd work, which would otherwise hang or crash the app. */
const MAX_LOG_N = 20;

export const MIN_PASSPHRASE = 8;

export interface BackupData {
  identity: StoredIdentity;
  circles: StoredCircle[];
  /** Wire bytes of every event. */
  events: Uint8Array[];
  /** Tool photos, as raw image bytes. */
  photos: Uint8Array[];
}

export type BackupFailure = 'not-a-backup' | 'unsupported-version' | 'wrong-passphrase';

function deriveKey(passphrase: string, salt: Uint8Array, logN: number): Promise<Uint8Array> {
  // NFKC so the same passphrase typed on different keyboards gives the same key.
  return scryptAsync(utf8ToBytes(passphrase.normalize('NFKC')), salt, { N: 2 ** logN, r: 8, p: 1, dkLen: 32 });
}

/** Reads everything from the store and encrypts it. Does not record that a backup was made. */
export async function exportBackup(store: Store, passphrase: string, logN = DEFAULT_LOG_N): Promise<Uint8Array> {
  if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Use a passphrase of at least ${MIN_PASSPHRASE} characters.`);
  const [identity, circles, events, ids] = await Promise.all([
    store.loadIdentity(),
    store.loadCircles(),
    store.loadEvents(),
    store.photoIds(),
  ]);
  if (!identity) throw new Error('There is no identity to back up.');
  const photos = (await Promise.all(ids.map((id) => store.getPhoto(id)))).filter((p) => p !== null);

  const plain = encodeCanonical([
    [identity.secretKey, identity.displayName, identity.createdAt],
    circles.map((c) => [c.name, c.key, c.joinedAt]),
    events,
    photos,
  ]);
  const salt = randomBytes(16);
  const key = await deriveKey(passphrase, salt, logN);
  return encodeCanonical([MAGIC, VERSION, logN, salt, seal(key, plain, CONTEXT)]);
}

export async function readBackup(
  bytes: Uint8Array,
  passphrase: string,
): Promise<{ ok: true; data: BackupData } | { ok: false; reason: BackupFailure }> {
  const notABackup = { ok: false, reason: 'not-a-backup' } as const;
  let outer: unknown;
  try {
    outer = decodeCanonical(bytes);
  } catch {
    return notABackup;
  }
  if (!Array.isArray(outer) || outer[0] !== MAGIC) return notABackup;
  if (outer[1] !== VERSION) return { ok: false, reason: 'unsupported-version' };
  const [, , logN, salt, sealed] = outer as unknown[];
  if (typeof logN !== 'number' || !Number.isInteger(logN) || logN < 1 || logN > MAX_LOG_N) return notABackup;
  if (!(salt instanceof Uint8Array) || !(sealed instanceof Uint8Array)) return notABackup;

  const plain = unseal(await deriveKey(passphrase, salt, logN), sealed, CONTEXT);
  if (!plain) return { ok: false, reason: 'wrong-passphrase' };

  // Past this point the contents are authentic: only the passphrase holder could have written them.
  // The shape is still checked, so a file from a buggy or future build fails cleanly.
  try {
    // Photos were added after the first backups were made, so their absence is fine.
    const [identity, circles, events, photos = []] = decodeCanonical(plain) as [unknown[], unknown[][], unknown[], unknown[]?];
    const [secretKey, displayName, createdAt] = identity;
    if (!(secretKey instanceof Uint8Array) || typeof displayName !== 'string' || typeof createdAt !== 'number') {
      return notABackup;
    }
    const data: BackupData = { identity: { secretKey, displayName, createdAt }, circles: [], events: [], photos: [] };
    for (const [name, key, joinedAt] of circles) {
      if (typeof name !== 'string' || !(key instanceof Uint8Array) || typeof joinedAt !== 'number') return notABackup;
      data.circles.push({ id: circleIdOf(key), name, key, joinedAt });
    }
    for (const wire of events) {
      if (!(wire instanceof Uint8Array)) return notABackup;
      data.events.push(wire);
    }
    for (const photo of photos) {
      if (!(photo instanceof Uint8Array)) return notABackup;
      data.photos.push(photo);
    }
    return { ok: true, data };
  } catch {
    return notABackup;
  }
}

/**
 * Writes a backup into a store, which must not already hold a different
 * identity. Events are verified again; any that fail are skipped and counted.
 * Photos that are not recognisable images are left out.
 */
export async function restoreBackup(store: Store, data: BackupData): Promise<{ events: number; skipped: number }> {
  await store.saveIdentity(data.identity);
  for (const circle of data.circles) await store.saveCircle(circle);
  const events: SignedEvent[] = [];
  let skipped = 0;
  for (const wire of data.events) {
    const opened = openEvent(wire);
    if (opened.ok) events.push(opened.event);
    else skipped++;
  }
  await store.appendEvents(events);
  for (const photo of data.photos) {
    const id = photoId(photo);
    if (isPhoto(id, photo)) await store.putPhoto(id, photo);
  }
  return { events: events.length, skipped };
}
