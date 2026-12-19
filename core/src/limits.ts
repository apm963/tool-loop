import { isToolEvent, toolOf, type PublicKey, type SignedEvent, type ToolId } from './events';
import type { EventLog } from './log';

/**
 * Caps on what one member can make everyone else store. Generous for real
 * use; they exist so a buggy or hostile device cannot fill other people's
 * phones. Events over a cap are refused on arrival, never deleted afterwards.
 */
export interface Limits {
  toolsPerOwner: number;
  eventsPerTool: number;
}

export const DEFAULT_LIMITS: Limits = { toolsPerOwner: 500, eventsPerTool: 2000 };

/**
 * Splits incoming events into those to keep and a count of those refused.
 * Already-known events are passed through; adding them again is harmless.
 */
export function admit(
  log: EventLog,
  events: SignedEvent[],
  limits: Limits = DEFAULT_LIMITS,
): { accepted: SignedEvent[]; refused: number } {
  const toolsByOwner = new Map<PublicKey, number>();
  for (const view of log.views()) toolsByOwner.set(view.owner, (toolsByOwner.get(view.owner) ?? 0) + 1);
  const eventsByTool = new Map<ToolId, number>();
  const sizeOf = (tool: ToolId) => eventsByTool.get(tool) ?? log.eventsOf(tool).length;

  const accepted: SignedEvent[] = [];
  let refused = 0;
  for (const event of events) {
    if (log.has(event.id)) {
      accepted.push(event);
      continue;
    }
    // Superseded names and repeat joins change nothing, so there is no reason to keep them.
    const e = event.event;
    if (e.type === 'profile.updated') {
      const current = log.profile(e.author);
      if (current && current.event.rev >= e.rev) refused++;
      else accepted.push(event);
      continue;
    }
    if (e.type === 'circle.joined') {
      if (log.members(e.circle).includes(e.author)) refused++;
      else accepted.push(event);
      continue;
    }
    if (!isToolEvent(event)) {
      // A kind of event this version does not know, about no tool. Keep it to pass on.
      accepted.push(event);
      continue;
    }
    const tool = toolOf(event);
    if (sizeOf(tool) >= limits.eventsPerTool) {
      refused++;
      continue;
    }
    if (event.event.type === 'tool.created') {
      const owned = toolsByOwner.get(event.event.author) ?? 0;
      if (owned >= limits.toolsPerOwner) {
        refused++;
        continue;
      }
      toolsByOwner.set(event.event.author, owned + 1);
    }
    eventsByTool.set(tool, sizeOf(tool) + 1);
    accepted.push(event);
  }
  return { accepted, refused };
}
