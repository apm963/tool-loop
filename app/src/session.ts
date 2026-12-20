import {
  acceptTransfer,
  acceptUnverified,
  admit,
  AuthoringError,
  circleIdOf,
  createTool,
  decodeMessage,
  detailEvents,
  encodeBundle,
  encodeInvite,
  fingerprint,
  generateIdentity,
  identityFromSecret,
  isOverdue,
  isPhoto,
  joinCircle,
  liveRoomOf,
  MAX_DISPLAY_NAME,
  newCircleKey,
  offerTransfer,
  photoId,
  photoType,
  reclaimTool,
  signClaim,
  signRequest,
  summarize,
  syncReply,
  updateProfile,
  updatePush,
  updateTool,
  type AuthoringErrorCode,
  type BorrowRequest,
  type CircleId,
  type EventId,
  type HistoryEntry,
  type Identity,
  type Invite,
  type Listing,
  type LoanClaim,
  type OwnerReclaim,
  type PendingOffer,
  type PublicKey,
  type SignedEvent,
  type ToolDetails,
  type ToolId,
  type ToolView,
  type TransferOffer,
} from '@toolloop/core';
import {
  exportBackup,
  openLog,
  readBackup,
  restoreBackup,
  type BorrowedNote,
  type LentNote,
  type Persistence,
  type Store,
  type StoredCircle,
  type StoredNote,
} from '@toolloop/storage';
import { frameCount, HANDOVER_FRAME_BYTES, MAX_PUSH_BYTES, type JoinLive, type PushGateway } from '@toolloop/transport';
import { categoryKey, categoryLabels, tidyCategory } from './categories';
import type { LabelSuggestion } from './label/parse';
import { startLive, type LiveSync } from './live';
import { createSignal, type Accessor } from 'solid-js';

const bytesToHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export interface Person {
  publicKey: PublicKey;
  /** Their published display name, or a short form of their fingerprint if we have not received one. */
  name: string;
  fingerprint: string;
  isMe: boolean;
}

export interface Recipient {
  person: Person;
  isReturn: boolean;
}

export interface CircleView {
  id: CircleId;
  name: string;
  members: Person[];
  /** Other members' devices connected right now, or null when live sync is off. */
  online: number | null;
}

/** An open offer addressed to this user, however it arrived, ready to be reviewed. */
export interface OfferReview {
  /** Null when this device has not yet received the events that describe the tool. */
  tool: ToolView | null;
  toolId: ToolId;
  name: string;
  offer: PendingOffer;
  from: Person;
  /**
   * True when this device lacks the tool's history and so cannot confirm, yet,
   * that the records agree the giver holds it.
   */
  provisional: boolean;
}

/** Something this user accepted whose history has not reached this device yet. */
export interface AwaitingRecords {
  tool: ToolView | null;
  toolId: ToolId;
  name: string;
  from: Person;
}

export interface BackupStatus {
  /** When the last backup was made, or null if never. */
  last: number | null;
  /** Whether anything has been added to this device since then. */
  changed: boolean;
  /** Whether it is time to remind the user. */
  due: boolean;
  reminderDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Most photos asked for in one message, and most photo data sent in one reply. */
const MAX_PHOTO_WANTS = 50;
const MAX_PHOTO_REPLY_BYTES = 2 * 1024 * 1024;
/**
 * How many times to answer the very same situation, once the other device has
 * shown it has seen our side of it, before concluding that answering is not
 * helping.
 */
const MAX_IDENTICAL_REPLIES = 2;
export const MAX_REMINDER_DAYS = 365;

/** What a scanned code, opened link or imported file turned out to be. */
export type Incoming =
  | { kind: 'invite'; invite: Invite; from: string[]; alreadyMember: boolean }
  | ({ kind: 'offer' } & OfferReview)
  /** `reply`, when present, is a sync message to show back: the sender is missing things we have. */
  | { kind: 'transferred'; tool: ToolView; holder: Person | null; reply: Uint8Array | null }
  /** `back` is true when the sender lent this tool to this user and is asking for its return. */
  | { kind: 'request'; tool: ToolView | null; from: Person; request: BorrowRequest; back: boolean }
  /** Someone says they have a tool of this user's, borrowed before this user had ToolLoop. */
  | { kind: 'claim'; from: Person; claim: LoanClaim }
  /** `refused` counts records turned away for exceeding storage limits. */
  | {
      kind: 'synced';
      circle: CircleView;
      added: number;
      refused: number;
      photos: number;
      reply: Uint8Array | null;
      /**
       * True when the two devices still differ but have already sent each other
       * everything they can, so going round again would achieve nothing.
       */
      stalled: boolean;
    }
  | { kind: 'error'; message: string };

/** `onProgress` is given early guesses while a slow device is still reading. */
export type ReadLabel = (photo: Blob, onProgress?: (early: LabelSuggestion) => void) => Promise<LabelSuggestion>;

export interface SessionDeps {
  now(): number;
  checkPersistence(): Promise<Persistence>;
  requestPersistence(): Promise<Persistence>;
  /** Told what starting up is about to do, so that if it never finishes, the crash screen can say where. */
  stage?(name: string): void;
  /** Starts the app again from storage, after a restore or an erase replaced what is in it. */
  restart(): void;
  /** How to reach other members over the internet. Leave out where live sync is unavailable. */
  joinLive?: JoinLive;
  /**
   * How to send and receive notifications. Present only in a build made with a
   * relay; without it the app is purely peer-to-peer and offers no notifications.
   */
  push?: PushGateway;
  /** The relay's host name, for telling the user where their notifications pass through. */
  relayHost?: string;
  /**
   * Reads the text on a tool in a photo and guesses its details, on this
   * device. Present only in a build made with the label reader.
   */
  readLabel?: ReadLabel;
  /** Turns image bytes into something an <img> can show. Defaults to a browser object URL. */
  objectUrl?(bytes: Uint8Array, type: string): string;
}

/** Everything the UI can read or do. State is derived from the event log; the accessors are a view of it. */
export interface Session {
  profile: Accessor<Person | null>;
  /** Tools this user owns, by name. */
  tools: Accessor<ToolView[]>;
  /** Tools this user currently holds but does not own. */
  borrowed: Accessor<ToolView[]>;
  /** Other members' tools, grouped by owner, leaving out retired ones. */
  catalog: Accessor<{ owner: Person; tools: ToolView[] }[]>;
  circles: Accessor<CircleView[]>;
  /** Offers made to this user that they have not yet accepted. */
  waiting: Accessor<OfferReview[]>;
  /** Handovers this user accepted before their device had the tool's history. They settle at the next sync. */
  awaitingRecords: Accessor<AwaitingRecords[]>;
  /** Whether live sync can be used here at all, and whether it is switched on. */
  live: Accessor<{ available: boolean; enabled: boolean }>;
  persistence: Accessor<Persistence>;
  backupStatus: Accessor<BackupStatus>;
  /**
   * The relay this copy of the app was built to use for notifications, or null
   * for a purely peer-to-peer build. The app describes itself accordingly.
   */
  relayHost: string | null;
  /**
   * `available`: this build has a relay. `supported`: this browser can receive
   * notifications as it is running now. `enabled`: this user has turned them on.
   */
  notifications: Accessor<{ available: boolean; supported: boolean; enabled: boolean }>;
  /**
   * Every category worth suggesting: the built-in list plus any in use on tools
   * this user can see, each with the one spelling to show for it.
   */
  categories: Accessor<{ key: string; label: string }[]>;
  /** What has happened recently to any tool this user can see, newest first. */
  activity: Accessor<{ tool: ToolView; entry: HistoryEntry }[]>;
  /**
   * Private notes of tools borrowed from people who do not use ToolLoop.
   * Nobody else's app sees these.
   */
  borrowedNotes: Accessor<BorrowedNote[]>;
  /** Reads a tool's details off a photo of it, or null in a build without the label reader. */
  readLabel: ReadLabel | null;
  /** Stored events that failed verification on load and were ignored. */
  skippedEvents: number;

  person(publicKey: PublicKey): Person;
  tool(id: ToolId): ToolView | null;
  /**
   * Who this user may hand the tool to right now. Empty if they do not hold it.
   * `isReturn` separates giving it back from lending it (on) to someone new.
   */
  recipients(tool: ToolView): Recipient[];
  /**
   * True when live sync has shown that this person's device holds everything
   * this one does, right now. Anything just recorded here has reached them, so
   * there is no need to show them a code for it.
   */
  caughtUp(person: PublicKey): boolean;
  /** True if this person has notifications on and this build can send them. */
  canNotify(person: PublicKey): boolean;
  /** True if this user accepted a handover that the tool's records turned out not to support. */
  mismatched(tool: ToolView): boolean;
  /** The spelling to show for a category, however it was typed. */
  categoryLabel(category: string): string;
  /**
   * An address an <img> can show for a tool photo, or null if this device does
   * not have that photo (yet). Reading it is what triggers loading from storage.
   */
  photoUrl(id: string | undefined): string | null;
  /** The same, for image bytes not yet saved anywhere, such as a fresh crop. */
  previewUrl(bytes: Uint8Array): string | null;
  /** Saves a thumbnail and returns the ID to put in a tool's details. */
  storePhoto(bytes: Uint8Array): Promise<string>;
  /** True if any loan of this tool is past its due date, including one only noted privately. */
  overdue(tool: ToolView): boolean;
  note(id: string): StoredNote | null;
  /** This user's private note that one of their own tools is with someone outside ToolLoop, if any. */
  lentNote(tool: ToolId): LentNote | null;
  noteOverdue(note: StoredNote): boolean;
  /** Notes that an offer from this person might be the proper record of. */
  notesFrom(person: PublicKey): BorrowedNote[];
  /** True if this user lent the tool to, or towards, whoever has it now, and so may ask for it back. */
  canRecall(tool: ToolView): boolean;

  /**
   * Creates this device's identity. With `notifications`, also asks the browser
   * for permission and tells future circles where to notify this device; if the
   * user says no to the browser, the identity is still created.
   */
  createIdentity(displayName: string, options?: { notifications?: boolean }): Promise<void>;
  addTool(details: ToolDetails): Promise<void>;
  editTool(tool: ToolId, details: ToolDetails & { listing: Listing }): Promise<void>;
  reclaim(tool: ToolId, outcome: OwnerReclaim['outcome']): Promise<void>;

  createCircle(name: string): Promise<CircleId>;
  join(invite: Invite): Promise<CircleId>;

  /** Each of these returns message bytes to show as a QR code or send as a link. */
  inviteMessage(circle: CircleId): Uint8Array;
  syncMessage(circle: CircleId): Uint8Array;
  offer(
    tool: ToolId,
    to: PublicKey,
    terms?: { due?: number; since?: number; allowReshare?: boolean },
  ): Promise<Uint8Array>;
  offerMessage(tool: ToolId, offer: EventId): Uint8Array;
  accept(tool: ToolId, offer: EventId): Promise<Uint8Array>;
  requestMessage(tool: ToolId, note: string): Uint8Array;
  /** "Please bring it back", from a lender to whoever has the tool now. Only a message: nothing is recorded. */
  recallMessage(tool: ToolId, note: string): Uint8Array;

  /** Adds or changes a private note of something borrowed from a person outside ToolLoop. Returns its id. */
  saveBorrowedNote(note: { id?: string; person: string; details: ToolDetails; since: number; due?: number }): Promise<string>;
  /**
   * Notes privately that one of this user's tools is with someone outside
   * ToolLoop. With `pause`, also shows the tool to circles as "not lending
   * right now", which is all anyone else learns.
   */
  noteLent(tool: ToolId, note: { person: string; since: number; due?: number; pause: boolean }): Promise<void>;
  /** Deletes a note. For a lent tool, also undoes the pause that making the note applied. */
  removeNote(id: string): Promise<void>;
  /**
   * Now that a borrowed tool's owner is a member: a message telling them what
   * this user has of theirs, for them to confirm by adding and offering it.
   */
  claimMessage(note: string, to: PublicKey): Promise<Uint8Array>;
  /**
   * Answers a claim: adds the tool (or uses one already listed) and offers it
   * to the claimant, backdated by their say-so. Returns the offer to show them.
   */
  confirmClaim(claim: LoanClaim, existing?: ToolId): Promise<{ tool: ToolId; message: Uint8Array }>;

  /** How many days may pass, with unsaved changes, before the app reminds about backing up. */
  setBackupReminderDays(days: number): Promise<void>;
  /**
   * Every photo this device holds for a circle's tools, as one message. Too big
   * for codes or links: it is meant to be sent as a file. Null if there are none.
   */
  photosMessage(circle: CircleId): Promise<Uint8Array | null>;
  /**
   * Turns notifications on (asking the browser's permission) or off, and tells
   * this user's circles where to reach them, or that they no longer can.
   */
  setNotifications(enabled: boolean): Promise<void>;
  /**
   * Sends a message to someone's device as a notification, if they have
   * notifications on. Resolves true if it was handed to the relay.
   */
  notify(person: PublicKey, message: Uint8Array): Promise<boolean>;
  /**
   * Takes in everything that arrived by notification while the app was closed,
   * and reports what each message was.
   */
  takeInbox(): Promise<Incoming[]>;
  /** Turns live sync on or off. The choice is remembered. */
  setLive(enabled: boolean): Promise<void>;

  /** Everything on this device, encrypted with the passphrase, as a file to keep somewhere safe. */
  backup(passphrase: string): Promise<Uint8Array>;
  /** Replaces this (empty) device's contents with a backup, then restarts. */
  restore(file: Uint8Array, passphrase: string): Promise<void>;
  /** Deletes the identity and everything else from this device, then restarts. */
  erase(): Promise<void>;

  /** Takes in message bytes from any transport. Never rejects for bad input; reports it instead. */
  receive(message: Uint8Array): Promise<Incoming>;
}

export { MAX_DISPLAY_NAME };

const AUTHORING_MESSAGES: Partial<Record<AuthoringErrorCode, string>> = {
  'giver-not-holder': 'You do not have this tool right now.',
  'tool-lost': 'This tool is marked as lost.',
  'tool-forked': 'This tool has conflicting records. Its owner needs to resolve that first.',
  'reshare-not-allowed': 'The owner has not allowed this tool to be lent on.',
  'due-on-return': 'A return cannot have a due date.',
  'reshare-flag-not-owner': 'Only the owner can decide whether a tool may be lent on.',
  'offer-not-pending': 'That offer is no longer open.',
  'offer-not-for-you': 'That offer is for someone else.',
  'needs-update':
    'This tool has records from a newer version of ToolLoop. Update the app before changing who has it.',
};

/** How long starting up waits for the browser to say what notification subscription it holds. */
const PUSH_CHECK_MS = 3000;

export async function openSession(store: Store, deps: SessionDeps): Promise<Session> {
  deps.stage?.('Opening storage');
  const [{ log, skipped }, stored, storedCircles, initialPersistence, initialBackup, savedSettings, storedNotes] = await Promise.all([
    openLog(store),
    store.loadIdentity(),
    store.loadCircles(),
    deps.checkPersistence(),
    store.lastBackup(),
    store.loadSettings(),
    store.loadNotes(),
  ]);
  deps.stage?.('Reading your records');
  let settings = savedSettings;
  const notes = new Map<string, StoredNote>(storedNotes.map((note) => [note.id, note]));

  let identity: Identity | null = stored ? identityFromSecret(stored.secretKey) : null;
  const circleKeys = new Map<CircleId, StoredCircle>(storedCircles.map((c) => [c.id, c]));

  // One counter stands for "the log or circles changed"; every accessor reads it.
  const [version, setVersion] = createSignal(0);
  const [persistence, setPersistence] = createSignal(initialPersistence);
  const [lastBackup, setLastBackup] = createSignal(initialBackup);
  // Notes are not part of the log, and changing one says nothing to other devices.
  const [noteVersion, setNoteVersion] = createSignal(0);
  const derived = <T>(compute: () => T): Accessor<T> => () => (version(), noteVersion(), compute());
  const [liveEnabled, setLiveEnabled] = createSignal(settings.liveSync);
  const [reminderDays, setReminderDays] = createSignal(settings.backupReminderDays);

  // Photos live outside the log. `photoVersion` stands for "a photo arrived or finished loading".
  const [photoVersion, setPhotoVersion] = createSignal(0);
  const photosHeld = new Set(await store.photoIds());
  const photoUrls = new Map<string, string>();
  const photosLoading = new Set<string>();
  const objectUrl = deps.objectUrl ?? ((bytes, type) => URL.createObjectURL(new Blob([bytes as BlobPart], { type })));
  // Photos no tool refers to any more (replaced or removed) are dropped at startup.
  {
    const referenced = new Set([
      ...log.views().map((v) => v.photo),
      ...storedNotes.map((note) => (note.kind === 'borrowed' ? note.details.photo : undefined)),
    ]);
    for (const id of [...photosHeld]) {
      if (referenced.has(id)) continue;
      await store.deletePhoto(id);
      photosHeld.delete(id);
    }
  }
  const [online, setOnline] = createSignal<ReadonlyMap<CircleId, number>>(new Map());
  /** For each person heard from over live sync: the state of this device they were last level with. */
  const [caughtUpAt, setCaughtUpAt] = createSignal<ReadonlyMap<PublicKey, number>>(new Map());
  let live: LiveSync | undefined;

  const changed = () => {
    setVersion((v) => v + 1);
    live?.announce();
  };

  const requireIdentity = (): Identity => {
    if (!identity) throw new Error('Create your identity first.');
    return identity;
  };
  const requireCircle = (id: CircleId): StoredCircle => {
    const circle = circleKeys.get(id);
    if (!circle) throw new Error('You are not in that circle.');
    return circle;
  };
  const requireTool = (id: ToolId): ToolView => {
    const view = log.view(id);
    if (!view) throw new Error('That tool no longer exists.');
    return view;
  };

  /** Durable first: events only become visible once storage has confirmed them. */
  const commit = async (...events: SignedEvent[]): Promise<void> => {
    await store.appendEvents(events);
    for (const event of events) log.add(event);
    changed();
  };

  /** Turns core's refusal to sign something into a sentence for the user. */
  const authoring = <T>(make: () => T): T => {
    try {
      return make();
    } catch (error) {
      if (error instanceof AuthoringError) throw new Error(AUTHORING_MESSAGES[error.code] ?? `Not allowed: ${error.code}`);
      throw error;
    }
  };

  const person = (publicKey: PublicKey): Person => {
    const print = fingerprint(publicKey);
    return {
      publicKey,
      name: log.profile(publicKey)?.event.name ?? `Unknown (${print.slice(0, 9)})`,
      fingerprint: print,
      isMe: publicKey === identity?.publicKey,
    };
  };

  const circleView = (circle: StoredCircle): CircleView => ({
    id: circle.id,
    name: circle.name,
    members: log.members(circle.id).map(person).sort(byName),
    online: liveEnabled() ? (online().get(circle.id) ?? 0) : null,
  });

  const myCircles = (): StoredCircle[] => [...circleKeys.values()].sort((a, b) => a.name.localeCompare(b.name));

  /** Everyone in any of my circles, other than me. */
  const peers = (): Set<PublicKey> => {
    const all = new Set<PublicKey>();
    for (const circle of circleKeys.keys()) for (const member of log.members(circle)) all.add(member);
    if (identity) all.delete(identity.publicKey);
    return all;
  };

  /** Messages to someone are encrypted with the key of a circle we are both in. */
  const sharedCircle = (other: PublicKey): StoredCircle => {
    const circle = myCircles().find((c) => log.members(c.id).includes(other));
    if (!circle) throw new Error(`You and ${person(other).name} are not in a circle together.`);
    return circle;
  };

  /**
   * My name, so a recipient who has never synced with me still sees who is
   * writing. Invites also carry my membership; handshakes leave it out to keep
   * a first-time handover inside a single QR code.
   */
  const introduction = (circle?: CircleId): SignedEvent[] => {
    const me = requireIdentity().publicKey;
    const profile = log.profile(me);
    const join = circle && log.joinEvents(circle).find((e) => e.event.author === me);
    return [...(profile ? [profile] : []), ...(join ? [join] : [])];
  };

  // Identities created before profiles existed have a name on disk but none in the log.
  if (identity && stored && !log.profile(identity.publicKey)) {
    await commit(updateProfile(identity, undefined, stored.displayName, deps.now()));
  }

  const session: Session = {
    profile: derived(() => (identity ? person(identity.publicKey) : null)),
    tools: derived(() => log.views().filter((v) => v.owner === identity?.publicKey).sort(byToolName)),
    borrowed: derived(() =>
      log
        .views()
        .filter((v) => v.owner !== identity?.publicKey && v.current?.holder === identity?.publicKey)
        .sort(byToolName),
    ),
    catalog: derived(() => {
      const visible = peers();
      const byOwner = new Map<PublicKey, ToolView[]>();
      for (const view of log.views()) {
        if (!visible.has(view.owner) || view.listing === 'retired') continue;
        byOwner.set(view.owner, [...(byOwner.get(view.owner) ?? []), view]);
      }
      return [...byOwner]
        .map(([owner, tools]) => ({ owner: person(owner), tools: tools.sort(byToolName) }))
        .sort((a, b) => byName(a.owner, b.owner));
    }),
    relayHost: deps.push ? (deps.relayHost ?? 'a relay') : null,
    readLabel: deps.readLabel ?? null,
    notifications: derived(() => ({
      available: deps.push !== undefined,
      supported: deps.push?.supported() ?? false,
      enabled: identity !== null && log.push(identity.publicKey)?.event.target !== undefined,
    })),
    circles: derived(() => myCircles().map(circleView)),
    waiting: derived(() => {
      const me = identity?.publicKey;
      return log.views().flatMap((tool) =>
        (tool.current?.pendingOffers ?? [])
          .filter((offer) => offer.to === me)
          .map((offer) => ({
            tool,
            toolId: tool.tool,
            name: tool.name,
            offer,
            from: person(offer.from),
            provisional: false,
          })),
      );
    }),
    awaitingRecords: derived(() => {
      const me = identity?.publicKey;
      return log.events().flatMap((accept) => {
        if (accept.event.type !== 'transfer.accept' || accept.event.author !== me) return [];
        const tool = log.view(accept.event.tool);
        if (tool && !tool.orphans.includes(accept.id)) return [];
        const offer = log.get(accept.event.prev);
        return [
          {
            tool,
            toolId: accept.event.tool,
            name: tool?.name ?? toolLabels.get(accept.event.tool) ?? 'A tool',
            from: person(offer?.event.author ?? accept.event.author),
          },
        ];
      });
    }),
    live: () => ({ available: deps.joinLive !== undefined, enabled: liveEnabled() }),
    persistence,
    backupStatus: derived(() => {
      const last = lastBackup();
      const days = reminderDays();
      if (!last) {
        // Nothing to lose yet beyond a name; start reminding once there is.
        const anything = circleKeys.size > 0 || notes.size > 0 || log.views().some((v) => v.owner === identity?.publicKey);
        return { last: null, changed: anything, due: anything, reminderDays: days };
      }
      const changed =
        last.events !== log.size || last.circles !== circleKeys.size || [...notes.values()].some((n) => n.updatedAt > last.at);
      return { last: last.at, changed, due: changed && deps.now() - last.at >= days * DAY_MS, reminderDays: days };
    }),
    categories: derived(() =>
      [...labels()].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label)),
    ),
    activity: derived(() => {
      const me = identity?.publicKey;
      const visible = peers();
      return log
        .views()
        .filter((v) => v.owner === me || visible.has(v.owner) || v.current?.holder === me)
        .flatMap((tool) => tool.history.map((entry) => ({ tool, entry })))
        .sort((a, b) => b.entry.at - a.entry.at || (a.entry.id < b.entry.id ? 1 : -1))
        .slice(0, 50);
    }),
    borrowedNotes: derived(() =>
      [...notes.values()]
        .filter((note) => note.kind === 'borrowed')
        .sort((a, b) => a.details.name.localeCompare(b.details.name) || a.id.localeCompare(b.id)),
    ),
    skippedEvents: skipped,

    person: (publicKey) => (version(), person(publicKey)),
    tool: (id) => (version(), log.view(id)),

    recipients(tool) {
      const me = identity?.publicKey;
      if (!me || tool.current?.holder !== me) return [];
      // A borrower can hand it back to the owner or to anyone earlier in the loan
      // chain, and on to anyone else only if the owner allowed that.
      const back = new Set<PublicKey>(tool.owner === me ? [] : [tool.owner, ...tool.current.loans.map((l) => l.holder)]);
      const onward = tool.owner === me || tool.current.allowReshare;
      return [...peers()]
        .filter((p) => back.has(p) || onward)
        .map((p) => ({ person: person(p), isReturn: back.has(p) }))
        .sort((a, b) => Number(b.isReturn) - Number(a.isReturn) || byName(a.person, b.person));
    },

    caughtUp: (who) => caughtUpAt().get(who) === version(),

    canNotify: (who) => (version(), deps.push !== undefined && who !== identity?.publicKey && log.push(who)?.event.target !== undefined),

    mismatched(tool) {
      const me = identity?.publicKey;
      return tool.rejected.some(({ id }) => {
        const event = log.get(id)?.event;
        return event?.type === 'transfer.accept' && event.author === me;
      });
    },
    categoryLabel: (category) => (version(), labels().get(categoryKey(category)) ?? tidyCategory(category)),
    photoUrl(id) {
      photoVersion();
      if (!id || !photosHeld.has(id)) return null;
      const ready = photoUrls.get(id);
      if (ready) return ready;
      if (!photosLoading.has(id)) {
        photosLoading.add(id);
        void store.getPhoto(id).then((bytes) => {
          photosLoading.delete(id);
          const type = bytes && photoType(bytes);
          if (!bytes || !type) return;
          photoUrls.set(id, objectUrl(bytes, type));
          setPhotoVersion((v) => v + 1);
        });
      }
      return null;
    },

    previewUrl(bytes) {
      const type = photoType(bytes);
      return type ? objectUrl(bytes, type) : null;
    },

    async storePhoto(bytes) {
      const id = photoId(bytes);
      if (!isPhoto(id, bytes)) throw new Error('That photo could not be used. Try a different one.');
      await store.putPhoto(id, bytes);
      photosHeld.add(id);
      setPhotoVersion((v) => v + 1);
      return id;
    },

    overdue: (tool) => {
      const noted = session.lentNote(tool.tool);
      return isOverdue(tool, deps.now()) || (noted !== null && session.noteOverdue(noted));
    },
    note: (id) => (noteVersion(), notes.get(id) ?? null),
    lentNote: (tool) => (noteVersion(), lentNoteFor(tool)),
    noteOverdue: (note) => note.due !== undefined && note.due < deps.now(),
    notesFrom: (who) => session.borrowedNotes().filter((note) => note.sentTo === who),
    canRecall: (tool) => {
      const me = identity?.publicKey;
      const holder = tool.current?.holder;
      return me !== undefined && holder !== undefined && holder !== me && lendersOf(tool).has(me);
    },

    async createIdentity(displayName, options = {}) {
      const name = displayName.trim();
      if (identity) throw new Error('This device already has an identity.');
      if (name.length === 0 || name.length > MAX_DISPLAY_NAME) {
        throw new Error(`Enter a name of 1 to ${MAX_DISPLAY_NAME} characters.`);
      }
      // Both of these may prompt, and some browsers only allow that during the
      // user's click, so they are started here, before anything is awaited.
      const persisting = deps.requestPersistence();
      const subscribing = options.notifications && deps.push?.supported() ? deps.push.subscribe().catch(() => null) : null;

      const created = generateIdentity();
      await store.saveIdentity({ secretKey: created.secretKey, displayName: name, createdAt: deps.now() });
      identity = created;
      await commit(updateProfile(created, undefined, name, deps.now()));
      const target = await subscribing;
      if (target) await commit(updatePush(created, undefined, target, deps.now()));
      connect();
      setPersistence(await persisting);
    },

    async addTool(details) {
      await commit(createTool(requireIdentity(), tidy(details), { now: deps.now() }));
    },

    async editTool(tool, details) {
      const view = requireTool(tool);
      await commit(
        authoring(() => updateTool(requireIdentity(), view, { ...tidy(details), listing: details.listing }, deps.now())),
      );
    },

    async reclaim(tool, outcome) {
      const me = requireIdentity();
      const view = requireTool(tool);
      const signed = authoring(() => reclaimTool(me, view, { outcome }, deps.now()));
      await commit(signed);
      await settleNotes();
      // Let whoever the records said had it know that they no longer do.
      for (const holder of new Set(view.branches.map((branch) => branch.holder))) {
        if (holder && holder !== me.publicKey) announce(holder, { events: [signed, ...introduction()], focus: signed.id });
      }
    },

    async createCircle(name) {
      const me = requireIdentity();
      const trimmed = name.trim();
      if (trimmed.length === 0 || trimmed.length > MAX_DISPLAY_NAME) {
        throw new Error(`Enter a circle name of 1 to ${MAX_DISPLAY_NAME} characters.`);
      }
      const key = newCircleKey();
      const circle: StoredCircle = { id: circleIdOf(key), name: trimmed, key, joinedAt: deps.now() };
      await store.saveCircle(circle);
      circleKeys.set(circle.id, circle);
      await commit(joinCircle(me, circle.id, deps.now()));
      live?.refresh();
      return circle.id;
    },

    async setNotifications(enabled) {
      const me = requireIdentity();
      if (!deps.push) throw new Error('This copy of ToolLoop has no notification relay.');
      const target = enabled ? await deps.push.subscribe() : null;
      if (!enabled) await deps.push.unsubscribe();
      await commit(updatePush(me, log.push(me.publicKey), target, deps.now()));
    },

    async notify(who, message) {
      const target = session.canNotify(who) ? log.push(who)?.event.target : undefined;
      if (!target || !deps.push || message.length > MAX_PUSH_BYTES) return false;
      return (await deps.push.send(target, message)) === 'sent';
    },

    async takeInbox() {
      const results: Incoming[] = [];
      for (const message of await store.takeInbox()) results.push(await session.receive(message));
      return results;
    },

    async join(invite) {
      const me = requireIdentity();
      const circle: StoredCircle = { id: invite.circle, name: invite.name, key: invite.key, joinedAt: deps.now() };
      await store.saveCircle(circle);
      circleKeys.set(circle.id, circle);
      const alreadyAnnounced = log.members(circle.id).includes(me.publicKey);
      const joined = alreadyAnnounced ? null : joinCircle(me, circle.id, deps.now());
      await commit(...invite.events, ...(joined ? [joined] : []));
      live?.refresh();
      // Tell the members already known (from the invite) that someone new is here.
      if (joined) {
        for (const member of log.members(circle.id)) {
          if (member !== me.publicKey) announce(member, { events: [joined, ...introduction()], focus: joined.id });
        }
      }
      return circle.id;
    },

    inviteMessage(id) {
      const circle = requireCircle(id);
      // With where to notify the inviter, if they take notifications, so that
      // whoever joins can let them know at once.
      const push = log.push(requireIdentity().publicKey);
      return encodeInvite({ name: circle.name, key: circle.key, events: [...introduction(id), ...(push ? [push] : [])] });
    },

    syncMessage(id) {
      // Opens an exchange: says what we hold, and who we are in case they stop after one scan.
      return encodeBundle(requireCircle(id).key, { events: introduction(id), summary: summarize(log, id) });
    },

    async offer(tool, to, terms = {}) {
      const me = requireIdentity();
      const view = requireTool(tool);
      sharedCircle(to);
      const signed = authoring(() => offerTransfer(me, view, { to, ...terms }, deps.now()));
      await commit(signed);
      const message = session.offerMessage(tool, signed.id);
      // The same message that goes in the code, sent ahead as a notification if they take them.
      void session.notify(to, message);
      return message;
    },

    offerMessage(tool, offer) {
      const view = requireTool(tool);
      const pending = view.current?.pendingOffers.find((o) => o.id === offer);
      const signed = log.get(offer);
      if (!pending || !signed) throw new Error('That offer is no longer open.');
      const circle = sharedCircle(pending.to);

      // A handover must fit one code, so it carries no history: the receiver
      // either has it already or accepts on trust until they next sync. What
      // it does carry is, in order of what gets dropped first when space is
      // short: our summary, the owner's name, the tool's latest details, and
      // finally the tool's creation, leaving just its name as a label.
      const [created, update] = detailEvents(log, tool);
      const owner = log.profile(view.owner);
      const intro = introduction();
      const summary = summarize(log, circle.id);
      const unique = (...events: (SignedEvent | undefined)[]) => [...new Set(events.filter((e) => e !== undefined))];
      return firstThatFits(circle, [
        { events: unique(signed, created, update, ...intro, owner), focus: offer, summary },
        { events: unique(signed, created, update, ...intro, owner), focus: offer },
        { events: unique(signed, created, update, ...intro), focus: offer },
        { events: unique(signed, created, ...intro), focus: offer, label: view.name },
        { events: unique(signed, ...intro), focus: offer, label: view.name },
        { events: [signed], focus: offer, label: view.name },
      ]);
    },

    async accept(tool, offer) {
      const me = requireIdentity();
      const view = log.view(tool);
      const offered = log.get(offer) as SignedEvent<TransferOffer> | undefined;
      if (offered?.event.type !== 'transfer.offer' || offered.event.tool !== tool) {
        throw new Error('That offer is no longer open.');
      }
      const verifiable = view?.current?.pendingOffers.some((o) => o.id === offer) ?? false;
      const historyMissing = !view || view.orphans.includes(offer);
      // With the history in hand, the offer is checked against it. Without it, the
      // acceptance is signed on the giver's word and checked when the history arrives.
      const signed = authoring(() => {
        if (view && (verifiable || !historyMissing)) return acceptTransfer(me, view, offer);
        return acceptUnverified(me, offered);
      });
      const circle = sharedCircle(offered.event.author);
      await commit(signed);
      const reply = { events: [signed, ...introduction()], focus: signed.id };
      const message = firstThatFits(circle, [{ ...reply, summary: summarize(log, circle.id) }, reply]);
      void session.notify(offered.event.author, message);
      return message;
    },

    recallMessage(tool, note) {
      const me = requireIdentity();
      const view = requireTool(tool);
      const holder = view.current?.holder;
      if (!holder || !session.canRecall(view)) throw new Error('You can only ask for a tool back from someone you lent it to.');
      const trimmed = note.trim();
      // The same signed message as a borrow request. Coming from a lender to the
      // holder, it reads the other way round: "may I have it back?"
      return encodeBundle(sharedCircle(holder).key, {
        events: introduction(),
        request: signRequest(me, { tool, ts: deps.now(), ...(trimmed ? { note: trimmed } : {}) }),
      });
    },

    async saveBorrowedNote(input) {
      requireIdentity();
      const existing = input.id ? notes.get(input.id) : undefined;
      if (input.id && existing?.kind !== 'borrowed') throw new Error('That note no longer exists.');
      const details = tidy(input.details);
      if (!details.name) throw new Error('Give the tool a name.');
      const id = existing?.id ?? newNoteId();
      await putNote({
        kind: 'borrowed',
        id,
        person: personName(input.person),
        details,
        since: input.since,
        ...(input.due !== undefined ? { due: input.due } : {}),
        ...(existing?.kind === 'borrowed' && existing.sentTo ? { sentTo: existing.sentTo } : {}),
        updatedAt: deps.now(),
      });
      return id;
    },

    async noteLent(tool, input) {
      const me = requireIdentity();
      const view = requireTool(tool);
      if (view.owner !== me.publicKey || view.status !== 'home' || view.current?.holder !== me.publicKey) {
        throw new Error('You can only note a loan of your own tool while the records show it at home.');
      }
      const person = personName(input.person);
      const pause = input.pause && view.listing === 'listed';
      if (pause) await commit(updateTool(me, view, { ...tidy(view), listing: 'paused' }, deps.now()));
      await putNote({
        kind: 'lent',
        id: lentNoteFor(tool)?.id ?? newNoteId(),
        tool,
        person,
        since: input.since,
        ...(input.due !== undefined ? { due: input.due } : {}),
        paused: pause || (lentNoteFor(tool)?.paused ?? false),
        updatedAt: deps.now(),
      });
    },

    async removeNote(id) {
      const note = notes.get(id);
      if (!note) return;
      await store.deleteNote(id);
      notes.delete(id);
      setNoteVersion((v) => v + 1);
      if (note.kind === 'lent') await resumeListing(note);
    },

    async claimMessage(id, to) {
      const me = requireIdentity();
      const note = notes.get(id);
      if (note?.kind !== 'borrowed') throw new Error('That note no longer exists.');
      const circle = sharedCircle(to);
      const { photo: _photo, ...details } = note.details;
      const claim = signClaim(me, {
        to,
        ts: deps.now(),
        ...details,
        since: note.since,
        ...(note.due !== undefined ? { due: note.due } : {}),
      });
      await putNote({ ...note, sentTo: to, updatedAt: deps.now() });
      return encodeBundle(circle.key, { events: introduction(), claim });
    },

    async confirmClaim(claim, existing) {
      const me = requireIdentity();
      if (claim.to !== me.publicKey) throw new Error('That was sent to someone else.');
      sharedCircle(claim.from);
      let tool = existing;
      if (!tool) {
        const { from: _from, to: _to, ts: _ts, since: _since, due: _due, ...details } = claim;
        const created = createTool(me, tidy(details), { now: deps.now() });
        await commit(created);
        tool = created.id;
      }
      const message = await session.offer(tool, claim.from, {
        since: claim.since,
        ...(claim.due !== undefined ? { due: claim.due } : {}),
      });
      return { tool, message };
    },

    requestMessage(tool, note) {
      const me = requireIdentity();
      const circle = sharedCircle(requireTool(tool).owner);
      const trimmed = note.trim();
      return encodeBundle(circle.key, {
        events: introduction(),
        request: signRequest(me, { tool, ts: deps.now(), ...(trimmed ? { note: trimmed } : {}) }),
      });
    },

    async photosMessage(id) {
      const circle = requireCircle(id);
      const members = new Set(log.members(id));
      const ids = log.views().flatMap((v) => (v.photo && members.has(v.owner) && photosHeld.has(v.photo) ? [v.photo] : []));
      const photos = await loadPhotos([...new Set(ids)], Infinity);
      return photos.length > 0 ? encodeBundle(circle.key, { events: [], photos }) : null;
    },

    async setBackupReminderDays(days) {
      const whole = Math.min(MAX_REMINDER_DAYS, Math.max(1, Math.round(days)));
      if (!Number.isFinite(whole)) throw new Error('Enter a number of days.');
      settings = { ...settings, backupReminderDays: whole };
      await store.saveSettings(settings);
      setReminderDays(whole);
    },

    async setLive(enabled) {
      settings = { ...settings, liveSync: enabled };
      await store.saveSettings(settings);
      setLiveEnabled(enabled);
      if (enabled) connect();
      else {
        live?.stop();
        live = undefined;
      }
    },

    async backup(passphrase) {
      const file = await exportBackup(store, passphrase);
      const record = { at: deps.now(), events: log.size, circles: circleKeys.size };
      await store.recordBackup(record);
      setLastBackup(record);
      return file;
    },

    async restore(file, passphrase) {
      if (identity) throw new Error('This device already has an identity. Erase it before restoring a backup.');
      const read = await readBackup(file, passphrase);
      if (!read.ok) {
        const messages = {
          'not-a-backup': 'That file is not a ToolLoop backup.',
          'unsupported-version': 'That backup was made by a newer version of ToolLoop.',
          'wrong-passphrase': 'That passphrase does not open this backup.',
        };
        throw new Error(messages[read.reason]);
      }
      await restoreBackup(store, read.data);
      deps.restart();
    },

    async erase() {
      live?.stop();
      await store.clear();
      deps.restart();
    },

    receive: (bytes) => take(bytes, { live: false, reply: null }),
  };

  /** Where a message came from changes what may be sent back: a live connection can carry photos. */
  interface Arrival {
    live: boolean;
    /** Filled in for live arrivals: what to send straight back, if anything. */
    reply: Uint8Array | null;
  }

  const take = async (bytes: Uint8Array, ctx: Arrival): Promise<Incoming> => {
    const decoded = decodeMessage(bytes, (id) => circleKeys.get(id)?.key);
    if (!decoded.ok) {
      const messages = {
        malformed: 'That is not a ToolLoop code.',
        'unsupported-version': 'That code was made by a newer version of ToolLoop. Update the app and try again.',
        'unknown-circle': 'That is for a circle you have not joined. Ask for an invite first.',
        'cannot-decrypt': 'That code could not be read. It may be damaged.',
      };
      return { kind: 'error', message: messages[decoded.reason] };
    }
    const { message } = decoded;

    if (message.kind === 'invite') {
      return {
        kind: 'invite',
        invite: message,
        from: message.events.flatMap((e) => (e.event.type === 'profile.updated' ? [e.event.name] : [])),
        alreadyMember: circleKeys.has(message.circle),
      };
    }
    if (!identity) return { kind: 'error', message: 'Create your identity first.' };

    const { accepted, refused } = admit(log, message.events);
    const fresh = accepted.filter((e) => !log.has(e.id));
    if (fresh.length > 0) {
      await commit(...fresh);
      await settleNotes();
    }

    // If they said what they hold, work out whether either of us is behind.
    const key = requireCircle(message.circle).key;
    let behind = message.summary ? syncReply(log, message.circle, message.summary) : null;
    if (ctx.live && message.summary && !behind) {
      // A live peer holds exactly what we hold. Their greeting says who they are, so note
      // that this person is up to date with us: screens waiting to hand them a code can stop.
      const now = version();
      const senders = message.events.flatMap((e) => (e.event.type === 'circle.joined' ? [e.event.author] : []));
      if (senders.length > 0) setCaughtUpAt((previous) => senders.reduce((map, who) => map.set(who, now), new Map(previous)));
    }
    // Two devices should always converge. If these two are not (most likely because one
    // runs a version of the app that counts records differently), stop rather than have
    // their owners pass codes back and forth forever. The evidence needed: they have seen
    // what we hold now (`seen`), they brought us nothing new, and we have already answered
    // this exact situation. A reply that merely went unscanned or got lost fails the first
    // test, so it is answered again as many times as it takes.
    let stalled = false;
    if (behind && message.summary) {
      const state = `${message.circle}:${bytesToHex(message.summary)}:${bytesToHex(behind.summary)}`;
      const answered = repliesGiven.get(state) ?? 0;
      const theyHaveSeenUs = message.seen !== undefined && bytesToHex(message.seen) === bytesToHex(behind.summary);
      // Only for codes passed by hand. A live connection drops messages, which can look the
      // same as a peer that will not budge, and it has its own limit on replies per minute.
      if (!ctx.live && theyHaveSeenUs && fresh.length === 0 && answered >= MAX_IDENTICAL_REPLIES) {
        behind = null;
        stalled = true;
      } else {
        repliesGiven.set(state, answered + 1);
      }
    }
    const answer = behind && message.summary ? { ...behind, seen: message.summary } : null;
    const reply = answer && encodeBundle(key, answer);

    // Photos can ride along with any bundle. Keep those a known tool refers to; ignore the rest.
    const photosKept = await keepPhotos(message.photos ?? []);
    if (ctx.live) {
      // Over a live connection size is no object, so answer photo requests and make our own.
      const photos = await loadPhotos(message.wants ?? [], MAX_PHOTO_REPLY_BYTES);
      if (behind || photos.length > 0) {
        ctx.reply = encodeBundle(key, {
          events: answer?.events ?? [],
          ...(answer ? { summary: answer.summary, seen: answer.seen } : {}),
          wants: photosWanted(message.circle),
          photos,
        });
      }
    }

    if (message.request) {
      const tool = log.view(message.request.tool);
      return {
        kind: 'request',
        tool,
        from: person(message.request.from),
        request: message.request,
        // From someone who lent it to us, about a tool we hold, it is a request to return it.
        back: tool?.current?.holder === identity.publicKey && lendersOf(tool).has(message.request.from),
      };
    }
    if (message.claim) {
      const from = person(message.claim.from);
      if (message.claim.to !== identity.publicKey) {
        return { kind: 'error', message: `This is from ${from.name} to ${person(message.claim.to).name}, not to you.` };
      }
      return { kind: 'claim', from, claim: message.claim };
    }

    const focus = message.focus ? log.get(message.focus) : undefined;
    if (focus?.event.type === 'transfer.offer') {
      const offered = focus.event;
      const view = log.view(offered.tool);
      const from = person(offered.author);
      if (message.label) toolLabels.set(offered.tool, message.label);
      if (view?.rejected.some((r) => r.id === focus.id)) {
        return { kind: 'error', message: `This offer from ${from.name} is not valid, so it cannot be accepted.` };
      }
      if (offered.to !== identity.publicKey) {
        return { kind: 'error', message: `This offer is for ${person(offered.to).name}, not you.` };
      }
      const pending = view?.current?.pendingOffers.find((o) => o.id === focus.id);
      const historyMissing = !view || view.orphans.includes(focus.id);
      if (view && !pending && !historyMissing) {
        return { kind: 'transferred', tool: view, holder: holderOf(view), reply };
      }
      return {
        kind: 'offer',
        tool: view,
        toolId: offered.tool,
        name: view?.name ?? message.label ?? 'A tool',
        from,
        provisional: !pending,
        offer: pending ?? {
          id: focus.id,
          from: offered.author,
          to: offered.to,
          allowReshare: offered.allowReshare,
          ...(offered.due !== undefined ? { due: offered.due } : {}),
        },
      };
    }
    if (focus?.event.type === 'transfer.accept') {
      const view = log.view(focus.event.tool);
      if (!view || view.rejected.some((r) => r.id === focus.id) || view.orphans.includes(focus.id)) {
        return { kind: 'error', message: 'That confirmation does not match any open offer on this device.' };
      }
      return { kind: 'transferred', tool: view, holder: holderOf(view), reply };
    }
    return { kind: 'synced', circle: circleView(requireCircle(message.circle)), added: fresh.length, refused, photos: photosKept, reply, stalled };
  };

  /** The owner and everyone the tool passed through on its way to whoever has it now. */
  const lendersOf = (view: ToolView): Set<PublicKey> => {
    const lenders = new Set<PublicKey>([view.owner, ...(view.current?.loans.map((l) => l.lender) ?? [])]);
    if (view.current?.holder) lenders.delete(view.current.holder);
    return lenders;
  };

  const newNoteId = () => bytesToHex(crypto.getRandomValues(new Uint8Array(16)));

  const personName = (typed: string): string => {
    const name = typed.trim();
    if (name.length === 0 || name.length > MAX_DISPLAY_NAME) {
      throw new Error(`Enter the person's name, up to ${MAX_DISPLAY_NAME} characters.`);
    }
    return name;
  };

  const putNote = async (note: StoredNote): Promise<void> => {
    await store.saveNote(note);
    notes.set(note.id, note);
    setNoteVersion((v) => v + 1);
  };

  const lentNoteFor = (tool: ToolId): LentNote | null => {
    for (const note of notes.values()) if (note.kind === 'lent' && note.tool === tool) return note;
    return null;
  };

  /** Lists a tool again if noting its loan is what paused it, and nothing has changed that since. */
  const resumeListing = async (note: LentNote): Promise<void> => {
    const view = log.view(note.tool);
    if (!identity || !note.paused || view?.owner !== identity.publicKey || view.listing !== 'paused') return;
    await commit(updateTool(identity, view, { ...tidy(view), listing: 'listed' }, deps.now()));
  };

  /**
   * A note that a tool is out with someone has served its purpose once the
   * signed records say where the tool is: the person joined and accepted it
   * properly, or the owner marked it lost.
   */
  const settleNotes = async (): Promise<void> => {
    for (const note of [...notes.values()]) {
      if (note.kind !== 'lent') continue;
      const status = log.view(note.tool)?.status;
      if (status === 'onLoan' || status === 'lost') await session.removeNote(note.id);
    }
  };

  /** How often each exact pairing of their summary and ours has been answered. Forgotten on restart. */
  const repliesGiven = new Map<string, number>();

  /** Saves incoming photos that some known tool refers to and that check out. Returns how many were new. */
  const keepPhotos = async (photos: Uint8Array[]): Promise<number> => {
    if (photos.length === 0) return 0;
    const referenced = new Set(log.views().map((v) => v.photo));
    let kept = 0;
    for (const bytes of photos) {
      const id = photoId(bytes);
      if (photosHeld.has(id) || !referenced.has(id) || !isPhoto(id, bytes)) continue;
      await store.putPhoto(id, bytes);
      photosHeld.add(id);
      kept++;
    }
    if (kept > 0) setPhotoVersion((v) => v + 1);
    return kept;
  };

  /** Reads the given photos from storage, skipping any not held, up to a total size. */
  const loadPhotos = async (ids: string[], maxBytes: number): Promise<Uint8Array[]> => {
    const photos: Uint8Array[] = [];
    let total = 0;
    for (const id of ids) {
      if (!photosHeld.has(id)) continue;
      const bytes = await store.getPhoto(id);
      if (!bytes || total + bytes.length > maxBytes) continue;
      total += bytes.length;
      photos.push(bytes);
    }
    return photos;
  };

  /** Photos of a circle's tools that this device has not got. */
  const photosWanted = (circle: CircleId): string[] => {
    const members = new Set(log.members(circle));
    const me = identity?.publicKey;
    const ids = log
      .views()
      .filter((v) => v.photo && !photosHeld.has(v.photo) && (members.has(v.owner) || v.current?.holder === me))
      .map((v) => v.photo!);
    return [...new Set(ids)].slice(0, MAX_PHOTO_WANTS);
  };

  /**
   * Notifies one person of something, encrypted with a circle shared with them.
   * Best effort and never awaited: a notification that cannot be sent is simply not sent.
   */
  const announce = (who: PublicKey, bundle: { events: SignedEvent[]; focus: EventId }): void => {
    if (!session.canNotify(who)) return;
    try {
      void session.notify(who, encodeBundle(sharedCircle(who).key, bundle));
    } catch {
      // No circle in common with them: nothing to encrypt with, so nothing to send.
    }
  };

  // The browser can drop or replace a subscription on its own. If what this device
  // actually has no longer matches what it told its circles, tell them again.
  if (identity && deps.push?.supported()) {
    const published = log.push(identity.publicKey)?.event.target;
    if (published) {
      // Only when the device positively has a different one. "None found" can just mean
      // the service worker is not up yet, and wrongly announcing "off" would be worse.
      // Nor may the browser's push machinery, if it never answers, keep the app from starting.
      deps.stage?.('Checking notifications');
      const gaveUp = new Promise<null>((resolve) => setTimeout(() => resolve(null), PUSH_CHECK_MS));
      const actual = await Promise.race([deps.push.current().catch(() => null), gaveUp]);
      if (actual && actual.endpoint !== published.endpoint) {
        await commit(updatePush(identity, log.push(identity.publicKey), actual, deps.now()));
      }
    }
  }

  await settleNotes();

  /** Names for tools this device has been offered but not yet been told about. Not kept across restarts. */
  const toolLabels = new Map<ToolId, string>();

  type BundleContents = Parameters<typeof encodeBundle>[1];

  /**
   * Encodes the first of several versions of a handover message that fits in
   * a single code. The last is always small enough.
   */
  const firstThatFits = (circle: StoredCircle, candidates: BundleContents[]): Uint8Array => {
    let encoded: Uint8Array = new Uint8Array();
    for (const candidate of candidates) {
      encoded = encodeBundle(circle.key, candidate);
      if (frameCount(encoded, HANDOVER_FRAME_BYTES) === 1) break;
    }
    return encoded;
  };

  /** One spelling per category, from the tools this user can see. */
  const labels = (): Map<string, string> => {
    const me = identity?.publicKey;
    const visible = peers();
    return categoryLabels(
      log
        .views()
        .filter((v) => v.owner === me || visible.has(v.owner) || v.current?.holder === me)
        .flatMap((v) => (v.category ? [v.category] : [])),
    );
  };

  /**
   * Trims text and drops optional fields left blank, since the event format has
   * no empty strings. A category that matches a known one, ignoring case and
   * spacing, is saved with the known spelling so a circle converges on it.
   */
  const tidy = (details: ToolDetails): ToolDetails => {
    const typed = tidyCategory(details.category ?? '');
    const category = labels().get(categoryKey(typed)) ?? typed;
    const notes = details.notes?.trim();
    const make = details.make?.trim();
    const model = details.model?.trim();
    return {
      name: details.name.trim(),
      ...(category ? { category } : {}),
      ...(make ? { make } : {}),
      ...(model ? { model } : {}),
      ...(notes ? { notes } : {}),
      ...(details.photo ? { photo: details.photo } : {}),
    };
  };

  /** Joins the live rooms, if live sync is on, possible here, and there is someone to be. */
  const connect = () => {
    if (live || !liveEnabled() || !deps.joinLive || !identity) return;
    live = startLive(
      {
        rooms: () => myCircles().map((c) => ({ circle: c.id, ...liveRoomOf(c.key) })),
        hello: (circle) =>
          encodeBundle(requireCircle(circle).key, {
            events: introduction(circle),
            summary: summarize(log, circle),
            wants: photosWanted(circle),
          }),
        async receive(message) {
          const arrival: Arrival = { live: true, reply: null };
          await take(message, arrival);
          return arrival.reply;
        },
      },
      deps.joinLive,
      (circle, count) => setOnline((previous) => new Map(previous).set(circle, count)),
    );
  };
  deps.stage?.('Connecting to live sync');
  connect();

  const holderOf = (view: ToolView): Person | null => (view.current?.holder ? person(view.current.holder) : null);

  return session;
}

function byName(a: Person, b: Person): number {
  return a.name.localeCompare(b.name) || a.publicKey.localeCompare(b.publicKey);
}

function byToolName(a: ToolView, b: ToolView): number {
  return a.name.localeCompare(b.name) || a.tool.localeCompare(b.tool);
}
