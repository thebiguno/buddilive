import { describe, it, expect, beforeEach } from 'vitest';
import {
  THEMES,
  SIZES,
  THEME_STORAGE_KEY,
  SIZE_STORAGE_KEY,
  SIDEBAR_WIDTH_STORAGE_KEY,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  getTheme,
  getSize,
  setTheme,
  setSize,
  applyViewSettings,
  getSidebarWidth,
  persistSidebarWidth,
} from '../lib/viewSettings';

describe('viewSettings', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.fontSize = '';
  });

  it('defaults to the light theme and normal size', () => {
    expect(getTheme()).toBe('light');
    expect(getSize()).toBe('normal');
  });

  it('falls back to defaults for invalid stored values', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'sepia');
    localStorage.setItem(SIZE_STORAGE_KEY, 'huge');
    expect(getTheme()).toBe('light');
    expect(getSize()).toBe('normal');
  });

  it('persists the theme and applies it to the document', () => {
    setTheme('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    setTheme('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('ignores invalid setTheme/setSize values', () => {
    setTheme('nope');
    setSize('nope');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(SIZE_STORAGE_KEY)).toBeNull();
  });

  it('persists the size and scales the root font size', () => {
    const large = SIZES.find(s => s.value === 'large');
    setSize('large');
    expect(localStorage.getItem(SIZE_STORAGE_KEY)).toBe('large');
    expect(getSize()).toBe('large');
    expect(document.documentElement.style.fontSize).toBe(large.rootFontSize + 'px');
  });

  it('applyViewSettings reflects stored values', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    localStorage.setItem(SIZE_STORAGE_KEY, 'x-large');
    applyViewSettings();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    const xLarge = SIZES.find(s => s.value === 'x-large');
    expect(document.documentElement.style.fontSize).toBe(xLarge.rootFontSize + 'px');
  });

  it('exposes exactly the documented themes and sizes', () => {
    expect(THEMES.map(t => t.value)).toEqual(['light', 'dark']);
    expect(SIZES.map(s => s.value)).toEqual(['x-small', 'small', 'normal', 'large', 'x-large']);
    expect(SIZES.map(s => s.rootFontSize)).toEqual([11, 12, 13, 15, 17]);
  });

  describe('Accounts sidebar width', () => {
    it('defaults to 288px when nothing (or garbage) is stored', () => {
      expect(getSidebarWidth()).toBe(288);
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, 'wide');
      expect(getSidebarWidth()).toBe(288);
    });

    it('loads a stored width', () => {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, '350');
      expect(getSidebarWidth()).toBe(350);
    });

    it('clamps out-of-range values on load', () => {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, '10');
      expect(getSidebarWidth()).toBe(SIDEBAR_WIDTH_MIN);
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, '9999');
      expect(getSidebarWidth()).toBe(SIDEBAR_WIDTH_MAX);
    });

    it('clamps and rounds on save', () => {
      persistSidebarWidth(50);
      expect(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('150');
      persistSidebarWidth(1234.6);
      expect(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('600');
      persistSidebarWidth(320.4);
      expect(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('320');
    });

    it('ignores non-finite values on save', () => {
      persistSidebarWidth(NaN);
      persistSidebarWidth(Infinity);
      expect(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBeNull();
    });

    it('round-trips a persisted width', () => {
      persistSidebarWidth(412);
      expect(getSidebarWidth()).toBe(412);
    });
  });
});