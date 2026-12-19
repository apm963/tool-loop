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
} from './store';

/** Non-durable store for tests and for running without IndexedDB. */
export class MemoryStore implements Store {
  private identity: StoredIdentity | null = null;
  private readonly events = new Map<EventId, Uint8Array>();
  private readonly circles = new Map<CircleId, StoredCircle>();
  private backup: BackupRecord | null = null;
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
    this.settings = DEFAULT_SETTINGS;
  }
}
