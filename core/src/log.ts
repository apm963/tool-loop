import {
  isToolEvent,
  toolOf,
  type CircleId,
  type CircleJoined,
  type EventId,
  type ProfileUpdated,
  type PushUpdated,
  type PublicKey,
  type SignedEvent,
  type ToolId,
  type ToolScoped,
  type UnknownEvent,
} from './events';
import { reduceTool, type ToolView } from './reducer';
import { isVerified, openEvent, type OpenFailure } from './sign';

export type AddWireResult = { ok: true; added: boolean; event: SignedEvent } | { ok: false; reason: OpenFailure };

/**
 * An in-memory, grow-only set of verified events.
 *
 * Any verified event is kept, whether or not it can be applied yet, so events
 * may arrive in any order. All state is derived from the set, on demand.
 */
export class EventLog {
  private readonly byId = new Map<EventId, SignedEvent>();
  private readonly byTool = new Map<ToolId, SignedEvent<ToolScoped>[]>();
  /** Events of kinds this version does not know that belong to no tool. Kept only to be passed on. */
  private readonly others: SignedEvent<UnknownEvent>[] = [];
  private readonly viewCache = new Map<ToolId, ToolView | null>();
  /** The winning profile per person: highest rev, then highest id. */
  private readonly profiles = new Map<PublicKey, SignedEvent<ProfileUpdated>>();
  /** The winning notification address per person, by the same rule as profiles. */
  private readonly pushes = new Map<PublicKey, SignedEvent<PushUpdated>>();
  /** One join announcement per member per circle: the one with the lowest id, so every device keeps the same one. */
  private readonly joins = new Map<CircleId, Map<PublicKey, SignedEvent<CircleJoined>>>();

  get size(): number {
    return this.byId.size;
  }

  /** Adds an event produced by `signEvent` or `openEvent`. Returns false if it was already known. */
  add(event: SignedEvent): boolean {
    if (!isVerified(event)) throw new Error('EventLog only accepts verified events; use addWire for untrusted bytes');
    if (this.byId.has(event.id)) return false;
    this.byId.set(event.id, event);

    if (isToolEvent(event)) {
      const tool = toolOf(event);
      const events = this.byTool.get(tool);
      if (events) events.push(event);
      else this.byTool.set(tool, [event]);
      this.viewCache.delete(tool);
    } else if (event.event.type === 'profile.updated') {
      const profile = event as SignedEvent<ProfileUpdated>;
      const current = this.profiles.get(profile.event.author);
      const wins =
        !current ||
        profile.event.rev > current.event.rev ||
        (profile.event.rev === current.event.rev && profile.id > current.id);
      if (wins) this.profiles.set(profile.event.author, profile);
    } else if (event.event.type === 'push.updated') {
      const push = event as SignedEvent<PushUpdated>;
      const current = this.pushes.get(push.event.author);
      const wins =
        !current || push.event.rev > current.event.rev || (push.event.rev === current.event.rev && push.id > current.id);
      if (wins) this.pushes.set(push.event.author, push);
    } else if (event.event.type === 'unknown') {
      this.others.push(event as SignedEvent<UnknownEvent>);
    } else {
      const join = event as SignedEvent<CircleJoined>;
      let members = this.joins.get(join.event.circle);
      if (!members) this.joins.set(join.event.circle, (members = new Map()));
      const current = members.get(join.event.author);
      if (!current || join.id < current.id) members.set(join.event.author, join);
    }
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

  /** Every event held for a tool, applied or not. */
  eventsOf(tool: ToolId): SignedEvent<ToolScoped>[] {
    return [...(this.byTool.get(tool) ?? [])];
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

  /** Events of unknown kinds that are not about any tool. */
  otherEvents(): SignedEvent<UnknownEvent>[] {
    return [...this.others];
  }

  /** The event carrying a person's current display name, if they have published one. */
  profile(person: PublicKey): SignedEvent<ProfileUpdated> | undefined {
    return this.profiles.get(person);
  }

  /**
   * The event stating where a person's device can be notified. It may say
   * nowhere: check its `target`.
   */
  push(person: PublicKey): SignedEvent<PushUpdated> | undefined {
    return this.pushes.get(person);
  }

  /** The circles this log has seen anyone join. */
  circleIds(): CircleId[] {
    return [...this.joins.keys()].sort();
  }

  /** Who has announced membership of a circle, sorted by key. */
  members(circle: CircleId): PublicKey[] {
    return [...(this.joins.get(circle)?.keys() ?? [])].sort();
  }

  /** One join announcement per member of a circle. */
  joinEvents(circle: CircleId): SignedEvent<CircleJoined>[] {
    return [...(this.joins.get(circle)?.values() ?? [])];
  }
}
