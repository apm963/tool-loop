import { toolOf, type EventId, type SignedEvent, type ToolId } from './events';
import { reduceTool, type ToolView } from './reducer';
import { isVerified, openEvent, type OpenFailure } from './sign';

export type AddWireResult = { ok: true; added: boolean; event: SignedEvent } | { ok: false; reason: OpenFailure };

/**
 * An in-memory, grow-only set of verified events, indexed by tool.
 *
 * Any verified event is kept, whether or not it can be applied yet, so events
 * may arrive in any order. All state is derived on demand by `reduceTool`.
 */
export class EventLog {
  private readonly byId = new Map<EventId, SignedEvent>();
  private readonly byTool = new Map<ToolId, SignedEvent[]>();
  private readonly viewCache = new Map<ToolId, ToolView | null>();

  get size(): number {
    return this.byId.size;
  }

  /** Adds an event produced by `signEvent` or `openEvent`. Returns false if it was already known. */
  add(event: SignedEvent): boolean {
    if (!isVerified(event)) throw new Error('EventLog only accepts verified events; use addWire for untrusted bytes');
    if (this.byId.has(event.id)) return false;
    this.byId.set(event.id, event);
    const tool = toolOf(event);
    const events = this.byTool.get(tool);
    if (events) events.push(event);
    else this.byTool.set(tool, [event]);
    this.viewCache.delete(tool);
    return true;
  }

  /** Verifies untrusted wire bytes and adds the event if they check out. */
  addWire(wire: Uint8Array): AddWireResult {
    const opened = openEvent(wire);
    if (!opened.ok) return opened;
    return { ok: true, added: this.add(opened.event), event: opened.event };
  }

  has(id: EventId): boolean {
    return this.byId.has(id);
  }

  get(id: EventId): SignedEvent | undefined {
    return this.byId.get(id);
  }

  events(): SignedEvent[] {
    return [...this.byId.values()];
  }

  /** Tools whose `tool.created` event is known. */
  toolIds(): ToolId[] {
    return [...this.byTool.keys()].filter((tool) => this.view(tool) !== null).sort();
  }

  /** Current state of a tool, or null if its `tool.created` event is not known. */
  view(tool: ToolId): ToolView | null {
    let view = this.viewCache.get(tool);
    if (view === undefined) {
      view = reduceTool(tool, this.byTool.get(tool) ?? []);
      this.viewCache.set(tool, view);
    }
    return view;
  }

  views(): ToolView[] {
    return this.toolIds().map((tool) => this.view(tool)!);
  }

  /** Events held for tools whose `tool.created` event has not arrived (or never will). */
  strays(): EventId[] {
    return [...this.byTool]
      .filter(([tool]) => this.view(tool) === null)
      .flatMap(([, events]) => events.map((e) => e.id))
      .sort();
  }
}
