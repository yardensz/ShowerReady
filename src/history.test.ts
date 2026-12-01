import { describe, expect, it } from 'vitest';
import { buildHistory, newHistoryDay, recentLocalDates } from './history';

describe('recent history', () => {
  it('uses Israeli calendar dates across a daylight-saving transition', () => {
    expect(recentLocalDates(4, new Date('2026-10-26T10:00:00Z'))).toEqual([
      '2026-10-25','2026-10-24','2026-10-23','2026-10-22',
    ]);
  });
  it('keeps unknown counts out of the history and anchors only an actual water report', () => {
    const day = { ...newHistoryDay('2026-11-30'), heatingMinutes: '30',
      heatingTime: '21:30', waterReport: 'some' as const, reportTime: '22:30' };
    const result = buildHistory([day], new Date('2026-12-01T10:00:00Z'));
    expect(result.events).toHaveLength(1);
    expect(result.events[0].window_start_utc).toBe('2026-11-30T19:30:00.000Z');
    expect(result.observations[0].observed_at).toBe('2026-11-30T20:30:00.000Z');
  });
  it('creates separate approximate shower events and rejects duplicate days', () => {
    const day = { ...newHistoryDay('2026-11-30'), showers: '2' };
    const result = buildHistory([day], new Date('2026-12-01T10:00:00Z'));
    expect(result.events.map(e => e.recurrence_occurrence_key)).toEqual([
      'history:2026-11-30:shower:0','history:2026-11-30:shower:1',
    ]);
    expect(() => buildHistory([day,day], new Date('2026-12-01T10:00:00Z'))).toThrow();
  });
});
