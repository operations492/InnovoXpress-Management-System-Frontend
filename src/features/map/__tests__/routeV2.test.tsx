import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '@/components/Toast';
import { api } from '@/lib/api';
import type { PlanFindings, RouteDto, RouteOptimiseDto, RouteStopDto } from '@/lib/api';
import { RoutePanel } from '../sidebar/RoutePanel';

/**
 * One route in the DRIVERS tab: whether the driver can see it, Send and Resend, the
 * choice of stop order, what a suggestion costs, late stops, Cancel, and the
 * read-only view of a finished route.
 *
 * The mutations are mocked at the hook, so this renders RoutePanel alone — no query
 * client, no map.
 */

const { sendMutate, removeMutate, recalculateMutate, cancelRoute, found } = vi.hoisted(() => ({
  sendMutate: vi.fn(),
  removeMutate: vi.fn(),
  recalculateMutate: vi.fn(),
  cancelRoute: vi.fn(),
  found: { value: null as unknown },
}));

vi.mock('../hooks/usePlannedRoute', () => ({
  useRouteFindings: () => found.value as PlanFindings | null,
  useRouteActions: () => ({
    send: { mutateAsync: sendMutate, isPending: false },
    removeStop: { mutateAsync: removeMutate, isPending: false },
    recalculate: { mutateAsync: recalculateMutate, isPending: false },
    cancel: { mutateAsync: cancelRoute, isPending: false },
  }),
}));

function stop(seq: number, overrides: Partial<RouteStopDto> = {}): RouteStopDto {
  return {
    seq,
    consignmentId: `c${seq}`,
    orderNo: `DRZ-20261215-000${seq}`,
    status: 'ASSIGNED',
    priority: 'NORMAL',
    receiverName: `Receiver ${seq}`,
    receiverLine1: `${seq} King St W`,
    receiverProvince: 'ON',
    receiverCity: 'Toronto',
    pickupAfter: '2026-12-15T14:00:00.000Z',
    pickupBefore: '2026-12-15T15:00:00.000Z',
    deliverAfter: '2026-12-15T16:00:00.000Z',
    deliverBefore: '2026-12-15T18:00:00.000Z',
    lat: 43.64 + seq / 100,
    lng: -79.38,
    issues: [],
    ...overrides,
  };
}

function route(overrides: Partial<RouteDto> = {}): RouteDto {
  return {
    id: 'route-1',
    driver: { id: 'd1', name: 'Ali Raza', code: 'DRV-01', mapColorIndex: 0 },
    routeNo: 2,
    routeDate: '2026-12-15',
    meetDeadlines: true,
    status: 'ACTIVE',
    version: 3,
    start: { lat: 43.6, lng: -79.4, label: 'Depot' },
    end: null,
    sequenceSource: 'OPTIMISED',
    optimisedAt: '2026-12-15T13:00:00.000Z',
    createdAt: '2026-12-15T13:00:00.000Z',
    stops: [
      stop(1, { issues: ['delivered'], status: 'DELIVERED' }),
      stop(2, { issues: ['delivered'], status: 'DELIVERED' }),
      stop(3),
      stop(4),
      stop(5),
    ],
    points: [],
    distanceM: 12_400,
    durationS: 1_800,
    geometryError: null,
    needsReview: false,
    trafficAware: true,
    progress: { delivered: 2, total: 5 },
    nextSeq: 3,
    sent: null,
    changedSinceSent: false,
    ...overrides,
  };
}

/** A suggestion that saves 10 min and 2 km. */
function suggestion(overrides: Partial<RouteOptimiseDto> = {}): RouteOptimiseDto {
  return {
    routeId: 'route-1',
    consignmentIds: ['c1', 'c2', 'c3', 'c5', 'c4'],
    version: 3,
    meetDeadlines: true,
    unchanged: false,
    current: { distanceM: 12_400, durationS: 1_800 },
    proposed: { distanceM: 10_400, durationS: 1_200 },
    saves: { distanceM: 2_000, durationS: 600 },
    ...overrides,
  };
}

function renderPanel(r: RouteDto, proposal: RouteOptimiseDto | null = null) {
  const on = {
    onReorder: vi.fn(),
    onOptimise: vi.fn(),
    onApplyProposal: vi.fn(),
    onDismissProposal: vi.fn(),
    onOpenTask: vi.fn(),
  };
  const ui = (shown: RouteDto | null) => (
    <ToastProvider>
      {shown && <RoutePanel key={shown.id} route={shown} proposal={proposal} busy={false} {...on} />}
    </ToastProvider>
  );
  const { rerender } = render(ui(r));
  return { ...on, show: (next: RouteDto | null) => rerender(ui(next)) };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const choice = () => screen.getByRole('combobox', { name: 'How the stop order is chosen' });

beforeEach(() => {
  [sendMutate, removeMutate, recalculateMutate, cancelRoute].forEach((m) => m.mockReset());
  found.value = null;
});

describe('RoutePanel — route planning v2', () => {
  it('says the driver cannot see a route that is not sent, with a button that sends it', async () => {
    renderPanel(route({ sent: null }));

    expect(screen.getByTestId('route-sent-state')).toHaveTextContent(
      "Not sent: Ali Raza can't see this route yet",
    );
    const send = screen.getByRole('button', { name: /send to driver/i });

    await userEvent.click(send);
    expect(sendMutate).toHaveBeenCalledTimes(1);
    expect(sendMutate.mock.calls[0][0]).toBe('route-1');
  });

  it('shows Sent and no Send button once the route has been sent', () => {
    renderPanel(route({ sent: { at: '2026-12-15T14:30:00.000Z', version: 3 } }));

    const state = screen.getByTestId('route-sent-state');
    expect(state).toHaveTextContent(/^Sent /);
    expect(state).not.toHaveTextContent('Not sent');
    expect(screen.queryByRole('button', { name: /send to driver/i })).not.toBeInTheDocument();
  });

  it('shows delivered progress from route.progress', () => {
    renderPanel(route());

    // Picked up is counted from stops[].status (DELIVERED counts as picked up).
    expect(screen.getByTestId('route-progress')).toHaveTextContent(
      'Picked up 2 of 5 · Delivered 2 of 5',
    );
    const bar = screen.getByRole('progressbar', { name: 'Stops delivered' });
    expect(bar).toHaveAttribute('aria-valuenow', '2');
    expect(bar).toHaveAttribute('aria-valuemax', '5');
  });

  it('counts picked-up orders from the stop statuses', () => {
    renderPanel(
      route({
        stops: [
          stop(1, { issues: ['delivered'], status: 'DELIVERED' }),
          stop(2, { issues: ['delivered'], status: 'DELIVERED' }),
          stop(3, { status: 'EN_ROUTE_TO_DELIVERY' }),
          stop(4, { status: 'PICKED_UP' }),
          stop(5, { status: 'AT_PICKUP' }),
        ],
      }),
    );

    expect(screen.getByTestId('route-progress')).toHaveTextContent(
      'Picked up 4 of 5 · Delivered 2 of 5',
    );
  });

  it('marks the next stop', () => {
    renderPanel(route());

    expect(screen.getAllByText('Next')).toHaveLength(1);
    expect(screen.getAllByLabelText('Delivered')).toHaveLength(2);
  });

  it('flags an inaccurate route, and Recalculate re-measures this version', async () => {
    renderPanel(route({ accurate: false }));

    // A hand reorder loses the arrival times, so the panel says how to get them back.
    expect(screen.getByTestId('route-not-accurate')).toHaveTextContent(
      /Route not accurate.*Press Recalculate to check delivery times/,
    );
    await userEvent.click(button('Recalculate'));
    expect(recalculateMutate).toHaveBeenCalledTimes(1);
    expect(recalculateMutate.mock.calls[0][0]).toEqual({ routeId: 'route-1', version: 3 });
  });

  it('does not flag a route the engine measured, but still offers Recalculate', async () => {
    renderPanel(route({ accurate: true }));

    // A route driven later in the day: same order, the traffic of now.
    expect(screen.queryByTestId('route-not-accurate')).not.toBeInTheDocument();
    await userEvent.click(button('Recalculate'));
    expect(recalculateMutate.mock.calls[0][0]).toEqual({ routeId: 'route-1', version: 3 });
  });

  it('offers Resend to driver once a sent route has changed', async () => {
    renderPanel(
      route({ sent: { at: '2026-12-15T14:30:00.000Z', version: 2 }, changedSinceSent: true }),
    );

    const resend = screen.getByRole('button', { name: /resend to driver/i });
    await userEvent.click(resend);
    expect(sendMutate).toHaveBeenCalledTimes(1);
    expect(sendMutate.mock.calls[0][0]).toBe('route-1');
  });

  it('shows no Resend while the sent route is unchanged', () => {
    renderPanel(route({ sent: { at: '2026-12-15T14:30:00.000Z', version: 3 }, changedSinceSent: false }));

    expect(screen.queryByRole('button', { name: /resend to driver/i })).not.toBeInTheDocument();
  });

  it('shows a dash, never NaN or 0, when the optimiser could not measure the saving', () => {
    renderPanel(
      route(),
      suggestion({
        current: { distanceM: null, durationS: null },
        proposed: { distanceM: null, durationS: null },
        saves: { distanceM: null, durationS: null },
      }),
    );

    const box = screen.getByTestId('route-proposal');
    expect(box).toHaveTextContent('—');
    expect(box).not.toHaveTextContent(/NaN|\b0 km|\b0 min/);
  });

  it('gives the figures of the new order, not a saving, when there is nothing to compare with', () => {
    // The server compares with nothing once the route changed or a stop was delivered after the last calculation.
    renderPanel(
      route(),
      suggestion({
        current: { distanceM: null, durationS: null },
        proposed: { distanceM: 61_000, durationS: 9_000 },
        saves: { distanceM: null, durationS: null },
      }),
    );

    const box = screen.getByTestId('route-proposal');
    expect(box).toHaveTextContent('The new order takes 2 h 30m and 61.0 km for the stops that are left.');
    expect(box).toHaveTextContent('To compare it with yours, press Recalculate and then Re-optimise.');
    expect(box).not.toHaveTextContent(/save|—/);
    expect(button('Apply')).toBeEnabled();
  });

  it('prints the labels by route, however many stops it has', async () => {
    const tab = { document: document.implementation.createHTMLDocument(), close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as never);
    const labels = vi.spyOn(api, 'routeLabelsPdf').mockRejectedValue(new Error('No labels'));
    renderPanel(route());

    await userEvent.click(button('Print labels'));
    expect(labels).toHaveBeenCalledWith('route-1');
    expect(await screen.findByText('No labels')).toBeInTheDocument();
    open.mockRestore();
    labels.mockRestore();
  });

  it('names a stop by its External ID, with our number behind it', async () => {
    renderPanel(route({ stops: [stop(1, { clientReference: 'PO-1001' }), stop(2, { clientReference: null })] }));

    expect(screen.getByText('PO-1001 · Toronto · DRZ-20261215-0001')).toBeInTheDocument();
    expect(screen.getByText('DRZ-20261215-0002 · Toronto')).toBeInTheDocument();
    expect(button('Move PO-1001 down')).toBeEnabled();
    expect(button('Move DRZ-20261215-0002 up')).toBeEnabled();

    await userEvent.click(button('Remove PO-1001 from route'));
    expect(screen.getByRole('dialog')).toHaveTextContent('Remove PO-1001 from this route?');
  });

  it('says what a removed stop means for the driver', async () => {
    const { show } = renderPanel(route({ sent: null }));
    await userEvent.click(button('Remove DRZ-20261215-0003 from route'));
    expect(screen.getByRole('dialog')).toHaveTextContent('Ali Raza now sees it as a normal job');

    show(route({ sent: { at: '2026-12-15T14:30:00.000Z', version: 3 } }));
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Ali Raza keeps the sent version of the route until you press Resend to driver',
    );
    expect(screen.getByRole('dialog')).not.toHaveTextContent('normal job');

    // An order added since was never in the sent version, so removing it shows it at once.
    show(route({ sent: { at: '2026-12-15T14:30:00.000Z', version: 2 }, changedSinceSent: true }));
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'until you press Resend to driver. If this order was added after the last Send, Ali Raza now sees it as a normal job.',
    );
  });
});

describe('RoutePanel — a refused action', () => {
  const shown = () =>
    screen.getAllByRole('button', { name: /^Move .* up$/ }).map((b) => b.getAttribute('aria-label')!.match(/000(\d)/)![1]);

  it('puts the stops back in the saved order when a hand reorder is not saved', async () => {
    const { onReorder } = renderPanel(route());
    let refuse!: (err: Error) => void;
    onReorder.mockReturnValue(new Promise((_, reject) => (refuse = reject)));

    await userEvent.click(button('Move DRZ-20261215-0005 up'));
    expect(onReorder).toHaveBeenCalledWith(['c1', 'c2', 'c3', 'c5', 'c4']);
    expect(shown()).toEqual(['1', '2', '3', '5', '4']);

    refuse(new Error('Failed to fetch'));
    expect(await screen.findByText('Failed to fetch')).toBeInTheDocument();
    // Send publishes the saved order, so that is the one to show.
    expect(shown()).toEqual(['1', '2', '3', '4', '5']);
  });

  it('puts them back in the order a colleague saved meanwhile, not the one from before', async () => {
    const { onReorder, show } = renderPanel(route());
    let refuse!: (err: Error) => void;
    onReorder.mockReturnValue(new Promise((_, reject) => (refuse = reject)));

    await userEvent.click(button('Move DRZ-20261215-0005 up'));
    const [a, b, c, d, e] = route().stops as [RouteStopDto, RouteStopDto, RouteStopDto, RouteStopDto, RouteStopDto];
    show(route({ version: 4, stops: [a, b, d, c, e] }));
    refuse(new Error('Route changed, refresh'));
    await screen.findByText('Route changed, refresh');
    expect(shown()).toEqual(['1', '2', '4', '3', '5']);
  });

  it.each([
    ['Send to driver', sendMutate, 'Route 2 · Dec 15 for Ali Raza was not sent: Google is down'],
    ['Recalculate', recalculateMutate, 'Route 2 · Dec 15 for Ali Raza was not recalculated: Google is down'],
  ])('is still reported when the operator has opened another driver: %s', async (name, mutate, text) => {
    let refuse!: (err: Error) => void;
    mutate.mockReturnValue(new Promise((_, reject) => (refuse = reject)));
    const { show } = renderPanel(route());

    await userEvent.click(button(name));
    show(null);
    refuse(new Error('Google is down'));
    expect(await screen.findByRole('status')).toHaveTextContent(text);
  });

  it('is said once, in the panel, while the route is on screen', async () => {
    sendMutate.mockRejectedValueOnce(new Error('Google is down'));
    renderPanel(route());

    await userEvent.click(button('Send to driver'));
    expect(await screen.findByText('Google is down')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    await userEvent.click(button('Send to driver'));
    expect(screen.queryByText('Google is down')).not.toBeInTheDocument();
  });

  it('is brought into view, as is a suggestion: Send stands far below a long list', async () => {
    const shown: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      shown.push(this);
    };
    try {
      sendMutate.mockRejectedValueOnce(new Error('Google is down'));
      renderPanel(route(), suggestion());
      expect(shown).toEqual([screen.getByTestId('route-proposal')]);

      await userEvent.click(button('Send to driver'));
      expect(shown[1]).toBe(await screen.findByText('Google is down'));
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });

  it('closes the Remove window and says why the stop is still there', async () => {
    removeMutate.mockRejectedValue(new Error('Route changed, refresh'));
    renderPanel(route());

    await userEvent.click(button('Remove DRZ-20261215-0003 from route'));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Route changed, refresh')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('RoutePanel — how the stop order is chosen', () => {
  it('starts at the choice of the route and asks for a suggestion with the one picked', async () => {
    const { onOptimise } = renderPanel(route({ meetDeadlines: false }));
    expect(choice()).toHaveDisplayValue('Fastest route');

    await userEvent.click(button('Re-optimise'));
    expect(onOptimise).toHaveBeenLastCalledWith(false);

    // Picking alone does nothing: the route changes when a suggestion is applied.
    await userEvent.selectOptions(choice(), 'Meet delivery times');
    expect(onOptimise).toHaveBeenCalledTimes(1);
    await userEvent.click(button('Re-optimise'));
    expect(onOptimise).toHaveBeenLastCalledWith(true);
  });

  it('goes back to the choice of the route when the suggestion is turned down', async () => {
    const { onDismissProposal } = renderPanel(route(), suggestion({ meetDeadlines: false }));
    await userEvent.selectOptions(choice(), 'Fastest route');

    await userEvent.click(button('Keep mine'));
    expect(onDismissProposal).toHaveBeenCalledTimes(1);
    expect(choice()).toHaveDisplayValue('Meet delivery times');
  });

  it('shows a suggestion only on the route it was made for', () => {
    renderPanel(route(), suggestion({ routeId: 'route-9' }));
    expect(screen.queryByTestId('route-proposal')).not.toBeInTheDocument();
  });

  it('shows what a better order saves', async () => {
    const { onApplyProposal } = renderPanel(route(), suggestion());

    expect(screen.getByTestId('route-proposal')).toHaveTextContent(
      'A different order would save 10 min and 2.0 km.',
    );
    await userEvent.click(button('Apply'));
    expect(onApplyProposal).toHaveBeenCalledTimes(1);
  });

  it('never calls a longer drive a saving', () => {
    renderPanel(route(), suggestion({ saves: { distanceM: -900, durationS: -720 } }));

    const box = screen.getByTestId('route-proposal');
    expect(box).toHaveTextContent('A different order would take 12 min longer.');
    expect(box).not.toHaveTextContent(/save|-/);
  });

  it('says so when a different order takes the same time', () => {
    renderPanel(route(), suggestion({ saves: { distanceM: 0, durationS: -20 } }));

    expect(screen.getByTestId('route-proposal')).toHaveTextContent(
      'A different order would take about the same time.',
    );
  });

  it('has nothing to apply when neither the order nor the choice changes', async () => {
    const { onDismissProposal } = renderPanel(route(), suggestion({ unchanged: true }));

    expect(screen.getByTestId('route-proposal')).toHaveTextContent('already the best order');
    expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument();
    await userEvent.click(button('Close'));
    expect(onDismissProposal).toHaveBeenCalledTimes(1);
  });

  it('can still save another choice when it gives the same order', async () => {
    const { onApplyProposal } = renderPanel(
      route({ meetDeadlines: true }),
      suggestion({ unchanged: true, meetDeadlines: false }),
    );

    expect(screen.getByTestId('route-proposal')).toHaveTextContent(
      'The stop order stays the same. Save “Fastest route” for this route?',
    );
    await userEvent.click(button('Apply'));
    expect(onApplyProposal).toHaveBeenCalledTimes(1);
  });

  it('names the stops a suggestion brings in late or could not place', () => {
    renderPanel(
      route(),
      suggestion({
        late: [
          {
            consignmentId: 'c4',
            orderNo: 'DRZ-20261215-0004',
            arrivesAt: '2026-12-15T17:20:00.000Z',
            dueAt: '2026-12-15T17:00:00.000Z',
          },
        ],
        unplaced: [{ consignmentId: 'c5', orderNo: 'DRZ-20261215-0005' }],
      }),
    );

    const box = screen.getByTestId('route-proposal');
    expect(box).toHaveTextContent('1 stop will arrive late: DRZ-20261215-0004 (12:20 PM, due 12:00 PM)');
    expect(box).toHaveTextContent('Google could not place 1 stop, so it is last: DRZ-20261215-0005');
  });
});

describe('RoutePanel — late stops of the saved route', () => {
  const late = (seq: number) => ({
    consignmentId: `c${seq}`,
    orderNo: `DRZ-20261215-000${seq}`,
    arrivesAt: '2026-12-15T18:20:00.000Z',
    dueAt: '2026-12-15T18:00:00.000Z',
  });

  it('names the late and unplaced stops, without the ones delivered since', () => {
    found.value = { late: [late(2), late(3)], unplaced: [late(1), late(5)] };
    renderPanel(route());

    const box = screen.getByTestId('route-findings');
    expect(box).toHaveTextContent('1 stop will arrive late: DRZ-20261215-0003');
    expect(box).toHaveTextContent('Google could not place 1 stop, so it is last: DRZ-20261215-0005');
    expect(box).not.toHaveTextContent(/000[12]/);
  });

  it('says nothing when none is left to name', () => {
    found.value = { late: [late(2)], unplaced: [] };
    renderPanel(route());
    expect(screen.queryByTestId('route-findings')).not.toBeInTheDocument();
  });

  it('stops calling a stop late once its Deliver before was moved', () => {
    found.value = { late: [late(4)], unplaced: [] };
    const { show } = renderPanel(route());
    expect(screen.getByTestId('route-findings')).toHaveTextContent('0004 (1:20 PM, due 1:00 PM)');

    // The edit refetches the route; its version, and so what planning found, stays.
    const stops = route().stops.map((s) => (s.consignmentId === 'c4' ? { ...s, deliverBefore: '2026-12-15T20:00:00.000Z' } : s));
    show(route({ stops }));
    expect(screen.queryByTestId('route-findings')).not.toBeInTheDocument();
  });
});

describe('RoutePanel — cancel', () => {
  const loaded = () =>
    route({
      stops: [
        stop(1, { issues: ['delivered'], status: 'DELIVERED' }),
        stop(2, { status: 'PICKED_UP' }),
        stop(3, { status: 'EN_ROUTE_TO_DELIVERY' }),
        stop(4, { status: 'AT_PICKUP' }),
        stop(5),
        stop(6),
      ],
    });
  const dialog = () => screen.getByRole('dialog', { name: 'Cancel Route 2 · Dec 15' });

  it('gives the orders back by default, and says how many stay on the van', async () => {
    cancelRoute.mockResolvedValue({ routeId: 'route-1', routeNo: 2, unassigned: 3, cancelled: 0, kept: 2 });
    renderPanel(loaded());

    await userEvent.click(button('Cancel route'));
    expect(screen.getByRole('radio', { name: 'Unassign the orders' })).toBeChecked();
    expect(dialog()).toHaveTextContent(
      '3 go back to Unassigned. 2 already picked up stay with Ali Raza to deliver.',
    );
    expect(screen.queryByLabelText('Reason')).not.toBeInTheDocument();

    await userEvent.click(within(dialog()).getByRole('button', { name: 'Cancel route' }));
    expect(cancelRoute).toHaveBeenCalledWith({
      routeId: 'route-1',
      driverId: 'd1',
      version: 3,
      orders: 'unassign',
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Route 2 cancelled: 3 back to Unassigned, 2 still with Ali Raza',
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('cancels the orders too only with a reason', async () => {
    cancelRoute.mockResolvedValue({ routeId: 'route-1', routeNo: 2, unassigned: 0, cancelled: 5, kept: 0 });
    renderPanel(loaded());

    await userEvent.click(button('Cancel route'));
    await userEvent.click(screen.getByRole('radio', { name: 'Cancel the orders too' }));
    expect(dialog()).toHaveTextContent(
      'All 5 undelivered orders are set to Cancelled. Ali Raza is told to bring back the 2 already picked up.',
    );

    const confirm = within(dialog()).getByRole('button', { name: 'Cancel route and orders' });
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Reason'), '  no ');
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Reason'), 'stock ');
    await userEvent.click(confirm);

    expect(cancelRoute).toHaveBeenCalledWith({
      routeId: 'route-1',
      driverId: 'd1',
      version: 3,
      orders: 'cancel',
      reason: 'no stock',
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Route 2 cancelled: 5 orders cancelled');
  });

  it('keeps the window open with the refusal, and sends the new version the next time', async () => {
    cancelRoute.mockRejectedValueOnce(new Error('This route changed, refresh'));
    const { show } = renderPanel(loaded());

    await userEvent.click(button('Cancel route'));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Cancel route' }));
    expect(await within(dialog()).findByText('This route changed, refresh')).toBeInTheDocument();

    // A colleague added an order: the refetched route shows it before it can be cancelled.
    show({ ...loaded(), version: 4, stops: [...loaded().stops, stop(7)] });
    expect(dialog()).toHaveTextContent('4 go back to Unassigned.');
    cancelRoute.mockResolvedValue({ routeId: 'route-1', routeNo: 2, unassigned: 4, cancelled: 0, kept: 2 });
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Cancel route' }));
    expect(cancelRoute).toHaveBeenLastCalledWith(expect.objectContaining({ version: 4 }));
  });

  it('can be left without cancelling', async () => {
    renderPanel(loaded());
    await userEvent.click(button('Cancel route'));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Keep route' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(cancelRoute).not.toHaveBeenCalled();
  });
});

describe('RoutePanel — a finished route', () => {
  it('only shows the stops and prints labels', async () => {
    const { onOpenTask } = renderPanel(
      route({
        status: 'COMPLETED',
        accurate: false,
        sent: { at: '2026-12-15T14:30:00.000Z', version: 2 },
        changedSinceSent: true,
        progress: { delivered: 2, total: 2 },
        nextSeq: null,
        stops: [
          stop(1, { issues: ['delivered'], status: 'DELIVERED' }),
          stop(2, { issues: ['delivered'], status: 'DELIVERED' }),
        ],
      }),
      suggestion(),
    );

    expect(screen.getByTestId('route-sent-state')).toHaveTextContent('Complete');
    expect(screen.getByTestId('route-progress')).toHaveTextContent('Delivered 2 of 2');
    const [print, ...stops] = screen.getAllByRole('button');
    expect(print).toHaveAccessibleName('Print labels');
    expect(stops).toHaveLength(2);
    await userEvent.click(stops[0]);
    expect(onOpenTask).toHaveBeenCalledWith('c1');

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('route-proposal')).not.toBeInTheDocument();
    expect(screen.queryByTestId('route-not-accurate')).not.toBeInTheDocument();
    screen.getAllByRole('listitem').forEach((row) => expect(row).toHaveAttribute('draggable', 'false'));
  });
});
