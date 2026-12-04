// Computer-specific display settings (theme, UI size, Accounts sidebar width).
// Stored only in browser localStorage — never persisted to the database.
//
// NOTE: the size map below is duplicated in the pre-paint bootstrap inline
// scripts (WebContent/index.html and react-ui/index.html). Keep them in sync.

export const THEME_STORAGE_KEY = 'buddilive.theme';
export const SIZE_STORAGE_KEY = 'buddilive.size';
export const SIDEBAR_WIDTH_STORAGE_KEY = 'buddilive.accountsSidebarWidth';

export const THEMES = [
  { value: 'light', key: 'THEME_LIGHT', text: 'Light' },
  { value: 'dark', key: 'THEME_DARK', text: 'Dark' },
];

export const SIZES = [
  { value: 'x-small', key: 'SIZE_EXTRA_SMALL', text: 'Extra Small', rootFontSize: 11 },
  { value: 'small', key: 'SIZE_SMALL', text: 'Small', rootFontSize: 12 },
  { value: 'normal', key: 'SIZE_NORMAL', text: 'Normal', rootFontSize: 13 },
  { value: 'large', key: 'SIZE_LARGE', text: 'Large', rootFontSize: 15 },
  { value: 'x-large', key: 'SIZE_EXTRA_LARGE', text: 'Extra Large', rootFontSize: 17 },
];

const DEFAULT_THEME = 'light';
const DEFAULT_SIZE = 'normal';
const DEFAULT_SIDEBAR_WIDTH = 288;

// Sane bounds for the Accounts sidebar width (px), enforced on save and on load.
export const SIDEBAR_WIDTH_MIN = 150;
export const SIDEBAR_WIDTH_MAX = 600;

function storage() {
  try {
    return window.localStorage;
  }
  catch (e) {
    return null;
  }
}

export function getTheme() {
  const stored = storage()?.getItem(THEME_STORAGE_KEY);
  return THEMES.some(theme => theme.value === stored) ? stored : DEFAULT_THEME;
}

export function getSize() {
  const stored = storage()?.getItem(SIZE_STORAGE_KEY);
  return SIZES.some(size => size.value === stored) ? stored : DEFAULT_SIZE;
}

export function applyViewSettings() {
  const theme = getTheme();
  const size = SIZES.find(s => s.value === getSize());
  const root = document.documentElement;
  if (theme === 'dark') {
    root.setAttribute('data-theme', 'dark');
  }
  else {
    root.removeAttribute('data-theme');
  }
  root.style.fontSize = size.rootFontSize + 'px';
}

export function setTheme(theme) {
  if (!THEMES.some(t => t.value === theme)) {
    return;
  }
  storage()?.setItem(THEME_STORAGE_KEY, theme);
  applyViewSettings();
}

export function setSize(size) {
  if (!SIZES.some(s => s.value === size)) {
    return;
  }
  storage()?.setItem(SIZE_STORAGE_KEY, size);
  applyViewSettings();
}

export function clampSidebarWidth(width) {
  return Math.max(SIDEBAR_WIDTH_MIN, Math.min(SIDEBAR_WIDTH_MAX, width));
}

export function getSidebarWidth() {
  const parsed = parseInt(storage()?.getItem(SIDEBAR_WIDTH_STORAGE_KEY), 10);
  if (Number.isNaN(parsed)) {
    return DEFAULT_SIDEBAR_WIDTH;
  }
  return clampSidebarWidth(parsed);
}

export function persistSidebarWidth(width) {
  if (!Number.isFinite(width)) {
    return;
  }
  storage()?.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(Math.round(clampSidebarWidth(width))));
}