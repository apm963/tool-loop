import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import type { CircleId, EventId, SignedEvent, ToolEvent } from './events';
import type { EventLog } from './log';

export const CIRCLE_KEY_LENGTH = 32;

/** A fresh random key. Whoever holds it can read and write everything in the circle. */
export function newCircleKey(): Uint8Array {
  return randomBytes(CIRCLE_KEY_LENGTH);
}

/**
 * A circle's ID is a hash of its key, so it can be sent in the clear to say
 * "this is for circle X" without revealing the key.
 */
export function circleIdOf(key: Uint8Array): CircleId {
  const digest = sha256(concatBytes(utf8ToBytes('toolloop/v1/circle-id'), key));
  return bytesToHex(digest.slice(0, 16)) as CircleId;
}

/**
 * Where a circle's members meet for live sync: a room name and a password for
 * the rendezvous service, both derived from the circle key. The service sees
 * the room name; it cannot work back to the key, the circle ID or the password.
 */
export function liveRoomOf(key: Uint8Array): { roomId: string; password: string } {
  const derive = (label: string) => bytesToHex(sha256(concatBytes(utf8ToBytes(`toolloop/v1/${label}`), key)));
  return { roomId: derive('live-room').slice(0, 32), password: derive('live-password') };
}

/**
 * Everything a member of a circle is entitled to: who has joined, their
 * names, and every event of every tool owned by a member.
 *
 * A tool is shared by ownership, not by who holds it: a tool sub-lent into a
 * circle its owner is not in does not become visible to that circle.
 *
 * Names travel with the tools: if a member's tool has been lent on to someone
 * outside the circle, that person's name is included so the owner can see who
 * has it.
 */
export function circleScope(log: EventLog, circle: CircleId): SignedEvent[] {
  const members = new Set(log.members(circle));
  const events: SignedEvent[] = [...log.joinEvents(circle)];
  const named = new Set(members);
  for (const view of log.views()) {
    if (!members.has(view.owner)) continue;
    const toolEvents = log.eventsOf(view.tool);
    events.push(...toolEvents);
    for (const e of toolEvents) named.add(e.event.author);
  }
  for (const person of named) {
    const profile = log.profile(person);
    if (profile) events.push(profile);
  }
  return events;
}

/**
 * The events someone needs in order to check an event on a tool's chain
 * themselves: the tool's creation and details, and everything the event
 * builds on, back to the start.
 */
export function chainDependencies(log: EventLog, id: EventId): SignedEvent<ToolEvent>[] {
  const start = log.get(id);
  if (!start || start.event.type === 'profile.updated' || start.event.type === 'circle.joined') return [];
  const tool = start.event.type === 'tool.created' ? start.id : start.event.tool;
  const all = new Map(log.eventsOf(tool).map((e) => [e.id, e]));

  const needed = new Map<EventId, SignedEvent<ToolEvent>>();
  const queue: EventId[] = [id, tool];
  for (let i = 0; i < queue.length; i++) {
    const event = all.get(queue[i]!);
    if (!event || needed.has(event.id)) continue;
    needed.set(event.id, event);
    if (event.event.type === 'owner.reclaim') queue.push(...event.event.prev);
    else if (event.event.type === 'transfer.offer' || event.event.type === 'transfer.accept') queue.push(event.event.prev);
  }
  // Details are last-writer-wins, so only the newest update matters.
  let latest: SignedEvent<ToolEvent> | undefined;
  for (const e of all.values()) {
    if (e.event.type !== 'tool.updated') continue;
    const best = latest?.event.type === 'tool.updated' ? latest.event.rev : 0;
    if (e.event.rev > best || (e.event.rev === best && latest && e.id > latest.id)) latest = e;
  }
  if (latest) needed.set(latest.id, latest);
  return [...needed.values()];
}
