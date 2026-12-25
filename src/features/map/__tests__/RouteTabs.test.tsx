import { describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { businessTodayISO } from '@/domain/businessTime';
import type { RouteDto } from '@/lib/api';
import { RouteTabs } from '../sidebar/RouteTabs';

/** One driver's routes as tabs, and the one moment a tab must not be left. */

const TODAY = businessTodayISO();

function route(routeNo: number, overrides: Partial<RouteDto> = {}): RouteDto {
  return {
    id: `route-${routeNo}`,
    driver: { id: 'd1', name: 'Ali Raza', code: 'DRV-01', mapColorIndex: 0 },
    routeNo,
    routeDate: TODAY,
    meetDeadlines: true,
    status: 'ACTIVE',
    version: 1,
    start: { lat: 43.6, lng: -79.4, label: 'Depot' },
    end: null,
    sequenceSource: 'OPTIMISED',
    optimisedAt: null,
    createdAt: '2026-12-15T13:00:00.000Z',
    stops: [],
    points: [],
    distanceM: null,
    durationS: null,
    geometryError: null,
    needsReview: false,
    trafficAware: true,
    sent: { at: '2026-12-15T14:30:00.000Z', version: 1 },
    ...overrides,
  };
}

function renderTabs(routes: RouteDto[], activeId = routes[0].id) {
  const client = new QueryClient();
  const onSelect = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <RouteTabs routes={routes} activeId={activeId} onSelect={onSelect} />
    </QueryClientProvider>,
  );
  /** Runs a mutation that hangs until `finish`, with the variables of one route action. */
  const start = async (variables: unknown) => {
    let finish = () => {};
    const mutation = client.getMutationCache().build(client, {
      mutationFn: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    await act(async () => {
      void mutation.execute(variables as void);
      await new Promise((r) => setTimeout(r, 0));
    });
    return () =>
      act(async () => {
        finish();
        await new Promise((r) => setTimeout(r, 0));
      });
  };
  return { onSelect, start };
}

const tab = (name: string) => screen.getByRole('tab', { name });

describe('RouteTabs', () => {
  it('has a tab per route, with the open one selected', async () => {
    const { onSelect } = renderTabs([route(1), route(3)], 'route-3');

    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(tab('Route 3')).toHaveAttribute('aria-selected', 'true');

    await userEvent.click(tab('Route 1'));
    expect(onSelect).toHaveBeenCalledWith('route-1');
  });

  it('says which are not sent, finished, or from another day', () => {
    renderTabs([
      route(1, { routeDate: '2026-01-05' }),
      route(2, { sent: null }),
      route(3, { status: 'COMPLETED' }),
    ]);

    expect(tab('Route 1 · Jan 5')).toBeInTheDocument();
    expect(tab('Route 2 · Not sent')).toBeInTheDocument();
    expect(tab('Route 3 · Complete')).toBeInTheDocument();
  });

  it.each([
    ['Send', 'route-1'],
    ['Recalculate', { routeId: 'route-1', version: 1 }],
  ])('stays on the route while its %s runs, so a refusal is not lost', async (_what, variables) => {
    const { onSelect, start } = renderTabs([route(1), route(2)]);

    const finish = await start(variables);
    await userEvent.click(tab('Route 2'));
    expect(onSelect).not.toHaveBeenCalled();

    await finish();
    await userEvent.click(tab('Route 2'));
    expect(onSelect).toHaveBeenCalledWith('route-2');
  });

  it('can be left while Optimise runs, which saves nothing and can take a minute', async () => {
    const { onSelect, start } = renderTabs([route(1), route(2)]);

    const finish = await start({ routeId: 'route-1', meetDeadlines: true });
    await userEvent.click(tab('Route 2'));
    expect(onSelect).toHaveBeenCalledWith('route-2');
    await finish();
  });

  it('ignores a write that has nothing to do with these routes', async () => {
    const { onSelect, start } = renderTabs([route(1), route(2)]);

    const finish = await start('some-alert-id');
    await userEvent.click(tab('Route 2'));
    expect(onSelect).toHaveBeenCalledWith('route-2');
    await finish();
  });
});
