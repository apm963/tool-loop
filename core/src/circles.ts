import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  isToolEvent,
  toolOf,
  type CircleId,
  type EventId,
  type PublicKey,
  type SignedEvent,
  type ToolId,
  type ToolScoped,
} from './events';
import type { EventLog } from './log';
import type { ToolView } from './reducer';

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
 * Two additions, both needed for sub-loans:
 *
 * - A tool that one member has handed to another is covered in full, even if
 *   its owner is not a member. The receiver needs its history to check the
 *   handover and to hand it back.
 * - Any other event a member has signed about a tool is passed on by itself.
 *   Alone it reveals little (IDs, not names), but someone else in the circle
 *   may hold the pieces that make sense of it.
 *
 * Merely borrowing something does not carry its details into the borrower's
 * other circles.
 *
 * Names travel with the tools: anyone who appears in a covered tool's events
 * has their name included, so people can see who has what.
 *
 * Whether an event is covered never changes from yes to no as a device learns
 * more. Reconciliation depends on that: otherwise two devices could disagree
 * forever about whether an event they both hold belongs to the circle.
 */
export function circleScope(log: EventLog, circle: CircleId): SignedEvent[] {
  const members = new Set(log.members(circle));
  const events: SignedEvent[] = [...log.joinEvents(circle)];
  const named = new Set(members);
  const covered = new Set<ToolId>();
  for (const view of log.views()) {
    if (!members.has(view.owner) && !passedBetween(view, members)) continue;
    covered.add(view.tool);
    const toolEvents = log.eventsOf(view.tool);
    events.push(...toolEvents);
    for (const e of toolEvents) named.add(e.event.author);
  }
  for (const person of named) {
    const profile = log.profile(person);
    if (profile) events.push(profile);
  }
  // Where to notify each member. Members only: it lets whoever has it ring that person's phone.
  for (const member of members) {
    const push = log.push(member);
    if (push) events.push(push);
  }
  for (const event of log.events()) {
    if (!members.has(event.event.author)) continue;
    if (isToolEvent(event) ? !covered.has(toolOf(event)) : event.event.type === 'unknown') events.push(event);
  }
  return events;
}

/** True if the tool has been handed from one of these people to another. */
function passedBetween(view: ToolView, people: ReadonlySet<PublicKey>): boolean {
  return view.history.some((entry) => entry.kind === 'transfer' && people.has(entry.from) && people.has(entry.to));
}

/**
 * The events that describe a tool as it is now: its creation, and the update
 * currently in force if there is one. Empty if the tool is not known.
 */
export function detailEvents(log: EventLog, tool: ToolId): SignedEvent<ToolScoped>[] {
  let created: SignedEvent<ToolScoped> | undefined;
  let latest: SignedEvent<ToolScoped> | undefined;
  for (const e of log.eventsOf(tool)) {
    if (e.event.type === 'tool.created') created = e;
    if (e.event.type !== 'tool.updated') continue;
    // Details are last-writer-wins on (rev, id), as in the reducer.
    const best = latest?.event.type === 'tool.updated' ? latest.event.rev : 0;
    if (e.event.rev > best || (e.event.rev === best && latest !== undefined && e.id > latest.id)) latest = e;
  }
  return created ? [created, ...(latest ? [latest] : [])] : [];
}

/**
 * The events someone needs in order to check an event on a tool's chain
 * themselves: the tool's creation and details, and everything the event
 * builds on, back to the start.
 */
export function chainDependencies(log: EventLog, id: EventId): SignedEvent<ToolScoped>[] {
  const start = log.get(id);
  if (!start || !isToolEvent(start)) return [];
  const tool = toolOf(start);
  const all = new Map(log.eventsOf(tool).map((e) => [e.id, e]));

  const needed = new Map<EventId, SignedEvent<ToolScoped>>();
  const queue: EventId[] = [id, tool];
  for (let i = 0; i < queue.length; i++) {
    const event = all.get(queue[i]!);
    if (!event || needed.has(event.id)) continue;
    needed.set(event.id, event);
    const e = event.event;
    if (e.type === 'owner.reclaim' || e.type === 'unknown') queue.push(...(e.prev ?? []));
    else if (e.type === 'transfer.offer' || e.type === 'transfer.accept') queue.push(e.prev);
  }
  for (const e of detailEvents(log, tool)) needed.set(e.id, e);
  return [...needed.values()];
}
