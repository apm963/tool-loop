/**
 * Transports move one thing between devices: the opaque message bytes that
 * core produces (`encodeInvite`, `encodeBundle`). Each carrier here is a way
 * to turn those bytes into something a person can show or send, and back:
 *
 * - QR: `toFrames` + `qrImage` to show, `startScanner` + `FrameAssembler` to read
 * - Link: `toLink` / `fromLink`
 * - File: the bytes as they are, saved with `FILE_EXTENSION`
 * - Live: `joinTrystero`, a `JoinLive`, for members who are online at the same time
 * - Push: `webPushGateway`, for notifying someone whose app is closed, where a relay is configured
 */
export { base45Decode, base45Encode } from './base45';
export {
  COMFORTABLE_FRAMES,
  FRAME_BYTES,
  HANDOVER_FRAME_BYTES,
  FrameAssembler,
  frameCount,
  toFrames,
  type FrameProgress,
} from './frames';
export { fitsInLink, fromLink, MAX_LINK_LENGTH, toLink } from './link';
export { joinTrystero, type JoinLive, type LiveHandlers, type LiveRoom } from './live';
export { webPushGateway, type PushGateway, type PushTarget } from './push';
export { decodePush, encodePush, MAX_PUSH_BYTES } from './push-text';
export { qrImage, type QrImage } from './qr';
export { startScanner, type Scanner } from './scan';

export const FILE_EXTENSION = '.toolloop';
export const FILE_TYPE = 'application/octet-stream';
