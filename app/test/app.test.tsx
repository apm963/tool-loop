import { ed25519 } from '@noble/curves/ed25519.js';
import { concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { decodeMessage, encodeBundle, encodeCanonical, identityFromSecret, openEvent } from '@toolloop/core';
import { MemoryStore } from '@toolloop/storage';
import { toLink, type JoinLive, type LiveHandlers, type PushGateway, type PushTarget } from '@toolloop/transport';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { LabelSuggestion } from '../src/label/parse';
import { openSession, type ReadLabel, type Session, type SessionDeps } from '../src/session';

// jsdom has no image decoding or canvas, so the two functions that need them are replaced.
vi.mock('../src/ui/thumbnail', () => ({
  loadImage: async () => ({ width: 4000, height: 3000, close() {} }),
  renderThumbnail: async () => Uint8Array.from({ length: 300 }, (_, i) => [0xff, 0xd8, 0xff][i] ?? i & 0xff),
}));
HTMLCanvasElement.prototype.getContext = (() => ({ fillRect() {}, drawImage() {} })) as never;

/** A stand-in network for live sync: everyone who joins a room can message the others in it. */
function liveNetwork(): JoinLive {
  const rooms = new Map<string, Map<string, LiveHandlers>>();
  let next = 1;
  return async ({ roomId }, handlers) => {
    const id = `peer${next++}`;
    const room = rooms.get(roomId) ?? new Map<string, LiveHandlers>();
    rooms.set(roomId, room);
    for (const [other, theirs] of room) {
      queueMicrotask(() => theirs.onPeerJoin(id));
      queueMicrotask(() => handlers.onPeerJoin(other));
    }
    room.set(id, handlers);
    return {
      send: (message, to) => {
        for (const [other, theirs] of room) if (other !== id && (!to || to === other)) setTimeout(() => theirs.onMessage(message, id), 0);
      },
      leave: () => void room.delete(id),
    };
  };
}

/** A stand-in for the browser's push machinery and the relay. */
function fakePush(options: { supported?: boolean; allow?: boolean } = {}): PushGateway & { sent: Uint8Array[] } {
  let target: PushTarget | null = null;
  const sent: Uint8Array[] = [];
  return {
    sent,
    supported: () => options.supported ?? true,
    current: async () => target,
    async subscribe() {
      if (options.allow === false) throw new Error('Notifications are blocked for ToolLoop.');
      return (target = { endpoint: 'https://fcm.googleapis.com/fcm/send/me', p256dh: '04' + 'ab'.repeat(64), auth: 'cd'.repeat(16) });
    },
    unsubscribe: async () => void (target = null),
    send: async (_to, payload) => (sent.push(payload), 'sent'),
  };
}

let restarts = 0;
const deps = {
  now: () => 1_700_000_000_000,
  checkPersistence: async () => 'best-effort' as const,
  requestPersistence: async () => 'best-effort' as const,
  restart: () => void restarts++,
  objectUrl: (bytes: Uint8Array) => `blob:test/${bytes.length}`,
};

let dispose: (() => void) | undefined;

/** Renders the app against a store, as a launch (or relaunch) of the PWA would. */
async function mount(
  store = new MemoryStore(),
  initialMessage?: Uint8Array,
  joinLive?: JoinLive,
  extra: Partial<SessionDeps> = {},
) {
  dispose?.();
  document.body.innerHTML = '';
  const session = await openSession(store, { ...deps, ...(joinLive ? { joinLive } : {}), ...extra });
  dispose = render(() => <App session={session} {...(initialMessage ? { initialMessage } : {})} />, document.body);
  return { store, session };
}

/** A second device that exists only as a session, standing in for a friend's phone. */
async function friend(name: string, joinLive?: JoinLive): Promise<Session> {
  const session = await openSession(new MemoryStore(), { ...deps, ...(joinLive ? { joinLive } : {}) });
  await session.createIdentity(name);
  return session;
}

const text = () => document.body.textContent ?? '';
const seen = (expected: string | RegExp) => vi.waitFor(() => expect(text()).toMatch(expected));

function button(label: string): HTMLButtonElement {
  // Tool cards begin with a decorative photo or initial, so they are matched on their name.
  const found = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim().startsWith(label) || b.querySelector('strong')?.textContent?.startsWith(label),
  );
  if (!found) throw new Error(`no button "${label}" in: ${text()}`);
  return found;
}

function field<T extends HTMLElement = HTMLInputElement>(name: string): T {
  const found = document.querySelector<T>(`[name="${name}"]`);
  if (!found) throw new Error(`no field "${name}" in: ${text()}`);
  return found;
}

function type(name: string, value: string) {
  const input = field<HTMLInputElement | HTMLTextAreaElement>(name);
  input.value = value;
  input.dispatchEvent(new InputEvent('input', { bubbles: true }));
}

function choose(name: string, value: string) {
  const select = field<HTMLSelectElement>(name);
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function submit() {
  document.querySelector('form')!.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
}

async function onboard(name: string) {
  type('displayName', name);
  submit();
  await seen('Nothing here yet');
}

/** Feeds a message in the way a user would paste a link on the Scan screen. */
async function pasteLink(message: Uint8Array) {
  button('Scan').click();
  await seen('paste a link');
  type('link', `Here: ${toLink('https://example.test/app/', message)}`);
  submit();
}

afterEach(() => {
  dispose?.();
  dispose = undefined;
});

describe('inventory', () => {
  it('walks from first launch to an inventory that survives a restart', async () => {
    const { store } = await mount();
    expect(text()).toContain('Your identity lives only on this device');
    // Open source is stated up front, with a link to the code.
    const source = () => document.querySelector<HTMLAnchorElement>('a[href="https://github.com/apm963/tool-loop"]');
    expect(text()).toContain('Free and open source (0BSD)');
    expect(source()).toMatchObject({ target: '_blank', rel: 'noopener noreferrer' });
    await onboard('Adam');

    button('Add tool').click();
    type('name', 'Cordless drill');
    type('category', 'Power tools');
    type('notes', 'Two batteries');
    submit();
    await seen('Cordless drill');
    expect(text()).toContain('At home');

    // Open it, rename it and pause lending.
    button('Cordless drill').click();
    expect(text()).toContain('Two batteries');
    button('Edit details').click();
    expect(field('name').value).toBe('Cordless drill');
    type('name', 'Cordless drill (18V)');
    choose('listing', 'paused');
    submit();
    await seen('Cordless drill (18V)');
    button('← Back').click();
    expect(text()).toContain('Not lending right now');
    expect(document.querySelectorAll('.tool')).toHaveLength(1);

    expect(text()).toContain('You have no backup');
    button('You').click();
    expect(text()).toMatch(/[0-9a-f]{4}(-[0-9a-f]{4}){3}/);
    expect(text()).toContain('You have never made a backup');
    expect(text()).toContain('About ToolLoop');
    expect(text()).toContain('no credit required');
    expect(text()).toMatch(/Version \S+/);
    expect(source()?.textContent).toBe('github.com/apm963/tool-loop');

    await mount(store);
    expect(text()).not.toContain('Create my identity');
    expect(text()).toContain('Cordless drill (18V)');
    expect(text()).toContain('Not lending right now');
  });

  it('suggests categories without restricting them, and shows one spelling', async () => {
    await mount();
    await onboard('Adam');
    button('Add tool').click();
    const input = field('category');
    expect(input.getAttribute('list')).toBe('category-suggestions');
    const options = [...document.querySelectorAll('#category-suggestions option')].map((o) => o.getAttribute('value'));
    expect(options).toContain('Power tools');
    expect(options.length).toBeGreaterThanOrEqual(30);

    type('name', 'Drill');
    type('category', 'power TOOLS');
    submit();
    await seen('Power tools');
    expect(text()).not.toContain('power TOOLS');

    // Anything not on the list is accepted, and is suggested from then on.
    button('Add tool').click();
    type('name', 'Smoker');
    type('category', 'Beekeeping');
    submit();
    await seen('Beekeeping');
    button('Add tool').click();
    expect([...document.querySelectorAll('#category-suggestions option')].map((o) => o.getAttribute('value'))).toContain('Beekeeping');
  });

  it('keeps the user on the form when the name is blank', async () => {
    await mount();
    type('displayName', '   ');
    submit();
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/name/));
    expect(text()).toContain('Create my identity');
  });
});

describe('circles and lending', () => {
  it('creates a circle and shows an invite as a QR code', async () => {
    await mount();
    await onboard('Adam');
    button('Circles').click();
    expect(text()).toContain('You are not in any circles');
    button('New circle').click();
    type('circleName', 'Elm Street');
    submit();
    await seen('Adam (you)');
    button('Invite someone').click();
    expect(document.querySelector('.qr svg path')?.getAttribute('d')).toMatch(/^M\d/);
    expect(text()).toContain('Anyone who gets this can join');
    expect(button('Send as link')).toBeTruthy();
  });

  it('joins from a pasted invite link, then borrows and returns a tool', async () => {
    const alice = await friend('Alice');
    await alice.addTool({ name: 'Ladder' });
    const ladder = alice.tools()[0]!.tool;
    const circle = await alice.createCircle('Elm Street');

    const { session: me } = await mount();
    await onboard('Bob');

    // Join.
    await pasteLink(alice.inviteMessage(circle));
    await seen('Join “Elm Street”');
    expect(text()).toContain('Invited by Alice');
    button('Join circle').click();
    await seen("You're in");
    expect(document.querySelector('.qr svg')).toBeTruthy();
    button('Done').click();

    // Alice scans Bob's code and shows one back; Bob scans it and gets the catalog.
    // Bob's first code already told Alice who he is, so that settles it.
    const fromAlice = await alice.receive(me.syncMessage(circle));
    if (fromAlice.kind !== 'synced' || !fromAlice.reply) throw new Error('expected a reply from Alice');
    await pasteLink(fromAlice.reply);
    await seen('In sync with “Elm Street”');
    expect(text()).toContain('You both have the same records now');
    button('Done').click();
    button('Browse').click();
    expect(text()).toContain('Alice');
    expect(text()).toContain('Ladder');

    // Alice offers it; Bob accepts and is shown a confirmation to hand back.
    await pasteLink(await alice.offer(ladder, me.profile()!.publicKey, { due: 1_700_600_000_000 }));
    await seen('Alice is handing you');
    expect(text()).toContain('Ladder');
    expect(text()).toContain('Due back by');
    button('Accept').click();
    await seen('Accepted. Show this to Alice');
    button('Done').click();
    await seen('Borrowed by me');
    expect(text()).toContain('From Alice');
    expect(text()).toMatch(/With you, due/);

    // Return it.
    button('Ladder').click();
    expect(text()).toContain('Belongs to Alice');
    expect(text()).toContain('May not be lent on');
    button('Return this').click();
    expect(field<HTMLSelectElement>('to').selectedOptions[0]?.textContent).toBe('Alice (return)');
    // A return has no terms to set.
    expect(document.querySelector('[name="due"]')).toBeNull();
    expect(document.querySelector('[name="allowReshare"]')).toBeNull();
    submit();
    await seen('Ask Alice to scan this');
    expect(document.querySelector('.qr svg')).toBeTruthy();
    // The next step is to read Alice's confirmation, and there is a button straight to it.
    button('Scan their confirmation').click();
    await seen('paste a link');
  });

  it('turns a borrow request into a pre-filled loan', async () => {
    const { session: me } = await mount();
    await onboard('Adam');
    await me.addTool({ name: 'Drill' });
    const circle = await me.createCircle('Elm Street');
    const bob = await friend('Bob');
    const invite = await bob.receive(me.inviteMessage(circle));
    if (invite.kind !== 'invite') throw new Error('expected invite');
    await bob.join(invite.invite);
    const reply = await me.receive(bob.syncMessage(circle));
    if (reply.kind !== 'synced' || !reply.reply) throw new Error('expected a reply');
    await bob.receive(reply.reply);

    await pasteLink(bob.requestMessage(me.tools()[0]!.tool, 'For Saturday?'));
    await seen('Bob would like to borrow');
    expect(text()).toContain('For Saturday?');
    button('Lend it to them').click();
    await seen('Lend Drill');
    expect(field<HTMLSelectElement>('to').selectedOptions[0]?.textContent).toBe('Bob');
    submit();
    await seen('Ask Bob to scan this');
    button('Done').click();
    await seen('Waiting for Bob to accept');
  });

  it('opens a link the app was launched with, once there is an identity', async () => {
    const alice = await friend('Alice');
    const circle = await alice.createCircle('Elm Street');
    await mount(new MemoryStore(), alice.inviteMessage(circle));
    expect(text()).toContain('Create my identity');
    type('displayName', 'Bob');
    submit();
    await seen('Join “Elm Street”');
  });

  it('shows history and activity for a loan', async () => {
    const { session: me } = await mount();
    await onboard('Adam');
    await me.addTool({ name: 'Drill' });
    const circle = await me.createCircle('Elm Street');
    const bob = await friend('Bob');
    const invite = await bob.receive(me.inviteMessage(circle));
    if (invite.kind !== 'invite') throw new Error('expected invite');
    await bob.join(invite.invite);
    await me.receive(bob.syncMessage(circle));
    const drill = me.tools()[0]!.tool;
    const offer = await bob.receive(await me.offer(drill, bob.profile()!.publicKey, { due: 1_600_000_000_000 }));
    if (offer.kind !== 'offer') throw new Error('expected offer');
    await me.receive(await bob.accept(drill, offer.offer.id));

    await seen('Overdue');
    button('Drill').click();
    await seen('History');
    expect(text()).toContain('You lent it to Bob, due');
    expect(text()).toContain('You added it');
    button('Activity').click();
    await seen('You lent it to Bob');
  });

  it('makes a backup, and erases only after the confirmation word is typed', async () => {
    const saved: string[] = [];
    URL.createObjectURL = () => 'blob:x';
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function () {
      saved.push(this.download);
    };
    const { session: me } = await mount();
    await onboard('Adam');
    button('You').click();

    type('backupPassphrase', 'correct horse battery');
    type('backupPassphraseAgain', 'correct horse batteri');
    document.querySelector('form')!.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    await seen('do not match');
    type('backupPassphraseAgain', 'correct horse battery');
    submit();
    await seen('Backup saved');
    expect(saved[0]).toMatch(/^toolloop-backup-\d{4}-\d\d-\d\d\.toolloop-backup$/);
    expect(me.backupStatus().last).not.toBeNull();
    expect(text()).toContain('Last backup:');
    expect(text()).toContain('Nothing has changed since');

    expect(button('Erase everything').disabled).toBe(true);
    type('eraseConfirm', 'ERASE');
    expect(button('Erase everything').disabled).toBe(false);
    button('Erase everything').click();
    await vi.waitFor(() => expect(restarts).toBe(1));
  });

  it('offers to restore from a backup on first launch', async () => {
    const alice = await friend('Alice');
    await alice.addTool({ name: 'Drill' });
    const file = await alice.backup('correct horse battery');
    const { store } = await mount();
    button('I have a backup file').click();
    const input = field('backupFile');
    Object.defineProperty(input, 'files', { value: [new File([file as BlobPart], 'b.toolloop-backup')] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    type('passphrase', 'nope nope nope');
    submit();
    await seen('does not open this backup');
    type('passphrase', 'correct horse battery');
    const before = restarts;
    submit();
    await vi.waitFor(() => expect(restarts).toBe(before + 1));
    await mount(store);
    expect(text()).toContain('Drill');
    expect(text()).not.toContain('Create my identity');
  });

  it('lets the owner allow lending on, and the borrower then lend on with a due date', async () => {
    const alice = await friend('Alice');
    const carol = await friend('Carol');
    const { session: me } = await mount();
    await onboard('Bob');
    const circle = await me.createCircle('Elm Street');
    for (const other of [alice, carol]) {
      const invite = await other.receive(me.inviteMessage(circle));
      if (invite.kind !== 'invite') throw new Error('expected invite');
      await other.join(invite.invite);
      await me.receive(other.syncMessage(circle));
    }

    // As owner: the checkbox is offered.
    await me.addTool({ name: 'Saw' });
    button('Saw').click();
    button('Lend this').click();
    const box = field('allowReshare');
    expect(box.checked).toBe(false);
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    submit();
    await seen('scan this');
    expect(me.tools()[0]?.current?.pendingOffers[0]).toMatchObject({ allowReshare: true });

    // As borrower of a tool that may be lent on.
    await alice.addTool({ name: 'Ladder' });
    const ladder = alice.tools()[0]!.tool;
    const reply = await alice.receive(me.syncMessage(circle));
    if (reply.kind !== 'synced' || !reply.reply) throw new Error('expected reply');
    await pasteLink(await alice.offer(ladder, me.profile()!.publicKey, { allowReshare: true }));
    await seen('You may lend it on to others');
    button('Accept').click();
    await seen('Accepted');
    button('Done').click();
    button('Ladder').click();
    expect(text()).toContain('May be lent on');
    button('Return or lend on').click();
    const options = [...field<HTMLSelectElement>('to').options].map((o) => o.textContent);
    expect(options).toEqual(['Alice (return)', 'Carol (lend on)']);
    expect(document.querySelector('[name="due"]')).toBeNull();
    choose('to', carol.profile()!.publicKey);
    expect(document.querySelector('[name="due"]')).not.toBeNull();
    expect(document.querySelector('[name="allowReshare"]')).toBeNull();
    expect(text()).toContain('Alice allowed this tool to be lent on');
    submit();
    await seen('Ask Carol to scan this');
  });

  it('lists offers that arrived by sync and lets them be accepted from the list', async () => {
    const alice = await friend('Alice');
    await alice.addTool({ name: 'Ladder' });
    const circle = await alice.createCircle('Elm Street');
    const { session: me } = await mount();
    await onboard('Bob');
    const invite = await me.receive(alice.inviteMessage(circle));
    if (invite.kind !== 'invite') throw new Error('expected invite');
    await me.join(invite.invite);
    await alice.receive(me.syncMessage(circle));
    await alice.offer(alice.tools()[0]!.tool, me.profile()!.publicKey);
    // The offer reaches Bob as part of an ordinary sync, not as a handover code.
    const reply = await alice.receive(me.syncMessage(circle));
    if (reply.kind !== 'synced' || !reply.reply) throw new Error('expected reply');
    await me.receive(reply.reply);

    await seen('Waiting for you');
    button('Ladder').click();
    await seen('Alice is handing you');
    button('Accept').click();
    await seen('Accepted');
    button('Done').click();
    await seen('Borrowed by me');
    expect(text()).not.toContain('Waiting for you');
  });

  it('offers a live sync switch only where live sync is possible', async () => {
    await mount();
    await onboard('Adam');
    button('You').click();
    expect(text()).not.toContain('Live sync');
  });

  it('filters the catalog by category, matching whatever the capitalisation', async () => {
    const alice = await friend('Alice');
    await alice.addTool({ name: 'Ladder', category: 'Ladders & access' });
    await alice.addTool({ name: 'Drill', category: 'power tools' });
    await alice.addTool({ name: 'Rope' });
    const circle = await alice.createCircle('Elm Street');
    const { session: me } = await mount();
    await onboard('Bob');
    const invite = await me.receive(alice.inviteMessage(circle));
    if (invite.kind !== 'invite') throw new Error('expected invite');
    await me.join(invite.invite);
    const reply = await alice.receive(me.syncMessage(circle));
    if (reply.kind !== 'synced' || !reply.reply) throw new Error('expected reply');
    await me.receive(reply.reply);

    button('Browse').click();
    await seen('Ladder');
    const labels = [...field<HTMLSelectElement>('categoryFilter').options].map((o) => o.textContent);
    expect(labels).toEqual(['All categories', 'Ladders & access', 'Power tools']);
    choose('categoryFilter', 'power tools');
    expect(document.querySelectorAll('.tool')).toHaveLength(1);
    expect(text()).toContain('Drill');
    expect(text()).not.toContain('Rope');
    choose('categoryFilter', '');
    expect(document.querySelectorAll('.tool')).toHaveLength(3);
  });

  it('lets the backup reminder interval be changed', async () => {
    const { session: me } = await mount();
    await onboard('Adam');
    button('You').click();
    const days = field('backupReminderDays');
    expect(days.value).toBe('14');
    days.value = '30';
    days.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(me.backupStatus().reminderDays).toBe(30));
    expect(text()).toContain('only reminded if something has changed');
  });

  it('records make and model and shows them on the tool', async () => {
    await mount();
    await onboard('Adam');
    button('Add tool').click();
    type('name', 'Drill');
    type('make', 'DeWalt');
    type('model', 'DCD771');
    submit();
    await seen('Drill');
    button('Drill').click();
    expect(text()).toContain('DeWalt DCD771');
    button('Edit details').click();
    expect(field('make').value).toBe('DeWalt');
    expect(field('model').value).toBe('DCD771');
  });

  it('says plainly when an offer is being accepted on trust, and lists it as waiting for records', async () => {
    const alice = await friend('Alice');
    const bob = await friend('Bob');
    await alice.addTool({ name: 'Ladder' });
    const ladder = alice.tools()[0]!.tool;
    const circle = await alice.createCircle('Elm Street');
    const join = async (session: Session) => {
      const invite = await session.receive(alice.inviteMessage(circle));
      if (invite.kind !== 'invite') throw new Error('expected invite');
      await session.join(invite.invite);
      await alice.receive(session.syncMessage(circle));
    };
    await join(bob);
    // The ladder goes out and comes back, so it has a history the newcomer lacks.
    const out = await bob.receive(await alice.offer(ladder, bob.profile()!.publicKey));
    if (out.kind !== 'offer') throw new Error('expected offer');
    await alice.receive(await bob.accept(ladder, out.offer.id));
    await alice.reclaim(ladder, 'returned');

    const { session: me } = await mount();
    await onboard('Carol');
    await join(me);
    await pasteLink(await alice.offer(ladder, me.profile()!.publicKey));
    await seen('Alice is handing you');
    expect(text()).toContain("Accepting on Alice's word");
    button('Accept').click();
    await seen('Accepted');
    // The confirmation is a single code.
    expect(text()).not.toMatch(/Code \d of \d/);
    button('Done').click();
    await seen('Waiting for records: sync with Alice');
    button('Ladder').click();
    await seen('You accepted this from Alice');
    expect(text()).not.toContain('Return this');

    // Syncing settles it.
    const reply = await alice.receive(me.syncMessage(circle));
    if (reply.kind !== 'synced' || !reply.reply) throw new Error('expected reply');
    await me.receive(reply.reply);
    await vi.waitFor(() => expect(text()).not.toContain('You accepted this from Alice'));
    expect(text()).toContain('Return this');
  });

  it('shows what a newer version recorded, as raw data, and blocks handovers it cannot judge', async () => {
    const { store, session: me } = await mount();
    await onboard('Adam');
    await me.addTool({ name: 'Drill' });
    const drill = me.tools()[0]!.tool;
    // Stand-ins for two things a future version might write: an extra detail, and a new kind of event.
    const stored = await store.loadIdentity();
    const identity = identityFromSecret(stored!.secretKey);
    const future = (fields: Map<number, unknown>) => {
      const payload = encodeCanonical(fields);
      const sig = ed25519.sign(concatBytes(utf8ToBytes('toolloop/v1/event'), payload), identity.secretKey);
      const opened = openEvent(encodeCanonical([payload, sig]));
      if (!opened.ok) throw new Error(opened.reason);
      return opened.event;
    };
    const base = (code: number) =>
      new Map<number, unknown>([[0, 1], [1, code], [2, hexToBytes(identity.publicKey)], [3, hexToBytes(drill)], [5, 1_700_000_000_000]]);
    await store.appendEvents([
      future(base(5).set(7, 'Drill').set(16, 1).set(17, 1).set(41, 'brushless')),
      future(base(8).set(60, 'recalled by maker')),
    ]);

    await mount(store);
    button('Drill').click();
    await seen('Update ToolLoop to see this tool properly');
    expect(text()).toContain('From a newer version of ToolLoop');
    const shown = [...document.querySelectorAll('details.more pre')].map((pre) => pre.textContent);
    expect(shown.some((t) => t?.includes('"41": "brushless"'))).toBe(true);
    expect(shown.some((t) => t?.includes('"60": "recalled by maker"'))).toBe(true);
    expect(text()).toContain('Must be understood, from Adam');
  });

  it('makes every photo go through the crop step, and shows the result on the tool', async () => {
    await mount();
    await onboard('Adam');
    button('Add tool').click();
    type('name', 'Drill');

    const pick = () => {
      const input = field('photo');
      Object.defineProperty(input, 'files', { value: [new File([new Uint8Array(10)], 'IMG_0001.jpg')], configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    pick();
    await seen('Frame the tool');
    // The form is replaced by the crop step: there is no way to submit without finishing or cancelling it.
    expect(document.querySelector('form')).toBeNull();
    button('Cancel').click();
    expect(field('name').value).toBe('Drill');
    expect(document.querySelector('img.photo')).toBeNull();

    pick();
    await seen('Frame the tool');
    await vi.waitFor(() => expect(button('Use this photo').disabled).toBe(false));

    // Two fingers moving apart zoom in; the slider follows.
    const canvas = document.querySelector<HTMLCanvasElement>('.cropper canvas')!;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 300 }) as DOMRect;
    const touch = (type: string, pointerId: number, clientX: number, clientY: number) =>
      canvas.dispatchEvent(new PointerEvent(type, { pointerId, clientX, clientY, bubbles: true }));
    expect(field('zoom').valueAsNumber).toBe(1);
    touch('pointerdown', 1, 100, 150);
    touch('pointerdown', 2, 200, 150);
    touch('pointermove', 1, 50, 150);
    touch('pointermove', 2, 250, 150);
    expect(field('zoom').valueAsNumber).toBeCloseTo(2, 1);
    // Lifting one finger and moving the other pans without changing the zoom.
    touch('pointerup', 2, 250, 150);
    touch('pointermove', 1, 120, 150);
    expect(field('zoom').valueAsNumber).toBeCloseTo(2, 1);
    touch('pointerup', 1, 120, 150);
    // A trackpad pinch arrives as a wheel event with Ctrl held.
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, ctrlKey: true, clientX: 150, clientY: 150, bubbles: true, cancelable: true }));
    expect(field('zoom').valueAsNumber).toBeGreaterThan(2.5);

    button('Use this photo').click();
    await vi.waitFor(() => expect(document.querySelector('img.photo')?.getAttribute('src')).toMatch(/^blob:/));
    expect(text()).toContain('Change photo');
    submit();
    await seen('My tools');
    await vi.waitFor(() => expect(document.querySelector('.tool img.photo')).not.toBeNull());

    // It can be removed again.
    button('Drill').click();
    button('Edit details').click();
    button('Remove photo').click();
    submit();
    await seen('History');
    expect(document.querySelector('img.photo')).toBeNull();
  });

  it('tells people to stop, rather than keep scanning, when two apps cannot agree', async () => {
    const { session: me } = await mount();
    await onboard('Adam');
    const circle = await me.createCircle('Elm Street');
    const invite = decodeMessage(me.inviteMessage(circle), () => undefined);
    if (!invite.ok || invite.message.kind !== 'invite') throw new Error('expected invite');
    const key = invite.message.key;
    const opening = encodeBundle(key, { events: [], summary: new Uint8Array(8).fill(7) });
    // What the other app would send back after seeing ours, if nothing we sent changed its mind.
    const first = await me.receive(opening);
    if (first.kind !== 'synced' || !first.reply) throw new Error('expected a reply');
    const ours = decodeMessage(first.reply, () => key);
    if (!ours.ok || ours.message.kind !== 'bundle') throw new Error('expected a bundle');
    const stubborn = encodeBundle(key, { events: [], summary: new Uint8Array(8).fill(7), seen: ours.message.summary! });

    await pasteLink(stubborn);
    await seen('Nearly synced');
    // The screen that asks for a code back offers the way to scan it.
    button('Scan their code').click();
    await seen('paste a link');
    await pasteLink(stubborn);
    await seen('Done syncing with “Elm Street”');
    expect(text()).toContain('nothing more to scan');
    expect(document.querySelector('.qr')).toBeNull();
  });

  it('drops the code from a handover once live sync has done its job', async () => {
    const network = liveNetwork();
    const bob = await friend('Bob', network);
    await bob.setLive(true);
    const { session: me } = await mount(new MemoryStore(), undefined, network);
    await onboard('Alice');
    await me.setLive(true);
    await me.addTool({ name: 'Ladder' });
    const circle = await me.createCircle('Elm Street');
    const invite = await bob.receive(me.inviteMessage(circle));
    if (invite.kind !== 'invite') throw new Error('expected invite');
    await bob.join(invite.invite);
    await vi.waitFor(() => expect(me.recipients(me.tools()[0]!)).toHaveLength(1));

    // Giving: the code gives way to "sent" once Bob's app has the offer, then to "done" when he accepts.
    button('Ladder').click();
    button('Lend this').click();
    submit();
    await seen('Sent to Bob');
    expect(document.querySelector('.qr')).toBeNull();
    expect(text()).toContain('nothing to scan');
    await vi.waitFor(() => expect(bob.waiting()).toHaveLength(1));
    await bob.accept(bob.waiting()[0]!.toolId, bob.waiting()[0]!.offer.id);
    await seen('Bob accepted');
    expect(document.querySelector('.qr')).toBeNull();
    button('Done').click();
    await seen('With Bob');

    // Receiving: after accepting Bob's return, there is no code to show him either.
    await bob.offer(me.tools()[0]!.tool, me.profile()!.publicKey);
    button('My tools').click();
    await seen('Waiting for you');
    button('Ladder').click();
    await seen('Bob is handing you');
    button('Accept').click();
    await seen("Bob's app already has this over live sync");
    expect(document.querySelector('.qr')).toBeNull();
  });

  it('offers live sync during setup, recommended but declinable', async () => {
    // Where live sync is not possible, the question is not asked.
    await mount();
    expect(document.querySelector('[name="liveSync"]')).toBeNull();

    const accepted = await mount(new MemoryStore(), undefined, liveNetwork());
    expect(field('liveSync').checked).toBe(true);
    expect(text()).toContain('recommended');
    expect(text()).toContain('can see your internet address');
    await onboard('Adam');
    await vi.waitFor(() => expect(accepted.session.live().enabled).toBe(true));
    expect((await accepted.store.loadSettings()).liveSync).toBe(true);

    const declined = await mount(new MemoryStore(), undefined, liveNetwork());
    const box = field('liveSync');
    box.checked = false;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await onboard('Eve');
    expect(declined.session.live().enabled).toBe(false);
    expect((await declined.store.loadSettings()).liveSync).toBe(false);
    await declined.session.setLive(false);
    await accepted.session.setLive(false);
  });

  it('describes itself as entirely peer-to-peer, and offers no notifications, when built without a relay', async () => {
    await mount();
    // Setup has nothing to ask about notifications in such a build.
    expect(document.querySelector('[name="notifications"]')).toBeNull();
    await onboard('Adam');
    button('You').click();
    expect(text()).toContain('entirely peer-to-peer');
    expect(text()).toContain('no server of its own');
    expect(text()).not.toContain('relay at');
    expect(document.querySelector('[name="notifications"]')).toBeNull();
  });

  it('describes its relay honestly, and offers notifications, when built with one', async () => {
    const push = fakePush();
    const { session: me } = await mount(new MemoryStore(), undefined, undefined, { push, relayHost: 'relay.example' });
    // Setup asks, recommends it, and says where notifications pass through for anyone who looks.
    expect(field('notifications').checked).toBe(true);
    expect(text()).toContain('through a relay at relay.example');
    await onboard('Adam');
    expect(me.notifications().enabled).toBe(true);
    button('You').click();
    expect(text()).toContain('a relay at relay.example forwards encrypted notifications');
    expect(text()).toContain('cannot read them and keeps nothing');
    expect(text()).not.toContain('entirely peer-to-peer');

    const box = field('notifications');
    expect(box.checked).toBe(true);
    expect(text()).toContain('Both can see that this device received something');
    box.checked = false;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(me.notifications().enabled).toBe(false));
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(me.notifications().enabled).toBe(true));
  });

  it('leaves notifications off when setup is told not to turn them on', async () => {
    const { session: me } = await mount(new MemoryStore(), undefined, undefined, { push: fakePush(), relayHost: 'relay.example' });
    const box = field('notifications');
    box.checked = false;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await onboard('Adam');
    expect(me.notifications().enabled).toBe(false);
  });

  it('keeps the detail on each screen behind "Learn more", closed until asked for', async () => {
    await mount(new MemoryStore(), undefined, liveNetwork(), { push: fakePush(), relayHost: 'relay.example' });
    const closed = () => [...document.querySelectorAll<HTMLDetailsElement>('details.learn')];
    expect(closed().length).toBeGreaterThanOrEqual(3);
    expect(closed().every((d) => !d.open)).toBe(true);
    await onboard('Adam');
    button('You').click();
    expect(closed().length).toBeGreaterThanOrEqual(6);
    expect(closed().every((d) => !d.open)).toBe(true);
  });

  it('explains when notifications are refused or the browser cannot take them', async () => {
    const { session: me } = await mount(new MemoryStore(), undefined, undefined, { push: fakePush({ allow: false }), relayHost: 'relay.example' });
    // Saying no to the browser during setup does not get in the way of setting up.
    await onboard('Adam');
    expect(me.notifications().enabled).toBe(false);
    button('You').click();
    const box = field('notifications');
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await seen('Notifications are blocked');
    expect(box.checked).toBe(false);
    expect(me.notifications().enabled).toBe(false);

    await mount(new MemoryStore(), undefined, undefined, { push: fakePush({ supported: false }), relayHost: 'relay.example' });
    await onboard('Eve');
    button('You').click();
    expect(text()).toContain('add ToolLoop to your Home');
    expect(document.querySelector('[name="notifications"]')).toBeNull();
  });

  it('opens straight to an offer that arrived by notification while the app was closed', async () => {
    const alice = await friend('Alice');
    await alice.addTool({ name: 'Ladder' });
    const circle = await alice.createCircle('Elm Street');
    const first = await mount();
    await onboard('Bob');
    const invite = await first.session.receive(alice.inviteMessage(circle));
    if (invite.kind !== 'invite') throw new Error('expected invite');
    await first.session.join(invite.invite);
    await alice.receive(first.session.syncMessage(circle));

    // The service worker's part: the message is left in the inbox while the app is shut.
    const offer = await alice.offer(alice.tools()[0]!.tool, first.session.profile()!.publicKey);
    await first.store.addInbox(offer);
    await mount(first.store);
    await seen('Alice is handing you');
    expect(text()).toContain('Ladder');
    button('Accept').click();
    await seen('Accepted');
  });

  it('tells the giver when the receiver has been notified', async () => {
    const push = fakePush();
    const { session: me } = await mount(new MemoryStore(), undefined, undefined, { push, relayHost: 'relay.example' });
    await onboard('Alice');
    await me.addTool({ name: 'Ladder' });
    const circle = await me.createCircle('Elm Street');
    // Bob takes notifications; his app has told the circle where.
    const bob = await openSession(new MemoryStore(), { ...deps, push: fakePush(), relayHost: 'relay.example' });
    await bob.createIdentity('Bob');
    await bob.setNotifications(true);
    const invite = await bob.receive(me.inviteMessage(circle));
    if (invite.kind !== 'invite') throw new Error('expected invite');
    await bob.join(invite.invite);
    // A full sync by hand, passing codes back and forth until neither has more to say.
    let message = bob.syncMessage(circle);
    let [to, from] = [me, bob];
    for (let i = 0; i < 6; i++) {
      const result = await to.receive(message);
      if (result.kind !== 'synced' || !result.reply) break;
      message = result.reply;
      [to, from] = [from, to];
    }
    expect(me.canNotify(bob.profile()!.publicKey)).toBe(true);
    push.sent.length = 0;

    button('My tools').click();
    button('Ladder').click();
    button('Lend this').click();
    submit();
    await seen('Bob has been sent a notification');
    expect(push.sent).toHaveLength(1);
    // The code is still there for when they are standing together.
    expect(document.querySelector('.qr svg')).toBeTruthy();
  });

  it('explains a code it cannot use', async () => {
    const alice = await friend('Alice');
    const circle = await alice.createCircle('Private');
    await mount();
    await onboard('Eve');
    await pasteLink(alice.syncMessage(circle));
    await seen('circle you have not joined');
    button('Done').click();
    button('Scan').click();
    await seen('paste a link');
    type('link', 'no link here');
    submit();
    await seen('does not contain a ToolLoop link');
  });
});

/** Puts a friend in a new circle with the mounted user, both knowing of each other. */
async function befriend(me: Session, name: string) {
  const circle = me.circles()[0]?.id ?? (await me.createCircle('Elm Street'));
  const other = await friend(name);
  const invite = await other.receive(me.inviteMessage(circle));
  if (invite.kind !== 'invite') throw new Error('expected invite');
  await other.join(invite.invite);
  const reply = await me.receive(other.syncMessage(circle));
  if (reply.kind === 'synced' && reply.reply) await other.receive(reply.reply);
  return other;
}

describe('people who are not on ToolLoop', () => {
  it('notes a borrowed tool, privately, and removes the note when it goes back', async () => {
    const { session: me, store } = await mount();
    await onboard('Adam');
    expect(text()).toContain('Borrowed from someone who is not on ToolLoop?');
    button('Note a borrowed tool').click();
    await seen('Only you can see it');
    type('name', 'Ladder');
    type('person', 'Carol next door');
    type('due', '2020-01-31');
    submit();
    await seen('From Carol next door, not on ToolLoop');
    expect(text()).toMatch(/Your note, due [^,]*31[^,]*,? 2020/);
    expect(text()).toContain('Overdue');
    expect(await store.loadEvents()).toHaveLength(1); // only the profile: nothing signed about the ladder

    button('Ladder').click();
    await seen('Only you can see this.');
    expect(text()).toContain('Borrowed from Carol next door on');
    // Closed until asked for, like the rest of the detail.
    expect(document.querySelector('details.learn')?.hasAttribute('open')).toBe(false);

    button('Edit note').click();
    expect(field('person').value).toBe('Carol next door');
    expect(document.querySelector('[name="listing"]')).toBeNull();
    type('name', 'Tall ladder');
    submit();
    await seen('Tall ladder');

    // Nobody to send it to yet.
    button('Carol next door uses ToolLoop now').click();
    await seen('invite them to a circle');
    button('Back').click();

    button('I gave it back').click();
    button('Remove this note for good').click();
    await seen('Borrowed from someone who is not on ToolLoop?');
    expect(me.borrowedNotes()).toEqual([]);
  });

  it('sends a note to its owner once they have joined, and replaces it with their offer', async () => {
    const { session: me } = await mount();
    await onboard('Adam');
    const carol = await befriend(me, 'Carol');
    const id = await me.saveBorrowedNote({ person: 'Carol next door', details: { name: 'Ladder' }, since: 1_600_000_000_000 });

    button('Ladder').click();
    button('Carol next door uses ToolLoop now').click();
    await seen('Carol next door is');
    expect(field<HTMLSelectElement>('to').selectedOptions[0]?.textContent).toBe('Carol');
    submit();
    await seen('Send this to Carol');
    expect(document.querySelector('.qr svg')).toBeTruthy();
    button('Done').click();
    await seen('Sent to Carol to confirm');

    // Carol confirms on her phone; her offer comes back.
    const claim = await carol.receive(await me.claimMessage(id, carol.profile()!.publicKey));
    if (claim.kind !== 'claim') throw new Error('expected a claim');
    const { message } = await carol.confirmClaim(claim.claim);
    await pasteLink(message);
    await seen('Carol is handing you');
    expect(text()).toContain('Is this something you noted as borrowed?');
    expect(field<HTMLSelectElement>('note').value).toBe(id);
    button('Accept').click();
    await seen('Accepted. Show this to Carol');
    button('Done').click();
    await seen('From Carol');
    expect(me.borrowedNotes()).toEqual([]);
    expect(me.borrowed().map((t) => t.name)).toEqual(['Ladder']);
    button('Ladder').click();
    await seen(/Carol lent it to you \(they say since [^)]*2020\)/);
  });

  it('keeps the note if the offer is said not to be about it', async () => {
    const { session: me } = await mount();
    await onboard('Adam');
    const carol = await befriend(me, 'Carol');
    const id = await me.saveBorrowedNote({ person: 'Carol', details: { name: 'Ladder' }, since: 1_600_000_000_000 });
    await me.claimMessage(id, carol.profile()!.publicKey);
    await carol.addTool({ name: 'Wheelbarrow' });
    await pasteLink(await carol.offer(carol.tools()[0]!.tool, me.profile()!.publicKey));
    await seen('Carol is handing you');
    // The one note sent to Carol is suggested; the user says otherwise.
    choose('note', '');
    button('Accept').click();
    await seen('Accepted');
    expect(me.borrowedNotes()).toHaveLength(1);
  });

  it('confirms someone else\'s note about one of your tools, as a new tool or one already listed', async () => {
    const { session: me } = await mount();
    await onboard('Carol');
    await me.addTool({ name: 'Extension ladder' });
    const alice = await befriend(me, 'Alice');
    const id = await alice.saveBorrowedNote({
      person: 'Carol',
      details: { name: 'Ladder', make: 'Werner', notes: 'The tall one' },
      since: 1_600_000_000_000,
      due: 1_800_000_000_000,
    });
    const message = await alice.claimMessage(id, me.profile()!.publicKey);

    await pasteLink(message);
    await seen('Alice says they have your');
    expect(text()).toContain('Werner');
    expect(text()).toContain('The tall one');
    expect(text()).toMatch(/Borrowed on [^.]*2020, due back/);
    expect(field<HTMLSelectElement>('existing').options).toHaveLength(2);
    button('Confirm and offer it').click();
    await seen('Confirmed. Show this to Alice');
    button('Done').click();
    expect(me.tools().map((t) => t.name)).toEqual(['Extension ladder', 'Ladder']);

    // Again, this time saying it is the one already listed.
    const listed = me.tools()[0]!.tool;
    await pasteLink(await alice.claimMessage(id, me.profile()!.publicKey));
    await seen('Alice says they have your');
    choose('existing', listed);
    button('Confirm and offer it').click();
    await seen('Confirmed');
    expect(me.tools()).toHaveLength(2);
    expect(me.tool(listed)?.current?.pendingOffers).toHaveLength(1);
  });

  it('notes a loan of your own tool, and records it properly once they join', async () => {
    const { session: me } = await mount();
    await onboard('Adam');
    await me.addTool({ name: 'Drill' });
    button('My tools').click();
    button('Drill').click();
    button('Lent to someone not on ToolLoop').click();
    await seen('Note a loan of Drill');
    type('person', 'Dave');
    type('since', '2020-09-13');
    expect(field('pause').checked).toBe(true);
    submit();
    await seen(/You noted this as lent to Dave on [^.]*13[^.]*2020\./);
    expect(text()).toContain('With Dave (your note)');
    expect(me.tools()[0]?.listing).toBe('paused');
    expect(() => button('Lent to someone not on ToolLoop')).toThrow();

    // Dave joins. Lending it to him properly offers to say when it really began.
    const dave = await befriend(me, 'Dave');
    button('Lend this').click();
    expect(field('fromNote').checked).toBe(true);
    expect(text()).toMatch(/This is Dave, who has had it since [^.]*13[^.]*2020/);
    submit();
    await seen('Ask Dave to scan this');
    const drill = me.tools()[0]!.tool;
    const offer = await dave.receive(me.offerMessage(drill, me.tool(drill)!.current!.pendingOffers[0]!.id));
    if (offer.kind !== 'offer') throw new Error('expected an offer');
    await me.receive(await dave.accept(drill, offer.offer.id));
    button('Done').click();
    await seen(/You lent it to Dave \(they say since [^)]*13[^)]*2020\)/);
    expect(text()).not.toContain('You noted this');
    expect(me.lentNote(drill)).toBeNull();
    expect(me.tools()[0]?.listing).toBe('listed');
  });

  it('removes the note of a loan when the tool comes back', async () => {
    const { session: me } = await mount();
    await onboard('Adam');
    await me.addTool({ name: 'Drill' });
    await me.noteLent(me.tools()[0]!.tool, { person: 'Dave', since: 1_600_000_000_000, pause: true });
    button('My tools').click();
    await seen('With Dave');
    button('Drill').click();
    button('It is back: remove note').click();
    await seen('Lent to someone not on ToolLoop');
    expect(text()).toContain('At home');
    expect(me.tools()[0]?.listing).toBe('listed');
  });
});

describe('asking for a tool back', () => {
  async function lentTo(me: Session, name: string) {
    await me.addTool({ name: 'Drill' });
    const other = await befriend(me, name);
    const drill = me.tools()[0]!.tool;
    const offer = await other.receive(await me.offer(drill, other.profile()!.publicKey));
    if (offer.kind !== 'offer') throw new Error('expected an offer');
    await me.receive(await other.accept(drill, offer.offer.id));
    return { other, drill };
  }

  it('lets the owner write to whoever has the tool', async () => {
    const { session: me } = await mount();
    await onboard('Adam');
    const { other: bob } = await lentTo(me, 'Bob');
    button('My tools').click();
    button('Drill').click();
    button('Ask for it back').click();
    await seen('Ask for Drill back');
    expect(text()).toContain('Message to Bob');
    type('note', 'Need it Saturday');
    submit();
    await seen('the record changes when they hand the tool back');
    expect(document.querySelector('.qr svg')).toBeTruthy();
    void bob;
  });

  it('shows the borrower the request with a way straight to returning it', async () => {
    const alice = await friend('Alice');
    await alice.addTool({ name: 'Ladder' });
    const ladder = alice.tools()[0]!.tool;
    const circle = await alice.createCircle('Elm Street');
    const { session: me } = await mount();
    await onboard('Bob');
    const invite = await me.receive(alice.inviteMessage(circle));
    if (invite.kind !== 'invite') throw new Error('expected invite');
    await me.join(invite.invite);
    const reply = await alice.receive(me.syncMessage(circle));
    if (reply.kind === 'synced' && reply.reply) await me.receive(reply.reply);
    const offer = await me.receive(await alice.offer(ladder, me.profile()!.publicKey));
    if (offer.kind !== 'offer') throw new Error('expected an offer');
    await alice.receive(await me.accept(ladder, offer.offer.id));

    await pasteLink(alice.recallMessage(ladder, 'Need it Saturday'));
    await seen('Alice would like back');
    expect(text()).toContain('Need it Saturday');
    expect(() => button('Lend it to them')).toThrow();
    button('Return it').click();
    await seen('Return Ladder');
    expect(field<HTMLSelectElement>('to').selectedOptions[0]?.textContent).toBe('Alice (return)');
  });
});

describe('reading a label', () => {
  const pick = (name: string) => {
    const input = field(name);
    Object.defineProperty(input, 'files', { value: [new File([new Uint8Array(10)], 'IMG_0001.jpg')], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  /** A reader that answers when told to, so the test can look at the form in between. */
  function reader() {
    const calls: { early(s: LabelSuggestion): void; finish(s: LabelSuggestion): void; fail(): void }[] = [];
    const readLabel: ReadLabel = (_photo, onProgress) =>
      new Promise((resolve, reject) => {
        calls.push({ early: (s) => onProgress?.(s), finish: resolve, fail: () => reject(new Error('no WebAssembly')) });
      });
    return { calls, readLabel };
  }

  it('is not offered in a build without the reader', async () => {
    await mount();
    await onboard('Adam');
    button('Add tool').click();
    expect(document.querySelector('[name="label"]')).toBeNull();
    expect(text()).not.toContain('can fill in the details');
  });

  it('fills in the empty boxes from a photo of the label, and says which', async () => {
    const { calls, readLabel } = reader();
    const { session } = await mount(new MemoryStore(), undefined, undefined, { readLabel });
    await onboard('Adam');
    button('Add tool').click();
    expect(text()).toContain('A photo of the tool or its label can fill in the details below.');
    type('make', 'My own make');
    pick('label');
    await seen('Reading the photo…');

    // A first look, then a better one, which replaces its own earlier guess.
    calls[0]!.early({ model: 'DCD78O', lines: [] });
    expect(field('model').value).toBe('DCD78O');
    calls[0]!.finish({
      make: 'DeWalt',
      model: 'DCD780',
      category: 'Drills & drivers',
      lines: ['TYPE 4', '20V MAX'],
    });
    await seen('Filled in from the photo: category, model. Check them.');
    expect(field('name').value).toBe('');
    expect(field('category').value).toBe('Drills & drivers');
    expect(field('model').value).toBe('DCD780');
    // What was typed stays.
    expect(field('make').value).toBe('My own make');

    // With no name found, anything else legible is one tap from being it.
    expect(text()).toContain('Text on it');
    button('20V MAX').click();
    expect(field('name').value).toBe('20V MAX');

    submit();
    await vi.waitFor(() => expect(session.tools()).toHaveLength(1));
    expect(session.tools()[0]).toMatchObject({ name: '20V MAX', make: 'My own make', model: 'DCD780', category: 'Drills & drivers' });
  });

  it('does not overwrite what the user changed after an early guess, and ignores a reading that was superseded', async () => {
    const { calls, readLabel } = reader();
    await mount(new MemoryStore(), undefined, undefined, { readLabel });
    await onboard('Adam');
    button('Add tool').click();
    pick('label');
    calls[0]!.early({ model: 'DCD78O', lines: [] });
    type('model', 'DCD780 (mine)');
    // A second photo is picked before the first has finished.
    pick('label');
    calls[0]!.finish({ model: 'WRONG', make: 'Wrong', lines: [] });
    calls[1]!.finish({ model: 'DW621', make: 'DeWalt', lines: [] });
    await seen('Filled in from the photo: make. Check them.');
    expect(field('model').value).toBe('DCD780 (mine)');
    expect(field('make').value).toBe('DeWalt');
  });

  it('reads the tool photo too, and says so plainly when it finds nothing or cannot run', async () => {
    const { calls, readLabel } = reader();
    await mount(new MemoryStore(), undefined, undefined, { readLabel });
    await onboard('Adam');
    button('Add tool').click();
    // Picking the tool's own photo starts a reading as well as the crop step.
    const original = globalThis.createImageBitmap;
    globalThis.createImageBitmap = (async () => ({ width: 800, height: 600, close() {} })) as unknown as typeof createImageBitmap;
    try {
      pick('photo');
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      button('Cancel').click();
    } finally {
      globalThis.createImageBitmap = original;
    }
    calls[0]!.finish({ lines: [] });
    await seen('No text found in the photo.');

    pick('label');
    calls[1]!.finish({ lines: ['MADE IN CHINA'] });
    await seen('Nothing certain in the photo.');
    expect(button('MADE IN CHINA')).toBeTruthy();

    pick('label');
    calls[2]!.fail();
    await seen('The photo could not be read on this device.');
  });
});
