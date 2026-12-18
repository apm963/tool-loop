import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import type { PublicKey } from './events';

export interface Identity {
  publicKey: PublicKey;
  /** 32-byte Ed25519 seed. The only copy of this user's identity; there is no recovery without it. */
  secretKey: Uint8Array;
}

export function generateIdentity(): Identity {
  return identityFromSecret(ed25519.utils.randomSecretKey());
}

export function identityFromSecret(secretKey: Uint8Array): Identity {
  return { publicKey: bytesToHex(ed25519.getPublicKey(secretKey)) as PublicKey, secretKey };
}

/** Short code two people can compare aloud to check they have each other's real key. */
export function fingerprint(publicKey: PublicKey): string {
  const digest = bytesToHex(sha256(hexToBytes(publicKey)));
  return [0, 4, 8, 12].map((i) => digest.slice(i, i + 4)).join('-');
}
