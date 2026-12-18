# Roadmap

Reasons for the choices here are in `DECISIONS.md`.

## Done

1. **Core.** Identity, signed events, validation, reducer, fork detection, `tool.updated`.
2. **Storage and minimal UI.** IndexedDB store, create identity, add and edit tools, inventory, installable offline PWA.

3. **Circles and the loan handshake.** Create and join circles by invite; catalog of members' tools; loan and return between two devices by QR, link or file; owner reclaim and dispute display; borrow requests; a full (undiffed) circle sync.

## Next

4. **Gossip, history, backup.**
   - Heads-based reconciliation on every exchange.
   - An explicit "sync with this person" action (link, file or multi-frame QR), since a loan QR has too little room to carry a catalog.
   - Overdue indicators, activity history.
   - Encrypted backup and restore; move to a new phone.
   - Per-author limits on stored events.
5. **Re-share UI.** Sub-loans; the rules are already in core.
6. **Live sync.** Trystero over WebRTC, optional.
7. **Capacitor wrappers.**

## Not scheduled

- Per-tool or per-circle visibility; leaving a circle or removing a member.
- Keeping received borrow requests in an inbox.
- Photo thumbnails. The event format has the field; capture, resize and blob sync are not built.
- Editing the display name.
- Multiple devices per identity.

## To verify on real devices

- Whether iOS Safari and the Home Screen app share storage. Needs an HTTPS deploy.
- Whether iOS grants persistent storage to the installed app.
- Safe link length through WhatsApp and SMS (Phase 3).
