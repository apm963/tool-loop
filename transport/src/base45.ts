// Base45 (RFC 9285). Its alphabet is exactly the QR "alphanumeric" character
// set, which QR codes store in 5.5 bits per character. That makes it about 3%
// larger than raw bytes inside a QR code, without relying on QR byte mode,
// which scanners decode inconsistently.
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

export function base45Encode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const n = bytes[i]! * 256 + bytes[i + 1]!;
    out += ALPHABET[n % 45]! + ALPHABET[Math.floor(n / 45) % 45]! + ALPHABET[Math.floor(n / 2025)]!;
  }
  if (bytes.length % 2 === 1) {
    const n = bytes[bytes.length - 1]!;
    out += ALPHABET[n % 45]! + ALPHABET[Math.floor(n / 45)]!;
  }
  return out;
}

/** Returns null for anything that is not valid Base45. */
export function base45Decode(text: string): Uint8Array | null {
  if (text.length % 3 === 1) return null;
  const out = new Uint8Array(Math.floor(text.length / 3) * 2 + (text.length % 3 === 2 ? 1 : 0));
  let o = 0;
  for (let i = 0; i < text.length; i += 3) {
    const c = ALPHABET.indexOf(text[i]!);
    const d = ALPHABET.indexOf(text[i + 1]!);
    if (c < 0 || d < 0) return null;
    if (i + 2 < text.length) {
      const e = ALPHABET.indexOf(text[i + 2]!);
      const n = c + d * 45 + e * 2025;
      if (e < 0 || n > 0xffff) return null;
      out[o++] = n >> 8;
      out[o++] = n & 0xff;
    } else {
      const n = c + d * 45;
      if (n > 0xff) return null;
      out[o++] = n;
    }
  }
  return out;
}
