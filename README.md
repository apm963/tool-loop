# ToolLoop

Keep track of who has borrowed whose tools, among friends. No accounts, no ads, no tracking. Peer-to-peer: your data lives on your devices, not on a server.

## Just want to use it?

**Open [toolloop.mazzy.xyz](https://toolloop.mazzy.xyz) on your phone.** That is the official, always-current copy of this code. There is nothing to sign up for.

1. Open the link and add it to your home screen (Share → Add to Home Screen on iPhone; the install prompt on Android). It then works offline, like an app.
2. Enter a name. ToolLoop creates your identity on your device.
3. Add your tools, create a circle, and invite a friend by showing them a QR code or sending a link.
4. **Make a backup** under "You". Your identity exists only on your device. Nobody can recover it for you, because nobody else ever has it.

## What it does

- **Inventory.** List the tools you own, with a photo, category, make, model and notes, and mark any as "not lending right now" or retired.
- **Circles.** A circle is a group of friends who can see each other's tools and who has what.
- **Lending and returning.** The giver shows one QR code, the receiver scans and accepts, and the giver scans the confirmation. Both sides sign, so nobody can claim you borrowed something you did not. It also works remotely, by link or file.
- **Lending on.** An owner can allow a borrower to lend a tool further, and still see where it ended up.
- **Due dates, history and activity.** Overdue loans are flagged. Every tool has a history of where it has been.
- **Requests.** Ask an owner for a tool from the catalog; it opens on their side as a ready-to-send loan. Lent something out and need it? Ask for it back the same way.
- **Friends who are not on ToolLoop.** Note down what you have borrowed from them, or lent to them. Notes are private to your device. If they join later, a note can become a proper record, signed by both of you.
- **Backup and moving phones.** An encrypted backup file restores everything on a new device.
- **Reading the label (optional).** Photograph a tool or its nameplate and the app fills in the make, model, name and category where it can read them. The photo is read on your device and goes nowhere. Available on the official site.
- **Notifications (optional).** Hear about it when someone hands you a tool, accepts yours, or asks to borrow one, even with the app closed. Available on the official site; see below for what it involves.
- **Live sync (optional).** Members who are online at the same time stay in step automatically, with no codes to scan. Setup recommends it and lets you decline.

## How it works

The app needs no backend. The site is a set of static files; after the first load, it runs entirely on your device, and devices exchange records directly: by QR code, link, file, or a live connection between two phones.

The one exception is optional, and off unless you turn it on: notifications. Phones only accept notifications from a server, so the official site runs a small relay that forwards them. It forwards messages it cannot read, stores nothing, and the app works the same without it. A copy of ToolLoop can be built with no relay at all, in which case it has no notification feature and nothing but your friends' devices ever receives your data. Each copy says which kind it is under "You", in "About ToolLoop". The design is in [`docs/push-relay.md`](docs/push-relay.md).

- **Your identity is a key pair** generated on your device. The public half is your ID.
- **Everything that happens is a signed event** (a tool was created, offered, accepted, reclaimed). Each tool's events form a chain in which every event refers to the one before it, so history cannot be quietly rewritten. Who holds what is worked out from the events, never stored separately.
- **A loan needs two signatures:** the giver's offer and the receiver's acceptance.
- **If two devices record conflicting things** (say, the same tool handed to two people), both versions are kept and shown to the owner as a dispute. Nothing is resolved silently.
- **A circle shares a secret key.** Everything members exchange is encrypted with it, whether it travels by QR code, link, file or live connection.
- **Older and newer copies of the app can coexist.** Anything a newer version records is kept and passed on by older ones, which either ignore it safely or say plainly that they need updating.
- **Devices sync by comparing notes.** Whenever two devices exchange anything, they can work out what the other is missing and send just that.

No blockchain, tokens or wallets are involved: only signatures and hashes.

[`DECISIONS.md`](DECISIONS.md) records each design choice and the reason for it. [`ROADMAP.md`](ROADMAP.md) shows what is built and what is not.

## What to know before relying on it

- **This is young software and has not had a security audit.** It uses established cryptography libraries that have been independently audited (though not at the exact versions pinned here) and no home-made primitives. The design built on top of them has only been reviewed by its author.
- **Lose your device without a backup and your identity is gone.** Your friends still hold the shared records, but nothing can prove you are you.
- **An invite is a secret.** Anyone who sees it can join that circle. Members cannot be removed; the remedy is a new circle.
- **Circle members see your whole inventory,** apart from tools you retire, and who has borrowed what.
- **Notes about people outside ToolLoop are yours alone.** Nobody has signed them, they are never sent to anyone, and they are in your backups. Your circles still see a tool you noted as lent out as being at home.
- **Notifications, if you turn them on,** share an address for your device with your circle members and pass, encrypted, through the relay and your browser maker's notification service (Apple, Google, Mozilla or Microsoft). Neither can read them; both can see that your device received something, and when.
- **Live sync, if you leave it on,** reveals your internet address to a handful of public relay servers and to your circle members' devices. They cannot read what you share.
- **Photos are stripped and small.** A tool photo is cropped by you and redrawn as a small thumbnail, which removes location and other hidden data. Photos reach friends over live sync or as a file, not through QR codes.
- **Tested so far in desktop Chrome.** Phones, Safari and Firefox are the next thing to check; see the roadmap.

## Development

Requires Node.js 22 or newer.

```sh
git clone git@github.com:apm963/tool-loop.git
cd tool-loop
npm install
npm run dev        # the app, with hot reload
```

| Command | What it does |
|---|---|
| `npm run dev` | Start the app locally |
| `npm test` | Run every package's tests |
| `npm run typecheck` | Type-check every package |
| `npm run coverage` | Tests with coverage thresholds |
| `npm run build` | Production build into `app/dist` |
| `npm run preview` | Serve the production build (the only mode with the service worker and strict security policy) |

### Layout

| Folder | Contents |
|---|---|
| [`core/`](core) | Identity, events, signing, validation, the state reducer, encryption, sync. Pure TypeScript with no browser APIs, so it can run anywhere. |
| [`storage/`](storage) | IndexedDB persistence behind an interface, and encrypted backup files. |
| [`transport/`](transport) | Ways to move a message between devices: QR codes, links, files and live connections. |
| [`app/`](app) | The SolidJS user interface, built as an installable PWA. |
| [`relay/`](relay) | The optional notification relay: one small function with no dependencies. |
| [`infra/`](infra) | The AWS templates and deploy scripts behind toolloop.mazzy.xyz. |

Built with TypeScript, SolidJS, Vite and Vitest. Cryptography is from the [noble](https://paulmillr.com/noble/) libraries.

## Hosting your own copy

The build is plain static files and runs from any HTTPS host. Two things to know:

- **Identities belong to the address they were created at.** Browsers keep each site's data separate, so someone who set up at toolloop.mazzy.xyz will not find their identity at your address, and links made by one copy open that copy. Friends who want to share tools need to use the same one.
- **HTTPS is required** for the camera, offline support and installation.

`infra/hosting.yaml` is a CloudFormation template for a private S3 bucket behind CloudFront, and `infra/deploy.sh` publishes to it. Neither is needed for other hosts.

**The label reader is off unless you ask for it.** Build with `VITE_LABEL_READER=1` to include it. That adds two dependencies this project has not vetted as it has the rest (Microsoft's ONNX Runtime and a small OCR library), downloads three model files at build time, checked against hashes recorded in `app/build/label-reader.ts`, and adds about 21 MB to what you host (about 10 MB if your host compresses it). People only download it if they use the feature. It needs no server: everything runs in the browser.

**Your copy is entirely peer-to-peer unless you choose otherwise.** `npm run build` produces an app with no notification feature that contacts no server of yours. To offer notifications, deploy a relay (`infra/deploy-relay.sh`, or run `relay/src` anywhere that can serve HTTPS) and build with `VITE_PUSH_RELAY_URL` set to its address. The app's wording and security policy follow that setting. Pass `ALERT_EMAIL` to the relay's deploy script to be emailed if it gets unusually busy or starts to cost money.

## Contributing

Issues and pull requests are welcome, and are accepted under the same licence as the rest of the project. For anything that changes how events are signed, validated or synced, please open an issue first: those rules have to stay identical on every device, and `DECISIONS.md` explains why they are the way they are.

## Licence

[0BSD](LICENSE). Use it, change it, sell it, fold it into something else: no permission needed and no credit required.

One exception among the things the app loads: the decoder for iPhone HEIC photos, [heic-to](https://github.com/hoppergee/heic-to) (built on [libheif](https://github.com/strukturag/libheif)), is licensed under the LGPL-3.0. It is used unmodified and shipped as a separate file that is only fetched when someone picks a HEIC photo. The 0BSD terms cover this project's own code, not that file.

You don't owe this project anything, not even a mention. If you improve it, though, please consider sending the change back here so everyone benefits. If now is not the time, later is fine too.
