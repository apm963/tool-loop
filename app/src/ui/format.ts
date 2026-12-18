import type { ToolView } from '@toolloop/core';
import type { Session } from '../session';

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A date input's value (YYYY-MM-DD) as the last millisecond of that local day. */
export function endOfDay(value: string): number | undefined {
  const [y, m, d] = value.split('-').map(Number);
  if (!y || !m || !d) return undefined;
  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
}

/** One line saying where a tool is, from the point of view of whoever is looking. */
export function whereabouts(session: Session, tool: ToolView): string {
  if (tool.status === 'forked') return 'Disputed: records conflict about who has it';
  if (tool.status === 'lost') return 'Lost';
  const holder = tool.current?.holder;
  if (tool.status === 'home' || !holder) return 'At home';
  const who = session.person(holder);
  const due = tool.current?.loans.at(-1)?.due;
  return `With ${who.isMe ? 'you' : who.name}${due === undefined ? '' : `, due ${formatDate(due)}`}`;
}
