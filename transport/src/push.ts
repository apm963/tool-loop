/**
 * Notifications by Web Push, through a relay. See docs/push-relay.md.
 *
 * Browsers will not let a page talk to a push service directly, so sending
 * goes through a small relay that signs the request. Receiving is done by the
 * app's service worker, which the browser wakes when a message arrives.
 */
import { encodePush, MAX_PUSH_BYTES } from './push-text';

/** A device's push subscription: where to send, and the keys to encrypt for it (hex). */
export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushGateway {
  /** Whether this browser, as it is running right now, can receive notifications at all. */
  supported(): boolean;
  /** This device's current subscription, or null if it has none. Never prompts. */
  current(): Promise<PushTarget | null>;
  /** Asks the user's permission if needed and subscribes. Rejects, with a sentence for the user, if refused. */
  subscribe(): Promise<PushTarget>;
  unsubscribe(): Promise<void>;
  /**
   * Sends already-encrypted bytes to someone's device. Best effort: `gone`
   * means the subscription no longer exists, `failed` anything else.
   */
  send(target: PushTarget, payload: Uint8Array): Promise<'sent' | 'gone' | 'failed'>;
}

const toHex = (bytes: ArrayBuffer | null) => Array.from(new Uint8Array(bytes ?? []), (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

function toTarget(subscription: PushSubscription): PushTarget {
  return { endpoint: subscription.endpoint, p256dh: toHex(subscription.getKey('p256dh')), auth: toHex(subscription.getKey('auth')) };
}

/** A gateway that sends through the relay at `relayUrl` and receives through this page's service worker. */
export function webPushGateway(relayUrl: string): PushGateway {
  const relay = relayUrl.endsWith('/') ? relayUrl : `${relayUrl}/`;
  // Not `serviceWorker.ready`, which never settles where no worker is registered (a development build).
  const registration = async () => {
    const found = await navigator.serviceWorker.getRegistration();
    if (!found) throw new Error('ToolLoop is still setting up on this device. Close and reopen it, then try again.');
    return found;
  };

  return {
    supported: () => 'serviceWorker' in navigator && 'PushManager' in globalThis && 'Notification' in globalThis,

    async current() {
      if (!this.supported() || Notification.permission !== 'granted') return null;
      const found = await navigator.serviceWorker.getRegistration();
      const subscription = await found?.pushManager.getSubscription();
      return subscription ? toTarget(subscription) : null;
    },

    async subscribe() {
      if (!this.supported()) throw new Error('This browser cannot receive notifications.');
      if ((await Notification.requestPermission()) !== 'granted') {
        throw new Error('Notifications are blocked for ToolLoop. Allow them in your browser or system settings, then try again.');
      }
      // A subscription is tied to the relay's public key; the push service checks the relay's signature against it.
      const { key } = (await (await fetch(`${relay}key`)).json()) as { key: string };
      const manager = (await registration()).pushManager;
      const options = { userVisibleOnly: true, applicationServerKey: fromBase64Url(key) };
      try {
        return toTarget(await manager.subscribe(options));
      } catch {
        // Most likely an old subscription made for a different relay key. Replace it.
        await (await manager.getSubscription())?.unsubscribe();
        try {
          return toTarget(await manager.subscribe(options));
        } catch {
          throw new Error(
            'This browser would not turn notifications on. Private windows cannot receive them; otherwise, check your connection and try again.',
          );
        }
      }
    },

    async unsubscribe() {
      if (!this.supported()) return;
      const found = await navigator.serviceWorker.getRegistration();
      await (await found?.pushManager.getSubscription())?.unsubscribe();
    },

    async send(target, payload) {
      if (payload.length > MAX_PUSH_BYTES) return 'failed';
      try {
        const response = await fetch(`${relay}push`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            target: {
              kind: 'webpush',
              endpoint: target.endpoint,
              p256dh: toBase64Url(fromHex(target.p256dh)),
              auth: toBase64Url(fromHex(target.auth)),
            },
            // The relay takes its payload as base64 of the bytes to deliver; those bytes are our base64 text.
            payload: toBase64Url(new TextEncoder().encode(encodePush(payload))),
          }),
        });
        if (!response.ok) return 'failed';
        const result = (await response.json()) as { ok: boolean; gone?: boolean };
        return result.ok ? 'sent' : result.gone ? 'gone' : 'failed';
      } catch {
        return 'failed';
      }
    },
  };
}
