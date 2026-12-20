import { createTool } from '../src/author';
import type { EventId, OwnerReclaim, SignedEvent, ToolId, TransferAccept, TransferOffer } from '../src/events';
import { identityFromSecret, type Identity } from '../src/identity';
import { EventLog } from '../src/log';
import type { ToolView } from '../src/reducer';
import { ed25519 } from '@noble/curves/ed25519.js';
import { concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { decodeCanonical, encodeCanonical } from '../src/codec';
import { encodePayload } from '../src/schema';
import { encodeSigned, openEvent, signEvent } from '../src/sign';

const fixed = (byte: number): Identity => identityFromSecret(new Uint8Array(32).fill(byte));

export const alice = fixed(1);
export const bob = fixed(2);
export const carol = fixed(3);
export const dave = fixed(4);

/**
 * Scenario builder. Its offer/accept/reclaim methods sign whatever they are
 * told to without the authoring guards, so tests can produce invalid events.
 */
export class World {
  log = new EventLog();
  private clock = 1_000;

  now(): number {
    return (this.clock += 1_000);
  }

  add<E extends SignedEvent>(event: E): E {
    this.log.add(event);
    return event;
  }

  tool(owner: Identity, name = 'Drill'): ToolId {
    return this.add(createTool(owner, { name }, { now: this.now() })).id;
  }

  view(tool: ToolId): ToolView {
    const view = this.log.view(tool);
    if (!view) throw new Error('unknown tool');
    return view;
  }

  head(tool: ToolId): EventId {
    const { current } = this.view(tool);
    if (!current) throw new Error('tool is forked');
    return current.head;
  }

  offer(
    from: Identity,
    tool: ToolId,
    to: Identity,
    opts: { due?: number; since?: number; allowReshare?: boolean; prev?: EventId } = {},
  ): SignedEvent<TransferOffer> {
    const event: TransferOffer = {
      type: 'transfer.offer',
      author: from.publicKey,
      tool,
      prev: opts.prev ?? this.head(tool),
      ts: this.now(),
      to: to.publicKey,
      allowReshare: opts.allowReshare ?? false,
      ...(opts.due !== undefined ? { due: opts.due } : {}),
      ...(opts.since !== undefined ? { since: opts.since } : {}),
    };
    return this.add(signEvent(event, from.secretKey));
  }

  accept(who: Identity, tool: ToolId, prev: EventId): SignedEvent<TransferAccept> {
    const event: TransferAccept = { type: 'transfer.accept', author: who.publicKey, tool, prev };
    return this.add(signEvent(event, who.secretKey));
  }

  lend(
    from: Identity,
    tool: ToolId,
    to: Identity,
    opts: { due?: number; since?: number; allowReshare?: boolean; prev?: EventId } = {},
  ): SignedEvent<TransferAccept> {
    return this.accept(to, tool, this.offer(from, tool, to, opts).id);
  }

  reclaim(
    who: Identity,
    tool: ToolId,
    outcome: OwnerReclaim['outcome'] = 'returned',
    prev?: EventId[],
  ): SignedEvent<OwnerReclaim> {
    const event: OwnerReclaim = {
      type: 'owner.reclaim',
      author: who.publicKey,
      tool,
      prev: prev ?? this.view(tool).branches.map((b) => b.head),
      ts: this.now(),
      outcome,
    };
    return this.add(signEvent(event, who.secretKey));
  }
}

/**
 * Signs arbitrary fields as an event, the way a later version of the app
 * might. Given an existing event, starts from its fields.
 */
export function fromTheFuture(
  author: Identity,
  change: (fields: Map<number, unknown>) => void,
  base?: SignedEvent,
): SignedEvent {
  const fields = base
    ? (decodeCanonical(encodePayload(base.event)) as Map<number, unknown>)
    : new Map<number, unknown>([[0, 1], [2, hexToBytes(author.publicKey)]]);
  change(fields);
  const payload = encodeCanonical(fields);
  const sig = ed25519.sign(concatBytes(utf8ToBytes('toolloop/v1/event'), payload), author.secretKey);
  const opened = openEvent(encodeCanonical([payload, sig]));
  if (!opened.ok) throw new Error(`could not build future event: ${opened.reason}`);
  return opened.event;
}

export { encodeSigned };

export function reasonFor(view: ToolView, id: EventId): string | undefined {
  return view.rejected.find((r) => r.id === id)?.reason;
}
