import type { DashboardDto } from '@/lib/api';

/**
 * The last dashboard answer, kept in this browser tab, so a reload draws the
 * numbers at once and replaces them a moment later. Session storage, not local:
 * it names customers and receivers, and must not outlive the tab or a sign-out.
 */
const PREFIX = 'dashboard:';

interface Saved {
  at: number;
  data: DashboardDto;
}

/** Storage can be full, blocked or hold an old shape. Then there is simply no copy. */
export function savedDashboard(userId: string, today: string): Saved | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(PREFIX + userId) ?? 'null') as Saved | null;
    // Yesterday's "today" would be plainly wrong, even for a moment.
    return saved && saved.data.day === today ? saved : null;
  } catch {
    return null;
  }
}

export function saveDashboard(userId: string, data: DashboardDto): void {
  try {
    sessionStorage.setItem(PREFIX + userId, JSON.stringify({ at: Date.now(), data } satisfies Saved));
  } catch {
    /* no copy, only a slower reload */
  }
}

/** On sign-out: whoever sits down next must not find it. */
export function forgetDashboard(): void {
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(PREFIX)) sessionStorage.removeItem(key);
  } catch {
    /* nothing was kept */
  }
}
