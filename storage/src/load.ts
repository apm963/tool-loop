import { EventLog } from '@toolloop/core';
import type { Store } from './store';

/**
 * Rebuilds the in-memory log from storage. Every event's signature is checked
 * again, so tampered or corrupted rows are dropped rather than trusted.
 */
export async function openLog(store: Store): Promise<{ log: EventLog; skipped: number }> {
  const log = new EventLog();
  let skipped = 0;
  for (const wire of await store.loadEvents()) {
    if (!log.addWire(wire).ok) skipped++;
  }
  return { log, skipped };
}
