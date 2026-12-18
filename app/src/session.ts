import {
  createTool,
  fingerprint,
  generateIdentity,
  identityFromSecret,
  updateTool,
  type Identity,
  type Listing,
  type PublicKey,
  type SignedEvent,
  type ToolDetails,
  type ToolId,
  type ToolView,
} from '@toolloop/core';
import { openLog, type Persistence, type Store } from '@toolloop/storage';
import { createSignal, type Accessor } from 'solid-js';

export interface Profile {
  publicKey: PublicKey;
  displayName: string;
  fingerprint: string;
}

export interface SessionDeps {
  now(): number;
  checkPersistence(): Promise<Persistence>;
  requestPersistence(): Promise<Persistence>;
}

/** Everything the UI can read or do. State is derived from the event log; the signals are a view of it. */
export interface Session {
  profile: Accessor<Profile | null>;
  /** Tools this user owns, by name. */
  tools: Accessor<ToolView[]>;
  persistence: Accessor<Persistence>;
  /** Stored events that failed verification on load and were ignored. */
  skippedEvents: number;
  createIdentity(displayName: string): Promise<void>;
  addTool(details: ToolDetails): Promise<void>;
  editTool(tool: ToolId, details: ToolDetails & { listing: Listing }): Promise<void>;
}

export const MAX_DISPLAY_NAME = 40;

export async function openSession(store: Store, deps: SessionDeps): Promise<Session> {
  const [{ log, skipped }, stored, initialPersistence] = await Promise.all([
    openLog(store),
    store.loadIdentity(),
    deps.checkPersistence(),
  ]);

  let identity: Identity | null = stored ? identityFromSecret(stored.secretKey) : null;
  const toProfile = (id: Identity, displayName: string): Profile => ({
    publicKey: id.publicKey,
    displayName,
    fingerprint: fingerprint(id.publicKey),
  });
  const mine = (): ToolView[] =>
    log
      .views()
      .filter((view) => view.owner === identity?.publicKey)
      .sort((a, b) => a.name.localeCompare(b.name) || a.tool.localeCompare(b.tool));

  const [profile, setProfile] = createSignal(identity && stored ? toProfile(identity, stored.displayName) : null);
  const [tools, setTools] = createSignal(mine());
  const [persistence, setPersistence] = createSignal(initialPersistence);

  const requireIdentity = (): Identity => {
    if (!identity) throw new Error('Create your identity first.');
    return identity;
  };

  /** Durable first: an event only becomes visible once storage has confirmed it. */
  const commit = async (event: SignedEvent): Promise<void> => {
    await store.appendEvents([event]);
    log.add(event);
    setTools(mine());
  };

  return {
    profile,
    tools,
    persistence,
    skippedEvents: skipped,

    async createIdentity(displayName) {
      // Started before any await: some browsers only grant this during the user's click.
      const persisting = deps.requestPersistence();
      const name = displayName.trim();
      if (identity) throw new Error('This device already has an identity.');
      if (name.length === 0 || name.length > MAX_DISPLAY_NAME) {
        throw new Error(`Enter a name of 1 to ${MAX_DISPLAY_NAME} characters.`);
      }
      const created = generateIdentity();
      await store.saveIdentity({ secretKey: created.secretKey, displayName: name, createdAt: deps.now() });
      identity = created;
      setProfile(toProfile(created, name));
      setTools(mine());
      setPersistence(await persisting);
    },

    async addTool(details) {
      await commit(createTool(requireIdentity(), clean(details), { now: deps.now() }));
    },

    async editTool(tool, details) {
      const view = log.view(tool);
      if (!view) throw new Error('That tool no longer exists.');
      await commit(updateTool(requireIdentity(), view, { ...clean(details), listing: details.listing }, deps.now()));
    },
  };
}

/** Trims text and drops optional fields left blank, since the event format has no empty strings. */
function clean(details: ToolDetails): ToolDetails {
  const category = details.category?.trim();
  const notes = details.notes?.trim();
  return {
    name: details.name.trim(),
    ...(category ? { category } : {}),
    ...(notes ? { notes } : {}),
    ...(details.photo ? { photo: details.photo } : {}),
  };
}
