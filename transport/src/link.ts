/**
 * A message as a link: the payload sits in the URL fragment (after `#`), which
 * browsers never send to the server, so the host of the app cannot see it.
 */
const PARAM = 'tl=';

/** A conservative length that survives messaging apps. Longer messages should go as a file. */
export const MAX_LINK_LENGTH = 2000;

export function toLink(appUrl: string, message: Uint8Array): string {
  return `${appUrl.split('#')[0]}#${PARAM}${base64UrlEncode(message)}`;
}

export function fitsInLink(appUrl: string, message: Uint8Array): boolean {
  return appUrl.split('#')[0]!.length + 1 + PARAM.length + Math.ceil((message.length * 4) / 3) <= MAX_LINK_LENGTH;
}

/**
 * Extracts the message from a link, or from text containing one (people paste
 * whole chat messages). Returns null if there is none.
 */
export function fromLink(text: string): Uint8Array | null {
  const match = /#tl=([A-Za-z0-9_-]+)/.exec(text);
  return match ? base64UrlDecode(match[1]!) : null;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function base64UrlDecode(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}
