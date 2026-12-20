import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { decodeCanonical, encodeCanonical } from './codec';
import type { CircleId, EventId, ExtraFields, LogEvent, PublicKey, ToolId, UnknownEvent } from './events';

export class SchemaError extends Error {}

/**
 * Version of the envelope: the six fields every event shares (keys 0 to 5).
 * It changes only if those change, which should be never. Everything else
 * evolves under the odd/even rule below without a version bump.
 */
export const FORMAT_VERSION = 1;

/**
 * Wire keys. Integers keep payloads small. Never renumber: that changes every event ID.
 *
 * Compatibility rule for anything added after key 18, borrowed from the
 * Lightning Network ("it's OK to be odd"):
 *
 * - an ODD key or event-type code is safe to ignore. A version that does not
 *   know it keeps the event, passes it on, and carries on.
 * - an EVEN key or event-type code must be understood. A version that does
 *   not know it keeps and passes on the event but must not act on that tool,
 *   because guessing would make devices disagree about who holds it.
 *
 * So: descriptive additions get odd numbers; anything that affects custody
 * gets an even one. Keys 0 to 18 and type codes 1 to 7 predate the rule and
 * are simply "known".
 */
const K = {
  v: 0,
  type: 1,
  author: 2,
  tool: 3,
  prev: 4,
  ts: 5,
  nonce: 6,
  name: 7,
  category: 8,
  notes: 9,
  photo: 10,
  to: 11,
  due: 12,
  allowReshare: 13,
  outcome: 14,
  note: 15,
  rev: 16,
  listing: 17,
  circle: 18,
  make: 19,
  model: 21,
  pushEndpoint: 23,
  pushKey: 25,
  pushAuth: 27,
  since: 29,
} as const;

const KNOWN_KEYS: ReadonlySet<number> = new Set(Object.values(K));
/** The envelope: present in the same place in every event, known or not. */
const ENVELOPE_KEYS: ReadonlySet<number> = new Set([K.v, K.type, K.author, K.tool, K.prev, K.ts]);

const TYPE_CODES = {
  'tool.created': 1,
  'transfer.offer': 2,
  'transfer.accept': 3,
  'owner.reclaim': 4,
  'tool.updated': 5,
  'profile.updated': 6,
  'circle.joined': 7,
  // Odd, so versions from before notifications existed keep it, pass it on, and ignore it.
  'push.updated': 9,
} as const;
const LISTING_CODES = { listed: 1, paused: 2, retired: 3 } as const;
const OUTCOME_CODES = { returned: 1, lost: 2 } as const;

export const MAX_NAME = 100;
export const MAX_CATEGORY = 40;
export const MAX_NOTES = 500;
export const MAX_MAKE = 40;
export const MAX_MODEL = 60;
export const MAX_DISPLAY_NAME = 40;
const MAX_ENDPOINT = 1024;

/**
 * Largest payload accepted. Comfortably above any event this version can
 * produce, and the bound on how much anyone can make others store by adding
 * fields old versions will keep but not read.
 */
export const MAX_PAYLOAD_BYTES = 4096;

/** Encodes and validates. Throws SchemaError rather than produce bytes `decodePayload` would refuse. */
export function encodePayload(event: LogEvent): Uint8Array {
  if (event.type === 'unknown') throw new SchemaError('cannot write an event this version does not understand');
  const f = new Map<number, unknown>([
    [K.v, FORMAT_VERSION],
    [K.type, TYPE_CODES[event.type]],
    [K.author, bytes(event.author)],
  ]);
  const optional = (key: number, value: unknown) => {
    if (value !== undefined) f.set(key, value);
  };
  switch (event.type) {
    case 'tool.created':
      f.set(K.ts, event.ts);
      f.set(K.nonce, bytes(event.nonce));
      f.set(K.name, event.name);
      optional(K.category, event.category);
      optional(K.notes, event.notes);
      optional(K.photo, event.photo === undefined ? undefined : bytes(event.photo));
      optional(K.make, event.make);
      optional(K.model, event.model);
      break;
    case 'transfer.offer':
      f.set(K.tool, bytes(event.tool));
      f.set(K.prev, bytes(event.prev));
      f.set(K.ts, event.ts);
      f.set(K.to, bytes(event.to));
      optional(K.due, event.due);
      optional(K.since, event.since);
      // Present only when true, so there is one encoding for "false".
      if (event.allowReshare) f.set(K.allowReshare, true);
      break;
    case 'transfer.accept':
      f.set(K.tool, bytes(event.tool));
      f.set(K.prev, bytes(event.prev));
      break;
    case 'owner.reclaim':
      f.set(K.tool, bytes(event.tool));
      f.set(K.prev, [...new Set(event.prev)].sort().map(bytes));
      f.set(K.ts, event.ts);
      f.set(K.outcome, OUTCOME_CODES[event.outcome]);
      optional(K.note, event.note);
      break;
    case 'tool.updated':
      f.set(K.tool, bytes(event.tool));
      f.set(K.ts, event.ts);
      f.set(K.rev, event.rev);
      f.set(K.name, event.name);
      optional(K.category, event.category);
      optional(K.notes, event.notes);
      optional(K.photo, event.photo === undefined ? undefined : bytes(event.photo));
      optional(K.make, event.make);
      optional(K.model, event.model);
      f.set(K.listing, LISTING_CODES[event.listing]);
      break;
    case 'profile.updated':
      f.set(K.ts, event.ts);
      f.set(K.rev, event.rev);
      f.set(K.name, event.name);
      break;
    case 'circle.joined':
      f.set(K.circle, bytes(event.circle));
      f.set(K.ts, event.ts);
      break;
    case 'push.updated':
      f.set(K.ts, event.ts);
      f.set(K.rev, event.rev);
      if (event.target) {
        f.set(K.pushEndpoint, event.target.endpoint);
        f.set(K.pushKey, bytes(event.target.p256dh));
        f.set(K.pushAuth, bytes(event.target.auth));
      }
      break;
  }
  const encoded = encodeCanonical(f);
  decodePayload(encoded);
  return encoded;
}

export function decodePayload(payload: Uint8Array): LogEvent {
  if (payload.length > MAX_PAYLOAD_BYTES) throw new SchemaError('payload too large');
  let raw: unknown;
  try {
    raw = decodeCanonical(payload);
  } catch (cause) {
    throw new SchemaError('payload is not canonical CBOR', { cause });
  }
  if (!(raw instanceof Map)) throw new SchemaError('payload is not a map');
  for (const key of raw.keys()) {
    if (typeof key !== 'number' || !Number.isSafeInteger(key) || key < 0) {
      throw new SchemaError(`field key ${String(key)} is not a non-negative integer`);
    }
  }
  const r = new Fields(raw as Map<number, unknown>);

  if (r.uint(K.v) !== FORMAT_VERSION) throw new SchemaError('unsupported version');
  const code = r.uint(K.type);
  const author = r.hex(K.author, 32) as PublicKey;
  const known = decodeKnown(code, author, r);

  // A field this version defines, sitting in a kind of event that should not have it, is simply wrong.
  const leftover = r.unread();
  for (const key of leftover) {
    if (known && KNOWN_KEYS.has(key)) throw new SchemaError(`unexpected field ${key}`);
  }
  const mustUnderstand = leftover.some((key) => !KNOWN_KEYS.has(key) && key % 2 === 0);

  if (known && !mustUnderstand) {
    if (leftover.length > 0) known.extra = displayable(raw as Map<number, unknown>, leftover);
    return known;
  }
  return unknownEvent(raw as Map<number, unknown>, code, author, known ? true : code % 2 === 0);
}

/** Decodes the kinds of event this version knows. Returns undefined for any other type code. */
function decodeKnown(code: number, author: PublicKey, r: Fields): Exclude<LogEvent, UnknownEvent> | undefined {
  switch (code) {
    case TYPE_CODES['tool.created']:
      return {
        type: 'tool.created',
        author,
        ts: r.uint(K.ts),
        nonce: r.hex(K.nonce, 16),
        name: r.text(K.name, MAX_NAME),
        ...r.opt('category', K.category, () => r.text(K.category, MAX_CATEGORY)),
        ...r.opt('make', K.make, () => r.text(K.make, MAX_MAKE)),
        ...r.opt('model', K.model, () => r.text(K.model, MAX_MODEL)),
        ...r.opt('notes', K.notes, () => r.text(K.notes, MAX_NOTES)),
        ...r.opt('photo', K.photo, () => r.hex(K.photo, 32)),
      };
    case TYPE_CODES['transfer.offer']:
      return {
        type: 'transfer.offer',
        author,
        tool: r.hex(K.tool, 32) as EventId,
        prev: r.hex(K.prev, 32) as EventId,
        ts: r.uint(K.ts),
        to: r.hex(K.to, 32) as PublicKey,
        ...r.opt('due', K.due, () => r.uint(K.due)),
        ...r.opt('since', K.since, () => r.uint(K.since)),
        allowReshare: r.flag(K.allowReshare),
      };
    case TYPE_CODES['transfer.accept']:
      return {
        type: 'transfer.accept',
        author,
        tool: r.hex(K.tool, 32) as EventId,
        prev: r.hex(K.prev, 32) as EventId,
      };
    case TYPE_CODES['owner.reclaim']:
      return {
        type: 'owner.reclaim',
        author,
        tool: r.hex(K.tool, 32) as EventId,
        prev: r.idList(K.prev),
        ts: r.uint(K.ts),
        outcome: r.code(K.outcome, OUTCOME_CODES),
        ...r.opt('note', K.note, () => r.text(K.note, MAX_NOTES)),
      };
    case TYPE_CODES['tool.updated']:
      return {
        type: 'tool.updated',
        author,
        tool: r.hex(K.tool, 32) as EventId,
        ts: r.uint(K.ts),
        rev: r.uint(K.rev) || r.fail(K.rev, 'expected a revision of 1 or more'),
        name: r.text(K.name, MAX_NAME),
        ...r.opt('category', K.category, () => r.text(K.category, MAX_CATEGORY)),
        ...r.opt('make', K.make, () => r.text(K.make, MAX_MAKE)),
        ...r.opt('model', K.model, () => r.text(K.model, MAX_MODEL)),
        ...r.opt('notes', K.notes, () => r.text(K.notes, MAX_NOTES)),
        ...r.opt('photo', K.photo, () => r.hex(K.photo, 32)),
        listing: r.code(K.listing, LISTING_CODES),
      };
    case TYPE_CODES['profile.updated']:
      return {
        type: 'profile.updated',
        author,
        ts: r.uint(K.ts),
        rev: r.uint(K.rev) || r.fail(K.rev, 'expected a revision of 1 or more'),
        name: r.text(K.name, MAX_DISPLAY_NAME),
      };
    case TYPE_CODES['circle.joined']:
      return { type: 'circle.joined', author, circle: r.hex(K.circle, 16) as CircleId, ts: r.uint(K.ts) };
    case TYPE_CODES['push.updated']: {
      const base = {
        type: 'push.updated' as const,
        author,
        ts: r.uint(K.ts),
        rev: r.uint(K.rev) || r.fail(K.rev, 'expected a revision of 1 or more'),
      };
      // The three parts of a subscription are useless apart, so they come together or not at all.
      if (!r.has(K.pushEndpoint) && !r.has(K.pushKey) && !r.has(K.pushAuth)) return base;
      const endpoint = r.text(K.pushEndpoint, MAX_ENDPOINT);
      if (!/^https:\/\/[^\s/]+\//.test(endpoint)) r.fail(K.pushEndpoint, 'expected an https address');
      return { ...base, target: { endpoint, p256dh: r.hex(K.pushKey, 65), auth: r.hex(K.pushAuth, 16) } };
    }
    default:
      return undefined;
  }
}

/**
 * Reads only the envelope of an event this version cannot interpret, so it can
 * still be filed under its tool and placed in its chain.
 */
function unknownEvent(raw: Map<number, unknown>, code: number, author: PublicKey, critical: boolean): UnknownEvent {
  const r = new Fields(raw);
  const prev = raw.get(K.prev);
  return {
    type: 'unknown',
    author,
    code,
    critical,
    ...r.opt('tool', K.tool, () => r.hex(K.tool, 32) as ToolId),
    ...r.opt('prev', K.prev, () => (Array.isArray(prev) ? r.idList(K.prev) : [r.hex(K.prev, 32) as EventId])),
    ...r.opt('ts', K.ts, () => r.uint(K.ts)),
    fields: displayable(raw, [...raw.keys()].filter((key) => !ENVELOPE_KEYS.has(key))),
  };
}

/** The given fields as plain JSON-style values, for showing to a person. */
function displayable(raw: Map<number, unknown>, keys: number[]): ExtraFields {
  const plain = (value: unknown): unknown => {
    if (value instanceof Uint8Array) return bytesToHex(value);
    if (Array.isArray(value)) return value.map(plain);
    if (value instanceof Map) return Object.fromEntries([...value].map(([k, v]) => [String(k), plain(v)]));
    return value;
  };
  return Object.fromEntries(keys.sort((a, b) => a - b).map((key) => [String(key), plain(raw.get(key))]));
}

/** Typed access to a decoded map that also tracks which keys were read, so the rest can be examined. */
class Fields {
  private readonly seen = new Set<number>();
  constructor(private readonly map: Map<number, unknown>) {}

  raw(key: number): unknown {
    this.seen.add(key);
    return this.map.get(key);
  }

  has(key: number): boolean {
    return this.map.has(key);
  }

  /** Keys present in the event that nothing has read. */
  unread(): number[] {
    return [...this.map.keys()].filter((key) => !this.seen.has(key));
  }

  fail(key: number, message: string): never {
    throw new SchemaError(`field ${key}: ${message}`);
  }

  uint(key: number): number {
    const v = this.raw(key);
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) this.fail(key, 'expected a non-negative integer');
    return v;
  }

  text(key: number, max: number): string {
    const v = this.raw(key);
    if (typeof v !== 'string' || v.length === 0 || v.length > max) this.fail(key, `expected 1-${max} characters`);
    return v;
  }

  hex(key: number, length: number): string {
    return this.bytesToHex(key, this.raw(key), length);
  }

  code<T extends string>(key: number, codes: Record<T, number>): T {
    const v = this.raw(key);
    for (const name in codes) if (codes[name] === v) return name;
    return this.fail(key, 'unknown code');
  }

  /** Absent means false; the only value allowed on the wire is `true`. */
  flag(key: number): boolean {
    const v = this.raw(key);
    if (v !== undefined && v !== true) this.fail(key, 'expected true or absent');
    return v === true;
  }

  idList(key: number): EventId[] {
    const v = this.raw(key);
    if (!Array.isArray(v) || v.length === 0) this.fail(key, 'expected a non-empty list');
    const ids = v.map((item) => this.bytesToHex(key, item, 32) as EventId);
    if (ids.some((id, i) => i > 0 && ids[i - 1]! >= id)) this.fail(key, 'expected sorted, unique ids');
    return ids;
  }

  opt<N extends string, T>(name: N, key: number, read: () => T): { [P in N]?: T } {
    return (this.map.has(key) ? { [name]: read() } : {}) as { [P in N]?: T };
  }

  private bytesToHex(key: number, v: unknown, length: number): string {
    if (!(v instanceof Uint8Array) || v.length !== length) this.fail(key, `expected ${length} bytes`);
    return bytesToHex(v);
  }
}

function bytes(hex: string): Uint8Array {
  try {
    return hexToBytes(hex);
  } catch (cause) {
    throw new SchemaError('invalid hex', { cause });
  }
}
