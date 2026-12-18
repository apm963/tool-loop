import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils.js';
import { circleScope } from './circles';
import { isToolEvent, toolOf, type CircleId, type SignedEvent } from './events';
import type { EventLog } from './log';

/**
 * Reconciliation: working out what another device is missing without sending
 * everything.
 *
 * A circle's events are split into groups: one per tool, plus one for
 * memberships and names. A summary lists each group as 4 bytes of key and 4
 * bytes of digest over the group's event IDs. Two devices hold the same events
 * for a group exactly when their digests match.
 *
 * `missingFor` sends a whole group when digests differ. That resends some
 * events the other side already has (they are ignored on arrival), but needs
 * no knowledge of history.
 *
 * The exchange: A sends its summary. Each side, on receiving a message, takes
 * in its events and then calls `syncReply` with its summary; a null result
 * means both now hold the same and the exchange is over. Two devices normally
 * converge within three messages. It can take a few more when the exchange
 * itself reveals new members or new people holding members' tools, because
 * that widens what the circle covers.
 */
const ENTRY = 8;
/** Group key for memberships and profiles. A tool whose ID starts with these bytes just shares the group. */
const SOCIAL = '00000000';

function groups(log: EventLog, circle: CircleId): Map<string, SignedEvent[]> {
  const result = new Map<string, SignedEvent[]>();
  for (const event of circleScope(log, circle)) {
    const key = isToolEvent(event) ? toolOf(event).slice(0, 8) : SOCIAL;
    const group = result.get(key);
    if (group) group.push(event);
    else result.set(key, [event]);
  }
  return result;
}

function digest(events: SignedEvent[]): string {
  const ids = events.map((e) => e.id).sort();
  return bytesToHex(sha256(hexToBytes(ids.join(''))).slice(0, 4));
}

/** A compact description of everything this device holds for a circle: 8 bytes per group. */
export function summarize(log: EventLog, circle: CircleId): Uint8Array {
  const entries = [...groups(log, circle)]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, events]) => hexToBytes(key + digest(events)));
  return concatBytes(...entries);
}

/** The events this device should send to whoever produced `summary`. Empty when they have everything we do. */
export function missingFor(log: EventLog, circle: CircleId, summary: Uint8Array): SignedEvent[] {
  const theirs = new Map<string, string>();
  for (let i = 0; i + ENTRY <= summary.length; i += ENTRY) {
    theirs.set(bytesToHex(summary.subarray(i, i + 4)), bytesToHex(summary.subarray(i + 4, i + ENTRY)));
  }
  const missing: SignedEvent[] = [];
  for (const [key, events] of groups(log, circle)) {
    if (theirs.get(key) !== digest(events)) missing.push(...events);
  }
  return missing;
}

/**
 * What to send back to the device that produced `summary`, after taking in
 * whatever events came with it. Null when there is nothing left to say.
 *
 * A reply is needed even with no events to send: it carries our summary, which
 * is how the other side learns that we are the one who is behind.
 */
export function syncReply(
  log: EventLog,
  circle: CircleId,
  summary: Uint8Array,
): { events: SignedEvent[]; summary: Uint8Array } | null {
  if (inSync(log, circle, summary)) return null;
  return { events: missingFor(log, circle, summary), summary: summarize(log, circle) };
}

/** True when the device that produced `summary` and this one hold the same events for the circle. */
export function inSync(log: EventLog, circle: CircleId, summary: Uint8Array): boolean {
  const mine = summarize(log, circle);
  return mine.length === summary.length && mine.every((byte, i) => byte === summary[i]);
}
