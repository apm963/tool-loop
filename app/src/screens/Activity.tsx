import type { ToolId } from '@toolloop/core';
import { For, Show } from 'solid-js';
import type { Session } from '../session';
import { describeEntry, formatDate } from '../ui/format';

/** Recent loans, returns and reclaims across every tool this user can see. */
export function Activity(props: { session: Session; onOpen(tool: ToolId): void }) {
  return (
    <>
      <h1>Activity</h1>
      <Show when={props.session.activity().length > 0} fallback={<p class="empty">Nothing has happened yet.</p>}>
        <ol class="history">
          <For each={props.session.activity()}>
            {({ tool, entry }) => (
              <li>
                <button type="button" class="link" onClick={() => props.onOpen(tool.tool)}>
                  {tool.name}
                </button>
                <span>{describeEntry(props.session, entry)}</span>
                <time>{formatDate(entry.at)}</time>
              </li>
            )}
          </For>
        </ol>
      </Show>
    </>
  );
}
