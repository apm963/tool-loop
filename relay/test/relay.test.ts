import { gcm } from '@noble/ciphers/aes.js';
import { p256 } from '@noble/curves/nist.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { createHandler, MAX_PAYLOAD_BYTES, parsePush, selfProvisionedKeys } from '../src/handler.mjs';
import { encryptPayload, generateVapidKeys, vapidAuthorization } from '../src/webpush.mjs';

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'));

/** A device's side of a push subscription, as a browser would hold it. */
function device() {
  const secretKey = p256.utils.randomSecretKey();
  return { secretKey, p256dh: p256.getPublicKey(secretKey, false), auth: crypto.getRandomValues(new Uint8Array(16)) };
}

/**
 * Decrypts a push message the way a browser does, written from the standard
 * (RFC 8291) with a different cryptography library than the relay uses, so
 * that the two agreeing means something.
 */
function receive(body: Uint8Array, d: ReturnType<typeof device>): Uint8Array {
  const salt = body.subarray(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
  const keyLength = body[20]!;
  const senderPublic = body.subarray(21, 21 + keyLength);
  const sealed = body.subarray(21 + keyLength);
  expect(recordSize).toBeGreaterThanOrEqual(sealed.length);
  expect(keyLength).toBe(65);

  const shared = p256.getSharedSecret(d.secretKey, senderPublic, false).subarray(1, 33);
  const inputKey = hkdf(sha256, shared, d.auth, concatBytes(utf8ToBytes('WebPush: info\0'), d.p256dh, senderPublic), 32);
  const key = hkdf(sha256, inputKey, salt, utf8ToBytes('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(sha256, inputKey, salt, utf8ToBytes('Content-Encoding: nonce\0'), 12);
  const record = gcm(key, nonce).decrypt(sealed);
  // Strip any zero padding, then the 0x02 that marks the last record.
  let end = record.length;
  while (record[end - 1] === 0) end--;
  expect(record[end - 1]).toBe(2);
  return record.subarray(0, end - 1);
}

const endpoint = 'https://fcm.googleapis.com/fcm/send/abc:123';
const target = (d = device()) => ({ kind: 'webpush', endpoint, p256dh: b64url(d.p256dh), auth: b64url(d.auth) });
const payload = b64url(utf8ToBytes('already encrypted by the sender'));

describe('web push encryption', () => {
  it('produces a message the subscribed device, and only it, can decrypt', () => {
    const d = device();
    const message = utf8ToBytes('hello from the relay');
    const body = new Uint8Array(encryptPayload({ p256dh: d.p256dh, auth: d.auth, payload: message }));
    expect(receive(body, d)).toEqual(message);
    expect(() => receive(body, { ...d, auth: new Uint8Array(16) })).toThrow();
    expect(() => receive(body, { ...device(), p256dh: d.p256dh })).toThrow();
  });

  it('uses a fresh key and salt every time, and handles the largest payload', () => {
    const d = device();
    const message = crypto.getRandomValues(new Uint8Array(MAX_PAYLOAD_BYTES));
    const a = encryptPayload({ p256dh: d.p256dh, auth: d.auth, payload: message });
    const b = encryptPayload({ p256dh: d.p256dh, auth: d.auth, payload: message });
    expect(a.equals(b)).toBe(false);
    expect(receive(new Uint8Array(a), d)).toEqual(message);
    // Within what push services accept.
    expect(a.length).toBeLessThanOrEqual(4096);
  });
});

describe('VAPID', () => {
  it('signs a short-lived token naming the push service, verifiable with the public key', () => {
    const keys = generateVapidKeys();
    const now = 1_800_000_000_000;
    const header = vapidAuthorization({ endpoint, subject: 'https://example.org/contact', keys, now });
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
    if (!match) throw new Error(`unexpected header: ${header}`);
    const [, head, claims, signature, key] = match as unknown as [string, string, string, string, string];

    expect(key).toBe(keys.publicKey);
    expect(unb64(key)).toHaveLength(65);
    expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: now / 1000 + 12 * 60 * 60,
      sub: 'https://example.org/contact',
    });
    // Push services allow at most 24 hours.
    expect(unb64(signature)).toHaveLength(64);
    expect(p256.verify(unb64(signature), utf8ToBytes(`${head}.${claims}`), unb64(key), { lowS: false })).toBe(true);
  });
});

describe('request validation', () => {
  const ok = { target: target(), payload };

  it('accepts a well-formed request, defaulting to a week and normal urgency', () => {
    expect(parsePush(ok)).toMatchObject({ endpoint, host: 'fcm.googleapis.com', ttl: 604800, urgency: 'normal' });
  });

  it.each([
    'https://fcm.googleapis.com/fcm/send/x',
    'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://web.push.apple.com/QGx',
    'https://wns2-by3p.notify.windows.com/w/?token=x',
  ])('allows the push service at %s', (url) => {
    expect(typeof parsePush({ ...ok, target: { ...ok.target, endpoint: url } })).toBe('object');
  });

  it.each([
    ['another site', 'https://example.com/hook'],
    ['a lookalike host', 'https://fcm.googleapis.com.evil.example/x'],
    ['a host that merely ends similarly', 'https://evilpush.apple.com.example/x'],
    ['an internal address', 'https://169.254.169.254/latest/meta-data/'],
    ['plain http', 'http://fcm.googleapis.com/fcm/send/x'],
    ['a non-standard port', 'https://fcm.googleapis.com:8443/x'],
    ['embedded credentials', 'https://user:pass@fcm.googleapis.com/x'],
    ['not a URL', 'fcm.googleapis.com'],
  ])('refuses to send to %s', (_name, url) => {
    expect(typeof parsePush({ ...ok, target: { ...ok.target, endpoint: url } })).toBe('string');
  });

  it.each<[string, unknown]>([
    ['a non-object', 'hello'],
    ['null', null],
    ['no target', { payload }],
    ['an unknown kind of target', { ...ok, target: { ...ok.target, kind: 'apns' } }],
    ['a short public key', { ...ok, target: { ...ok.target, p256dh: b64url(new Uint8Array(33)) } }],
    ['a compressed public key', { ...ok, target: { ...ok.target, p256dh: b64url(new Uint8Array(65).fill(2)) } }],
    ['a short auth secret', { ...ok, target: { ...ok.target, auth: b64url(new Uint8Array(8)) } }],
    ['keys that are not base64url', { ...ok, target: { ...ok.target, auth: '!!!' } }],
    ['an empty payload', { ...ok, payload: '' }],
    ['an oversized payload', { ...ok, payload: b64url(new Uint8Array(MAX_PAYLOAD_BYTES + 1)) }],
    ['a payload that is not a string', { ...ok, payload: 5 }],
    ['a negative lifetime', { ...ok, ttl: -1 }],
    ['a lifetime over four weeks', { ...ok, ttl: 29 * 24 * 60 * 60 }],
    ['a fractional lifetime', { ...ok, ttl: 1.5 }],
    ['an unknown urgency', { ...ok, urgency: 'panic' }],
  ])('rejects %s', (_name, body) => {
    expect(typeof parsePush(body)).toBe('string');
  });
});

describe('handler', () => {
  const keys = generateVapidKeys();
  const post = (body: unknown, extra: Record<string, unknown> = {}) => ({
    requestContext: { http: { method: 'POST' } },
    rawPath: '/push',
    body: JSON.stringify(body),
    ...extra,
  });

  function relay(respond: (url: string, init: RequestInit) => Response | Promise<Response> = () => new Response(null, { status: 201 })) {
    const sent: { url: string; init: RequestInit }[] = [];
    const logged: Record<string, unknown>[] = [];
    const handler = createHandler({
      loadKeys: async () => keys,
      fetch: (async (url: string, init: RequestInit) => {
        sent.push({ url, init });
        return respond(url, init);
      }) as typeof fetch,
      now: () => 1_800_000_000_000,
      subject: 'https://example.org/contact',
      log: (entry) => logged.push(entry),
    });
    return { handler, sent, logged };
  }

  it('hands out the public key', async () => {
    const { handler } = relay();
    const response = await handler({ requestContext: { http: { method: 'GET' } }, rawPath: '/key' });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ key: keys.publicKey });
  });

  it('forwards an encrypted, signed message that the device can read', async () => {
    const d = device();
    const { handler, sent, logged } = relay();
    const response = await handler(post({ target: target(d), payload, ttl: 3600, urgency: 'high' }));
    expect(response.statusCode).toBe(202);
    expect(JSON.parse(response.body)).toEqual({ ok: true });

    expect(sent).toHaveLength(1);
    const { url, init } = sent[0]!;
    const headers = init.headers as Record<string, string>;
    expect(url).toBe(endpoint);
    expect(init.method).toBe('POST');
    expect(headers).toMatchObject({ 'content-encoding': 'aes128gcm', ttl: '3600', urgency: 'high' });
    expect(headers.authorization).toMatch(/^vapid t=.+, k=/);
    expect(init.redirect).toBe('error');
    expect(receive(new Uint8Array(init.body as Buffer), d)).toEqual(unb64(payload));

    // Nothing identifying is logged: no address, keys or content.
    expect(logged).toEqual([{ host: 'fcm.googleapis.com', result: 201 }]);
    expect(JSON.stringify(logged)).not.toContain('abc:123');
  });

  it('reads a base64-encoded request body', async () => {
    const { handler, sent } = relay();
    const body = Buffer.from(JSON.stringify({ target: target(), payload })).toString('base64');
    const response = await handler({ requestContext: { http: { method: 'POST' } }, rawPath: '/push', body, isBase64Encoded: true });
    expect(response.statusCode).toBe(202);
    expect(sent).toHaveLength(1);
  });

  it.each([
    [404, 200, { ok: false, gone: true }],
    [410, 200, { ok: false, gone: true }],
    [413, 413, { ok: false }],
    [429, 429, { ok: false }],
    [403, 502, { ok: false, status: 403 }],
    [500, 502, { ok: false, status: 500 }],
  ])('reports a push service answering %i', async (upstream, status, body) => {
    const { handler } = relay(() => new Response(null, { status: upstream }));
    const response = await handler(post({ target: target(), payload }));
    expect(response.statusCode).toBe(status);
    expect(JSON.parse(response.body)).toEqual(body);
  });

  it('reports a push service that cannot be reached', async () => {
    const { handler, logged } = relay(() => {
      throw new Error('network down');
    });
    const response = await handler(post({ target: target(), payload }));
    expect(response.statusCode).toBe(502);
    expect(logged).toEqual([{ host: 'fcm.googleapis.com', result: 'unreachable' }]);
  });

  it('rejects bad requests without contacting anyone', async () => {
    const { handler, sent } = relay();
    expect((await handler(post({ target: { ...target(), endpoint: 'https://example.com/x' }, payload }))).statusCode).toBe(400);
    expect((await handler({ ...post({}), body: '{not json' })).statusCode).toBe(400);
    expect((await handler({ ...post({}), body: null })).statusCode).toBe(400);
    expect((await handler({ requestContext: { http: { method: 'GET' } }, rawPath: '/push' })).statusCode).toBe(404);
    expect((await handler({ requestContext: { http: { method: 'POST' } }, rawPath: '/elsewhere', body: '{}' })).statusCode).toBe(404);
    expect((await handler({})).statusCode).toBe(404);
    expect(sent).toEqual([]);
  });
});

describe('signing key', () => {
  function parameterStore(initial: string | null = null) {
    let value = initial;
    const calls = { read: 0, create: 0, generate: 0 };
    return {
      calls,
      value: () => value,
      store: {
        read: async () => (calls.read++, value),
        create: async (v: string) => {
          calls.create++;
          if (value !== null) return false;
          value = v;
          return true;
        },
        generate: () => (calls.generate++, generateVapidKeys()),
      },
    };
  }

  it('is created on first use, stored, and then reused', async () => {
    const params = parameterStore();
    const load = selfProvisionedKeys(params.store);
    const first = await load();
    expect(JSON.parse(params.value()!)).toEqual(first);
    expect(await load()).toBe(first);
    expect(params.calls).toEqual({ read: 1, create: 1, generate: 1 });

    // A fresh copy of the function reads the stored key rather than making another.
    const again = await selfProvisionedKeys(params.store)();
    expect(again).toEqual(first);
    expect(params.calls.generate).toBe(1);
  });

  it('adopts the stored key when another copy of the function creates one first', async () => {
    const winner = generateVapidKeys();
    let stored: string | null = null;
    const load = selfProvisionedKeys({
      read: async () => stored,
      create: async () => {
        stored = JSON.stringify(winner); // someone else got there in between
        return false;
      },
      generate: generateVapidKeys,
    });
    expect(await load()).toEqual(winner);
  });

  it('fails cleanly, and tries again later, if the store is unavailable', async () => {
    let broken = true;
    const params = parameterStore();
    const load = selfProvisionedKeys({
      ...params.store,
      read: async () => {
        if (broken) throw new Error('throttled');
        return params.store.read();
      },
    });
    await expect(load()).rejects.toThrow('throttled');
    broken = false;
    expect((await load()).publicKey).toMatch(/^[\w-]{87}$/);
  });

  it('reports the impossible case of a key that can neither be created nor read', async () => {
    const load = selfProvisionedKeys({ read: async () => null, create: async () => false, generate: generateVapidKeys });
    await expect(load()).rejects.toThrow(/neither/);
  });
});
