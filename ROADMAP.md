# Roadmap

Reasons for the choices here are in `DECISIONS.md`.

## Done

1. **Core.** Identity, signed events, validation, reducer, fork detection, `tool.updated`.
2. **Storage and minimal UI.** IndexedDB store, create identity, add and edit tools, inventory, installable offline PWA.

3. **Circles and the loan handshake.** Create and join circles by invite; catalog of members' tools; loan and return between two devices by QR, link or file; owner reclaim and dispute display; borrow requests; a full (undiffed) circle sync.

4. **Gossip, history, backup.** Diff-based sync in two or three small messages; sync prompts after handovers; overdue badges; per-tool history and an activity feed; encrypted backup, restore and erase; storage limits on incoming records.

5. **Re-share UI.** Owners can allow lending on; borrowers can lend on with a due date; loan chains are shown; sub-loans can cross into circles the owner is not in.

6. **Live sync.** Optional automatic sync between members who are online, over Trystero (Nostr relays plus WebRTC); presence counts; offers can be accepted from a list without exchanging codes.

Hosting: live at https://toolloop.mazzy.xyz (S3 behind CloudFront, `infra/hosting.yaml`). Publish with `infra/deploy.sh`.

Since the phases: category suggestions and filtering; make and model; change-aware backup reminders; a forward-compatible event format; single-code handovers; tool photos. Then: optional push notifications through a stateless relay (`docs/push-relay.md`), live at the official site. Then: private notes for loans to and from people who do not use ToolLoop, which become signed records if they join (decisions 60 and 61); asking for a lent tool back (decision 62). Then: an optional on-device label reader that fills in a tool's details from a photo (decisions 63 to 65).

## Next

7. **Capacitor wrappers.** Not started. Blocked on:
   - A machine that can build them: this one has no Xcode (command line tools only) and no Java runtime, so neither the iOS nor the Android project could be built or run.
   - An Apple developer team for signing.

   Known work once unblocked: native push (APNs and FCM) through the relay, whose request format already has a `kind` field for it; share and save through native plugins (Android's WebView has no Web Share), camera permission strings, skipping the service worker inside the wrapper, and re-checking storage persistence and WebRTC in both WebViews.

## Not scheduled

- A mailbox on the relay, so that larger catch-ups can wait for an offline device. Not for images.
- Proof-of-possession tokens for the relay (decision 53).
- Capping what a stranger could cost the host (decision 59): switching the relay off automatically when it is hammered, and a ceiling on website downloads.

- Label reader: letting the user mark the label in the photo when it is too small or shiny to be found; recognising a tool from its shape when nothing is printed on it (decision 65).
- Per-tool or per-circle visibility; leaving a circle or removing a member.
- Keeping received requests (to borrow, or to have a tool back) in an inbox.
- Sending a note's photo to its owner along with the claim.
- Editing the display name.
- Multiple devices per identity.

## To verify on real devices

- Whether iOS Safari and the Home Screen app share storage.
- The label reader on phones: whether it runs at all in iOS Safari, and how long a photo takes (4 to 10 seconds on a laptop).
- Whether iOS grants persistent storage to the installed app.
- Safe link length through WhatsApp and SMS.
- Live sync between phones on different networks, including mobile data.
- Notifications on iOS (needs the app on the Home Screen), on Firefox and on Safari, and how long each push service holds a message for an offline device.
- The denser single-code handover (QR version 25) between real phone cameras and screens.
- Taking and cropping a photo on a phone, including that rotation comes out right and that WebP or JPEG is produced.
- Category suggestions (the browser's native list) on iOS and Android.
- Camera scanning on iOS Safari and Android Chrome (only verified in desktop Chrome with a simulated camera).
