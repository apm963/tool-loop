import { encodeSigned, type SignedEvent } from '@toolloop/core';
import {
  DEFAULT_SETTINGS,
  DIFFERENT_IDENTITY,
  sameKey,
  type BackupRecord,
  type Settings,
  type Store,
  type StoredCircle,
  type StoredIdentity,
  type StoredNote,
} from './store';

const DB_VERSION = 5;
const META = 'meta';
const EVENTS = 'events';
const CIRCLES = 'circles';
const PHOTOS = 'photos';
const INBOX = 'inbox';
const NOTES = 'notes';
const IDENTITY_KEY = 'identity';
const BACKUP_KEY = 'lastBackupAt';
const SETTINGS_KEY = 'settings';

interface EventRow {
  id: string;
  wire: Uint8Array;
}

export class IndexedDbStore implements Store {
  private db: Promise<IDBDatabase> | undefined;

  constructor(
    private readonly name = 'toolloop',
    private readonly factory: IDBFactory = indexedDB,
  ) {}

  async loadIdentity(): Promise<StoredIdentity | null> {
    const tx = (await this.open()).transaction(META, 'readonly');
    return readIdentity(tx);
  }

  async saveIdentity(identity: StoredIdentity): Promise<void> {
    const tx = (await this.open()).transaction(META, 'readwrite');
    // Read and write in one transaction so the overwrite check can't race another tab.
    const existing = await readIdentity(tx);
    if (existing && !sameKey(existing.secretKey, identity.secretKey)) {
      tx.abort();
      throw new Error(DIFFERENT_IDENTITY);
    }
    tx.objectStore(META).put({ ...identity }, IDENTITY_KEY);
    await committed(tx);
  }

  async loadEvents(): Promise<Uint8Array[]> {
    const tx = (await this.open()).transaction(EVENTS, 'readonly');
    const rows = await result<EventRow[]>(tx.objectStore(EVENTS).getAll());
    return rows.map((row) => new Uint8Array(row.wire));
  }

  async appendEvents(events: SignedEvent[]): Promise<void> {
    const tx = (await this.open()).transaction(EVENTS, 'readwrite');
    const store = tx.objectStore(EVENTS);
    // put, not add: an event's bytes are fixed by its id, so rewriting one is harmless.
    try {
      for (const event of events) store.put({ id: event.id, wire: encodeSigned(event) } satisfies EventRow);
    } catch (error) {
      // Without this the rows queued so far would still commit: all or nothing.
      tx.abort();
      throw error;
    }
    await committed(tx);
  }

  async loadCircles(): Promise<StoredCircle[]> {
    const tx = (await this.open()).transaction(CIRCLES, 'readonly');
    const rows = await result<StoredCircle[]>(tx.objectStore(CIRCLES).getAll());
    return rows.map((row) => ({ ...row, key: new Uint8Array(row.key) }));
  }

  async saveCircle(circle: StoredCircle): Promise<void> {
    const tx = (await this.open()).transaction(CIRCLES, 'readwrite');
    tx.objectStore(CIRCLES).put({ ...circle });
    await committed(tx);
  }

  async putPhoto(id: string, bytes: Uint8Array): Promise<void> {
    const tx = (await this.open()).transaction(PHOTOS, 'readwrite');
    tx.objectStore(PHOTOS).put(bytes, id);
    await committed(tx);
  }

  async getPhoto(id: string): Promise<Uint8Array | null> {
    const tx = (await this.open()).transaction(PHOTOS, 'readonly');
    const bytes = await result<Uint8Array | undefined>(tx.objectStore(PHOTOS).get(id));
    return bytes ? new Uint8Array(bytes) : null;
  }

  async photoIds(): Promise<string[]> {
    const tx = (await this.open()).transaction(PHOTOS, 'readonly');
    return (await result<IDBValidKey[]>(tx.objectStore(PHOTOS).getAllKeys())).map(String);
  }

  async deletePhoto(id: string): Promise<void> {
    const tx = (await this.open()).transaction(PHOTOS, 'readwrite');
    tx.objectStore(PHOTOS).delete(id);
    await committed(tx);
  }

  async addInbox(message: Uint8Array): Promise<void> {
    const tx = (await this.open()).transaction(INBOX, 'readwrite');
    tx.objectStore(INBOX).add(message);
    await committed(tx);
  }

  async takeInbox(): Promise<Uint8Array[]> {
    // Read and clear in one transaction, so a message arriving meanwhile is neither lost nor read twice.
    const tx = (await this.open()).transaction(INBOX, 'readwrite');
    const store = tx.objectStore(INBOX);
    const messages = await result<Uint8Array[]>(store.getAll());
    store.clear();
    await committed(tx);
    return messages.map((message) => new Uint8Array(message));
  }

  async loadNotes(): Promise<StoredNote[]> {
    const tx = (await this.open()).transaction(NOTES, 'readonly');
    return result<StoredNote[]>(tx.objectStore(NOTES).getAll());
  }

  async saveNote(note: StoredNote): Promise<void> {
    const tx = (await this.open()).transaction(NOTES, 'readwrite');
    tx.objectStore(NOTES).put(structuredClone(note));
    await committed(tx);
  }

  async deleteNote(id: string): Promise<void> {
    const tx = (await this.open()).transaction(NOTES, 'readwrite');
    tx.objectStore(NOTES).delete(id);
    await committed(tx);
  }

  async loadSettings(): Promise<Settings> {
    const tx = (await this.open()).transaction(META, 'readonly');
    const saved = await result<Partial<Settings> | undefined>(tx.objectStore(META).get(SETTINGS_KEY));
    // Spread over the defaults so settings added in later versions get a value.
    return { ...DEFAULT_SETTINGS, ...saved };
  }

  async saveSettings(settings: Settings): Promise<void> {
    const tx = (await this.open()).transaction(META, 'readwrite');
    tx.objectStore(META).put({ ...settings }, SETTINGS_KEY);
    await committed(tx);
  }

  async lastBackup(): Promise<BackupRecord | null> {
    const tx = (await this.open()).transaction(META, 'readonly');
    const saved = await result<BackupRecord | number | undefined>(tx.objectStore(META).get(BACKUP_KEY));
    // Earlier versions stored only the time. Without counts, assume things have changed since.
    if (typeof saved === 'number') return { at: saved, events: -1, circles: -1 };
    return saved ?? null;
  }

  async recordBackup(record: BackupRecord): Promise<void> {
    const tx = (await this.open()).transaction(META, 'readwrite');
    tx.objectStore(META).put({ ...record }, BACKUP_KEY);
    await committed(tx);
  }

  async clear(): Promise<void> {
    const stores = [META, EVENTS, CIRCLES, PHOTOS, INBOX, NOTES];
    const tx = (await this.open()).transaction(stores, 'readwrite');
    for (const name of stores) tx.objectStore(name).clear();
    await committed(tx);
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const request = this.factory.open(this.name, DB_VERSION);
      request.onupgradeneeded = (event) => {
        // Each step runs only for databases older than it, so existing data is kept.
        if (event.oldVersion < 1) {
          request.result.createObjectStore(META);
          request.result.createObjectStore(EVENTS, { keyPath: 'id' });
        }
        if (event.oldVersion < 2) request.result.createObjectStore(CIRCLES, { keyPath: 'id' });
        if (event.oldVersion < 3) request.result.createObjectStore(PHOTOS);
        if (event.oldVersion < 4) request.result.createObjectStore(INBOX, { autoIncrement: true });
        if (event.oldVersion < 5) request.result.createObjectStore(NOTES, { keyPath: 'id' });
      };
      request.onsuccess = () => {
        // A newer version of the app, in another window or the service worker, wants to
        // upgrade the database and cannot while this connection is open. Let go; the next
        // use from here reopens, and fails plainly if this code is now too old.
        request.result.onversionchange = () => {
          request.result.close();
          this.db = undefined;
        };
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('database upgrade blocked by another tab'));
    });
    return this.db;
  }
}

async function readIdentity(tx: IDBTransaction): Promise<StoredIdentity | null> {
  const row = await result<StoredIdentity | undefined>(tx.objectStore(META).get(IDENTITY_KEY));
  return row ? { ...row, secretKey: new Uint8Array(row.secretKey) } : null;
}

function result<T>(request: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error);
  });
}

/** Resolves only when the transaction has committed, which is when the data is actually durable. */
function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });
}
