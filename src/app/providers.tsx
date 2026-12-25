import { BrowserRouter } from 'react-router-dom';
import { AlertsProvider } from '@/store/AlertsProvider';
import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/lib/queryClient';
import { ToastProvider } from '@/components/Toast';
import { AuthProvider } from '@/state/AuthProvider';
import { TasksProvider } from '@/store/TasksProvider';
import { UsersProvider } from '@/store/UsersProvider';
import { ClientsProvider } from '@/store/ClientsProvider';
import { DriversProvider } from '@/store/DriversProvider';
import { ChatProvider } from '@/store/ChatProvider';
import { DispatchRealtimeProvider } from '@/store/DispatchRealtimeProvider';
import { AdditionalServicesProvider } from '@/store/AdditionalServicesProvider';
import { FreightItemsProvider } from '@/store/FreightItemsProvider';
import { ServiceLevelsProvider } from '@/store/ServiceLevelsProvider';
import { ReinstateAssignProvider } from '@/features/opsLog/ReinstateAssignProvider';
import { PinBacklogRunner } from '@/features/tasks/import/PinBacklogRunner';

/**
 * Compose all app-wide providers.
 *
 * QueryClientProvider is outermost so every store below it can run queries and so
 * the cache survives route changes. ToastProvider sits above TasksProvider
 * because the task mutations raise toasts on failure.
 *
 * AuthProvider sits BELOW BrowserRouter (it may need to navigate) and ABOVE
 * every store — because the stores fire queries the moment they mount. Signed
 * out, AuthProvider renders the login screen instead of its children, so
 * nothing below ever mounts without a session and the app never shows a wall of
 * 401s to someone who has not signed in yet.
 *
 * ChatProvider sits directly under AuthProvider because it holds the Realtime
 * socket, which must survive route changes and must not exist while signed out.
 * It deliberately runs no queries of its own — the chat queries live in the
 * feature so they only fire on /chat.
 *
 * DispatchRealtimeProvider sits directly under ChatProvider for exactly the same
 * reason: it holds a Realtime subscription that must survive route changes and
 * must not exist while signed out. It too runs no queries of its own — the
 * dispatch-map queries live in the feature so they only fire on /map.
 *
 * ReinstateAssignProvider sits ABOVE TasksProvider and AlertsProvider:
 * useTaskActions (used by every page, and by the order view AlertsProvider
 * hosts) opens its "Reinstate & assign" dialog when a single assign is refused
 * because a customer cancellation stands. It needs only the query client and
 * the toast, never the tasks store, so there is no cycle.
 *
 * PinBacklogRunner sits under AuthProvider so that it stops at sign-out; it
 * renders nothing.
 *
 * The finance stores below remain in-memory fixtures — out of scope for the
 * consignment wiring.
 */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <AuthProvider>
            <PinBacklogRunner />
            <ChatProvider>
              <DispatchRealtimeProvider>
                <UsersProvider>
                  <ClientsProvider>
                    <DriversProvider>
                  <ReinstateAssignProvider>
                  <TasksProvider>
                    <AdditionalServicesProvider>
                      <FreightItemsProvider>
                        <ServiceLevelsProvider>
                          <AlertsProvider>{children}</AlertsProvider>
                        </ServiceLevelsProvider>
                      </FreightItemsProvider>
                    </AdditionalServicesProvider>
                  </TasksProvider>
                  </ReinstateAssignProvider>
                    </DriversProvider>
                  </ClientsProvider>
                </UsersProvider>
              </DispatchRealtimeProvider>
            </ChatProvider>
          </AuthProvider>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
