// The two pieces of the Web Push standard a sender needs, using only Node's
// built-in cryptography:
//
// - message encryption for one device (RFC 8291, "aes128gcm" encoding, RFC 8188)
// - the signed header that says which application is sending (VAPID, RFC 8292)
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';

const b64url = (/** @type {Uint8Array} */ bytes) => Buffer.from(bytes).toString('base64url');

/**
 * Encrypts a payload so that only the device holding the subscription can read
 * it. Not even the push service that carries it can.
 *
 * @param {{ p256dh: Uint8Array, auth: Uint8Array, payload: Uint8Array }} message
 *   `p256dh` is the device's public key (65 bytes, uncompressed); `auth` its 16-byte secret.
 * @returns {Buffer} the request body to send to the push service
 */
export function encryptPayload({ p256dh, auth, payload }) {
  // A fresh key pair and salt per message, as the standard requires.
  const sender = createECDH('prime256v1');
  const senderPublic = sender.generateKeys();
  const shared = sender.computeSecret(p256dh);
  const salt = randomBytes(16);

  // RFC 8291 section 3.4: mix the shared secret with the device's auth secret and both public keys.
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), p256dh, senderPublic]);
  const inputKey = Buffer.from(hkdfSync('sha256', shared, auth, keyInfo, 32));

  // RFC 8188 section 2.2: derive the content key and nonce from that and the salt.
  const key = Buffer.from(hkdfSync('sha256', inputKey, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', inputKey, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  // One record. The 0x02 byte after the data marks it as the last.
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  const sealed = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  // Header: salt, record size, then our public key so the device can derive the same secret.
  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(4096);
  return Buffer.concat([salt, recordSize, Buffer.from([senderPublic.length]), senderPublic, sealed]);
}

/**
 * Makes the key pair that identifies this relay to push services. A device's
 * subscription is tied to the public half, so losing the private half orphans
 * every subscription made with it.
 *
 * @returns {{ privateJwk: import('node:crypto').JsonWebKey, publicKey: string }}
 *   `publicKey` is the 65-byte uncompressed point, base64url: the form browsers ask for.
 */
export function generateVapidKeys() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(String(jwk.x), 'base64url'), Buffer.from(String(jwk.y), 'base64url')]);
  return { privateJwk: privateKey.export({ format: 'jwk' }), publicKey: b64url(point) };
}

/**
 * The Authorization header for one push service: a short-lived token, signed
 * with the relay's key, naming that service as its audience.
 *
 * @param {{ endpoint: string, subject: string, keys: { privateJwk: import('node:crypto').JsonWebKey, publicKey: string }, now: number }} options
 *   `subject` is a contact address (https: or mailto:) the push service may use about misuse.
 */
export function vapidAuthorization({ endpoint, subject, keys, now }) {
  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(
    Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: subject })),
  );
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), {
    key: createPrivateKey({ key: keys.privateJwk, format: 'jwk' }),
    // JWTs carry the raw r and s values, not the DER structure Node produces by default.
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${keys.publicKey}`;
}
