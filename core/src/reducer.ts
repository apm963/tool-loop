import type {
  ChainEvent,
  EventId,
  ExtraFields,
  Listing,
  PublicKey,
  SignedEvent,
  ToolId,
  ToolScoped,
  ToolUpdated,
  TransferOffer,
  UnknownEvent,
} from './events';
import {
  applyTransfer,
  atHome,
  isReturn,
  LOST,
  validateOffer,
  type Custody,
  type LoanLink,
  type OfferRejection,
} from './rules';

export type RejectReason =
  | OfferRejection
  | 'ancestor-rejected'
  | 'update-not-owner'
  | 'offer-prev-not-committed'
  | 'accept-prev-not-offer'
  | 'accept-wrong-author'
  | 'reclaim-not-owner'
  | 'reclaim-prev-not-committed';

export interface Rejection {
  id: EventId;
  reason: RejectReason;
}

export interface PendingOffer {
  id: EventId;
  from: PublicKey;
  to: PublicKey;
  due?: number;
  allowReshare: boolean;
}

/** Custody at one head of a tool's chain, plus the offers waiting to be accepted from it. */
export interface BranchState extends Custody {
  head: EventId;
  pendingOffers: PendingOffer[];
}

/** One thing that happened to a tool, for showing its story to people. */
export type HistoryEntry =
  | { kind: 'created'; id: EventId; at: number; by: PublicKey }
  | {
      kind: 'transfer';
      id: EventId;
      /** When the giver made the offer; acceptances carry no time of their own. */
      at: number;
      from: PublicKey;
      to: PublicKey;
      due?: number;
      /** When the two say the tool really changed hands, if earlier than the record of it. */
      since?: number;
      /** True when the tool went back towards its owner rather than further out. */
      isReturn: boolean;
      /** True for a sub-loan: lent on by a borrower rather than by the owner. */
      onward: boolean;
    }
  | {
      kind: 'reclaim';
      id: EventId;
      at: number;
      by: PublicKey;
      outcome: 'returned' | 'lost';
      /** True when this reclaim merged conflicting records. */
      settledDispute: boolean;
    };

/** An event on this tool that this version of the app cannot interpret, kept for display. */
export interface Unrecognised {
  id: EventId;
  author: PublicKey;
  /** True if its author marked it as something that must be understood before acting on the tool. */
  critical: boolean;
  ts?: number;
  fields: ExtraFields;
}

export interface ToolView {
  tool: ToolId;
  owner: PublicKey;
  name: string;
  category?: string;
  make?: string;
  model?: string;
  /** Details from a newer version of the app that this one does not know how to show properly. */
  extra?: ExtraFields;
  notes?: string;
  photo?: string;
  listing: Listing;
  /** Revision of the details shown: 0 for those in `tool.created`, otherwise the winning update's. */
  rev: number;
  createdAt: number;
  status: Custody['status'] | 'forked';
  /** The tool's state, or null while it is forked. */
  current: BranchState | null;
  /** One entry per head, sorted by head ID. More than one means a fork the owner must resolve. */
  branches: BranchState[];
  /**
   * Every applied change of custody, oldest first. Ordered by position in the
   * chain, not by clock, so it reads the same on every device. On a forked
   * tool, entries from all branches are interleaved.
   */
  history: HistoryEntry[];
  /**
   * True when someone with standing over this tool has recorded something this
   * version must understand and does not. The state shown may be out of date,
   * and no custody change should be recorded until the app is updated.
   */
  needsUpdate: boolean;
  /** Events this version cannot interpret, critical or not. */
  unrecognised: Unrecognised[];
  /** Events that can never apply, with the reason. */
  rejected: Rejection[];
  /** Events whose parents have not arrived yet. */
  orphans: EventId[];
}

/**
 * Derives a tool's state from the events known for it. The result depends only
 * on the set of events, never on the order they arrived in.
 *
 * Returns null when the tool's `tool.created` event is not among them.
 */
export function reduceTool(tool: ToolId, events: Iterable<SignedEvent<ToolScoped>>): ToolView | null {
  let root: SignedEvent<ToolScoped> | undefined;
  const chain: SignedEvent<ChainEvent>[] = [];
  const updates: SignedEvent<ToolUpdated>[] = [];
  const unknown: SignedEvent<UnknownEvent>[] = [];
  for (const e of events) {
    if (e.event.type === 'tool.created') {
      if (e.id === tool) root = e;
    } else if (e.event.type === 'tool.updated') {
      updates.push(e as SignedEvent<ToolUpdated>);
    } else if (e.event.type === 'unknown') {
      unknown.push(e as SignedEvent<UnknownEvent>);
    } else {
      chain.push(e as SignedEvent<ChainEvent>);
    }
  }
  if (root?.event.type !== 'tool.created') return null;
  const created = root.event;
  const owner = created.author;

  const children = new Map<EventId, SignedEvent<ChainEvent>[]>();
  for (const e of chain) {
    for (const parent of parentsOf(e.event)) {
      const siblings = children.get(parent);
      if (siblings) siblings.push(e);
      else children.set(parent, [e]);
    }
  }

  // Every event ends up in exactly one of these three, or stays unresolved (an orphan).
  const custody = new Map<EventId, Custody>(); // valid committed events
  const offers = new Map<EventId, { offer: TransferOffer; base: Custody; accepted: boolean }>();
  const rejected = new Map<EventId, RejectReason>();

  // Details are last-writer-wins on (rev, id), independent of the custody chain.
  let latest: SignedEvent<ToolUpdated> | undefined;
  for (const update of updates) {
    if (update.event.author !== owner) rejected.set(update.id, 'update-not-owner');
    else if (!latest || update.event.rev > latest.event.rev || (update.event.rev === latest.event.rev && update.id > latest.id)) {
      latest = update;
    }
  }
  const details = latest?.event ?? created;

  /** Committed events that a later valid committed event builds on, so they are no longer heads. */
  const superseded = new Set<EventId>();

  const doomedReclaims: { id: EventId; prev: EventId[] }[] = [];
  /** Distance from tool.created along the longest path; gives history a stable order. */
  const depth = new Map<EventId, number>([[tool, 0]]);
  const history: HistoryEntry[] = [{ kind: 'created', id: tool, at: created.ts, by: owner }];

  /** Tries to settle one event whose parent has just been settled. Returns false if it must wait. */
  const settle = ({ id, event }: SignedEvent<ChainEvent>): boolean => {
    const reject = (reason: RejectReason) => {
      rejected.set(id, reason);
      return true;
    };
    switch (event.type) {
      case 'transfer.offer': {
        if (rejected.has(event.prev)) return reject('ancestor-rejected');
        const base = custody.get(event.prev);
        if (!base) return reject('offer-prev-not-committed');
        const reason = validateOffer(base, owner, event);
        if (reason) return reject(reason);
        offers.set(id, { offer: event, base, accepted: false });
        return true;
      }
      case 'transfer.accept': {
        if (rejected.has(event.prev)) return reject('ancestor-rejected');
        const entry = offers.get(event.prev);
        if (!entry) return reject('accept-prev-not-offer');
        if (event.author !== entry.offer.to) return reject('accept-wrong-author');
        custody.set(id, applyTransfer(entry.base, owner, entry.offer, id));
        depth.set(id, depth.get(entry.offer.prev)! + 1);
        history.push({
          kind: 'transfer',
          id,
          at: entry.offer.ts,
          from: entry.offer.author,
          to: entry.offer.to,
          isReturn: isReturn(entry.base, owner, entry.offer.to),
          onward: entry.offer.author !== owner && !isReturn(entry.base, owner, entry.offer.to),
          ...(entry.offer.due !== undefined ? { due: entry.offer.due } : {}),
          ...(entry.offer.since !== undefined ? { since: entry.offer.since } : {}),
        });
        entry.accepted = true;
        superseded.add(entry.offer.prev);
        return true;
      }
      case 'owner.reclaim': {
        if (event.author !== owner) return reject('reclaim-not-owner');
        if (event.prev.some((p) => rejected.has(p) || offers.has(p))) {
          // Other parents may not be settled yet, so which of the two reasons
          // applies is decided after the walk. Deciding here would make the
          // reason depend on arrival order.
          doomedReclaims.push({ id, prev: event.prev });
          return reject('ancestor-rejected');
        }
        if (!event.prev.every((p) => custody.has(p))) return false;
        custody.set(id, event.outcome === 'returned' ? atHome(owner) : LOST);
        depth.set(id, Math.max(...event.prev.map((p) => depth.get(p)!)) + 1);
        history.push({
          kind: 'reclaim',
          id,
          at: event.ts,
          by: owner,
          outcome: event.outcome,
          settledDispute: event.prev.length > 1,
        });
        for (const p of event.prev) superseded.add(p);
        return true;
      }
    }
  };

  // Walk outwards from tool.created. A queue rather than recursion: chains can be long.
  custody.set(tool, atHome(owner));
  const settled = new Set<EventId>([tool]);
  const queue: EventId[] = [tool];
  for (let i = 0; i < queue.length; i++) {
    for (const child of children.get(queue[i]!) ?? []) {
      if (settled.has(child.id) || !settle(child)) continue;
      settled.add(child.id);
      queue.push(child.id);
    }
  }

  for (const { id, prev } of doomedReclaims) {
    if (!prev.some((p) => rejected.has(p))) rejected.set(id, 'reclaim-prev-not-committed');
  }

  const branches: BranchState[] = [...custody.keys()]
    .filter((id) => !superseded.has(id))
    .sort()
    .map((head) => ({
      ...custody.get(head)!,
      head,
      pendingOffers: [...offers]
        .filter(([, entry]) => entry.offer.prev === head && !entry.accepted)
        .map(([id, { offer }]) => ({
          id,
          from: offer.author,
          to: offer.to,
          allowReshare: offer.allowReshare,
          ...(offer.due !== undefined ? { due: offer.due } : {}),
        }))
        .sort(byId),
    }));
  const current = branches.length === 1 ? branches[0]! : null;

  // Anyone in a circle can sign an event naming this tool. Only let it freeze
  // the tool if it comes from someone who has had a real part in its custody:
  // the owner, anyone it has passed through, or anyone it is on offer to.
  const standing = new Set<PublicKey>([owner]);
  for (const entry of history) if (entry.kind === 'transfer') standing.add(entry.from).add(entry.to);
  for (const { offer } of offers.values()) standing.add(offer.to);

  return {
    tool,
    owner,
    name: details.name,
    ...(details.category !== undefined ? { category: details.category } : {}),
    ...(details.make !== undefined ? { make: details.make } : {}),
    ...(details.model !== undefined ? { model: details.model } : {}),
    ...(details.extra !== undefined ? { extra: details.extra } : {}),
    ...(details.notes !== undefined ? { notes: details.notes } : {}),
    ...(details.photo !== undefined ? { photo: details.photo } : {}),
    listing: latest?.event.listing ?? 'listed',
    rev: latest?.event.rev ?? 0,
    createdAt: created.ts,
    status: current ? current.status : 'forked',
    current,
    branches,
    history: history.sort((a, b) => depth.get(a.id)! - depth.get(b.id)! || byId(a, b)),
    needsUpdate: unknown.some((u) => u.event.critical && standing.has(u.event.author)),
    unrecognised: unknown
      .map((u) => ({
        id: u.id,
        author: u.event.author,
        critical: u.event.critical,
        fields: u.event.fields,
        ...(u.event.ts !== undefined ? { ts: u.event.ts } : {}),
      }))
      .sort(byId),
    rejected: [...rejected].map(([id, reason]) => ({ id, reason })).sort(byId),
    orphans: chain
      .map((e) => e.id)
      .filter((id) => !settled.has(id))
      .sort(),
  };
}

/** Loan links whose due date has passed. Empty for a forked tool: nobody can say who holds it. */
export function overdueLoans(view: ToolView, now: number): LoanLink[] {
  return view.current?.loans.filter((link) => link.due !== undefined && link.due < now) ?? [];
}

export function isOverdue(view: ToolView, now: number): boolean {
  return overdueLoans(view, now).length > 0;
}

function parentsOf(event: ChainEvent): EventId[] {
  return event.type === 'owner.reclaim' ? event.prev : [event.prev];
}

function byId(a: { id: EventId }, b: { id: EventId }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
