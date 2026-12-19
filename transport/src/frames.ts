import { base45Decode, base45Encode } from './base45';

/**
 * A message too big for one QR code is shown as a repeating sequence of codes.
 * Every code, including a lone one, is a frame:
 *
 *   byte 0      format version
 *   bytes 1-4   checksum of the whole message; also identifies which message a frame belongs to
 *   byte 5      index of this frame
 *   byte 6      total number of frames
 *   rest        this frame's slice of the message
 *
 * The checksum only guards against mixing frames and scan glitches. Tampering
 * is caught later, by the signatures and encryption inside the message.
 */
const VERSION = 1;
const HEADER = 7;

/** 600 bytes is a version-20 QR code at medium error correction: dense, but reliable phone to phone. */
export const FRAME_BYTES = 600;
/**
 * A handover is shown as exactly one code, so it may be denser: 1200 bytes is
 * a version-25 QR code at the lowest error correction. That level exists for
 * dirt and damage on printed codes, which a phone screen does not suffer.
 */
export const HANDOVER_FRAME_BYTES = 1200;
export const MAX_FRAMES = 255;
/** Beyond this, cycling through QR codes takes too long; use a link or file instead. */
export const COMFORTABLE_FRAMES = 8;

export function frameCount(message: Uint8Array, frameBytes = FRAME_BYTES): number {
  return Math.max(1, Math.ceil(message.length / (frameBytes - HEADER)));
}

/** Splits a message into QR-ready strings. Throws if it would need more than 255 frames. */
export function toFrames(message: Uint8Array, frameBytes = FRAME_BYTES): string[] {
  const total = frameCount(message, frameBytes);
  if (total > MAX_FRAMES) throw new Error('message too large for QR codes');
  const sum = checksum(message);
  const chunk = frameBytes - HEADER;
  return Array.from({ length: total }, (_, index) => {
    const frame = new Uint8Array(HEADER + Math.min(chunk, message.length - index * chunk));
    frame.set([VERSION, sum >>> 24, (sum >>> 16) & 0xff, (sum >>> 8) & 0xff, sum & 0xff, index, total]);
    frame.set(message.subarray(index * chunk, (index + 1) * chunk), HEADER);
    return base45Encode(frame);
  });
}

export type FrameProgress =
  | { status: 'ignored' }
  | { status: 'collecting'; have: number; total: number }
  | { status: 'complete'; message: Uint8Array };

/** Collects scanned frames, in any order and with repeats, until a whole message is present. */
export class FrameAssembler {
  private id = -1;
  private parts: (Uint8Array | undefined)[] = [];

  /** `text` is whatever the scanner read. Non-ToolLoop codes are ignored. */
  add(text: string): FrameProgress {
    const frame = base45Decode(text);
    if (!frame || frame.length < HEADER || frame[0] !== VERSION) return { status: 'ignored' };
    const id = ((frame[1]! << 24) | (frame[2]! << 16) | (frame[3]! << 8) | frame[4]!) >>> 0;
    const index = frame[5]!;
    const total = frame[6]!;
    if (total === 0 || index >= total) return { status: 'ignored' };

    // A frame from a different message means the other screen moved on: start again with it.
    if (id !== this.id || total !== this.parts.length) {
      this.id = id;
      this.parts = new Array<Uint8Array | undefined>(total).fill(undefined);
    }
    this.parts[index] = frame.subarray(HEADER);

    const have = this.parts.filter(Boolean).length;
    if (have < total) return { status: 'collecting', have, total };

    const message = new Uint8Array(this.parts.reduce((n, part) => n + part!.length, 0));
    let offset = 0;
    for (const part of this.parts) {
      message.set(part!, offset);
      offset += part!.length;
    }
    this.id = -1;
    this.parts = [];
    return checksum(message) === id ? { status: 'complete', message } : { status: 'ignored' };
  }
}

/** FNV-1a, 32-bit. */
function checksum(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return hash >>> 0;
}
