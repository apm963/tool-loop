import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';
import type {
  CircleId,
  CircleJoined,
  EventId,
  Listing,
  OwnerReclaim,
  ProfileUpdated,
  PublicKey,
  PushTarget,
  PushUpdated,
  SignedEvent,
  ToolCreated,
  ToolUpdated,
  TransferAccept,
  TransferOffer,
} from './events';
import type { Identity } from './identity';
import type { BranchState, RejectReason, ToolView } from './reducer';
import { validateOffer } from './rules';
import { signEvent } from './sign';

export type AuthoringErrorCode =
  | RejectReason
  | 'tool-forked'
  | 'offer-not-pending'
  | 'offer-not-for-you'
  /** The tool carries something from a newer version that must be understood first. */
  | 'needs-update';

/** Thrown instead of signing an event that this device already knows would be rejected or cause a fork. */
export class AuthoringError extends Error {
  constructor(readonly code: AuthoringErrorCode) {
    super(code);
  }
}

export interface ToolDetails {
  name: string;
  category?: string;
  make?: string;
  model?: string;
  notes?: string;
  photo?: string;
}

export function createTool(
  identity: Identity,
  details: ToolDetails,
  opts: { now: number; nonce?: Uint8Array },
): SignedEvent<ToolCreated> {
  const event: ToolCreated = {
    ...details,
    type: 'tool.created',
    author: identity.publicKey,
    ts: opts.now,
    nonce: bytesToHex(opts.nonce ?? randomBytes(16)),
  };
  return signEvent(event, identity.secretKey);
}

/** Publishes a display name. `current` is the profile being replaced, if any. */
export function updateProfile(
  identity: Identity,
  current: SignedEvent<ProfileUpdated> | undefined,
  name: string,
  now: number,
): SignedEvent<ProfileUpdated> {
  const event: ProfileUpdated = {
    type: 'profile.updated',
    author: identity.publicKey,
    ts: now,
    rev: (current?.event.rev ?? 0) + 1,
    name,
  };
  return signEvent(event, identity.secretKey);
}

/**
 * Publishes where this person's device can be notified, or, with `null`, that
 * it no longer can. `current` is the record being replaced, if any.
 */
export function updatePush(
  identity: Identity,
  current: SignedEvent<PushUpdated> | undefined,
  target: PushTarget | null,
  now: number,
): SignedEvent<PushUpdated> {
  const event: PushUpdated = {
    type: 'push.updated',
    author: identity.publicKey,
    ts: now,
    rev: (current?.event.rev ?? 0) + 1,
    ...(target ? { target } : {}),
  };
  return signEvent(event, identity.secretKey);
}

export function joinCircle(identity: Identity, circle: CircleId, now: number): SignedEvent<CircleJoined> {
  const event: CircleJoined = { type: 'circle.joined', author: identity.publicKey, circle, ts: now };
  return signEvent(event, identity.secretKey);
}

/**
 * Owner-only. `details` replaces the current ones in full; omit an optional
 * field to clear it. The listing is kept unless given.
 */
export function updateTool(
  identity: Identity,
  view: ToolView,
  details: ToolDetails & { listing?: Listing },
  now: number,
): SignedEvent<ToolUpdated> {
  if (identity.publicKey !== view.owner) throw new AuthoringError('update-not-owner');
  const event: ToolUpdated = {
    listing: view.listing,
    ...details,
    type: 'tool.updated',
    author: identity.publicKey,
    tool: view.tool,
    ts: now,
    rev: view.rev + 1,
  };
  return signEvent(event, identity.secretKey);
}

export function offerTransfer(
  identity: Identity,
  view: ToolView,
  params: { to: PublicKey; due?: number; since?: number; allowReshare?: boolean },
  now: number,
): SignedEvent<TransferOffer> {
  const current = unforked(view);
  const event: TransferOffer = {
    type: 'transfer.offer',
    author: identity.publicKey,
    tool: view.tool,
    prev: current.head,
    ts: now,
    to: params.to,
    allowReshare: params.allowReshare ?? false,
    ...(params.due !== undefined ? { due: params.due } : {}),
    ...(params.since !== undefined ? { since: params.since } : {}),
  };
  const reason = validateOffer(current, view.owner, event);
  if (reason) throw new AuthoringError(reason);
  return signEvent(event, identity.secretKey);
}

/** Countersigns an offer. Refuses offers that are no longer pending, since accepting one would fork the tool. */
export function acceptTransfer(identity: Identity, view: ToolView, offer: EventId): SignedEvent<TransferAccept> {
  const pending = unforked(view).pendingOffers.find((o) => o.id === offer);
  if (!pending) throw new AuthoringError('offer-not-pending');
  if (pending.to !== identity.publicKey) throw new AuthoringError('offer-not-for-you');
  const event: TransferAccept = { type: 'transfer.accept', author: identity.publicKey, tool: view.tool, prev: offer };
  return signEvent(event, identity.secretKey);
}

/**
 * Countersigns an offer this device cannot check against the tool's history,
 * because it has not received that history yet. Used for in-person handovers,
 * where the message is kept to one code by leaving the history out.
 *
 * What is certain: who made the offer, which tool it names, and that it is
 * addressed to this user. What is taken on trust until the next sync: that
 * the records agree the giver holds the tool. If they do not, every device,
 * including this one, will later show the acceptance as not matching.
 */
export function acceptUnverified(identity: Identity, offer: SignedEvent<TransferOffer>): SignedEvent<TransferAccept> {
  if (offer.event.to !== identity.publicKey) throw new AuthoringError('offer-not-for-you');
  const event: TransferAccept = {
    type: 'transfer.accept',
    author: identity.publicKey,
    tool: offer.event.tool,
    prev: offer.id,
  };
  return signEvent(event, identity.secretKey);
}

/** Owner-only. Names every current head, so it also resolves a fork. */
export function reclaimTool(
  identity: Identity,
  view: ToolView,
  params: { outcome: OwnerReclaim['outcome']; note?: string },
  now: number,
): SignedEvent<OwnerReclaim> {
  if (identity.publicKey !== view.owner) throw new AuthoringError('reclaim-not-owner');
  if (view.needsUpdate) throw new AuthoringError('needs-update');
  const event: OwnerReclaim = {
    type: 'owner.reclaim',
    author: identity.publicKey,
    tool: view.tool,
    prev: view.branches.map((b) => b.head),
    ts: now,
    outcome: params.outcome,
    ...(params.note !== undefined ? { note: params.note } : {}),
  };
  return signEvent(event, identity.secretKey);
}

function unforked(view: ToolView): BranchState {
  if (view.needsUpdate) throw new AuthoringError('needs-update');
  if (!view.current) throw new AuthoringError('tool-forked');
  return view.current;
}
