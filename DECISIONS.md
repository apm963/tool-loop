# Decisions

Short entries, newest last. "Unverified" marks a claim still to be tested.

## 1. Ed25519 + SHA-256, via `@noble/curves` and `@noble/hashes` (2026-12-18)

Ed25519 for signatures (32-byte keys, 64-byte signatures), SHA-256 for event IDs. Pure JS noble rather than WebCrypto: WebCrypto Ed25519 only reached Chrome in v137 (2025), so older Android WebViews lack it; its non-extractable keys are no use to us because backups must export the key; and noble is synchronous and identical in Node, browsers and WebViews. Verification uses strict RFC 8032 (`zip215: false`).

`@noble/curves` was last independently audited at 2.3.0 (Trail of Bits, Aug 2026, full scope). We pin 2.5.0, two minor releases later and not itself audited.

## 2. Dependencies are pinned exactly and at least a week old (2026-12-18)

`@noble/curves` 2.5.0, `@noble/hashes` 2.5.0, `cborg` 7.0.0. Newer releases existed on the day (2.5.1, 7.0.1) but were hours or days old. For a key-handling app, a compromised fresh release is the bigger risk.

## 3. Sign bytes, not objects (2026-12-18)

An event is encoded once to canonical CBOR. Those bytes are what is signed, hashed, stored and forwarded; nothing is ever re-encoded. Decoding re-encodes and requires byte equality, so each event has exactly one valid encoding. The signature covers `"toolloop/v1/event" || payload` so it cannot be reused for another message type. The event ID is `SHA-256(payload)`, excluding the signature, so re-signing cannot change an ID.

Payloads are CBOR maps with integer keys (`core/src/schema.ts`). Keys must never be renumbered. Unknown keys are rejected; format changes bump the version field.

## 4. Offers do not move the chain head (2026-12-18)

The head is the last committed event: `tool.created`, `transfer.accept` or `owner.reclaim`. An offer points at the head; an accept points at its offer. A holder can therefore re-offer to someone else without forking, and no cancel event is needed.

## 5. `transfer.accept` has no timestamp (2026-12-18)

It contains only type, author, tool and the offer ID, so accepting the same offer twice produces the identical event instead of a fork. The cost: there is no signed "accepted at" time. The offer's timestamp is the closest signed value.

## 6. State is a pure function of the event set (2026-12-18)

`reduceTool` depends only on which events are known, never on arrival order. This is what makes gossip converge. Consequences:

- An event cannot be rejected for arriving "too late". Accepting a stale offer (the head has moved on) is a valid second branch, so it is a fork. The authoring API (`acceptTransfer`) refuses to do it when the local device knows the offer is stale; a device that does not know can still cause one, and it is then detected.
- Events with missing parents are kept and reported as orphans until the parents arrive.
- Timestamps are claims for display only and never affect state.

## 7. Forks: more than one head, never auto-resolved (2026-12-18)

A tool whose valid committed events have more than one head is `forked`; every branch is reported and none is chosen. Branches may be extended while forked. Only an `owner.reclaim` whose `prev` lists every head resolves it; `prev` is a sorted, de-duplicated list for that reason. The guarded authoring API refuses offers and accepts on a forked tool.

## 8. Loan chain rules (2026-12-18)

- A return may go to the owner or to any earlier holder in the current loan chain, not only the immediate lender. The chain unwinds to that person. Returning to the owner closes it.
- `allowReshare` is set by the owner when lending and applies to that whole loan. It is cleared when the tool comes home. A non-owner offer carrying the flag is invalid.
- A return cannot carry a due date.
- A lost tool cannot be transferred until the owner reclaims it as returned.
- A tool is overdue if any link in the chain is past its due date, not just the current holder's.

## 9. Tool chains are not bound to a circle (2026-12-18)

Signed events carry no circle ID and core does not check that a receiver is a circle member. Circles will be an encryption and sync scope added in Phase 3.

## 10. Photos are referenced by hash (2026-12-18)

`tool.created` carries the SHA-256 of the thumbnail, not the image, to keep events within QR size. Blob storage and sync are Phase 2+.

## 11. `EventLog` only accepts events core has verified (2026-12-18)

`signEvent` and `openEvent` record what they produce in a WeakSet; `EventLog.add` throws for anything else. This stops a hand-built or unverified object reaching the reducer by mistake. Storage (Phase 2) must therefore load events through `addWire`, which re-verifies each signature on startup. If that proves slow for large logs, revisit.

## 12. Hand-written schema validation (2026-12-18)

Four event types do not justify a validation library in the trust-critical core. `encodePayload` validates by decoding its own output, so the rules live in one place.

## 13. Tooling (2026-12-18)

npm workspaces, TypeScript 7.0.2 strict, Vitest 5.1.2, fast-check 4.11.0 for property tests, Vite 8.4.1 (forced to one version by a root `overrides`). Coverage threshold for `core/` is 95% on all measures.

## 14. `tool.updated`: owner-only, last-writer-wins, outside the custody chain (2026-12-18)

An owner can replace a tool's details and set its listing (`listed`, `paused`, `retired`). Each update is a full snapshot with a revision number; the highest revision wins, ties broken by event ID. It deliberately has no `prev`: putting it in the custody chain would make an edit race with a transfer and fork the tool, and requiring earlier updates would let a missed one block later ones. Silent tie-breaking is acceptable here because only the owner writes and nothing about custody depends on it.

Listing is advisory. It controls how a tool is advertised, not whether it can be lent: custody rules ignore it.

## 15. A rejected reclaim's reason is decided after the walk (2026-12-18)

A property test caught the reducer reporting a different rejection reason for the same reclaim depending on arrival order (validity was unaffected). The reason is now chosen once all parents are settled. Property tests run 1000 cases each instead of 100.

## 16. SolidJS 1.9, not 2.0 (2026-12-18)

Solid 2.0 is `latest` on npm, but `vite-plugin-solid` stable still requires Solid 1.x; the Solid 2 plugin is a pre-release. Pinned `solid-js` 1.9.20. Revisit when the plugin ships stable.

## 17. Hand-written service worker, no Workbox (2026-12-18)

`app/build/service-worker.ts` emits a ~40-line worker: cache every built file at install, serve from cache, replace the whole cache when any file changes. `vite-plugin-pwa` would have added several hundred build-time packages (with open audit advisories) for a policy this simple. New versions activate on the next launch after they are fetched.

## 18. Strict Content-Security-Policy in production builds (2026-12-18)

A `<meta>` CSP allows only same-origin scripts, styles and requests, and no inline code. The key is readable by any script on the origin, so this is the main defence against injection. Consequences: no inline `style` attributes in components, and no third-party embeds. Not applied in dev, where Vite's hot reload needs inline code. `frame-ancestors` cannot be set from a meta tag; a hosting header would be needed for that.

## 19. Storage: raw IndexedDB behind a `Store` interface (2026-12-18)

Two object stores (identity, events) do not justify a wrapper library. Events are stored as their wire bytes and re-verified on every load (decision 11), so a tampered or corrupted row is dropped and counted rather than trusted. `saveIdentity` refuses to replace a stored key with a different one; restore (Phase 4) will need an explicit path.

The secret key is stored unencrypted. Encrypting it at rest would need a passphrase on every launch and would not stop a script running on the origin.

## 20. The app shows an event only after storage confirms it (2026-12-18)

`session.commit` writes to the store, then adds to the in-memory log. A failed write leaves the UI unchanged instead of showing something that would vanish on reload.

## 21. Display name is local-only for now (2026-12-18)

It is saved beside the key and not signed into any event. How names reach other people (signed profile event or invite payload) is a Phase 3 decision.

## 22. UI tests use plain DOM, no testing library (2026-12-18)

`app/test/app.test.tsx` renders into jsdom and drives it with a few local helpers. The production build is additionally driven in headless Chrome by hand before a phase is called done; that script is not in the repo yet.

## 23. Circles: a key, and a member list built from announcements (2026-12-18)

A circle is a random 32-byte key plus a name. Its ID is a hash of the key, so messages can say which circle they are for without revealing the key. Holding the key is what grants access. The member list is the set of people who have published a signed `circle.joined` event for that ID.

Consequences: an invite is a bearer secret (anyone who sees it can join), and nobody can be removed; the only remedy is a new circle. Both are stated in the UI's invite text.

## 24. Tools are shared by ownership, not per tool (2026-12-18)

A circle's contents are derived, with no extra event: its joins, its members' profiles, and every event of every tool *owned* by a member (`circleScope`). So a person's whole inventory is visible to all their circles, except tools they mark retired. A tool sub-lent into a circle its owner is not in stays invisible there. Per-tool or per-circle visibility would need a new owner-signed event; not built.

## 25. Messages: invites in the clear, everything else encrypted to a circle (2026-12-18)

Devices exchange two kinds of message (`core/src/message.ts`), independent of transport:

- **Invite**: circle name and key plus the inviter's name and membership. Not encrypted; it *is* the key.
- **Bundle**: signed events, optionally a "focus" event (the offer to review, the acceptance to record) or a borrow request. Encrypted with XChaCha20-Poly1305 under the circle key (`@noble/ciphers` 2.5.0), with the circle ID bound in as associated data. XChaCha's 24-byte nonce makes random nonces safe.

Every event inside a bundle is still verified individually; ones that fail are dropped and counted. A bundle does not say who sent it: authenticity comes from the signed events inside, and any member can relay anything.

## 26. A handover carries its own proof (2026-12-18)

An offer message includes everything needed to validate it from nothing: the tool's creation, latest details, and the full chain the offer builds on (`chainDependencies`), plus the giver's name. A receiver who has never synced can still check it. Cost: the message grows with the tool's history (about 415 bytes per past loan), so old tools need multi-frame QR or a link until Phase 4 lets the giver send only what the receiver lacks. A first handover fits one QR code; that is asserted in a test.

## 27. Borrow requests are signed messages, not log events (2026-12-18)

They change no custody, so they are not stored or gossiped. Opening one offers the owner a pre-filled loan. They are not kept after the screen is closed.

## 28. Transports: Base45 QR frames, fragment links, files (2026-12-18)

- QR: `qr` 0.7.2 (zero dependencies, same author as the noble libraries) for both drawing and camera decoding. Frames are 600 bytes with a 7-byte header (version, checksum, index, total), Base45-encoded for QR alphanumeric mode. Multi-frame codes simply cycle; no fountain coding.
- Link: payload in the URL fragment, capped at 2000 characters. The app clears it from the address bar on launch.
- File: the raw message bytes with a `.toolloop` extension, for anything too long for a link.

The app always offers link and file, and QR whenever the message fits in 255 frames. There is no shared `Transport` interface yet: all three just carry `Uint8Array` messages. Live sync (Phase 6) will add the first stateful one.

## 29. Display names are signed `profile.updated` events (2026-12-18)

Last-writer-wins like tool details. Identities created in Phase 2 get one published automatically on next launch. Unknown people are shown by fingerprint prefix. Supersedes decision 21.

## 30. Reconciliation by group digests (2026-12-18)

The plan called for a git-style heads exchange. Built instead: a summary of 8 bytes per tool (plus 8 for memberships and names), each a digest over that group's event IDs (`core/src/sync.ts`). Where digests differ, the whole group is resent. Heads only describe custody chains, and tool details, names and memberships are not chains; digests cover everything with one mechanism. The cost is resending events the other side already has, which is small because a tool's history is small.

An exchange is: summary, reply, reply. Each reply carries the replier's own summary, which is how a device that is merely behind finds out. It can take a message or two more when the exchange itself reveals new members. A property test checks convergence from arbitrary pairs of partial logs.

A plain "Sync" therefore opens with a small message (summary plus your name and membership) rather than Phase 3's full dump.

## 31. Gossip rides on handovers only when it is free (2026-12-18)

Offer and acceptance messages include the sender's summary only if that does not add a QR frame. If the receiver then sees the two devices differ, the app offers a "Sync with them" step. Events themselves are not piggybacked: without knowing what the other side has, guessing would bloat every handover.

## 32. Storage limits on arrival (2026-12-18)

Incoming events are refused beyond 500 tools per owner or 2000 events per tool, and names or joins that change nothing are dropped (`core/src/limits.ts`). Limits apply only to events from others, on arrival; nothing is ever deleted. The numbers are guesses meant to be far above real use.

## 33. Tool history is ordered by the chain, not the clock (2026-12-18)

`ToolView.history` lists applied custody changes by distance from `tool.created`, so it is identical on every device regardless of anyone's clock. Acceptances have no timestamp (decision 5), so a transfer shows the offer's time. The Activity tab merges histories across tools and does sort by those claimed times, newest first; a wrong clock can misplace an entry there but cannot change any state.

## 34. Backup file: scrypt + XChaCha20-Poly1305, whole device (2026-12-18)

A backup holds the identity key, circle keys and every event, encrypted under a key from scrypt (N=2^16, r=8, p=1; about 64 MB and a second or so per guess). Passphrases are NFKC-normalised and must be at least 8 characters. Restoring re-verifies every event. Files asking for more than 2^20 work are refused unread.

The app nags until a first backup exists and shows the date of the last one. It does not detect that the log has grown since; a stale backup still restores the identity, and events come back from friends by syncing.

## 35. New phone means move, not copy (2026-12-18)

Restore is only offered on a device with no identity, and the old device has an "Erase this device" action. Nothing technically stops someone restoring on two devices and using both; the UI warns that this creates conflicting records. Erase requires typing a confirmation word.

## 36. Re-share UI (2026-12-18)

The owner's lend form has a "they may lend it on" checkbox. A borrower of such a tool sees "Return or lend on" and picks from one list, each person marked as a return or a lend-on; a due date is offered only for a lend-on. A borrower cannot change whether it may be lent further: that stays the owner's decision for the whole loan.

A sub-loan can go into a circle the owner is not in. The offer carries the owner's name, and a circle's shared scope now includes the names of anyone who appears in its members' tool histories, so the owner sees who has the tool after syncing with the borrower. The outside holder's circle and own tools are not shared. Amends decision 24.

## 37. Live sync: Trystero 0.27.0 over Nostr relays, STUN only, opt-out at setup (2026-12-18)

Members who are online at once find each other through public Nostr relays and then talk directly over WebRTC (`transport/src/live.ts`). Choices:

- **Asked at setup, recommended.** Originally off unless switched on under "You". It proved useful enough that onboarding now asks, with the box ticked and marked recommended, and says what it costs: relays and circle members' devices can see the device's IP address. Unticking it keeps the app strictly offline. Identities created before this, and devices restored from a backup, keep whatever they had (off unless changed).
- **Room and password are derived from the circle key** (`liveRoomOf`), separately from the circle ID, so relays see only an unlinkable hash. Trystero encrypts signalling with the password.
- **No persistent network identity** (`identity: 'none'`), so relays cannot link a device across sessions or circles.
- **An explicit list of five relays** (`transport/src/relays.ts`) rather than Trystero's built-in thirty, because the CSP must name every host. A sixth was dropped during testing when it returned 503, which is the expected state of public relays.
- **No TURN.** Pairs of devices behind carrier NAT will not connect. Acceptable because live sync is a convenience; everything works without it.
- **Loaded on demand.** Trystero is a separate 150 kB chunk fetched only when live sync is first switched on.

Verified in Chrome between two browser profiles on one machine. Not yet tried between real phones on different networks.

## 38. Live sync runs the same exchange as manual sync (2026-12-18)

No new protocol: on a peer joining, send them a summary; on learning anything new, send everyone present a summary; on receiving one, reply if either side is behind (`app/src/live.ts`). Messages are the same encrypted bundles as over QR, so a relay or network attacker gains nothing a QR eavesdropper would not. Lost messages only delay things until the next change. Replies to any one peer are capped at 30 a minute so a broken peer cannot start a storm.

## 39. Offers can be accepted from a list (2026-12-18)

An offer is an ordinary event, so it reaches its recipient through any sync, live or manual. The app lists open offers addressed to you under "Waiting for you". With live sync on at both ends, a loan can therefore be arranged remotely with no codes exchanged. The QR/link handover remains for when a sync has not happened.

## 40. Web address `toolloop.mazzy.xyz`, application ID `xyz.mazzy.toolloop` (2026-12-18)

**Address.** A subdomain of a domain Adam already owns; no dedicated domain yet. The address is not cosmetic: browsers tie stored data to the origin, so every identity created at this address lives or dies with it, and invite and handover links embed it. Moving later means every user restoring from a backup at the new address. `toolloop` was chosen over `loop` because it says what it is; if the app is renamed, the old subdomain has to stay up regardless.

**Application ID.** Reverse-DNS of a domain Adam controls, which is the convention both stores expect and gives a pattern for later apps (`xyz.mazzy.<app>`). `com.apm963.*` would imply owning apm963.com, and `mazzy-xyz` is not valid in an Android package name (no hyphens). Proposed, not yet used anywhere; it becomes permanent at the first store upload.

**Hosting: S3 behind CloudFront** (stack `toolloop-hosting`, us-east-1, live since 2026-12-18). S3 website hosting alone is HTTP-only, and the app needs HTTPS for the camera, the service worker and installation. CloudFront also allows things GitHub Pages cannot: a real CSP response header including `frame-ancestors` (see decision 18), and the correct content type for the extensionless `apple-app-site-association` file that iOS Universal Links require. mazzy.xyz itself is already S3 behind CloudFront. Its certificate does not cover subdomains and its DNS is at the registrar, not Route 53, so this stack has its own certificate, and two CNAME records were added by hand: the certificate validation record (keep it; renewal depends on it) and `toolloop` pointing at the distribution.

## 41. Categories: free text, compared without case, shown in one spelling (2026-12-18)

A category is whatever the owner typed; the form suggests a built-in list of 36 plus every category already in use on tools the user can see, without restricting the choice (`app/src/categories.ts`). Two categories are the same if they match ignoring case and spacing.

The event keeps the spelling, not a lowercased key, because a key alone cannot be turned back into "Ladders & access". Convergence comes from two places instead: on save, a category matching a known one is stored with the known spelling; on display, every variant is shown in one spelling (the suggested one, else the most used, ties broken alphabetically so all devices agree). Browse can filter by category.

## 42. Backup reminders depend on change, not just time (2026-12-18)

The app records how many events and circles existed when a backup was exported. It reminds only when both are true: something has been added since, and the chosen number of days (default 14, range 1 to 365, set under "You") has passed. With no backup at all it reminds as soon as there is a tool or circle to lose. Supersedes the staleness note in decision 34.

"Changed" counts everything on the device, including records that arrived from friends, so in a busy circle the reminder will recur every interval even if the user did nothing themselves.

## 43. Format evolution: odd fields may be ignored, even fields must be understood (2026-12-18)

Replaces the original rule that any unknown field makes an event invalid, which would have made every addition a breaking change. Considered and set aside: a per-event schema version, a schema hash, and a signed ledger of schemas. Each can tell an old app that something is newer; none can tell it what to do, because the rules live in code, and a schema ledger would need a privileged signer, which this design has none of.

The rule, borrowed from the Lightning Network (`core/src/schema.ts`):

- The envelope (version, type, author, tool, previous event, time) is frozen. Its version number changes only if the envelope does.
- A field number or event-type code a version does not know is **ignorable if odd, must-be-understood if even**.
- Either way the event is verified, stored and passed on. Signing bytes rather than objects (decision 3) is what makes that safe.
- Ignorable: the event is otherwise read as normal, and the extra fields are kept for display.
- Must-be-understood: the event is not interpreted. If its author has standing over the tool (owner, anyone it has passed through, anyone it is on offer to), the tool is flagged `needsUpdate` and this version refuses to record handovers or reclaims on it. Without the standing test, any circle member could freeze anyone's tool.
- Payloads are capped at 4096 bytes, which bounds what ignored fields can make others store.

The app shows unknown data on the tool's page under "From a newer version of ToolLoop", as raw JSON.

So: descriptive additions take odd numbers; anything that affects custody takes even ones. `make` (19) and `model` (21) are the first additions under the rule. Copies of the app from before this change still reject unknown fields outright, so they drop tools that carry a make or model until they update.

## 44. One code per handover; history is not sent (2026-12-18)

Supersedes decision 26. A handover used to carry the tool's whole chain so the receiver could verify it from nothing, which grew by about 415 bytes per past loan without limit. Now it carries only the offer, the tool's creation and current details, and names. Its size no longer depends on history: a test lends and returns a tool twelve times and the message stays within a few bytes.

A receiver who already has the history checks the offer fully, as before. One who does not is told so and accepts on the giver's word (`acceptUnverified`). They can be sure who is offering, which tool, and that it is addressed to them; whether the records agree that the giver holds it is settled at their next sync. Until then the tool shows under "Borrowed by me" as waiting for records and cannot be handed on from that device. If the records disagree, the acceptance shows as not matching, or as a dispute if the giver's device was merely out of date, and the owner settles it.

To guarantee one code whatever the tool's details: handover codes use a larger frame (1200 bytes, QR version 25 at the lowest error correction, which exists for damaged print rather than screens); bundle contents are compressed with DEFLATE (`fflate` 0.8.4) when that helps; and the message sheds parts until it fits, in this order: sync summary, owner's name, latest details, and finally the tool's creation, leaving its name as an unsigned label. A test fills every field to its limit with text that does not compress and still gets one code.

A different barcode symbology was considered and rejected: QR has the highest capacity of the common ones (about 2950 bytes against 1900 for Aztec and 1550 for Data Matrix), and the app's decoder reads only QR.

The denser code decodes in tests and through a simulated camera. It has not been tried between real phones; if it proves unreliable, `HANDOVER_FRAME_BYTES` is the one number to lower.

## 45. What a circle shares, revised (2026-12-18)

Amends decisions 24 and 36. Because handovers no longer carry history, a sub-borrower in a circle the owner is not in must be able to get it by syncing. A circle now covers:

- every tool owned by a member, in full (unchanged);
- every tool that one member has handed to another, in full, whoever owns it;
- any other tool event signed by a member, by itself. Alone these name nothing, only IDs.

Borrowing a tool does not carry its details into the borrower's other circles; lending it on within one does. Coverage never shrinks as a device learns more, which reconciliation relies on: an earlier draft where it could shrink made two devices exchange the same event forever, and a property test caught it.

One consequence is accepted: two devices that each hold only fragments may lack, between them, the proof that a fragment belongs to the circle, and so not exchange it. A device with the whole picture always brings any other fully up to date; both properties are tested.

## 46. Tool photos: one cropped thumbnail, outside the log, passed hand to hand (2026-12-18)

Builds on decision 10. A tool has at most one photo: a 256-pixel square, WebP where the browser can write it and JPEG otherwise, aimed at under 40 kB and refused over 100 kB.

- **Every photo is cropped by the user.** After picking a picture the form is replaced by a "Frame the tool" step with no skip. The picture is moved with one finger and zoomed with two, around the point between them; a mouse wheel, trackpad pinch and a slider do the same. An uncropped phone photo makes a poor thumbnail and shows more of a home than people mean to share.
- **Every photo is redrawn from pixels** (`app/src/ui/thumbnail.ts`), so nothing of the original file survives: no location, camera details or capture time. Rotation is applied to the pixels and colour is converted to sRGB, so neither needs metadata. Capture time is deliberately not kept.
- **Photos live outside the event log**, in their own store, keyed by SHA-256. The owner's signed event names the hash, so any copy from anyone can be checked. Incoming photos are kept only if a known tool refers to them, the hash matches, and the bytes begin like a WebP or JPEG.
- **They travel only where there is room.** Over live sync, devices list the photos they lack and any peer that has them replies, owner or not. Otherwise a circle's photos can be sent as a file ("Send photos"). They never go in QR codes or links, so people who only scan codes see a placeholder initial.
- **They are in backups**, and a photo no tool refers to any more is deleted at the next start.

No server stores images. Since the licence allows it, anyone wanting hosted images is free to build that on top.

## 47. HEIC photos are decoded in the browser, on demand (2026-12-18)

iPhones save photos as HEIC, which Chrome and Firefox cannot open. The photo loader (`app/src/ui/thumbnail.ts`) tries the browser's decoder, then an `<img>` element, and finally, for files that identify themselves as HEIC, the `heic-to` library (1.6.7, a JavaScript build of libheif). The result goes through the same crop and redraw as any other photo.

Three consequences:

- **Size.** The decoder is 3.2 MB (about 800 kB compressed). It is a separate file fetched only when a HEIC file is actually picked, and it is left out of the offline cache, so decoding a HEIC photo needs a connection the first time.
- **Security policy.** The library runs its decoder in a worker created from its own source text, which the policy `worker-src 'self'` blocked. The policy is now `worker-src 'self' blob:`. Creating a worker already requires running script on the page, and such a worker inherits the page's policy, so this gives nothing to someone who can only inject markup. The library's "csp" build is used: no `eval`, no WebAssembly.
- **Licence.** `heic-to` and the libheif inside it are LGPL-3.0, unlike everything else the app ships (MIT or similar) and unlike the app itself (0BSD). It is used unmodified, as a separate replaceable file, which is the arrangement the LGPL is designed to permit. The README says so.

Verified in desktop Chrome with HEIC files made by macOS, including one at 12 megapixels. Not yet tried with a photo taken on an iPhone, which may carry rotation and other features those test files lack.

## 48. A sync exchange must end even when two devices cannot agree (2026-12-18)

Adam hit a loop: two phones each showing "Nearly synced" and a code for the other to scan, indefinitely. I could not reproduce it between two copies of the current version, in several realistic setups, so the cause is not confirmed. Two changes came out of looking:

- **A real asymmetry, fixed.** On arrival, a name or join was refused if the device already held one of the same or higher revision. The log, though, breaks ties by event ID. So two devices holding different, equally-ranked names for the same person would each refuse the other's and never agree. Arrival now uses exactly the log's rule.
- **A guard, whatever the cause.** Replies now say which of the other device's summaries they answer. A device stops, and says there is nothing more to scan, only when all of these hold: the other device has shown it has seen this one's current state, it brought nothing new, and this exact situation has already been answered twice. A reply that simply went unscanned fails the first test, so it is offered again for as long as it takes. A first version of the guard lacked that test and broke live sync over a lossy connection, which a test caught before it was deployed. The guard applies only to codes passed by hand; live sync keeps its per-minute cap instead, because dropped messages there look the same as a peer that will not budge.

The most likely cause of the original loop is two different versions of the app, since what a circle covers changed in decision 45 and a stale copy would count records differently. That is a guess.

## 49. Screens that expect a code back say so, and offer the scanner (2026-12-18)

Adam found the back-and-forth of codes hard to follow. Every screen that shows a code and expects one in return now has a button straight to the scanner ("Scan their code", "Scan their confirmation"), and the text says what the other app will do next, including that "In sync" means stop.

## 50. With live sync, a handover screen follows events instead of showing a code (2026-12-18)

Live sync greetings name their sender, so a device can tell when a particular person holds exactly what it holds (`caughtUp`). Handover screens use that:

- the giver's screen replaces the code with "Sent" once the receiver's device has the offer, and with "Done" once the acceptance has come back;
- the receiver's screen, after accepting, replaces the code with "Done" once the giver's device has the acceptance.

The sender's name in a greeting is not authenticated beyond the circle key, so a member could make another member's screen dismiss a code early. Nothing is recorded or lost by that; the code can be shown again from the tool's page.

## 51. Optional notifications through a push relay (2026-12-19)

Adam wanted people to receive things while the app is closed, with push notifications and delivery after being offline, and asked about AWS AppSync. AppSync Events only delivers to devices that are connected, queues nothing and sends no pushes, so it would have replaced the one part (live sync) that already worked. Built instead, per `docs/push-relay.md`: browser Web Push, sent through a small relay.

The browser vendors' push services already queue for offline devices and wake the app's service worker, for free. They cannot be called from a web page, and require requests signed by the application's key, so a server has to do the sending. That server is the whole backend: one Lambda function that forwards a message it cannot read.

This ends "no servers" as an unqualified claim, deliberately and only where someone chooses it:

- **The relay is a build-time option** (`VITE_PUSH_RELAY_URL`). A build without it has no notification feature, no relay in its security policy, and describes itself as entirely peer-to-peer. A build with it says a relay forwards encrypted notifications, names the relay's host, and offers notifications as an opt-in under "You".
- **Nothing depends on it.** Every flow works without notifications; a push only gets the news there sooner.
- A mailbox for bulk catch-up was considered and left for later. Images will not go through any such store.

Verified end to end on the live site with real Chrome through Google's push service: with the receiving app closed, a join and an offer each produced a correctly worded notification, and reopening the app went straight to the offer. Not yet tried on iOS (which needs the app installed to the Home Screen), Firefox or Safari, and how long each service really holds a message is untested.

## 52. The relay keeps nothing and makes its own signing key (2026-12-19)

`relay/src` is three files with no dependencies beyond Node: Web Push encryption (RFC 8291) and the signed header (RFC 8292) written against Node's built-in cryptography, and a handler. A test decrypts its output with an independent implementation built on a different library, and the real-browser test above confirms it against Chrome.

The signing key is generated by the function on first use and stored as an encrypted Systems Manager parameter that only the function's role can read. It has never existed outside AWS: not in the repository, a template, a deploy script or a terminal. Parameter Store rather than Secrets Manager because standard parameters are free and Secrets Manager charges per secret per month. The parameter is not part of the CloudFormation stack, so it survives the stack being deleted; losing it would orphan every subscription.

The relay logs the push service's host name and the result of each request, and nothing else.

## 53. Abuse controls on the relay, and one that was dropped (2026-12-19)

- It forwards only to the push services of Google, Apple, Mozilla and Microsoft, over plain HTTPS with no redirects, so it cannot be pointed at arbitrary addresses.
- Push services reject messages not signed by the key a subscription was made with, so it cannot reach other applications' users.
- Payloads are capped at 3000 bytes and the function's concurrency at 5, which bounds traffic and cost.
- Browsers may call it only from the app's own address (CORS). That stops other websites borrowing it, not a determined caller.

**Dropped: the per-device token** agreed in discussion. The idea was that the relay would issue a token for a push address and require it on every send. But the relay would have to give that token to whoever presents the address, and pushing already requires the address *and* the device's two encryption keys, which a device shares only inside its circles, encrypted. The token would have added a round trip and no protection. A token delivered *by push* to prove possession would be real protection and could be added later.

**Not set up: the spending alarm.** The template can create an AWS budget that emails past a threshold, but it needs an address and none was supplied. Circle members can also pester each other with notifications, as they can with records; the remedy is the same, a new circle.

## 54. What is pushed, and how it is received (2026-12-19)

Browsers require a visible notification for every push, so only things addressed to one person are sent: an offer (to its recipient), an acceptance (to the offerer), a reclaim (to whoever the records said held the tool), a borrow request (to the owner), and a join (to the members the joiner knows of). New tools and edits are not pushed.

The message is the same encrypted bundle that would have gone in a QR code. On arrival the service worker does two things: it puts the message, untouched, in an inbox store, and it reads it, without writing anything to the log, to word the notification. When the app next opens (or immediately, if it is open) it takes the inbox in through the ordinary path and, if something needs a decision, goes straight to it. Keeping the service worker read-only means the app remains the only writer of records.

Where to notify someone is a signed `push.updated` record, shared with fellow circle members like a display name. Its type code is odd, so versions from before it existed keep and ignore it (decision 43). An invite also carries the inviter's push address, in the clear like the rest of an invite, so that whoever joins can tell them at once.

## 55. Push messages travel as text (2026-12-19)

The first real test delivered notifications with nothing in them. Narrowed down by sending directly to Google's push service: text payloads reached Chrome's service worker intact, and binary payloads arrived as no data at all, with this project's encryption and with the reference `web-push` library alike. So messages are base64-encoded before sending. That costs a third of the space: 3000 bytes at the relay carry 2250 bytes of message, still more than the largest handover (1200).

Why Chrome does this was not established; the behaviour was. Unit tests could not have found it, since every layer was individually correct.

## 56. The service worker is built from source (2026-12-19)

Supersedes the mechanism in decision 17, not its policy. The worker was a string template emitted by the build. It now handles pushes, which needs the app's own code (decoding, verification, storage), so it is written in TypeScript (`app/src/sw.ts`) and built as a second, self-contained bundle after the app, with the list of files to cache injected. Still no Workbox. It grew from about 1 kB to about 100 kB.

## 57. Relay alerts: a busy alarm and a budget scoped to ToolLoop (2026-12-19)

Completes the part of decision 53 that was waiting for an address. Two alerts, because they catch different things:

- **A CloudWatch alarm** on the relay handling more than 20,000 requests in a day (friend-group use is a few dozen). It fires within a day, before any bill exists. Within the alarm free tier.
- **An AWS budget of $1 a month** as the backstop on actual money. It counts only resources tagged `project=toolloop`, which both stacks apply, because the account holds unrelated things that already cost more than that; an account-wide limit would always be exceeded. This needed `project` switched on as a cost allocation tag in Billing, a one-off account setting made outside the template. Tagged costs only count from that day on.

The address is a stack parameter given at deploy time (`ALERT_EMAIL`). CloudFormation remembers it for later deploys and it is not in the repository. Adam offered a Gmail address and a forwarding one on his own domain; the Gmail one was used, since an alert about this account should not depend on mail forwarding that runs in the same account.

## 58. One sentence per choice, detail behind "Learn more" (2026-12-19)

Adam found setup and the "You" page too wordy, at the risk of overwhelming people, and asked for a one-sentence summary with the full text available on request. Each choice or section is now a heading, at most one short sentence, and its control. The earlier text, unchanged in substance, sits in a closed `<details>` element labelled "Learn more" beside it.

`<details>` rather than a tooltip or modal: it is native, works by keyboard and screen reader without script, needs no positioning on a small screen, and keeps the explanation next to the thing explained. The one thing still shown in full at setup is that the identity lives only on this device, since that is the warning people most need and least expect.

What was not shortened away: anything a person must know to choose. The disclosures about what live sync and notifications reveal are one tap away from the checkbox they concern, and each build still says whether it uses a relay, and which, under "About ToolLoop".

**Setup now asks about notifications**, ticked and marked recommended like live sync, in builds that have a relay and browsers that can take them. Ticking it leads to the browser's own permission prompt on "Create my identity". Declining there, or any failure to subscribe, still creates the identity with notifications off; they can be turned on later under "You", where a failure is explained. The permission request is started before any waiting, because some browsers only allow it during the tap itself.

## 59. No automatic spending cut-off, for now (2026-12-19)

Adam asked for a hard account-wide spending limit of $100 against a denial-of-wallet attack. AWS has none: budgets alert, or trigger a few specific actions, on billing data that lags by most of a day. A real cap means capping each thing a stranger can drive up:

- **The relay** is already bounded by its concurrency limit of 5 (roughly $50 a month if hammered without pause, an estimate), and the busy alarm emails within a day. Not done: having that alarm switch the relay off.
- **The website** is not bounded: downloads beyond CloudFront's free monthly allowance are charged per gigabyte. Not done: an alarm that disables the distribution, or moving to a CloudFront pricing plan without overage charges (its terms unchecked).

Deferred by Adam, who chose to accept the risk while the app has no users. The alerts in decision 57 remain the only protection.


## 60. Private notes for loans to and from people outside ToolLoop (2026-12-19)

Adam borrows from, and lends to, people who do not use the app, and wanted to keep track of those too. A loan here needs two signatures, and someone without the app has no key to sign with, so these cannot be records. They are **notes**: unsigned, kept in the device's own storage beside the log, included in backups, and never sent to anyone. Chosen by Adam: private only.

- **Borrowed:** a note with the tool's details, the person's name as typed, since when, and an optional due date. Listed under "Borrowed by me", labelled "Your note".
- **Lent:** a note attached to one of your own tools that the records show at home. On your device the tool reads "With Dave (your note)". Everyone else's still shows it at home, so making the note offers (ticked by default) to mark the tool "not lending right now", an existing signed setting that reveals neither who has it nor that it is out. Removing the note undoes that, unless the listing has been changed by hand since.

Why not signed events: a signature nobody else ever sees proves nothing, and keeping notes out of the log means no sync rule could ever leak one. Why private: shared, a note would name a person to people they never agreed to share with, would look like a countersigned loan without being one, and would put a tool in the catalog that is not the note-writer's to lend. Kept private, a note is a claim against yourself that only you can read, and there is nothing to abuse.

Backup reminders count a note changed since the last backup as a change. A note's photo is kept like a tool's.

## 61. A note becomes a record only with both signatures (2026-12-19)

When the other person does join, the note should become an ordinary loan, without anyone being able to claim a note uninvited or be made the owner of something they do not want.

- **Borrowed:** the borrower picks the member who is that person and sends them a **claim**: "I have this of yours", with the details and dates, signed, addressed to that one member, encrypted to a circle they share. The owner's app shows it; confirming adds the tool (or uses one they had already listed) and offers it to the borrower, who accepts as usual and is asked whether the offer replaces the note. The result is a normal tool with a normal two-signature history.
- **Lent:** the owner uses "Lend this" as for any loan. The note is removed once the signed records say the tool is with someone, or lost.

A claim is a message like a borrow request, not an event: on its own it records nothing. It rides in a new, last element of a bundle. Versions from before it read the elements they know and see a plain sync, which is harmless: the sender can simply ask them to update.

**Joining is a separate step from the claim** (Adam left this to whatever matched existing patterns). Invites are in the clear and carry a circle's key; everything about tools travels encrypted to a circle the two already share. A claim inside an invite would be the one message about a tool readable by anyone who saw it.

The photo is not sent with a claim: it would not fit a code, and the owner can add their own.

**"Since".** The signed history would otherwise say the loan began on the day it was written down. An offer may now carry `since`, the time the two say the tool really changed hands, shown in the history as "they say since". Like every time in an event it is a claim, it changes nothing about custody, and its key is odd (29), so earlier versions keep and ignore it.

## 62. Asking for a tool back (2026-12-19)

Adam asked whether a lender could ask for a tool back from within the app. They could not: the owner could only mark it as back unilaterally. Now the owner, or anyone the tool passed through on its way to whoever has it, can send "Ask for it back" with an optional message. The holder sees who is asking, and a button that opens the return already addressed to them. With notifications on, it arrives as one.

It is the same signed message as a borrow request, with no change to the format. Which of the two it is follows from the records: from someone who lent the tool to the person now holding it, it is a request to return it. A version from before this shows it as a request to borrow, with the message intact. Like a borrow request it is only a message. Nothing is recorded until the tool is handed back, and received requests are not kept (see the roadmap).

## 63. An optional label reader, on the device, behind a build flag (2026-12-19)

Adam asked whether typing in a tool's details could be made much easier without a server doing the work. It can: the app reads the text in a photo of the tool or its nameplate and fills in what it recognises. Nothing is uploaded.

**The engine** is PaddleOCR's PP-OCRv6 "tiny" models (Apache-2.0) on ONNX Runtime's WebAssembly build, through the `ppu-paddle-ocr` library. Chosen by trying the candidates on real photos:

- Tesseract, the usual choice in a browser, is built for scanned pages. On photos of tools it returned noise.
- The "small" PaddleOCR models are five times the download, three times slower, and read these photos no better (on some, worse).
- The tiny models are about 6 MB and take a few tenths of a second per pass on a laptop.

**Why a flag** (`VITE_LABEL_READER`), when it needs no server and so would work in every copy: it brings in two dependencies that have had none of the scrutiny the cryptographic ones have, into an app whose storage holds a private key, and it needs a loosening of the security policy (`'wasm-unsafe-eval'`, so WebAssembly may be compiled). The default build stays as it was. The official site turns it on. `ppu-paddle-ocr` is pinned to a release more than a week old (6.11.0), as decision 1 does for new releases.

**Containing it.** Three things were needed, the second found only by watching what the built app fetched:

- The models are not in npm. The build downloads them once and refuses any file whose hash differs from the one recorded in `app/build/label-reader.ts`.
- Left alone, the runtime fetched its WebAssembly from a public CDN, and the security policy did not stop it. A worker loaded from a file is governed only by headers sent with that file, and a static site sends its policy in the page. The runtime is now served from the app's own address, and the worker is started from a blob that imports the real script, which makes it inherit the page's policy. Checked in a browser: the worker can reach nothing outside the app's address.
- The reader, its runtime and its models (about 10 MB compressed) are fetched the first time someone uses it, never at install, and kept in a cache of their own that app updates do not clear.

## 64. How a photo is read (2026-12-19)

Tuned on 24 photos Adam took of his own tools, in a house and a garage, in ordinary light: whole tools, nameplates, packaging, some sideways, some worn.

One pass over the whole photo was not enough. Print large enough to read at a glance and the small print of a nameplate need different magnifications, and a label photographed sideways reads as nothing, or worse, as confident nonsense. So:

1. **A quick look** at the photo shrunk to 1000 pixels, turned each of four ways. Whichever way yields the most legible text is taken as upright. This also reads large print.
2. **A close look** at the full photo (up to 4000 pixels) cut into four overlapping tiles, that way up. Text cut by a tile's edge is dropped, since the neighbouring tile has it whole.
3. If the quick look found nothing, the close look is tried upright, then sideways each way, and the result that makes most sense as a label wins: one with a maker's name or a word like "blower" in it, not merely the most characters.

Photos are shrunk by halves. Shrinking a 12-megapixel photo in one step skips most of its pixels and destroyed small print in testing.

**What is made of the text** is rules, not a model (`app/src/label/parse.ts`), because the labels turned out to say more than expected: most name the tool in words ("CORDLESS DRILL DRIVER", "2 HP ROUTER"), which gives the name and, from a table, the category.

- **Make:** a list of about seventy makers, matched through one misread letter and inside web addresses; failing that, a web address, or a word in clear capitals that the label repeats or prints large.
- **Model:** a word of letters and digits in a short line, preferring one announced as "MOD" or "ITEM". Most of the rules say what is *not* a model: voltages, serial numbers, standards, postcodes.
- **Name:** the most prominent short line made mostly of words tools are called by.

It only fills boxes the user has left empty, says which it filled, and offers the rest of what it read when it found no name. Where it is unsure it offers nothing: a wrong guess has to be noticed and removed, which is worse than an empty box.

**Result on those 24:** something useful for 21. Of the labels' 21 makers it found 19, of 15 model numbers 14, of 14 names 11, with no wrong values. One photo had nothing to find; two defeated it (outline lettering on a translucent bottle, and a small glossy plate). These are the photos the rules were written against, so the figures are a ceiling, not a forecast. The text read from each is kept as a test fixture (`app/test/fixtures/labels.json`); the photos are not in the repository.

Time: 4 to 10 seconds a photo on a laptop. Not measured on a phone.

## 65. What the label reader does not do (2026-12-19)

- **Look up barcodes.** Reading one on the device is easy and yields only a number. Turning it into a product needs a database someone hosts, who would learn what each user owns. Barcodes are also mostly on packaging, not tools.
- **Recognise a tool by its shape.** The small image classifiers that fit in a browser know a handful of tools. Models that would do it well are tens to hundreds of megabytes and were not tried. Since most labels name the tool anyway, reading turned out to cover much of this.
- **Use the phone's own text scanner.** Recent iPhones and Android keyboards can scan text into any text box, with nothing for the app to do. That is one field at a time and depends on the phone, but it is there for anyone whose copy has no reader.

## 66. A crash screen that does not depend on the app (2026-12-19)

Adam's installed copy showed an empty screen after an update, not for the first time, and recovered by itself before the cause was found. On a phone there is no console to read, so the next occurrence would have been as opaque as this one.

`app/public/boot.js` is a small plain script, loaded before the app and importing nothing, so it works when the app's own code fails to load. It shows a screen with an apology, "Try again", "Repair the app and reload" and a "Show error" toggle, in three cases:

- an error, a rejected promise, or a script that would not load, **before the first screen is up**;
- the same **later, if the screen has been left empty**. An error in the background while the app is otherwise working is recorded but does not take the screen away from someone mid-task;
- **no first screen after 15 seconds**. A start that hangs throws nothing, so only a timer catches it. The app reports each step of starting (opening storage, checking notifications, and so on), and the report says which it stopped at.

The report has the version, the step, the errors with their stack traces, the state of the service worker, and which caches and databases exist. It leaves out the part of the address after `#`, which can carry a message. The last one is kept (in `localStorage`, which holds nothing else) and can be read under "You", along with errors recorded since the app was opened.

"Repair" unregisters the service worker and deletes the cached copies of the app's files, then reloads. It does not touch the database. It is offered, not done automatically: the cause of the empty screens is not known, and repairing silently would hide the evidence.

**The cause was not established.** Nothing had been deployed between the screen going empty and it working again. Two things that could hang or stall a start were tightened anyway: starting no longer waits more than three seconds for the browser to report its notification subscription, and a copy of the app left open now lets go of the database when a newer copy needs to upgrade it.
