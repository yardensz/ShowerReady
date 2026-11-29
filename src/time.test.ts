import { describe, expect, it } from 'vitest';
import { expandRecurrences, israelInputTime, israelTimeToUtc } from './time';

describe('Israel wall-clock time', () => {
  it('round-trips a regular local time', () => {
    expect(israelTimeToUtc('2026-06-01T19:30')).toBe('2026-06-01T16:30:00.000Z');
    expect(israelInputTime(new Date('2026-06-01T16:30:00Z'))).toBe('2026-06-01T19:30');
  });
  it('rolls nonexistent spring-forward time ahead and chooses earlier fall-back time', () => {
    const spring = israelTimeToUtc('2026-03-27T02:30');
    expect(israelInputTime(new Date(spring))).toBe('2026-03-27T03:00');
    const autumn = israelTimeToUtc('2026-10-25T01:30');
    expect(israelInputTime(new Date(autumn))).toBe('2026-10-25T01:30');
  });
  it('generates stable occurrence keys without turning a plan into a past fact', () => {
    const rule = { id: 'rule-1', type: 'shower' as const, weekdays: [0,1,2,3,4,5,6],
      local_window_start: '19:00:00', local_window_end: '20:00:00', duration_min: 10,
      effective_from: '2026-06-01', effective_until: null, excluded_dates: [] };
    const start = Date.parse('2026-06-01T00:00:00Z');
    const first = expandRecurrences([rule], start, start + 48 * 3_600_000);
    expect(first).toHaveLength(2);
    expect(first[0].status).toBe('planned');
    expect(expandRecurrences([rule], start, start + 48 * 3_600_000,
      new Set([first[0].id]))).toHaveLength(1);
  });
});
