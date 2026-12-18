import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { CIRCLE_KEY_LENGTH, circleIdOf } from './circles';
import { decodeCanonical, encodeCanonical } from './codec';
import { seal, unseal } from './envelope';
import type { CircleId, EventId, PublicKey, SignedEvent, ToolId } from './events';
import type { Identity } from './identity';
import { MAX_DISPLAY_NAME } from './schema';
import { encodeSigned, openEvent, signBytes, verifyBytes } from './sign';

/**
 * Messages are what devices hand each other, over any transport: QR, link,
 * file or (later) live connection. Two kinds:
 *
 * - invite: a circle's name and key, in the clear. Whoever sees it can join.
 * - bundle: signed events for a circle, encrypted with that circle's key.
 */
const VERSION = 1;
const KIND_INVITE = 1;
const KIND_BUNDLE = 2;

const BUNDLE_CONTEXT = utf8ToBytes('toolloop/v1/bundle');
const REQUEST_DOMAIN = utf8ToBytes('toolloop/v1/request');
const MAX_NOTE = 280;

export interface Invite {
  kind: 'invite';
  circle: CircleId;
  name: string;
  key: Uint8Array;
  events: SignedEvent[];
}

/** "Can I borrow this?" A signed message, not a log event: it changes nothing about custody. */
export interface BorrowRequest {
  tool: ToolId;
  from: PublicKey;
  ts: number;
  note?: string;
}

export interface Bundle {
  kind: 'bundle';
  circle: CircleId;
  events: SignedEvent[];
  /** The event this bundle is about, e.g. the offer to review. Absent for a plain sync. */
  focus?: EventId;
  request?: BorrowRequest;
  /** The sender's `summarize` of this circle, so the receiver can work out what the sender lacks. */
  summary?: Uint8Array;
}

export type DecodeFailure = 'malformed' | 'unsupported-version' | 'unknown-circle' | 'cannot-decrypt';
export type DecodedMessage =
  /** `dropped` counts events inside that failed verification and were discarded. */
  | { ok: true; message: Invite | Bundle; dropped: number }
  | { ok: false; reason: DecodeFailure };

export function encodeInvite(invite: { name: string; key: Uint8Array; events: SignedEvent[] }): Uint8Array {
  return encodeCanonical([VERSION, KIND_INVITE, invite.name, invite.key, invite.events.map(encodeSigned)]);
}

export function encodeBundle(
  key: Uint8Array,
  bundle: { events: SignedEvent[]; focus?: EventId; request?: Uint8Array; summary?: Uint8Array },
): Uint8Array {
  const circle = hexToBytes(circleIdOf(key));
  const inner = encodeCanonical([
    bundle.events.map(encodeSigned),
    bundle.focus ? hexToBytes(bundle.focus) : null,
    bundle.request ?? null,
    bundle.summary ?? null,
  ]);
  return encodeCanonical([VERSION, KIND_BUNDLE, circle, seal(key, inner, concatBytes(BUNDLE_CONTEXT, circle))]);
}

/** Parses untrusted message bytes. Never throws. `keyOf` supplies the key for circles this device is in. */
export function decodeMessage(bytes: Uint8Array, keyOf: (circle: CircleId) => Uint8Array | undefined): DecodedMessage {
  const malformed: DecodedMessage = { ok: false, reason: 'malformed' };
  let outer: unknown;
  try {
    outer = decodeCanonical(bytes);
  } catch {
    return malformed;
  }
  if (!Array.isArray(outer) || typeof outer[0] !== 'number') return malformed;
  if (outer[0] !== VERSION) return { ok: false, reason: 'unsupported-version' };

  if (outer[1] === KIND_INVITE) {
    const [, , name, key, wires] = outer as unknown[];
    if (outer.length !== 5 || typeof name !== 'string' || name.length === 0 || name.length > MAX_DISPLAY_NAME) {
      return malformed;
    }
    if (!(key instanceof Uint8Array) || key.length !== CIRCLE_KEY_LENGTH) return malformed;
    const opened = openAll(wires);
    if (!opened) return malformed;
    return { ok: true, message: { kind: 'invite', circle: circleIdOf(key), name, key, ...opened.kept }, dropped: opened.dropped };
  }

  if (outer[1] === KIND_BUNDLE) {
    const [, , circleBytes, sealed] = outer as unknown[];
    if (outer.length !== 4 || !(circleBytes instanceof Uint8Array) || circleBytes.length !== 16) return malformed;
    if (!(sealed instanceof Uint8Array)) return malformed;
    const circle = bytesToHex(circleBytes) as CircleId;
    const key = keyOf(circle);
    if (!key) return { ok: false, reason: 'unknown-circle' };
    const plain = unseal(key, sealed, concatBytes(BUNDLE_CONTEXT, circleBytes));
    if (!plain) return { ok: false, reason: 'cannot-decrypt' };

    let inner: unknown;
    try {
      inner = decodeCanonical(plain);
    } catch {
      return malformed;
    }
    if (!Array.isArray(inner) || inner.length !== 4) return malformed;
    const [wires, focus, requestWire, summary] = inner as unknown[];
    if (summary !== null && !(summary instanceof Uint8Array)) return malformed;
    const opened = openAll(wires);
    if (!opened) return malformed;
    if (focus !== null && !(focus instanceof Uint8Array && focus.length === 32)) return malformed;
    let request: BorrowRequest | null = null;
    if (requestWire !== null) {
      if (!(requestWire instanceof Uint8Array)) return malformed;
      request = openRequest(requestWire);
      if (!request) return malformed;
    }
    return {
      ok: true,
      message: {
        kind: 'bundle',
        circle,
        ...opened.kept,
        ...(focus ? { focus: bytesToHex(focus) as EventId } : {}),
        ...(request ? { request } : {}),
        ...(summary ? { summary } : {}),
      },
      dropped: opened.dropped,
    };
  }
  return malformed;
}

function openAll(wires: unknown): { kept: { events: SignedEvent[] }; dropped: number } | null {
  if (!Array.isArray(wires)) return null;
  const events: SignedEvent[] = [];
  let dropped = 0;
  for (const wire of wires) {
    const opened = wire instanceof Uint8Array ? openEvent(wire) : null;
    if (opened?.ok) events.push(opened.event);
    else dropped++;
  }
  return { kept: { events }, dropped };
}

export function signRequest(identity: Identity, request: { tool: ToolId; ts: number; note?: string }): Uint8Array {
  const note = request.note?.trim().slice(0, MAX_NOTE);
  const payload = encodeCanonical([
    hexToBytes(request.tool),
    hexToBytes(identity.publicKey),
    request.ts,
    note ? note : null,
  ]);
  return encodeCanonical([payload, signBytes(REQUEST_DOMAIN, payload, identity.secretKey)]);
}

/** Returns null unless the bytes are a well-formed request with a valid signature from its `from`. */
export function openRequest(wire: Uint8Array): BorrowRequest | null {
  try {
    const outer = decodeCanonical(wire);
    if (!Array.isArray(outer) || outer.length !== 2) return null;
    const [payload, sig] = outer as unknown[];
    if (!(payload instanceof Uint8Array) || !(sig instanceof Uint8Array) || sig.length !== 64) return null;
    const fields = decodeCanonical(payload);
    if (!Array.isArray(fields) || fields.length !== 4) return null;
    const [tool, from, ts, note] = fields as unknown[];
    if (!(tool instanceof Uint8Array) || tool.length !== 32) return null;
    if (!(from instanceof Uint8Array) || from.length !== 32) return null;
    if (typeof ts !== 'number' || !Number.isSafeInteger(ts) || ts < 0) return null;
    if (note !== null && (typeof note !== 'string' || note.length === 0 || note.length > MAX_NOTE)) return null;
    if (!verifyBytes(REQUEST_DOMAIN, payload, sig, from)) return null;
    return {
      tool: bytesToHex(tool) as ToolId,
      from: bytesToHex(from) as PublicKey,
      ts,
      ...(note ? { note } : {}),
    };
  } catch {
    return null;
  }
}
