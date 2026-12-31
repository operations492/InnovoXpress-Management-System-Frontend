/**
 * Light, dark, or whatever the computer is set to.
 *
 * `index.html` puts the first theme on <html> before anything is drawn, so a reload never flashes
 * white. This file takes over from there: it changes the theme at once, remembers the choice in this
 * browser, follows the computer while the choice is "system", and follows the console's other tabs.
 * The colours themselves are in `styles/theme.css`.
 */
import { useSyncExternalStore } from 'react';

export type ThemeChoice = 'system' | 'light' | 'dark';

/** `index.html` reads the same key. */
const KEY = 'innovo.theme';
/** The header's colour, for the browser's own bar on a phone. */
const BAR = { light: '#ffffff', dark: '#343a40' } as const;

const computer = window.matchMedia?.('(prefers-color-scheme: dark)');

function saved(): ThemeChoice {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

function read(choice: ThemeChoice) {
  return { choice, dark: choice === 'dark' || (choice === 'system' && computer?.matches === true) };
}

let theme = read(saved());
const watchers = new Set<() => void>();

function use(choice: ThemeChoice) {
  theme = read(choice);
  const name = theme.dark ? 'dark' : 'light';
  document.documentElement.dataset.theme = name;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[name]);
  watchers.forEach((tell) => tell());
}

use(theme.choice);
computer?.addEventListener?.('change', () => use(theme.choice));
window.addEventListener('storage', (e) => {
  if (e.key === KEY || e.key === null) use(saved());
});

export function setTheme(choice: ThemeChoice) {
  try {
    localStorage.setItem(KEY, choice);
  } catch {
    // Not remembered (a private window), but it still changes now.
  }
  use(choice);
}

function watch(tell: () => void) {
  watchers.add(tell);
  return () => {
    watchers.delete(tell);
  };
}

export const useTheme = () => useSyncExternalStore(watch, () => theme);
