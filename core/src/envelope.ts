import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { concatBytes, randomBytes } from '@noble/hashes/utils.js';

const NONCE_LENGTH = 24;

/**
 * Authenticated encryption with XChaCha20-Poly1305. Returns nonce || ciphertext.
 *
 * The nonce is random: at 24 bytes, collisions are not a practical concern,
 * which is why this cipher and not AES-GCM (12-byte nonce) or plain ChaCha20.
 * `context` is authenticated but not encrypted; a message sealed for one
 * context will not open under another.
 */
export function seal(key: Uint8Array, plaintext: Uint8Array, context: Uint8Array): Uint8Array {
  const nonce = randomBytes(NONCE_LENGTH);
  return concatBytes(nonce, xchacha20poly1305(key, nonce, context).encrypt(plaintext));
}

/** Returns null if the key or context is wrong or the data was altered. */
export function unseal(key: Uint8Array, sealed: Uint8Array, context: Uint8Array): Uint8Array | null {
  if (sealed.length < NONCE_LENGTH) return null;
  try {
    return xchacha20poly1305(key, sealed.subarray(0, NONCE_LENGTH), context).decrypt(sealed.subarray(NONCE_LENGTH));
  } catch {
    return null;
  }
}
