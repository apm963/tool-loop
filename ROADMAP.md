# Roadmap

Reasons for the choices here are in `DECISIONS.md`.

## Done

1. **Core.** Identity, signed events, validation, reducer, fork detection, `tool.updated`.
2. **Storage and minimal UI.** IndexedDB store, create identity, add and edit tools, inventory, installable offline PWA.

## Next

3. **Circles and the loan handshake.**
   - Create a circle; invite by QR or link.
   - Join flow ends with a sync against an existing member, because an invite cannot carry the circle's log.
   - Share tools into circles; display names reach other members.
   - Loan and return between two devices by QR, and by link.
   - **Borrow request:** from a tool in someone's catalog, send the owner a signed "can I borrow this?" link (tool, who is asking, optional dates and note). It is a message, not a log event: it changes no custody. Opening it offers the owner a pre-filled loan offer.
   - Catalog screen: every listed tool in my circles, grouped by owner, with status.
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

- Photo thumbnails. The event format has the field; capture, resize and blob sync are not built.
- Editing the display name.
- Multiple devices per identity.

## To verify on real devices

- Whether iOS Safari and the Home Screen app share storage. Needs an HTTPS deploy.
- Whether iOS grants persistent storage to the installed app.
- Safe link length through WhatsApp and SMS (Phase 3).
