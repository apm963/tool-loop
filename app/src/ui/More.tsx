import type { JSX } from 'solid-js';

/**
 * The detail behind a one-line summary. Closed until asked for, so screens
 * stay short; everything is still there for anyone who wants to know.
 */
export function More(props: { label?: string; children: JSX.Element }) {
  return (
    <details class="learn">
      <summary>{props.label ?? 'Learn more'}</summary>
      <div>{props.children}</div>
    </details>
  );
}
