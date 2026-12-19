import { MemoryStore, type Store } from '@toolloop/storage';
import { MAX_PUSH_BYTES, type PushGateway, type PushTarget } from '@toolloop/transport';
import { describe, expect, it } from 'vitest';
import { receivePush } from '../src/notices';
import { openSession, type Incoming, type Session } from '../src/session';

let clock = 9_000_000;

/**
 * Stands in for the relay and the push services: a message sent to a device's
 * address lands in that device's service worker, which is `receivePush`.
 */
class PushNetwork {
  private devices = new Map<string, { store: Store; notices: string[] }>();
  private next = 1;
  sent: { to: string; bytes: number }[] = [];
  permission: 'granted' | 'denied' = 'granted';

  gateway(store: Store, supported = true): PushGateway & { notices: string[]; target: PushTarget | null } {
    const network = this;
    const notices: string[] = [];
    const gateway = {
      notices,
      target: null as PushTarget | null,
      supported: () => supported,
      current: async () => gateway.target,
      async subscribe() {
        if (network.permission !== 'granted') throw new Error('Notifications are blocked for ToolLoop.');
        gateway.target = { endpoint: `https://fcm.googleapis.com/fcm/send/device${network.next++}`, p256dh: '04' + 'ab'.repeat(64), auth: 'cd'.repeat(16) };
        network.devices.set(gateway.target.endpoint, { store, notices });
        return gateway.target;
      },
      async unsubscribe() {
        if (gateway.target) network.devices.delete(gateway.target.endpoint);
        gateway.target = null;
      },
      async send(target: PushTarget, payload: Uint8Array) {
        network.sent.push({ to: target.endpoint, bytes: payload.length });
        const device = network.devices.get(target.endpoint);
        if (!device) return 'gone' as const;
        device.notices.push((await receivePush(device.store, payload)).title);
        return 'sent' as const;
      },
    };
    return gateway;
  }
}

async function device(name: string, network: PushNetwork | null, opts: { notifications?: boolean; supported?: boolean } = {}) {
  const store = new MemoryStore();
  const gateway = network?.gateway(store, opts.supported ?? true);
  const open = () =>
    openSession(store, {
      now: () => (clock += 1_000),
      checkPersistence: async () => 'best-effort',
      requestPersistence: async () => 'best-effort',
      restart: () => {},
      objectUrl: () => 'blob:x',
      ...(gateway ? { push: gateway, relayHost: 'relay.example' } : {}),
    });
  const session = await open();
  await session.createIdentity(name);
  if (opts.notifications ?? true) await session.setNotifications(true).catch(() => {});
  return { session, store, gateway, notices: gateway?.notices ?? [], reopen: open };
}

function kind<K extends Incoming['kind']>(incoming: Incoming, expected: K): Extract<Incoming, { kind: K }> {
  if (incoming.kind !== expected) throw new Error(`expected ${expected}, got ${incoming.kind}`);
  return incoming as Extract<Incoming, { kind: K }>;
}

/** Joins `b` to `a`'s new circle and syncs them by hand, so each knows where to notify the other. */
async function pair(a: Session, b: Session) {
  const circle = await a.createCircle('Elm Street');
  await b.join(kind(await b.receive(a.inviteMessage(circle)), 'invite').invite);
  let message = b.syncMessage(circle);
  let [to, from] = [a, b];
  for (let i = 0; i < 6; i++) {
    const result = kind(await to.receive(message), 'synced');
    if (!result.reply) break;
    message = result.reply;
    [to, from] = [from, to];
  }
  return circle;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('builds', () => {
  it('offers no notifications at all in a build without a relay', async () => {
    const { session } = await device('Alice', null, { notifications: false });
    expect(session.relayHost).toBeNull();
    expect(session.notifications()).toEqual({ available: false, supported: false, enabled: false });
    await expect(session.setNotifications(true)).rejects.toThrow(/no notification relay/);
    expect(session.canNotify(session.profile()!.publicKey)).toBe(false);
  });

  it('names its relay in a build with one', async () => {
    const { session } = await device('Alice', new PushNetwork(), { notifications: false });
    expect(session.relayHost).toBe('relay.example');
    expect(session.notifications()).toEqual({ available: true, supported: true, enabled: false });
  });

  it('says so when the browser cannot receive notifications', async () => {
    const { session } = await device('Alice', new PushNetwork(), { notifications: false, supported: false });
    expect(session.notifications()).toEqual({ available: true, supported: false, enabled: false });
  });
});

describe('turning notifications on and off', () => {
  it('publishes the device\'s address to the circle, and withdraws it again', async () => {
    const network = new PushNetwork();
    const alice = await device('Alice', network);
    const bob = await device('Bob', network, { notifications: false });
    const circle = await pair(alice.session, bob.session);
    expect(alice.session.notifications().enabled).toBe(true);
    expect(bob.session.canNotify(alice.session.profile()!.publicKey)).toBe(true);
    expect(alice.session.canNotify(bob.session.profile()!.publicKey)).toBe(false);

    await alice.session.setNotifications(false);
    expect(alice.session.notifications().enabled).toBe(false);
    expect(alice.gateway!.target).toBeNull();
    // Bob finds out at the next sync, and stops trying.
    kind(await bob.session.receive(kind(await alice.session.receive(bob.session.syncMessage(circle)), 'synced').reply!), 'synced');
    expect(bob.session.canNotify(alice.session.profile()!.publicKey)).toBe(false);
  });

  it('stays off, with the reason, if the browser refuses permission', async () => {
    const network = new PushNetwork();
    network.permission = 'denied';
    const { session } = await device('Alice', network, { notifications: false });
    await expect(session.setNotifications(true)).rejects.toThrow(/blocked/);
    expect(session.notifications().enabled).toBe(false);
  });

  it('tells the circle again if the browser has quietly replaced the subscription', async () => {
    const network = new PushNetwork();
    const alice = await device('Alice', network);
    const before = alice.gateway!.target!.endpoint;
    await alice.gateway!.subscribe(); // the browser issues a new address behind the app's back
    const reopened = await alice.reopen();
    expect(reopened.notifications().enabled).toBe(true);
    const events = (await alice.store.loadEvents()).length;
    expect(alice.gateway!.target!.endpoint).not.toBe(before);
    // And does not keep republishing once they match.
    await alice.reopen();
    expect((await alice.store.loadEvents()).length).toBe(events);
  });

  it('leaves the published address alone when the device simply cannot be asked yet', async () => {
    const network = new PushNetwork();
    const alice = await device('Alice', network);
    alice.gateway!.current = async () => null; // e.g. the service worker is not up yet
    const reopened = await alice.reopen();
    expect(reopened.notifications().enabled).toBe(true);
  });
});

describe('who gets notified of what', () => {
  async function trio() {
    const network = new PushNetwork();
    const alice = await device('Alice', network);
    const bob = await device('Bob', network);
    await alice.session.addTool({ name: 'Drill' });
    const circle = await pair(alice.session, bob.session);
    const drill = alice.session.tools()[0]!.tool;
    const key = (d: { session: Session }) => d.session.profile()!.publicKey;
    // Start each test from a quiet state: Bob joining will have notified Alice.
    await settle();
    await alice.session.takeInbox();
    await bob.session.takeInbox();
    alice.notices.length = 0;
    bob.notices.length = 0;
    network.sent.length = 0;
    return { network, alice, bob, circle, drill, key };
  }

  it('tells the inviter the moment someone joins from their invite', async () => {
    const network = new PushNetwork();
    const alice = await device('Alice', network);
    const bob = await device('Bob', network, { notifications: false });
    const circle = await alice.session.createCircle('Elm Street');
    // The invite says where Alice can be notified, so Bob's app can tell her without any sync.
    await bob.session.join(kind(await bob.session.receive(alice.session.inviteMessage(circle)), 'invite').invite);
    await settle();
    expect(alice.notices).toEqual(['Bob joined Elm Street']);
    // Opening the app takes the news in: Bob is now a member on Alice's device.
    kind((await alice.session.takeInbox())[0]!, 'synced');
    expect(alice.session.circles()[0]?.members.map((m) => m.name)).toEqual(['Alice', 'Bob']);
  });

  it('carries a whole loan and return by notification alone, with the app closed at each end', async () => {
    const { alice, bob, drill, key } = await trio();

    // Alice offers. Bob's phone shows it without his app being open.
    await alice.session.offer(drill, key(bob));
    await settle();
    expect(bob.notices).toEqual(['Alice wants to hand you Drill']);
    // The message waits in his inbox, untouched, until he opens the app.
    expect(bob.session.waiting()).toEqual([]);
    const arrived = await bob.session.takeInbox();
    const offer = kind(arrived[0]!, 'offer');
    expect(offer).toMatchObject({ name: 'Drill', from: { name: 'Alice' }, provisional: false });
    expect(await bob.session.takeInbox()).toEqual([]);

    // Bob accepts. Alice's phone shows that.
    await bob.session.accept(drill, offer.offer.id);
    await settle();
    expect(alice.notices).toEqual(['Bob accepted Drill']);
    kind((await alice.session.takeInbox())[0]!, 'transferred');
    expect(alice.session.tool(drill)).toMatchObject({ status: 'onLoan' });

    // And back again.
    await bob.session.offer(drill, key(alice));
    await settle();
    expect(alice.notices.at(-1)).toBe('Bob wants to hand you Drill');
    const back = kind((await alice.session.takeInbox())[0]!, 'offer');
    await alice.session.accept(drill, back.offer.id);
    await settle();
    expect(bob.notices.at(-1)).toBe('Alice accepted Drill');
    await bob.session.takeInbox();
    for (const side of [alice, bob]) expect(side.session.tool(drill)).toMatchObject({ status: 'home' });
  });

  it('tells a borrower when the owner reclaims, and an owner when someone asks to borrow', async () => {
    const { alice, bob, drill, key } = await trio();
    await alice.session.offer(drill, key(bob));
    await settle();
    await bob.session.accept(drill, kind((await bob.session.takeInbox())[0]!, 'offer').offer.id);
    await settle();
    await alice.session.takeInbox();

    await alice.session.reclaim(drill, 'returned');
    await settle();
    expect(bob.notices.at(-1)).toBe('Alice marked Drill as back with them');
    await bob.session.takeInbox();
    expect(bob.session.borrowed()).toEqual([]);

    expect(await bob.session.notify(key(alice), bob.session.requestMessage(drill, 'For Saturday?'))).toBe(true);
    expect(alice.notices.at(-1)).toBe('Bob would like to borrow Drill');
    expect(kind((await alice.session.takeInbox())[0]!, 'request')).toMatchObject({ from: { name: 'Bob' }, request: { note: 'For Saturday?' } });
  });

  it('notifies nobody about new tools or edits, which are not addressed to anyone', async () => {
    const { network, alice } = await trio();
    await alice.session.addTool({ name: 'Saw' });
    await alice.session.editTool(alice.session.tools()[0]!.tool, { name: 'Big drill', listing: 'paused' });
    await settle();
    expect(network.sent).toEqual([]);
  });

  it('sends nothing to someone who has not turned notifications on, and reports that', async () => {
    const network = new PushNetwork();
    const alice = await device('Alice', network);
    const bob = await device('Bob', network, { notifications: false });
    await alice.session.addTool({ name: 'Drill' });
    await pair(alice.session, bob.session);
    await settle();
    network.sent.length = 0;
    const drill = alice.session.tools()[0]!.tool;
    await alice.session.offer(drill, bob.session.profile()!.publicKey);
    await settle();
    expect(network.sent).toEqual([]);
    expect(await alice.session.notify(bob.session.profile()!.publicKey, new Uint8Array(10))).toBe(false);
  });

  it('keeps every notification within what push services accept', async () => {
    const { network, alice, bob, drill, key } = await trio();
    await alice.session.editTool(drill, { name: 'Drill', notes: 'x'.repeat(500), category: 'y'.repeat(40), make: 'z'.repeat(40), listing: 'listed' });
    await alice.session.offer(drill, key(bob));
    await settle();
    expect(network.sent).toHaveLength(1);
    expect(network.sent[0]!.bytes).toBeLessThanOrEqual(MAX_PUSH_BYTES);
    // Anything larger is not sent at all, rather than failing at the relay.
    expect(await alice.session.notify(key(bob), new Uint8Array(MAX_PUSH_BYTES + 1))).toBe(false);
  });

  it('shrugs off a subscription that no longer exists', async () => {
    const { alice, bob, drill, key } = await trio();
    await bob.gateway!.unsubscribe(); // without telling anyone
    await expect(alice.session.offer(drill, key(bob))).resolves.toBeInstanceOf(Uint8Array);
    expect(await alice.session.notify(key(bob), new Uint8Array(10))).toBe(false);
  });
});
