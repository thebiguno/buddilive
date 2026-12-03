import { describe, expect, it } from 'vitest';
import { formatLocaleCurrency, formatLocaleNumber, resolveCurrencyCode, resolveIntlLocale } from '../lib/numberFormat';

describe('numberFormat', () => {
  it('resolves a valid locale', () => {
    expect(resolveIntlLocale('en_US')).toBeTruthy();
    expect(resolveIntlLocale('en-US')).toBeTruthy();
  });

  it('returns undefined for an empty or unsupported locale', () => {
    expect(resolveIntlLocale('')).toBeUndefined();
    expect(resolveIntlLocale('xx-YY-not-a-real-locale')).toBeUndefined();
  });

  it('falls back to USD for an invalid currency', () => {
    expect(resolveCurrencyCode('USD')).toBe('USD');
    expect(resolveCurrencyCode('usd')).toBe('USD');
    expect(resolveCurrencyCode('not-a-currency')).toBe('USD');
    expect(resolveCurrencyCode('')).toBe('USD');
  });

  it('formats numbers with grouping', () => {
    expect(formatLocaleNumber(1234567.89, 'en_US')).toBe('1,234,567.89');
    expect(formatLocaleNumber('not-a-number', 'en_US')).toBe('');
  });

  it('formats currency', () => {
    const formatted = formatLocaleCurrency(1234.5, 'en_US', 'USD');
    expect(formatted).toContain('1,234.50');
    expect(formatted).toContain('$');
  });
});
