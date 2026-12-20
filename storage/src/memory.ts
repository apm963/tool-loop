import { encodeSigned, type CircleId, type EventId, type SignedEvent } from '@toolloop/core';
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

/** Non-durable store for tests and for running without IndexedDB. */
export class MemoryStore implements Store {
  private identity: StoredIdentity | null = null;
  private readonly events = new Map<EventId, Uint8Array>();
  private readonly circles = new Map<CircleId, StoredCircle>();
  private backup: BackupRecord | null = null;
  private readonly photos = new Map<string, Uint8Array>();
  private inbox: Uint8Array[] = [];
  private readonly notes = new Map<string, StoredNote>();
  private settings: Settings = DEFAULT_SETTINGS;

  async loadIdentity(): Promise<StoredIdentity | null> {
    return this.identity && { ...this.identity };
  }

  async saveIdentity(identity: StoredIdentity): Promise<void> {
    if (this.identity && !sameKey(this.identity.secretKey, identity.secretKey)) throw new Error(DIFFERENT_IDENTITY);
    this.identity = { ...identity };
  }

  async loadEvents(): Promise<Uint8Array[]> {
    return [...this.events.values()];
  }

  async appendEvents(events: SignedEvent[]): Promise<void> {
    for (const event of events) {
      if (!this.events.has(event.id)) this.events.set(event.id, encodeSigned(event));
    }
  }

  async loadCircles(): Promise<StoredCircle[]> {
    return [...this.circles.values()].map((circle) => ({ ...circle }));
  }

  async saveCircle(circle: StoredCircle): Promise<void> {
    this.circles.set(circle.id, { ...circle });
  }

  async putPhoto(id: string, bytes: Uint8Array): Promise<void> {
    this.photos.set(id, bytes.slice());
  }

  async getPhoto(id: string): Promise<Uint8Array | null> {
    return this.photos.get(id)?.slice() ?? null;
  }

  async photoIds(): Promise<string[]> {
    return [...this.photos.keys()];
  }

  async deletePhoto(id: string): Promise<void> {
    this.photos.delete(id);
  }

  async addInbox(message: Uint8Array): Promise<void> {
    this.inbox.push(message.slice());
  }

  async takeInbox(): Promise<Uint8Array[]> {
    const messages = this.inbox;
    this.inbox = [];
    return messages;
  }

  async loadNotes(): Promise<StoredNote[]> {
    return [...this.notes.values()].map((note) => structuredClone(note));
  }

  async saveNote(note: StoredNote): Promise<void> {
    this.notes.set(note.id, structuredClone(note));
  }

  async deleteNote(id: string): Promise<void> {
    this.notes.delete(id);
  }

  async loadSettings(): Promise<Settings> {
    return { ...this.settings };
  }

  async saveSettings(settings: Settings): Promise<void> {
    this.settings = { ...settings };
  }

  async lastBackup(): Promise<BackupRecord | null> {
    return this.backup && { ...this.backup };
  }

  async recordBackup(record: BackupRecord): Promise<void> {
    this.backup = { ...record };
  }

  async clear(): Promise<void> {
    this.identity = null;
    this.events.clear();
    this.circles.clear();
    this.backup = null;
    this.photos.clear();
    this.inbox = [];
    this.notes.clear();
    this.settings = DEFAULT_SETTINGS;
  }
}
