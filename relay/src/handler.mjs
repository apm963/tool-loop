// The relay: takes an already-encrypted message and a device's push
// subscription, and hands the message to that device's push service. It keeps
// nothing, and cannot read what it carries.
import { encryptPayload, vapidAuthorization } from './webpush.mjs';

/**
 * The push services of the browsers ToolLoop runs in. Requests go nowhere
 * else, so the relay cannot be used to reach arbitrary addresses.
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge on Android, and other Chromium browsers
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^[a-z0-9-]+\.push\.apple\.com$/, // Safari, and every browser on iOS
  /^[a-z0-9-]+\.notify\.windows\.com$/, // Edge on Windows
];

/** Push services accept about 4 kB. This leaves room for the encryption overhead. */
export const MAX_PAYLOAD_BYTES = 3000;
/** Four weeks: the longest any push service will hold a message for an offline device. */
const MAX_TTL_SECONDS = 28 * 24 * 60 * 60;
const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60;
const URGENCIES = ['very-low', 'low', 'normal', 'high'];

/**
 * @typedef {{ privateJwk: import('node:crypto').JsonWebKey, publicKey: string }} VapidKeys
 * @typedef {{ statusCode: number, headers: Record<string, string>, body: string }} Response
 */

/** @returns {Response} */
const json = (/** @type {number} */ statusCode, /** @type {unknown} */ body, /** @type {Record<string, string>} */ headers = {}) => ({
  statusCode,
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

/** Decodes base64url, or returns null if it is not base64url of an acceptable length. */
function decode(/** @type {unknown} */ value, /** @type {number} */ min, /** @type {number} */ max) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.length >= min && bytes.length <= max ? bytes : null;
}

/**
 * Checks a request body and returns what to send, or a sentence saying what is wrong with it.
 * @param {unknown} body
 */
export function parsePush(body) {
  if (typeof body !== 'object' || body === null) return 'expected a JSON object';
  const { target, payload, ttl = DEFAULT_TTL_SECONDS, urgency = 'normal' } = /** @type {Record<string, any>} */ (body);
  if (typeof target !== 'object' || target === null || target.kind !== 'webpush') return 'unsupported target kind';

  let url;
  try {
    url = new URL(String(target.endpoint));
  } catch {
    return 'endpoint is not a URL';
  }
  // No ports, credentials or other schemes: nothing that could steer the request somewhere unexpected.
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return 'endpoint must be plain https';
  if (!PUSH_HOSTS.some((host) => host.test(url.hostname))) return 'endpoint is not a known push service';

  const p256dh = decode(target.p256dh, 65, 65);
  if (!p256dh || p256dh[0] !== 4) return 'p256dh must be a 65-byte uncompressed public key';
  const auth = decode(target.auth, 16, 16);
  if (!auth) return 'auth must be 16 bytes';
  const data = decode(payload, 1, MAX_PAYLOAD_BYTES);
  if (!data) return `payload must be 1 to ${MAX_PAYLOAD_BYTES} bytes of base64url`;
  if (!Number.isInteger(ttl) || ttl < 0 || ttl > MAX_TTL_SECONDS) return 'ttl out of range';
  if (!URGENCIES.includes(urgency)) return 'unknown urgency';

  return { endpoint: url.href, host: url.hostname, p256dh, auth, payload: data, ttl, urgency };
}

/**
 * Builds the Lambda handler. Everything it touches outside itself is passed
 * in, so it can be tested without AWS or the network.
 *
 * @param {{
 *   loadKeys: () => Promise<VapidKeys>,
 *   fetch: typeof globalThis.fetch,
 *   now: () => number,
 *   subject: string,
 *   log?: (entry: Record<string, unknown>) => void,
 * }} deps
 */
export function createHandler({ loadKeys, fetch, now, subject, log = () => {} }) {
  /**
   * @param {{ requestContext?: { http?: { method?: string } }, rawPath?: string, body?: string | null, isBase64Encoded?: boolean }} event
   * @returns {Promise<Response>}
   */
  return async (event) => {
    const method = event.requestContext?.http?.method;
    const path = event.rawPath;

    if (method === 'GET' && path === '/key') {
      // The key browsers need in order to subscribe. Public by design, and it never changes.
      return json(200, { key: (await loadKeys()).publicKey }, { 'cache-control': 'public, max-age=3600' });
    }
    if (method !== 'POST' || path !== '/push') return json(404, { error: 'not found' });

    let body;
    try {
      const text = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
      body = JSON.parse(text);
    } catch {
      return json(400, { error: 'body is not JSON' });
    }
    const push = parsePush(body);
    if (typeof push === 'string') return json(400, { error: push });

    const keys = await loadKeys();
    let status;
    try {
      const response = await fetch(push.endpoint, {
        method: 'POST',
        headers: {
          authorization: vapidAuthorization({ endpoint: push.endpoint, subject, keys, now: now() }),
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(push.ttl),
          urgency: push.urgency,
        },
        body: encryptPayload(push),
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      });
      status = response.status;
    } catch {
      log({ host: push.host, result: 'unreachable' });
      return json(502, { ok: false, error: 'push service unreachable' });
    }

    // Only the service and its answer are logged: never the address, the keys or the payload.
    log({ host: push.host, result: status });
    if (status >= 200 && status < 300) return json(202, { ok: true });
    // The subscription no longer exists. Not an error: the sender should stop using it.
    if (status === 404 || status === 410) return json(200, { ok: false, gone: true });
    if (status === 413 || status === 429) return json(status, { ok: false });
    return json(502, { ok: false, status });
  };
}

/**
 * Wraps a parameter store so the signing key is created on first use and then
 * always read back. Two copies of the function starting at once both try to
 * create it; one wins and the other reads the winner's.
 *
 * @param {{
 *   read: () => Promise<string | null>,
 *   create: (value: string) => Promise<boolean>,
 *   generate: () => VapidKeys,
 * }} store `create` resolves false if a value already exists.
 * @returns {() => Promise<VapidKeys>}
 */
export function selfProvisionedKeys({ read, create, generate }) {
  /** @type {Promise<VapidKeys> | undefined} */
  let cached;
  const load = async () => {
    const existing = await read();
    if (existing) return /** @type {VapidKeys} */ (JSON.parse(existing));
    const fresh = generate();
    if (await create(JSON.stringify(fresh))) return fresh;
    const winner = await read();
    if (!winner) throw new Error('signing key could neither be created nor read');
    return /** @type {VapidKeys} */ (JSON.parse(winner));
  };
  return () => {
    cached ??= load().catch((error) => {
      cached = undefined; // try again on the next request rather than failing forever
      throw error;
    });
    return cached;
  };
}
