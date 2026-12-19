import fc from 'fast-check';
import decodeQR from 'qr/decode.js';
import { describe, expect, it } from 'vitest';
import { base45Decode, base45Encode } from '../src/base45';
import { FRAME_BYTES, FrameAssembler, frameCount, HANDOVER_FRAME_BYTES, toFrames } from '../src/frames';
import { base64UrlDecode, fitsInLink, fromLink, MAX_LINK_LENGTH, toLink } from '../src/link';
import { qrImage } from '../src/qr';

const bytes = (length: number, seed = 1) => Uint8Array.from({ length }, (_, i) => (i * 31 + seed * 17) & 0xff);
const text = (s: string) => new TextEncoder().encode(s);

describe('base45', () => {
  it('matches the RFC 9285 examples', () => {
    expect(base45Encode(text('AB'))).toBe('BB8');
    expect(base45Encode(text('Hello!!'))).toBe('%69 VD92EX0');
    expect(base45Encode(text('base-45'))).toBe('UJCLQE7W581');
    expect(base45Decode('QED8WEX0')).toEqual(text('ietf!'));
  });

  it('round-trips any bytes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 100 }), (b) => {
        expect(base45Decode(base45Encode(b))).toEqual(b);
      }),
    );
  });

  it('rejects invalid input', () => {
    expect(base45Decode('A')).toBeNull(); // impossible length
    expect(base45Decode('ab')).toBeNull(); // lowercase is not in the alphabet
    expect(base45Decode('AB~')).toBeNull();
    expect(base45Decode(':::')).toBeNull(); // decodes above 0xFFFF
    expect(base45Decode('::')).toBeNull(); // decodes above 0xFF
    expect(base45Decode('~A')).toBeNull();
  });
});

describe('frames', () => {
  it('uses one frame for a small message and several for a large one', () => {
    expect(toFrames(bytes(200))).toHaveLength(1);
    expect(toFrames(new Uint8Array(0))).toHaveLength(1);
    expect(frameCount(bytes(593))).toBe(1);
    expect(frameCount(bytes(594))).toBe(2);
    expect(toFrames(bytes(3000))).toHaveLength(6);
  });

  it('reassembles frames scanned in any order, with repeats', () => {
    const message = bytes(3000);
    const frames = toFrames(message);
    const order = [3, 3, 0, 5, 1, 0, 4, 2];
    const assembler = new FrameAssembler();
    const results = order.map((i) => assembler.add(frames[i]!));
    expect(results[0]).toEqual({ status: 'collecting', have: 1, total: 6 });
    expect(results[1]).toEqual({ status: 'collecting', have: 1, total: 6 });
    expect(results.at(-1)).toEqual({ status: 'complete', message });
  });

  it('round-trips any message at any frame size', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 2000 }), fc.integer({ min: 8, max: 700 }), (message, size) => {
        fc.pre(frameCount(message, size) <= 255);
        const assembler = new FrameAssembler();
        const results = toFrames(message, size).map((f) => assembler.add(f));
        expect(results.at(-1)).toEqual({ status: 'complete', message });
      }),
    );
  });

  it('starts over when frames from a different message appear', () => {
    const first = toFrames(bytes(1500, 1));
    const second = toFrames(bytes(1500, 2));
    const assembler = new FrameAssembler();
    assembler.add(first[0]!);
    assembler.add(first[1]!);
    expect(assembler.add(second[0]!)).toEqual({ status: 'collecting', have: 1, total: 3 });
    assembler.add(second[1]!);
    expect(assembler.add(second[2]!)).toEqual({ status: 'complete', message: bytes(1500, 2) });
  });

  it('ignores codes that are not ToolLoop frames', () => {
    const assembler = new FrameAssembler();
    expect(assembler.add('https://example.com')).toEqual({ status: 'ignored' });
    expect(assembler.add('')).toEqual({ status: 'ignored' });
    expect(assembler.add(base45Encode(Uint8Array.of(9, 0, 0, 0, 0, 0, 1, 5)))).toEqual({ status: 'ignored' }); // version
    expect(assembler.add(base45Encode(Uint8Array.of(1, 0, 0, 0, 0, 2, 2, 5)))).toEqual({ status: 'ignored' }); // index
    expect(assembler.add(base45Encode(Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 5)))).toEqual({ status: 'ignored' }); // total
  });

  it('rejects a message whose contents do not match its checksum', () => {
    const forged = base45Encode(Uint8Array.of(1, 0, 0, 0, 0, 0, 1, 42));
    expect(new FrameAssembler().add(forged)).toEqual({ status: 'ignored' });
  });

  it('refuses messages too large for 255 frames', () => {
    expect(() => toFrames(bytes(1000), 10)).toThrow(/too large/);
  });
});

describe('qr', () => {
  /** Paints the code as RGBA pixels, as a camera would see a clean screen. */
  function rasterise(code: string, scale = 4, correction: 'low' | 'medium' = 'medium') {
    const { size, path } = qrImage(code, correction);
    const side = size * scale;
    const data = new Uint8ClampedArray(side * side * 4).fill(255);
    for (const [, x, y, w] of path.matchAll(/M(\d+) (\d+)h(\d+)/g)) {
      for (let py = +y! * scale; py < (+y! + 1) * scale; py++) {
        for (let px = +x! * scale; px < (+x! + +w!) * scale; px++) data.set([0, 0, 0], (py * side + px) * 4);
      }
    }
    return { width: side, height: side, data };
  }

  it('produces a code that decodes back to a full-size frame', () => {
    const [frame] = toFrames(bytes(FRAME_BYTES - 7));
    expect(decodeQR(rasterise(frame!))).toBe(frame);
    // Version 21 or smaller: (21 * 4 + 17) modules plus an 8-module quiet zone.
    expect(qrImage(frame!).size).toBeLessThanOrEqual(21 * 4 + 17 + 8);
  });

  it('fits a full handover frame in one version-25 code at low correction, and it decodes', () => {
    const frames = toFrames(bytes(HANDOVER_FRAME_BYTES - 7), HANDOVER_FRAME_BYTES);
    expect(frames).toHaveLength(1);
    expect(qrImage(frames[0]!, 'low').size).toBeLessThanOrEqual(25 * 4 + 17 + 8);
    expect(decodeQR(rasterise(frames[0]!, 4, 'low'))).toBe(frames[0]);
    // The same data needs a bigger code at medium correction.
    expect(qrImage(frames[0]!, 'medium').size).toBeGreaterThan(qrImage(frames[0]!, 'low').size);
  });

  it('keeps a handshake-sized frame small', () => {
    const [frame] = toFrames(bytes(250));
    expect(qrImage(frame!).size).toBeLessThanOrEqual(13 * 4 + 17 + 8);
  });
});

describe('link', () => {
  const app = 'https://example.github.io/toolloop/';

  it('puts the message in the fragment and reads it back', () => {
    const message = bytes(300);
    const link = toLink(app, message);
    expect(link.startsWith(`${app}#tl=`)).toBe(true);
    expect(new URL(link).search).toBe('');
    expect(fromLink(link)).toEqual(message);
  });

  it('replaces any fragment already on the app URL', () => {
    expect(toLink(`${app}#old`, bytes(3))).toBe(toLink(app, bytes(3)));
  });

  it('finds the link inside pasted chat text', () => {
    const message = bytes(50);
    expect(fromLink(`Here you go: ${toLink(app, message)} see you Saturday`)).toEqual(message);
  });

  it('returns null when there is no message', () => {
    expect(fromLink('')).toBeNull();
    expect(fromLink(app)).toBeNull();
    expect(fromLink('hello')).toBeNull();
    expect(base64UrlDecode('a')).toBeNull(); // impossible length
    expect(base64UrlDecode('a+b')).toBeNull(); // not the URL-safe alphabet
  });

  it('round-trips any bytes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 200 }), (b) => {
        expect(fromLink(toLink(app, b))).toEqual(b);
      }),
    );
  });

  it('knows when a message is too long for a link', () => {
    expect(fitsInLink(app, bytes(1000))).toBe(true);
    expect(fitsInLink(app, bytes(1500))).toBe(false);
    const edge = bytes(1400);
    expect(fitsInLink(app, edge)).toBe(toLink(app, edge).length <= MAX_LINK_LENGTH);
  });
});
