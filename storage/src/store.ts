import type { CircleId, PublicKey, SignedEvent, ToolDetails, ToolId } from '@toolloop/core';

export interface StoredIdentity {
  /** 32-byte Ed25519 seed, stored unencrypted. Anything that can read this origin's storage can read it. */
  secretKey: Uint8Array;
  displayName: string;
  createdAt: number;
}

export interface StoredCircle {
  id: CircleId;
  name: string;
  /** The circle's shared secret, stored unencrypted like the identity key. */
  key: Uint8Array;
  joinedAt: number;
}

export interface Settings {
  /** Whether this device connects to other members over the internet when they are online. Off unless turned on. */
  liveSync: boolean;
  /** Remind about backing up once this many days have passed since the last one, if anything has changed. */
  backupReminderDays: number;
}

interface NoteBase {
  /** Random, and meaningful only on this device. */
  id: string;
  /** The other person, as typed. Not a ToolLoop identity. */
  person: string;
  /** When the tool changed hands, as the user remembers it. */
  since: number;
  due?: number;
  updatedAt: number;
}

/** "I have this of theirs": a tool borrowed from someone who does not use ToolLoop. */
export interface BorrowedNote extends NoteBase {
  kind: 'borrowed';
  details: ToolDetails;
  /** The member this note was sent to for confirming, once its owner had joined. */
  sentTo?: PublicKey;
}

/** "They have this of mine": one of the user's own tools, lent to someone who does not use ToolLoop. */
export interface LentNote extends NoteBase {
  kind: 'lent';
  tool: ToolId;
  /** True if making this note also paused the tool's listing, so that removing it can undo that. */
  paused: boolean;
}

/**
 * A private note about a loan to or from someone outside ToolLoop. Not an
 * event: it is unsigned, never leaves this device except in a backup, and
 * nobody else's app ever sees it.
 */
export type StoredNote = BorrowedNote | LentNote;

export const DEFAULT_SETTINGS: Settings = { liveSync: false, backupReminderDays: 14 };

/** What was on the device when a backup was last exported, so later changes can be noticed. */
export interface BackupRecord {
  at: number;
  events: number;
  circles: number;
}

/**
 * Durable storage for one device. Holds the identity and the raw signed
 * events; everything else is derived from those on load.
 */
export interface Store {
  loadIdentity(): Promise<StoredIdentity | null>;
  /** Saves the identity. Rejects if a different key is already stored, so a key can't be lost by accident. */
  saveIdentity(identity: StoredIdentity): Promise<void>;
  /** Wire bytes of every stored event, in no particular order. */
  loadEvents(): Promise<Uint8Array[]>;
  /** Stores events, ignoring any already present. Resolves once they are durable. */
  appendEvents(events: SignedEvent[]): Promise<void>;
  loadCircles(): Promise<StoredCircle[]>;
  /** Adds a circle, or replaces the stored one with the same id. */
  saveCircle(circle: StoredCircle): Promise<void>;
  /** Stores a tool photo under its ID (the hash of its bytes). The caller checks that the two match. */
  putPhoto(id: string, bytes: Uint8Array): Promise<void>;
  getPhoto(id: string): Promise<Uint8Array | null>;
  photoIds(): Promise<string[]>;
  deletePhoto(id: string): Promise<void>;
  /**
   * Holds a message that arrived while the app was closed (a push notification),
   * for the app to take in when it next opens.
   */
  addInbox(message: Uint8Array): Promise<void>;
  /** Returns everything in the inbox, oldest first, and empties it. */
  takeInbox(): Promise<Uint8Array[]>;
  loadNotes(): Promise<StoredNote[]>;
  /** Adds a note, or replaces the stored one with the same id. */
  saveNote(note: StoredNote): Promise<void>;
  deleteNote(id: string): Promise<void>;
  loadSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<void>;
  /** The last backup exported from this device, or null if there has never been one. */
  lastBackup(): Promise<BackupRecord | null>;
  recordBackup(record: BackupRecord): Promise<void>;
  /** Erases everything, including the identity. There is no undo. */
  clear(): Promise<void>;
}

export function sameKey(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

export const DIFFERENT_IDENTITY = 'a different identity is already stored on this device';
