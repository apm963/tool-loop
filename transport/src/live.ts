import { LIVE_RELAYS } from './relays';

/**
 * A live connection to whoever else from one circle is online right now.
 * Unlike QR, link and file this carrier is stateful, but it moves the same
 * thing: opaque message bytes.
 */
export interface LiveRoom {
  /** Sends to one peer, or to everyone present when `to` is omitted. Best effort: no delivery guarantee. */
  send(message: Uint8Array, to?: string): void;
  leave(): void;
}

export interface LiveHandlers {
  onPeerJoin(peer: string): void;
  onPeerLeave(peer: string): void;
  onMessage(message: Uint8Array, from: string): void;
}

export type JoinLive = (room: { roomId: string; password: string }, handlers: LiveHandlers) => Promise<LiveRoom>;

/** Larger than any realistic sync message; stops a peer from making us buffer without bound. */
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

/**
 * Live rooms over Trystero: devices find each other through public Nostr
 * relays, then talk directly over WebRTC. No TURN server is configured, so
 * some pairs of networks (typically two phones on mobile data) will never
 * connect; callers must treat live sync as a bonus.
 *
 * The library is loaded on first use so that people who leave live sync off
 * never download it.
 */
export const joinTrystero: JoinLive = async ({ roomId, password }, handlers) => {
  const { joinRoom } = await import('trystero');
  const room = joinRoom(
    {
      appId: 'toolloop',
      password,
      // A fresh network identity each session, so relays cannot link a device across circles or days.
      identity: 'none',
      maxReceiveBytes: MAX_MESSAGE_BYTES,
      relayConfig: { urls: LIVE_RELAYS, redundancy: 3, warnOnRelayFailure: false },
    },
    roomId,
  );
  const messages = room.makeAction<Uint8Array>('m');
  messages.onMessage((data, { peerId }) => handlers.onMessage(new Uint8Array(data), peerId));
  room.onPeerJoin(({ peerId }) => handlers.onPeerJoin(peerId));
  room.onPeerLeave(({ peerId }) => handlers.onPeerLeave(peerId));
  // Relay and connection failures are expected and need no handling: the next change or join tries again.
  room.onError(() => {});

  return {
    send(message, to) {
      void messages.send(message, to ? { target: to } : {}).catch(() => {});
    },
    leave() {
      void room.leave().catch(() => {});
    },
  };
};
