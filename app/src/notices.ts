import { decodeMessage, identityFromSecret, type PublicKey, type ToolId } from '@toolloop/core';
import { openLog, type Store } from '@toolloop/storage';

/** What to show in a system notification. */
export interface Notice {
  title: string;
  body: string;
  /** Notifications with the same tag replace each other instead of piling up. */
  tag: string;
}

const GENERIC: Notice = {
  title: 'ToolLoop',
  body: 'Something new from one of your circles. Open ToolLoop to see it.',
  tag: 'toolloop',
};

/**
 * Handles a push message on behalf of the service worker, which runs when the
 * app itself is closed.
 *
 * The message is put in the inbox untouched, for the app to take in properly
 * when it next opens. Here it is only read, to word the notification: nothing
 * is added to the log, so the app remains the only thing that writes records.
 *
 * Browsers require a notification for every push, so this always returns one,
 * falling back to a general one for anything it cannot read.
 */
export async function receivePush(store: Store, bytes: Uint8Array | null): Promise<Notice> {
  if (!bytes || bytes.length === 0) return GENERIC;
  await store.addInbox(bytes);

  const [circles, identity, { log }] = await Promise.all([store.loadCircles(), store.loadIdentity(), openLog(store)]);
  const byId = new Map(circles.map((circle) => [circle.id, circle]));
  const decoded = decodeMessage(bytes, (id) => byId.get(id)?.key);
  if (!decoded.ok || decoded.message.kind !== 'bundle' || !identity) return GENERIC;

  const message = decoded.message;
  const me = identityFromSecret(identity.secretKey).publicKey;
  // In memory only, so that names and tools mentioned in the message itself can be looked up.
  for (const event of message.events) log.add(event);

  const who = (person: PublicKey) => log.profile(person)?.event.name ?? 'Someone';
  const tool = (id: ToolId) => log.view(id)?.name ?? message.label ?? 'a tool';
  const circle = byId.get(message.circle)?.name ?? 'your circle';

  if (message.claim?.to === me) {
    return {
      title: `${who(message.claim.from)} says they have your ${message.claim.name}`,
      body: 'Open ToolLoop to confirm.',
      tag: `claim:${message.claim.from}:${message.claim.name}`,
    };
  }

  if (message.request) {
    // From someone who lent it to us, about a tool we hold, it is a request to return it.
    const view = log.view(message.request.tool);
    const lenders = new Set(view ? [view.owner, ...(view.current?.loans.map((l) => l.lender) ?? [])] : []);
    if (view?.current?.holder === me && lenders.has(message.request.from)) {
      return {
        title: `${who(message.request.from)} would like ${tool(message.request.tool)} back`,
        body: message.request.note ?? 'Open ToolLoop to return it.',
        tag: `request:${message.request.tool}:${message.request.from}`,
      };
    }
    return {
      title: `${who(message.request.from)} would like to borrow ${tool(message.request.tool)}`,
      body: message.request.note ?? 'Open ToolLoop to reply.',
      tag: `request:${message.request.tool}:${message.request.from}`,
    };
  }

  const focus = message.focus ? log.get(message.focus)?.event : undefined;
  const tag = message.focus ?? 'toolloop';
  if (focus?.type === 'transfer.offer' && focus.to === me) {
    return { title: `${who(focus.author)} wants to hand you ${tool(focus.tool)}`, body: 'Open ToolLoop to accept.', tag };
  }
  if (focus?.type === 'transfer.accept') {
    return { title: `${who(focus.author)} accepted ${tool(focus.tool)}`, body: 'It is now recorded as with them.', tag };
  }
  if (focus?.type === 'owner.reclaim') {
    const what = focus.outcome === 'lost' ? 'as lost' : 'as back with them';
    return { title: `${who(focus.author)} marked ${tool(focus.tool)} ${what}`, body: 'You are no longer recorded as having it.', tag };
  }
  if (focus?.type === 'circle.joined') {
    return { title: `${who(focus.author)} joined ${circle}`, body: 'Open ToolLoop to sync with them.', tag };
  }
  return { ...GENERIC, body: `Something new in ${circle}. Open ToolLoop to see it.` };
}
