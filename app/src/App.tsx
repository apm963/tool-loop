import type { PublicKey, ToolId } from '@toolloop/core';
import { createSignal, For, Match, onCleanup, onMount, Show, Switch } from 'solid-js';
import { Activity } from './screens/Activity';
import { Browse, BorrowRequest } from './screens/Browse';
import { Circles } from './screens/Circles';
import { NoteScreen } from './screens/Note';
import { Onboarding } from './screens/Onboarding';
import { ToolDetail } from './screens/ToolDetail';
import { Tools } from './screens/Tools';
import { You } from './screens/You';
import type { Incoming, Session } from './session';
import { IncomingView } from './ui/IncomingView';
import { Receive } from './ui/Receive';

type Route =
  | { name: Tab | 'scan' }
  | { name: 'tool'; tool: ToolId; lendTo?: PublicKey; from: Tab }
  | { name: 'request'; tool: ToolId; back: boolean }
  /** A private note of something borrowed from outside ToolLoop; null for a new one. */
  | { name: 'note'; note: string | null }
  | { name: 'incoming'; incoming: Incoming };

type Tab = 'tools' | 'browse' | 'circles' | 'activity' | 'you';

const TABS: [Tab, string][] = [
  ['tools', 'My tools'],
  ['browse', 'Browse'],
  ['circles', 'Circles'],
  ['activity', 'Activity'],
  ['you', 'You'],
];

export function App(props: { session: Session; initialMessage?: Uint8Array }) {
  const [route, setRoute] = createSignal<Route>({ name: 'tools' });
  const go = (name: Tab | 'scan') => setRoute({ name });

  const receive = async (message: Uint8Array) => {
    setRoute({ name: 'incoming', incoming: await props.session.receive(message) });
  };

  // A link opened before onboarding waits until there is an identity to receive it.
  let pending = props.initialMessage;
  const takePending = () => {
    const message = pending;
    pending = undefined;
    if (message) void receive(message);
  };
  if (props.session.profile()) takePending();

  /**
   * Takes in whatever arrived by notification while the app was closed. If one
   * of them needs a decision (an offer, a request, a claim), go straight to it,
   * unless the user is in the middle of something else.
   */
  const drainInbox = async () => {
    if (!props.session.profile()) return;
    const arrived = await props.session.takeInbox();
    const actionable = arrived.reverse().find((incoming) => ['offer', 'request', 'claim'].includes(incoming.kind));
    const idle = ['tools', 'browse', 'circles', 'activity', 'you'].includes(route().name);
    if (actionable && idle) setRoute({ name: 'incoming', incoming: actionable });
  };
  onMount(() => {
    void drainInbox();
    const onVisible = () => document.visibilityState === 'visible' && void drainInbox();
    const onWorker = (event: MessageEvent) => (event.data as { type?: string } | null)?.type === 'toolloop-inbox' && void drainInbox();
    document.addEventListener('visibilitychange', onVisible);
    navigator.serviceWorker?.addEventListener('message', onWorker);
    onCleanup(() => {
      document.removeEventListener('visibilitychange', onVisible);
      navigator.serviceWorker?.removeEventListener('message', onWorker);
    });
  });

  const tab = () => {
    const current = route();
    if (current.name === 'note') return 'tools';
    return current.name === 'tool' ? current.from : current.name;
  };

  return (
    <Show when={props.session.profile()} fallback={<Onboarding session={props.session} onCreated={takePending} />}>
      {(profile) => (
        <>
          <header class="bar">
            <span class="brand">ToolLoop</span>
            <button type="button" class="primary" onClick={() => go('scan')}>
              Scan
            </button>
          </header>
          <nav class="tabs">
            <For each={TABS}>
              {([name, label]) => (
                <button type="button" aria-pressed={tab() === name} onClick={() => go(name)}>
                  {label}
                </button>
              )}
            </For>
          </nav>
          <main class="page">
            <Switch>
              <Match when={route().name === 'tools'}>
                <Tools
                  session={props.session}
                  onOpen={(tool) => setRoute({ name: 'tool', tool, from: 'tools' })}
                  onReview={(waiting) => setRoute({ name: 'incoming', incoming: { kind: 'offer', ...waiting } })}
                  onNote={(note) => setRoute({ name: 'note', note })}
                />
              </Match>
              <Match when={route().name === 'browse'}>
                <Browse session={props.session} onOpen={(tool) => setRoute({ name: 'tool', tool, from: 'browse' })} />
              </Match>
              <Match when={route().name === 'circles'}>
                <Circles session={props.session} onScan={() => go('scan')} />
              </Match>
              <Match when={route().name === 'activity'}>
                <Activity session={props.session} onOpen={(tool) => setRoute({ name: 'tool', tool, from: 'activity' })} />
              </Match>
              <Match when={route().name === 'you'}>
                <You session={props.session} profile={profile()} />
              </Match>
              <Match when={route().name === 'scan'}>
                <h1>Scan</h1>
                <p class="muted">Point the camera at a ToolLoop code on someone else's screen.</p>
                <Receive onMessage={(message) => void receive(message)} />
              </Match>
              <Match when={route().name === 'tool' && (route() as Extract<Route, { name: 'tool' }>)} keyed>
                {(r) => (
                  <ToolDetail
                    session={props.session}
                    tool={r.tool}
                    {...(r.lendTo ? { lendTo: r.lendTo } : {})}
                    onBack={() => go(r.from)}
                    onRequest={(tool, back) => setRoute({ name: 'request', tool, back })}
                    onScan={() => go('scan')}
                  />
                )}
              </Match>
              <Match when={route().name === 'request' && (route() as Extract<Route, { name: 'request' }>)} keyed>
                {(r) => (
                  <BorrowRequest session={props.session} tool={r.tool} back={r.back} onDone={() => go(r.back ? 'tools' : 'browse')} />
                )}
              </Match>
              <Match when={route().name === 'note' && (route() as Extract<Route, { name: 'note' }>)} keyed>
                {(r) => <NoteScreen session={props.session} note={r.note} onBack={() => go('tools')} />}
              </Match>
              <Match when={route().name === 'incoming' && (route() as Extract<Route, { name: 'incoming' }>)} keyed>
                {(r) => (
                  <IncomingView
                    session={props.session}
                    incoming={r.incoming}
                    onDone={() => go('tools')}
                    onLend={(tool, lendTo) => setRoute({ name: 'tool', tool, lendTo, from: 'tools' })}
                    onScan={() => go('scan')}
                  />
                )}
              </Match>
            </Switch>
          </main>
        </>
      )}
    </Show>
  );
}
