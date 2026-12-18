/**
 * Public Nostr relays used only to introduce devices to each other for live
 * sync. They see a room name (a hash) and connection details, never contents.
 *
 * Kept short and explicit, rather than using the library's built-in list,
 * because the app's Content-Security-Policy must name every host it may
 * contact. Any of these may be down at any time; the app works without them.
 */
export const LIVE_RELAYS = [
  'wss://relay.primal.net',
  'wss://relay.snort.social',
  'wss://relay.nostr.net',
  'wss://relay.ditto.pub',
  'wss://yabu.me',
];
