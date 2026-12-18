/** Lowercase hex of a 32-byte Ed25519 public key. This is the user ID. */
export type PublicKey = string & { readonly __brand: 'PublicKey' };
/** Lowercase hex of the SHA-256 of an event's payload bytes. */
export type EventId = string & { readonly __brand: 'EventId' };
/** A tool is identified by the ID of its `tool.created` event. */
export type ToolId = EventId;

export interface ToolCreated {
  type: 'tool.created';
  author: PublicKey;
  ts: number;
  /** 16 random bytes (hex) so two tools with identical details get distinct IDs. */
  nonce: string;
  name: string;
  category?: string;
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
  tool: ToolId;
  ts: number;
  /** Starts at 1 and goes up by one per update. */
  rev: number;
  name: string;
  category?: string;
  notes?: string;
  photo?: string;
  listing: Listing;
}

export interface TransferOffer {
  type: 'transfer.offer';
  author: PublicKey;
  tool: ToolId;
  /** The committed event (tool.created, transfer.accept or owner.reclaim) this offer is made from. */
  prev: EventId;
  ts: number;
  to: PublicKey;
  due?: number;
  /** Only the owner may set this. */
  allowReshare: boolean;
}

/** Countersignature by the receiver. Carries no timestamp, so accepting twice yields the same event. */
export interface TransferAccept {
  type: 'transfer.accept';
  author: PublicKey;
  tool: ToolId;
  /** The offer being accepted. */
  prev: EventId;
}

export interface OwnerReclaim {
  type: 'owner.reclaim';
  author: PublicKey;
  tool: ToolId;
  /** Every head this reclaim supersedes. Naming all heads of a fork resolves it. */
  prev: EventId[];
  ts: number;
  outcome: 'returned' | 'lost';
  note?: string;
}

export type ChainEvent = TransferOffer | TransferAccept | OwnerReclaim;
export type ToolEvent = ToolCreated | ToolUpdated | ChainEvent;

export interface SignedEvent<E extends ToolEvent = ToolEvent> {
  id: EventId;
  /** Canonical CBOR of the event. These exact bytes are what is signed, hashed, stored and forwarded. */
  payload: Uint8Array;
  sig: Uint8Array;
  event: E;
}

export function toolOf(signed: SignedEvent): ToolId {
  return signed.event.type === 'tool.created' ? signed.id : signed.event.tool;
}
