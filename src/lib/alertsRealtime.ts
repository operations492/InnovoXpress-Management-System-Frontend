import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabase';

/**
 * The operator-alerts change feed — a copy of `mapRealtime.ts` for a separate
 * shared topic, `ops:alerts` (an `is_ops_user()` check in Postgres).
 *
 * The payload is an invalidation and nothing more — `{ id, op }` — for the same
 * reason as dispatch:tasks: Realtime caches channel authorization for the life
 * of a socket, so nothing worth stealing may ride a shared topic. Delivery is
 * best-effort; AlertsProvider keeps a slow poll underneath.
 */

export const ALERTS_TOPIC = 'ops:alerts';
/** Distinct from every chat and dispatch event name (the test stub routes by event name). */
export const ALERTS_EVENT = 'alerts.changed';
/** Customer shifts ride the same topic: the same people may hear them, over one channel. */
export const SHIFTS_EVENT = 'shifts.changed';

interface AlertsHandlers {
  onChange: () => void;
  onShiftChange: () => void;
  /** Fires on the first join and on every reconnect — reconcile here. */
  onSubscribed: () => void;
}

/** Module-level, so a second call while one is live cannot double-join. */
let channel: RealtimeChannel | null = null;

export function subscribeToAlerts(handlers: AlertsHandlers): () => void {
  let disposed = false;

  const attach = async () => {
    if (disposed || channel) return;
    // Authorization is evaluated at join time against the JWT, so the token has
    // to be in place before subscribe().
    await supabase.realtime.setAuth();
    if (disposed || channel) return;

    channel = supabase
      .channel(ALERTS_TOPIC, { config: { private: true } })
      .on('broadcast', { event: ALERTS_EVENT }, (envelope) => {
        const change = (envelope as { payload?: { id?: string } }).payload;
        if (change?.id) handlers.onChange();
      })
      .on('broadcast', { event: SHIFTS_EVENT }, () => handlers.onShiftChange())
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') handlers.onSubscribed();
      });
  };

  void attach();

  const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
    if (event !== 'TOKEN_REFRESHED') return;
    if (session?.access_token) void supabase.realtime.setAuth(session.access_token);
  });

  return () => {
    disposed = true;
    authSub.subscription.unsubscribe();
    if (channel) {
      void supabase.removeChannel(channel);
      channel = null;
    }
  };
}
