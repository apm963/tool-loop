# Roadmap

Reasons for the choices here are in `DECISIONS.md`.

## Done

1. **Core.** Identity, signed events, validation, reducer, fork detection, `tool.updated`.
2. **Storage and minimal UI.** IndexedDB store, create identity, add and edit tools, inventory, installable offline PWA.

3. **Circles and the loan handshake.** Create and join circles by invite; catalog of members' tools; loan and return between two devices by QR, link or file; owner reclaim and dispute display; borrow requests; a full (undiffed) circle sync.

4. **Gossip, history, backup.** Diff-based sync in two or three small messages; sync prompts after handovers; overdue badges; per-tool history and an activity feed; encrypted backup, restore and erase; storage limits on incoming records.

5. **Re-share UI.** Owners can allow lending on; borrowers can lend on with a due date; loan chains are shown; sub-loans can cross into circles the owner is not in.

6. **Live sync.** Optional automatic sync between members who are online, over Trystero (Nostr relays plus WebRTC); presence counts; offers can be accepted from a list without exchanging codes.

## Next

7. **Capacitor wrappers.** Not started. Blocked on:
   - A machine that can build them: this one has no Xcode (command line tools only) and no Java runtime, so neither the iOS nor the Android project could be built or run.
   - The application ID (for example `com.example.toolloop`), which is awkward to change after a store release.
   - The final web address, which iOS Universal Links and Android App Links need so that `https://…#tl=` links open the installed app.
   - An Apple developer team for signing.

   Known work once unblocked: share and save through native plugins (Android's WebView has no Web Share), camera permission strings, skipping the service worker inside the wrapper, and re-checking storage persistence and WebRTC in both WebViews.

## Not scheduled

- Per-tool or per-circle visibility; leaving a circle or removing a member.
- Keeping received borrow requests in an inbox.
- Photo thumbnails. The event format has the field; capture, resize and blob sync are not built.
- Editing the display name.
- Multiple devices per identity.

## To verify on real devices

- Whether iOS Safari and the Home Screen app share storage. Needs an HTTPS deploy.
- Whether iOS grants persistent storage to the installed app.
- Safe link length through WhatsApp and SMS.
- Live sync between phones on different networks, including mobile data.
- Camera scanning on iOS Safari and Android Chrome (only verified in desktop Chrome with a simulated camera).
