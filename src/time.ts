const timezone = 'Asia/Jerusalem';
const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export function israelInputTime(date: Date): string {
  const parts = Object.fromEntries(formatter.formatToParts(date).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
/** The earlier UTC instant wins at fall-back; a nonexistent spring time rolls forward. */
export function israelTimeToUtc(local: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) throw new RangeError('Invalid local time');
  const naive = Date.parse(`${local}Z`);
  if (!Number.isFinite(naive)) throw new RangeError('Invalid local time');
  const matches = [3, 2].map(hours => new Date(naive - hours * 3_600_000))
    .filter(date => israelInputTime(date) === local)
    .sort((a, b) => a.getTime() - b.getTime());
  if (matches.length) return matches[0].toISOString();
  // DST spring gap: search forward at minute precision, never silently infer another day.
  for (let minute = 1; minute <= 120; minute++) {
    const shifted = new Date(naive + minute * 60_000).toISOString().slice(0, 16);
    const possible = [3, 2].map(hours => new Date(Date.parse(`${shifted}Z`) - hours * 3_600_000))
      .find(date => israelInputTime(date) === shifted);
    if (possible) return possible.toISOString();
  }
  throw new RangeError('Invalid local time or daylight-saving date');
}
export interface RecurrenceRule {
  id: string; type: 'shower' | 'electric' | 'other'; weekdays: number[];
  local_window_start: string; local_window_end: string;
  duration_min: number; effective_from: string; effective_until: string | null;
  excluded_dates: string[];
}
export interface Occurrence {
  id: string; type: RecurrenceRule['type']; status: 'planned';
  startUtc: string; endUtc: string; durationMin: number;
}
export function expandRecurrences(rules: RecurrenceRule[], fromMs: number, untilMs: number,
  overrides: Set<string> = new Set()): Occurrence[] {
  if (untilMs - fromMs > 8 * 86_400_000) throw new RangeError('Expansion window too large');
  const day = israelInputTime(new Date(fromMs)).slice(0, 10);
  const first = Date.parse(`${day}T00:00:00Z`) - 86_400_000;
  const result: Occurrence[] = [];
  for (let offset = 0; offset < 10; offset++) {
    const date = new Date(first + offset * 86_400_000).toISOString().slice(0, 10);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    for (const rule of rules) {
      if (!rule.weekdays.includes(weekday) || date < rule.effective_from ||
          (rule.effective_until && date > rule.effective_until) || rule.excluded_dates.includes(date)) continue;
      const occurrenceKey = `${rule.id}:${date}`;
      if (overrides.has(occurrenceKey)) continue;
      const startUtc = israelTimeToUtc(`${date}T${rule.local_window_start.slice(0, 5)}`);
      const endUtc = israelTimeToUtc(`${date}T${rule.local_window_end.slice(0, 5)}`);
      if (Date.parse(startUtc) >= fromMs && Date.parse(startUtc) < untilMs) result.push({
        id: occurrenceKey, type: rule.type, status: 'planned', startUtc, endUtc,
        durationMin: Number(rule.duration_min),
      });
    }
  }
  return result;
}
