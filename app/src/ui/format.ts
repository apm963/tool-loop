import type { HistoryEntry, ToolView } from '@toolloop/core';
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

/** A date input's value as the first millisecond of that local day. */
export function startOfDay(value: string): number | undefined {
  const [y, m, d] = value.split('-').map(Number);
  if (!y || !m || !d) return undefined;
  return new Date(y, m - 1, d).getTime();
}

/** A time as a date input's value, in local time. */
export function dateInput(ms: number): string {
  const date = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** One line saying where a tool is, from the point of view of whoever is looking. */
export function whereabouts(session: Session, tool: ToolView): string {
  if (tool.status === 'forked') return 'Disputed: records conflict about who has it';
  if (tool.status === 'lost') return 'Lost';
  const holder = tool.current?.holder;
  // The owner's private note that it is with someone outside ToolLoop. Nobody else sees this.
  const noted = tool.status === 'home' ? session.lentNote(tool.tool) : null;
  if (noted) return `With ${noted.person} (your note)${noted.due === undefined ? '' : `, due ${formatDate(noted.due)}`}`;
  if (tool.status === 'home' || !holder) return 'At home';
  const who = session.person(holder);
  const loans = tool.current?.loans ?? [];
  const due = loans.at(-1)?.due;
  // On a sub-loan, say whose hands it passed through.
  const via = loans.slice(0, -1).map((l) => (session.person(l.holder).isMe ? 'you' : session.person(l.holder).name));
  return `With ${who.isMe ? 'you' : who.name}${via.length ? ` (via ${via.join(', ')})` : ''}${due === undefined ? '' : `, due ${formatDate(due)}`}`;
}

/** One history entry as a sentence. */
export function describeEntry(session: Session, entry: HistoryEntry): string {
  const name = (key: Parameters<Session['person']>[0]) => {
    const who = session.person(key);
    return who.isMe ? 'You' : who.name;
  };
  switch (entry.kind) {
    case 'created':
      return `${name(entry.by)} added it`;
    case 'transfer': {
      const to = session.person(entry.to);
      const target = to.isMe ? 'you' : to.name;
      if (entry.isReturn) return `${name(entry.from)} returned it to ${target}`;
      const since = entry.since === undefined ? '' : ` (they say since ${formatDate(entry.since)})`;
      return `${name(entry.from)} lent it ${entry.onward ? 'on ' : ''}to ${target}${since}${entry.due === undefined ? '' : `, due ${formatDate(entry.due)}`}`;
    }
    case 'reclaim': {
      const what = entry.outcome === 'lost' ? 'marked it as lost' : 'marked it as back';
      return `${name(entry.by)} ${what}${entry.settledDispute ? ', settling conflicting records' : ''}`;
    }
  }
}
