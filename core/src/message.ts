import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { deflateSync, Inflate } from 'fflate';
import { CIRCLE_KEY_LENGTH, circleIdOf } from './circles';
import { decodeCanonical, encodeCanonical } from './codec';
import { seal, unseal } from './envelope';
import type { CircleId, EventId, PublicKey, SignedEvent, ToolId } from './events';
import type { Identity } from './identity';
import { MAX_CATEGORY, MAX_DISPLAY_NAME, MAX_MAKE, MAX_MODEL, MAX_NAME, MAX_NOTES } from './schema';
import { encodeSigned, openEvent, signBytes, verifyBytes } from './sign';

/**
 * Messages are what devices hand each other, over any transport: QR, link,
 * file or (later) live connection. Two kinds:
 *
 * - invite: a circle's name and key, in the clear. Whoever sees it can join.
 * - bundle: signed events for a circle, encrypted with that circle's key.
 *   Its contents are compressed first when that makes them smaller: names and
 *   notes shrink, keys and signatures do not.
 */
const VERSION = 1;
const KIND_INVITE = 1;
const KIND_BUNDLE = 2;
const KIND_BUNDLE_COMPRESSED = 3;

/** Upper bound on what a compressed bundle may expand to, so a tiny message cannot exhaust memory. */
const MAX_INFLATED_BYTES = 8 * 1024 * 1024;
const MAX_LABEL = 100;

const BUNDLE_CONTEXT = utf8ToBytes('toolloop/v1/bundle');
const REQUEST_DOMAIN = utf8ToBytes('toolloop/v1/request');
const CLAIM_DOMAIN = utf8ToBytes('toolloop/v1/claim');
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

/**
 * "I have this of yours." Sent by someone who noted down, privately, a tool
 * they borrowed from a person who was not using ToolLoop at the time, once
 * that person is. Like a borrow request it is a signed message, not a log
 * event: nothing is recorded unless the owner answers by adding the tool and
 * offering it, which the sender then accepts in the usual way.
 */
export interface LoanClaim {
  from: PublicKey;
  /** The one person this is addressed to, so it means nothing to anyone else. */
  to: PublicKey;
  ts: number;
  name: string;
  category?: string;
  make?: string;
  model?: string;
  notes?: string;
  /** When the sender says they took the tool. */
  since: number;
  due?: number;
}

export interface Bundle {
  kind: 'bundle';
  circle: CircleId;
  events: SignedEvent[];
  /** The event this bundle is about, e.g. the offer to review. Absent for a plain sync. */
  focus?: EventId;
  request?: BorrowRequest;
  claim?: LoanClaim;
  /** The sender's `summarize` of this circle, so the receiver can work out what the sender lacks. */
  summary?: Uint8Array;
  /**
   * A name for the thing in `focus`, for when the events that would name it
   * had to be left out to keep the message small. It is the sender's say-so,
   * not signed by the tool's owner.
   */
  label?: string;
  /**
   * On a reply: the receiver's summary that this message answers. It tells the
   * receiver that the sender has seen what they hold, which is how an exchange
   * that is going nowhere can be told apart from one whose replies went astray.
   */
  seen?: Uint8Array;
  /** IDs of photos the sender would like, if the receiver has them. */
  wants?: string[];
  /** Photos, as raw image bytes. Each is identified and checked by its hash, so they need no signature. */
  photos?: Uint8Array[];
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
  bundle: {
    events: SignedEvent[];
    focus?: EventId;
    request?: Uint8Array;
    summary?: Uint8Array;
    label?: string;
    wants?: string[];
    photos?: Uint8Array[];
    seen?: Uint8Array;
    claim?: Uint8Array;
  },
): Uint8Array {
  const circle = hexToBytes(circleIdOf(key));
  const inner = encodeCanonical([
    bundle.events.map(encodeSigned),
    bundle.focus ? hexToBytes(bundle.focus) : null,
    bundle.request ?? null,
    bundle.summary ?? null,
    bundle.label ? bundle.label.slice(0, MAX_LABEL) : null,
    bundle.wants?.length ? bundle.wants.map((id) => hexToBytes(id)) : null,
    bundle.photos?.length ? bundle.photos : null,
    bundle.seen ?? null,
    // Versions from before claims existed read the elements they know and see a plain sync.
    ...(bundle.claim ? [bundle.claim] : []),
  ]);
  const packed = deflateSync(inner, { level: 9 });
  const [kind, plain] = packed.length < inner.length ? [KIND_BUNDLE_COMPRESSED, packed] : [KIND_BUNDLE, inner];
  return encodeCanonical([VERSION, kind, circle, seal(key, plain, concatBytes(BUNDLE_CONTEXT, circle))]);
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

  if (outer[1] === KIND_BUNDLE || outer[1] === KIND_BUNDLE_COMPRESSED) {
    const [, , circleBytes, sealed] = outer as unknown[];
    if (outer.length !== 4 || !(circleBytes instanceof Uint8Array) || circleBytes.length !== 16) return malformed;
    if (!(sealed instanceof Uint8Array)) return malformed;
    const circle = bytesToHex(circleBytes) as CircleId;
    const key = keyOf(circle);
    if (!key) return { ok: false, reason: 'unknown-circle' };
    const unsealed = unseal(key, sealed, concatBytes(BUNDLE_CONTEXT, circleBytes));
    if (!unsealed) return { ok: false, reason: 'cannot-decrypt' };
    const plain = outer[1] === KIND_BUNDLE_COMPRESSED ? inflate(unsealed) : unsealed;
    if (!plain) return malformed;

    let inner: unknown;
    try {
      inner = decodeCanonical(plain);
    } catch {
      return malformed;
    }
    // Later versions may append further elements; this one reads the ones it knows.
    if (!Array.isArray(inner) || inner.length < 5) return malformed;
    const [wires, focus, requestWire, summary, label, wants = null, photos = null, seen = null, claimWire = null] = inner as unknown[];
    const isBytes = (value: unknown, length?: number): value is Uint8Array =>
      value instanceof Uint8Array && (length === undefined || value.length === length);
    if (wants !== null && !(Array.isArray(wants) && wants.every((w) => isBytes(w, 32)))) return malformed;
    if (photos !== null && !(Array.isArray(photos) && photos.every((p) => isBytes(p)))) return malformed;
    if (seen !== null && !isBytes(seen)) return malformed;
    if (summary !== null && !(summary instanceof Uint8Array)) return malformed;
    if (label !== null && (typeof label !== 'string' || label.length === 0 || label.length > MAX_LABEL)) return malformed;
    const opened = openAll(wires);
    if (!opened) return malformed;
    if (focus !== null && !(focus instanceof Uint8Array && focus.length === 32)) return malformed;
    let request: BorrowRequest | null = null;
    if (requestWire !== null) {
      if (!(requestWire instanceof Uint8Array)) return malformed;
      request = openRequest(requestWire);
      if (!request) return malformed;
    }
    let claim: LoanClaim | null = null;
    if (claimWire !== null) {
      if (!(claimWire instanceof Uint8Array)) return malformed;
      claim = openClaim(claimWire);
      if (!claim) return malformed;
    }
    return {
      ok: true,
      message: {
        kind: 'bundle',
        circle,
        ...opened.kept,
        ...(focus ? { focus: bytesToHex(focus) as EventId } : {}),
        ...(request ? { request } : {}),
        ...(claim ? { claim } : {}),
        ...(summary ? { summary } : {}),
        ...(label ? { label } : {}),
        ...(wants ? { wants: (wants as Uint8Array[]).map((w) => bytesToHex(w)) } : {}),
        ...(photos ? { photos: photos as Uint8Array[] } : {}),
        ...(seen ? { seen } : {}),
      },
      dropped: opened.dropped,
    };
  }
  return malformed;
}

/** Decompresses, giving up (null) on bad data or on output larger than any real bundle. */
function inflate(packed: Uint8Array): Uint8Array | null {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const stream = new Inflate((chunk) => {
      total += chunk.length;
      if (total > MAX_INFLATED_BYTES) throw new Error('too large');
      chunks.push(chunk);
    });
    stream.push(packed, true);
  } catch {
    return null;
  }
  return concatBytes(...chunks);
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

export function signClaim(identity: Identity, claim: Omit<LoanClaim, 'from'>): Uint8Array {
  const payload = encodeCanonical([
    hexToBytes(identity.publicKey),
    hexToBytes(claim.to),
    claim.ts,
    claim.name,
    claim.category ?? null,
    claim.make ?? null,
    claim.model ?? null,
    claim.notes ?? null,
    claim.since,
    claim.due ?? null,
  ]);
  const wire = encodeCanonical([payload, signBytes(CLAIM_DOMAIN, payload, identity.secretKey)]);
  if (!openClaim(wire)) throw new Error('claim details are out of range');
  return wire;
}

/** Returns null unless the bytes are a well-formed claim with a valid signature from its `from`. */
export function openClaim(wire: Uint8Array): LoanClaim | null {
  try {
    const outer = decodeCanonical(wire);
    if (!Array.isArray(outer) || outer.length !== 2) return null;
    const [payload, sig] = outer as unknown[];
    if (!(payload instanceof Uint8Array) || !(sig instanceof Uint8Array) || sig.length !== 64) return null;
    const fields = decodeCanonical(payload);
    if (!Array.isArray(fields) || fields.length !== 10) return null;
    const [from, to, ts, name, category, make, model, notes, since, due] = fields as unknown[];
    const key = (value: unknown): value is Uint8Array => value instanceof Uint8Array && value.length === 32;
    const time = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    const text = (value: unknown, max: number): value is string =>
      typeof value === 'string' && value.length > 0 && value.length <= max;
    const optional = (value: unknown, max: number): value is string | null => value === null || text(value, max);
    if (!key(from) || !key(to) || !time(ts) || !time(since) || !(due === null || time(due))) return null;
    if (!text(name, MAX_NAME) || !optional(category, MAX_CATEGORY) || !optional(make, MAX_MAKE)) return null;
    if (!optional(model, MAX_MODEL) || !optional(notes, MAX_NOTES)) return null;
    if (!verifyBytes(CLAIM_DOMAIN, payload, sig, from)) return null;
    return {
      from: bytesToHex(from) as PublicKey,
      to: bytesToHex(to) as PublicKey,
      ts,
      name,
      ...(category ? { category } : {}),
      ...(make ? { make } : {}),
      ...(model ? { model } : {}),
      ...(notes ? { notes } : {}),
      since,
      ...(due !== null ? { due } : {}),
    };
  } catch {
    return null;
  }
}
