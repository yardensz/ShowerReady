import type { InitialReport } from './engine';
import { israelInputTime, israelTimeToUtc } from './time';

export interface HistoryDay {
  date: string;
  showers: string;
  showerTime: string;
  showerMinutes: string;
  heatingMinutes: string;
  heatingTime: string;
  waterReport: InitialReport;
  reportTime: string;
}

export function recentLocalDates(count: number, now = new Date()): string[] {
  if (!Number.isInteger(count) || count < 0 || count > 4) throw new RangeError('Invalid history days');
  const today = israelInputTime(now).slice(0, 10);
  const calendarDay = Date.parse(`${today}T12:00:00Z`);
  return Array.from({ length: count }, (_, i) => new Date(calendarDay - (i + 1) * 86_400_000).toISOString().slice(0, 10));
}

export function newHistoryDay(date: string): HistoryDay {
  return { date, showers: '', showerTime: '20:00', showerMinutes: '10',
    heatingMinutes: '', heatingTime: '19:00', waterReport: 'unknown', reportTime: '22:00' };
}

export interface HistoryEventInput {
  type: 'shower' | 'electric'; status: 'assumed'; source: 'import';
  window_start_utc: string; window_end_utc: string; duration_min: number;
  recurrence_occurrence_key: string;
}

/** Approximate times are represented as a one-hour window, not a precise timestamp. */
export function buildHistory(days: HistoryDay[], now = new Date()): {
  events: HistoryEventInput[]; observations: { report: InitialReport; observed_at: string }[];
} {
  const allowed = new Set(recentLocalDates(4, now));
  if (new Set(days.map(d => d.date)).size !== days.length || days.some(d => !allowed.has(d.date)))
    throw new RangeError('היסטוריית הימים אינה תקינה.');
  const events: HistoryEventInput[] = [], observations: { report: InitialReport; observed_at: string }[] = [];
  for (const day of days) {
    if (day.showers !== '') {
      const count = Number(day.showers), duration = Number(day.showerMinutes);
      if (!Number.isInteger(count) || count < 0 || count > 4 ||
          (count > 0 && (!Number.isFinite(duration) || duration < 1 || duration > 90)))
        throw new RangeError('מספר המקלחות או משכן אינו תקין.');
      const first = Date.parse(israelTimeToUtc(`${day.date}T${day.showerTime}`));
      for (let i = 0; i < count; i++) {
        const start = first + i * (duration + 20) * 60_000;
        events.push({ type: 'shower', status: 'assumed', source: 'import',
          window_start_utc: new Date(start).toISOString(), window_end_utc: new Date(start + 60 * 60_000).toISOString(),
          duration_min: duration, recurrence_occurrence_key: `history:${day.date}:shower:${i}` });
      }
    }
    if (day.heatingMinutes !== '') {
      const duration = Number(day.heatingMinutes);
      if (!Number.isFinite(duration) || duration < 0 || duration > 240)
        throw new RangeError('משך החימום אינו תקין.');
      if (duration > 0) {
        const start = Date.parse(israelTimeToUtc(`${day.date}T${day.heatingTime}`));
        events.push({ type: 'electric', status: 'assumed', source: 'import',
          window_start_utc: new Date(start).toISOString(), window_end_utc: new Date(start + 60 * 60_000).toISOString(),
          duration_min: duration, recurrence_occurrence_key: `history:${day.date}:electric:0` });
      }
    }
    if (day.waterReport !== 'unknown') observations.push({
      report: day.waterReport, observed_at: israelTimeToUtc(`${day.date}T${day.reportTime}`),
    });
  }
  return { events, observations };
}
