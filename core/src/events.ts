/** Lowercase hex of a 32-byte Ed25519 public key. This is the user ID. */
export type PublicKey = string & { readonly __brand: 'PublicKey' };
/** Lowercase hex of the SHA-256 of an event's payload bytes. */
export type EventId = string & { readonly __brand: 'EventId' };
/** A tool is identified by the ID of its `tool.created` event. */
export type ToolId = EventId;
/** Lowercase hex of a circle's 16-byte ID, which is derived from its key. */
export type CircleId = string & { readonly __brand: 'CircleId' };

/**
 * Fields this version of the app does not know, which the author marked as
 * safe to ignore. They change nothing here, but are kept so they can be shown.
 * Keys are the wire field numbers; byte strings appear as hex.
 */
export type ExtraFields = Record<string, unknown>;

export interface ToolCreated {
  type: 'tool.created';
  author: PublicKey;
  extra?: ExtraFields;
  ts: number;
  /** 16 random bytes (hex) so two tools with identical details get distinct IDs. */
  nonce: string;
  name: string;
  category?: string;
  make?: string;
  model?: string;
  notes?: string;
  /** SHA-256 (hex) of the thumbnail blob, which is stored and synced outside the log. */
  photo?: string;
}

/**
 * How the owner advertises a tool to their circles. It does not affect custody
 * rules: an owner can still lend a paused or retired tool.
 */
export type Listing = 'listed' | 'paused' | 'retired';

/**
 * Owner-only replacement of a tool's details. A full snapshot, not a patch,
 * and not part of the custody chain: the highest `rev` wins, so updates can
 * arrive in any order, or not at all, without blocking anything.
 */
export interface ToolUpdated {
  type: 'tool.updated';
  author: PublicKey;
  extra?: ExtraFields;
  tool: ToolId;
  ts: number;
  /** Starts at 1 and goes up by one per update. */
  rev: number;
  name: string;
  category?: string;
  make?: string;
  model?: string;
  notes?: string;
  photo?: string;
  listing: Listing;
}

export interface TransferOffer {
  type: 'transfer.offer';
  author: PublicKey;
  extra?: ExtraFields;
  tool: ToolId;
  /** The committed event (tool.created, transfer.accept or owner.reclaim) this offer is made from. */
  prev: EventId;
  ts: number;
  to: PublicKey;
  due?: number;
  /**
   * When the receiver actually took the tool, if that was before this offer:
   * a loan made by word of mouth and only recorded later. A claim, like every
   * time in an event, and it changes nothing about custody.
   */
  since?: number;
  /** Only the owner may set this. */
  allowReshare: boolean;
}

/** Countersignature by the receiver. Carries no timestamp, so accepting twice yields the same event. */
export interface TransferAccept {
  type: 'transfer.accept';
  author: PublicKey;
  extra?: ExtraFields;
  tool: ToolId;
  /** The offer being accepted. */
  prev: EventId;
}

export interface OwnerReclaim {
  type: 'owner.reclaim';
  author: PublicKey;
  extra?: ExtraFields;
  tool: ToolId;
  /** Every head this reclaim supersedes. Naming all heads of a fork resolves it. */
  prev: EventId[];
  ts: number;
  outcome: 'returned' | 'lost';
  note?: string;
}

export type ChainEvent = TransferOffer | TransferAccept | OwnerReclaim;
export type ToolEvent = ToolCreated | ToolUpdated | ChainEvent;

/** A user's display name. Last-writer-wins on `rev`, like `tool.updated`. */
export interface ProfileUpdated {
  type: 'profile.updated';
  author: PublicKey;
  extra?: ExtraFields;
  ts: number;
  rev: number;
  name: string;
}

/**
 * Announces that the author is a member of a circle. A circle's member list is
 * the set of people who have announced this; holding the circle key is what
 * actually grants access.
 */
export interface CircleJoined {
  type: 'circle.joined';
  author: PublicKey;
  extra?: ExtraFields;
  circle: CircleId;
  ts: number;
}

/**
 * Where a person's device can be sent notifications, or, with no address, a
 * statement that it no longer can. Last-writer-wins on `rev`, like a display
 * name. Shared only with fellow circle members, who need it to notify them.
 */
export interface PushUpdated {
  type: 'push.updated';
  author: PublicKey;
  extra?: ExtraFields;
  ts: number;
  rev: number;
  /** The three parts of a Web Push subscription. Present together or not at all. */
  target?: PushTarget;
}

export interface PushTarget {
  /** The device's address at its browser vendor's push service. */
  endpoint: string;
  /** The device's public key for push encryption (hex, 65 bytes). */
  p256dh: string;
  /** The device's push authentication secret (hex, 16 bytes). */
  auth: string;
}

export type SocialEvent = ProfileUpdated | CircleJoined | PushUpdated;

/**
 * An event from a newer version of the app that this version cannot interpret:
 * either a kind of event it has never heard of, or a familiar kind carrying a
 * field it must understand and does not.
 *
 * It is still signed and verified, so it is kept and passed on like any other.
 * `critical` says what the author intended for old versions: false means
 * "ignore this and carry on", true means "do not act on this tool until you
 * have been updated".
 */
export interface UnknownEvent {
  type: 'unknown';
  author: PublicKey;
  /** The wire code of the event's kind. */
  code: number;
  critical: boolean;
  tool?: ToolId;
  prev?: EventId[];
  ts?: number;
  /** Everything else in the event, for display. */
  fields: ExtraFields;
}

/** An event that belongs to one tool, whether or not this version understands it. */
export type ToolScoped = ToolEvent | (UnknownEvent & { tool: ToolId });
export type LogEvent = ToolEvent | SocialEvent | UnknownEvent;

export interface SignedEvent<E extends LogEvent = LogEvent> {
  id: EventId;
  /** Canonical CBOR of the event. These exact bytes are what is signed, hashed, stored and forwarded. */
  payload: Uint8Array;
  sig: Uint8Array;
  event: E;
}

export function isToolEvent(signed: SignedEvent): signed is SignedEvent<ToolScoped> {
  const { event } = signed;
  if (event.type === 'unknown') return event.tool !== undefined;
  return event.type !== 'profile.updated' && event.type !== 'circle.joined' && event.type !== 'push.updated';
}

export function toolOf(signed: SignedEvent<ToolScoped>): ToolId {
  return signed.event.type === 'tool.created' ? signed.id : signed.event.tool;
}
