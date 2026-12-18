import type { CircleId } from '@toolloop/core';
import type { JoinLive, LiveRoom } from '@toolloop/transport';

/** What live sync needs from the session, kept narrow so it can be tested with stand-ins. */
export interface LiveHost {
  /** The rooms to be in: one per circle. */
  rooms(): { circle: CircleId; roomId: string; password: string }[];
  /** A message saying what this device holds for a circle. */
  hello(circle: CircleId): Uint8Array;
  /** Takes in a message and returns what to send back, if anything. */
  receive(message: Uint8Array): Promise<Uint8Array | null>;
}

export interface LiveSync {
  /** Call when the set of circles may have changed. */
  refresh(): void;
  /** Call when this device has learned or made something new, to tell whoever is online. */
  announce(): void;
  stop(): void;
}

/** Replies allowed to one peer per minute. A healthy exchange needs three; this stops a broken peer causing a storm. */
const REPLIES_PER_MINUTE = 30;
const ANNOUNCE_DELAY_MS = 250;

/**
 * Keeps this device in each circle's live room and runs the same sync
 * exchange as a manual sync, automatically:
 *
 * - when a peer appears, tell them what we hold;
 * - when we learn something new, tell everyone present;
 * - when told what a peer holds, reply if either of us is behind.
 *
 * Nothing here is trusted or required. Messages are the same encrypted,
 * signed bundles used over QR, and losing any of them only delays things
 * until the next one.
 */
export function startLive(
  host: LiveHost,
  join: JoinLive,
  onPresence: (circle: CircleId, online: number) => void,
): LiveSync {
  const rooms = new Map<CircleId, { room: LiveRoom | null; peers: Set<string>; replies: Map<string, number[]> }>();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const enter = (circle: CircleId, roomId: string, password: string) => {
    const state = { room: null as LiveRoom | null, peers: new Set<string>(), replies: new Map<string, number[]>() };
    rooms.set(circle, state);
    const mayReply = (peer: string) => {
      const now = Date.now();
      const recent = (state.replies.get(peer) ?? []).filter((t) => now - t < 60_000);
      if (recent.length >= REPLIES_PER_MINUTE) return false;
      state.replies.set(peer, [...recent, now]);
      return true;
    };
    void join(
      { roomId, password },
      {
        onPeerJoin(peer) {
          state.peers.add(peer);
          onPresence(circle, state.peers.size);
          state.room?.send(host.hello(circle), peer);
        },
        onPeerLeave(peer) {
          state.peers.delete(peer);
          state.replies.delete(peer);
          onPresence(circle, state.peers.size);
        },
        onMessage(message, from) {
          void host
            .receive(message)
            .then((reply) => {
              if (reply && !stopped && mayReply(from)) state.room?.send(reply, from);
            })
            .catch(() => {});
        },
      },
    )
      .then((room) => {
        // Left, or the circle went away, while the room was still being joined.
        if (stopped || rooms.get(circle) !== state) return room.leave();
        state.room = room;
        for (const peer of state.peers) room.send(host.hello(circle), peer);
      })
      .catch(() => {
        // Could not reach any relay. Forget the room so a later refresh tries again.
        if (rooms.get(circle) === state) rooms.delete(circle);
      });
  };

  const refresh = () => {
    if (stopped) return;
    for (const { circle, roomId, password } of host.rooms()) {
      if (!rooms.has(circle)) enter(circle, roomId, password);
    }
  };
  refresh();

  return {
    refresh,
    announce() {
      if (stopped || timer) return;
      // Several changes in quick succession, such as a sync arriving, become one announcement.
      timer = setTimeout(() => {
        timer = undefined;
        for (const [circle, state] of rooms) {
          if (state.room && state.peers.size > 0) state.room.send(host.hello(circle));
        }
      }, ANNOUNCE_DELAY_MS);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      for (const [circle, state] of rooms) {
        state.room?.leave();
        onPresence(circle, 0);
      }
      rooms.clear();
    },
  };
}
