import { describe, expect, it } from 'vitest';
import {
  formatDateForDisplay,
  getDatePlaceholder,
  normalizeDateFormat,
  parseIsoDate,
  toIsoDate,
} from '../lib/dateFormat';

describe('dateFormat', () => {
  it('normalizes common date formats', () => {
    expect(normalizeDateFormat('YYYY-MM-DD')).toBe('yyyy-MM-dd');
    expect(normalizeDateFormat('MM/dd/yyyy')).toBe('MM/dd/yyyy');
    expect(normalizeDateFormat('dd.MM.yyyy')).toBe('dd.MM.yyyy');
    expect(normalizeDateFormat('dd/mm/yyyy')).toBe('dd/MM/yyyy');
    expect(normalizeDateFormat('')).toBe('yyyy-MM-dd');
  });

  it('parses ISO dates and round-trips them', () => {
    const date = parseIsoDate('2026-01-15');
    expect(date.getFullYear()).toBe(2026);
    expect(date.getMonth()).toBe(0);
    expect(date.getDate()).toBe(15);
    expect(toIsoDate(date)).toBe('2026-01-15');
  });

  it('rejects invalid ISO dates', () => {
    expect(parseIsoDate('not-a-date').getTime()).toBeNaN();
    expect(parseIsoDate('').getTime()).toBeNaN();
  });

  it('formats dates for display per the selected format', () => {
    const date = parseIsoDate('2026-01-15');
    expect(formatDateForDisplay(date, 'yyyy-MM-dd')).toBe('2026-01-15');
    expect(formatDateForDisplay(date, 'dd.MM.yyyy')).toBe('15.01.2026');
    expect(formatDateForDisplay(date, 'dd/MM/yyyy')).toBe('15/01/2026');
    expect(formatDateForDisplay(date, 'MM/dd/yyyy')).toBe('01/15/2026');
    expect(formatDateForDisplay(null, 'yyyy-MM-dd')).toBe('');
  });

  it('provides placeholders that match the format', () => {
    expect(getDatePlaceholder('dd.MM.yyyy')).toBe('dd.mm.yyyy');
    expect(getDatePlaceholder('MM/dd/yyyy')).toBe('mm/dd/yyyy');
    expect(getDatePlaceholder('yyyy-MM-dd')).toBe('yyyy-mm-dd');
  });
});
