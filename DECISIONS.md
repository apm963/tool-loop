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

## Planned, not yet built

Recorded in the approved plan; each gets an entry here when implemented: QR budget of 600 bytes per frame with Base45; git-style heads reconciliation; XChaCha20-Poly1305 for circle and backup encryption; "move, not multi-device" for new phones; STUN-only live sync.
