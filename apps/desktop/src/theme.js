/**
 * Theme handling shared by the desktop and web apps.
 *
 * SOURCE OF TRUTH: shared/js/theme.js (synced into both apps by scripts/sync-shared.mjs).
 *
 * The theme is `data-theme="light" | "dark"` on <html>. With no stored choice
 * it follows the operating system, and keeps following it until the user picks one.
 */

const KEY = 'theme';
const listeners = new Set();
const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function stored() {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch (e) {
    return null;
  }
}

function apply(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#121212' : '#ffffff');
  for (const fn of listeners) fn(theme);
}

/** Current theme: the stored choice, else the system preference. */
export function getTheme() {
  return stored() || (media && media.matches ? 'dark' : 'light');
}

/** Apply the current theme and start following the system if nothing is stored. */
export function initTheme() {
  apply(getTheme());
  if (media) {
    const onChange = () => { if (!stored()) apply(getTheme()); };
    if (media.addEventListener) media.addEventListener('change', onChange);
    else if (media.addListener) media.addListener(onChange);
  }
  return getTheme();
}

/** Store and apply a choice: 'light', 'dark', or 'system' to follow the OS again. */
export function setTheme(theme) {
  try {
    if (theme === 'light' || theme === 'dark') localStorage.setItem(KEY, theme);
    else localStorage.removeItem(KEY);
  } catch (e) { /* private mode */ }
  apply(getTheme());
}

/** What the user chose: 'light', 'dark' or 'system'. */
export function getThemeChoice() {
  return stored() || 'system';
}

export function toggleTheme() {
  const next = getTheme() === 'dark' ? 'light' : 'dark';
  setTheme(next);
  return next;
}

/** Call `fn(theme)` whenever the theme changes. */
export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
