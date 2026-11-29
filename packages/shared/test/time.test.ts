import { describe, expect, it } from 'vitest';
import {
  addDays, addMonths, collectionDaysBetween, dateInZone, daysBetween, isIsoDate, isoDate, parseLooseDate, toIsoTimestamp,
} from '../src/time';

describe('calendar dates', () => {
  it('validates real dates only', () => {
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2026-13-01')).toBe(false);
  });

  it('adds days and months with month-end clamping', () => {
    expect(addDays(isoDate('2026-08-31'), 1)).toBe('2026-09-01');
    expect(addMonths(isoDate('2026-01-31'), 1)).toBe('2026-02-28');
    expect(addMonths(isoDate('2026-11-30'), 3)).toBe('2027-02-28');
    expect(addMonths(isoDate('2026-03-15'), -3)).toBe('2025-12-15');
  });

  it('counts collection days skipping Sundays', () => {
    // 2026-08-01 is a Saturday. (Aug 1, Aug 8] has one Sunday (Aug 2).
    expect(collectionDaysBetween(isoDate('2026-08-01'), isoDate('2026-08-08'), true)).toBe(6);
    expect(collectionDaysBetween(isoDate('2026-08-01'), isoDate('2026-08-08'), false)).toBe(7);
    expect(collectionDaysBetween(isoDate('2026-08-02'), isoDate('2026-08-09'), true)).toBe(6);
    expect(collectionDaysBetween(isoDate('2026-08-01'), isoDate('2026-08-31'), true)).toBe(
      daysBetween(isoDate('2026-08-31'), isoDate('2026-08-01')) - 5,
    );
  });

  it('derives the business date in IST', () => {
    expect(dateInZone(Date.UTC(2026, 7, 1, 19, 0))).toBe('2026-08-02');
  });

  it('parses legacy spreadsheet dates', () => {
    expect(parseLooseDate('01/08/2026')).toBe('2026-08-01');
    expect(parseLooseDate('2026-8-4')).toBe('2026-08-04');
    expect(parseLooseDate(46235)).toBe('2026-08-01');
    expect(parseLooseDate('31/02/2026')).toBeNull();
    expect(parseLooseDate('3 days')).toBeNull();
  });

  it('emits canonical millisecond UTC timestamps', () => {
    expect(toIsoTimestamp(Date.UTC(2026, 7, 1, 4, 30))).toBe('2026-08-01T04:30:00.000Z');
  });
});
