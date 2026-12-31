import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const root = document.documentElement;

/** A computer that is in dark mode or not, and can change. */
function computer(dark: boolean) {
  const told = new Set<() => void>();
  const query = {
    matches: dark,
    addEventListener: (_: string, tell: () => void) => told.add(tell),
    removeEventListener: (_: string, tell: () => void) => told.delete(tell),
  };
  vi.stubGlobal('matchMedia', () => query);
  return (now: boolean) => {
    query.matches = now;
    told.forEach((tell) => tell());
  };
}

/** The page as it is after a reload: the theme module starts again. */
async function reload() {
  vi.resetModules();
  return import('@/components/ThemeSwitch');
}

beforeEach(() => {
  localStorage.clear();
  delete root.dataset.theme;
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  delete root.dataset.theme;
});

describe('theme', () => {
  it('follows the computer until someone chooses', async () => {
    const change = computer(true);
    await reload();
    expect(root.dataset.theme).toBe('dark');
    act(() => change(false));
    expect(root.dataset.theme).toBe('light');
    expect(localStorage.getItem('innovo.theme')).toBeNull();
  });

  it('keeps the choice, whatever the computer does, and after a reload', async () => {
    const change = computer(true);
    const { ThemeButtons } = await reload();
    render(<ThemeButtons />);
    await userEvent.click(screen.getByRole('button', { name: 'Light' }));
    expect(root.dataset.theme).toBe('light');
    expect(screen.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true');
    act(() => change(true));
    expect(root.dataset.theme).toBe('light');
    await reload();
    expect(root.dataset.theme).toBe('light');
  });

  it('changes together with another tab', async () => {
    computer(false);
    const { ThemeButtons } = await reload();
    render(<ThemeButtons />);
    localStorage.setItem('innovo.theme', 'dark');
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'innovo.theme', newValue: 'dark' })));
    expect(root.dataset.theme).toBe('dark');
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('is light, and still switches, when the browser stores nothing', async () => {
    computer(false);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { ThemeButtons } = await reload();
    render(<ThemeButtons />);
    expect(root.dataset.theme).toBe('light');
    await userEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(root.dataset.theme).toBe('dark');
    vi.restoreAllMocks();
  });
});
