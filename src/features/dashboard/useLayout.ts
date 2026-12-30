import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { DashboardWidget } from '@/lib/api';
import { useAuth } from '@/state/AuthProvider';
import { DEFAULT_LAYOUT, sameLayout, tidy } from './layout';

const LAYOUT_KEY = ['dashboard-layout'] as const;

/** `null` is an answer too: this person never changed the default. */
type Saved = DashboardWidget[] | null;

const copyKey = (userId: string) => `dashboard-layout:${userId}`;

/** Undefined when there is no copy, or none that can be read. */
function readCopy(userId: string): Saved | undefined {
  try {
    const raw = localStorage.getItem(copyKey(userId));
    if (raw === null) return undefined;
    const saved: unknown = JSON.parse(raw);
    return saved === null || Array.isArray(saved) ? (saved as Saved) : undefined;
  } catch {
    return undefined;
  }
}

function writeCopy(userId: string, saved: Saved): void {
  try {
    localStorage.setItem(copyKey(userId), JSON.stringify(saved));
  } catch {
    /* no copy, only a slower start */
  }
}

/**
 * This person's own arrangement of the cards. The copy in this browser is drawn
 * at once and replaced by the server's answer; a request that fails is no reason
 * to show nothing, so then the copy or the default stands in.
 */
export function useLayout() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [copy] = useState(() => readCopy(user.id));

  // Read once per page load: only this person changes it, and `save` keeps it current.
  const { data, failureCount } = useQuery({
    queryKey: LAYOUT_KEY,
    queryFn: async () => {
      const { widgets } = await api.dashboardLayout();
      writeCopy(user.id, widgets);
      return widgets;
    },
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  // The first failure is enough: the retries go on, and nobody waits for them.
  const failed = failureCount > 0;

  /** Null while there is nothing to draw yet. */
  const widgets = useMemo(() => {
    const saved = data !== undefined ? data : copy;
    if (saved) return tidy(saved);
    return saved === null || failed ? DEFAULT_LAYOUT : null;
  }, [data, copy, failed]);

  const save = useCallback(
    async (next: DashboardWidget[]) => {
      // The default is saved as "nothing saved", so a later default reaches this person too.
      const { widgets: saved } = await api.saveDashboardLayout(sameLayout(next, DEFAULT_LAYOUT) ? null : next);
      // A first read still on its way would bring back the old one.
      await qc.cancelQueries({ queryKey: LAYOUT_KEY });
      qc.setQueryData<Saved>(LAYOUT_KEY, saved);
      writeCopy(user.id, saved);
    },
    [qc, user.id],
  );

  /** False while what is drawn is only a stand-in, the copy included: saving over it would lose the real one. */
  const known = data !== undefined;

  return { widgets, known, failed, save };
}
