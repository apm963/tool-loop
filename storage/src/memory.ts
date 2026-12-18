import { encodeSigned, type EventId, type SignedEvent } from '@toolloop/core';
import { DIFFERENT_IDENTITY, sameKey, type Store, type StoredIdentity } from './store';

/** Non-durable store for tests and for running without IndexedDB. */
export class MemoryStore implements Store {
  private identity: StoredIdentity | null = null;
  private readonly events = new Map<EventId, Uint8Array>();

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
}
