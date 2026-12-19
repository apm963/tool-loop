const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

/**
 * The largest message that can go in a notification.
 *
 * Push services allow about 4 kB, of which the relay accepts 3000 bytes. The
 * message is sent as base64 text rather than raw bytes, which costs a third
 * more: Chrome hands a service worker no data at all for a push whose payload
 * is not valid text. (Found by testing against real Chrome: text payloads
 * arrived intact, binary ones arrived empty.) So 3000 bytes of text carry 2250
 * bytes of message.
 */
export const MAX_PUSH_BYTES = 2250;

/** Turns a message into the text a push carries. */
export const encodePush = (message: Uint8Array): string => toBase64Url(message);

/** Recovers a message from a push's text, or null if it is not one. */
export function decodePush(text: string | undefined | null): Uint8Array | null {
  if (!text || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    return fromBase64Url(text);
  } catch {
    return null;
  }
}
