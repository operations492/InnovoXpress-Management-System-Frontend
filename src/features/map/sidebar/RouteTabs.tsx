import { useIsMutating } from '@tanstack/react-query';
import { Tabs } from '@/ui';
import type { RouteDto } from '@/lib/api';
import { routeName } from '../state/routePlan';

interface RouteTabsProps {
  routes: RouteDto[];
  activeId: string;
  onSelect: (routeId: string) => void;
}

/** One tab per route of the open driver. Shown for a single route too: its number is what the driver reads. */
export function RouteTabs({ routes, activeId, onSelect }: RouteTabsProps) {
  const saving =
    useIsMutating({
      predicate: (m) => routes.some((r) => r.id === savedRouteId(m.state.variables)),
    }) > 0;

  return (
    <div className="mb-2">
      <Tabs
        wrap
        items={routes.map((r) => ({ value: r.id, label: tabLabel(r) }))}
        value={activeId}
        // The panel that shows a refused Send or Recalculate leaves the screen with its
        // tab, and the refusal would only flash by.
        onChange={(id) => {
          if (!saving) onSelect(id);
        }}
        style={{ opacity: saving ? 0.6 : 1 }}
      />
    </div>
  );
}

/**
 * The route a running request writes to. Send passes its id alone, the others
 * always the version with it. Optimise has no version, because it saves nothing.
 */
function savedRouteId(variables: unknown): string | undefined {
  if (typeof variables === 'string') return variables;
  const v = variables as { routeId?: string; version?: number } | undefined;
  return v?.version === undefined ? undefined : v.routeId;
}

function tabLabel(route: RouteDto): string {
  const state =
    route.status === 'COMPLETED' ? ' · Complete' : route.sent ? '' : ' · Not sent';
  return routeName(route) + state;
}
