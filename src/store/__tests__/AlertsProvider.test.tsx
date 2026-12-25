import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryObserver } from '@tanstack/react-query';
import { AppProviders } from '@/app/providers';
import { TopNav } from '@/components/TopNav/TopNav';
import { Modal } from '@/ui';
import { queryClient } from '@/lib/queryClient';
import type { AlertDto, OrderMessageDto, UpdateDto } from '@/domain/alerts';

/*
 * The pop-up rule, end to end through the real providers: nothing pops on
 * sign-in (catch-up goes to the Alert Centre quietly), a new alert pops, and
 * the pop-up leaves on its own once a colleague says "I'm on it". Info messages
 * (completed pickups and deliveries, a driver's message) only use the room the
 * alerts leave free.
 */

const NOW = new Date().toISOString();

function alert(p: Partial<AlertDto>): AlertDto {
  return {
    id: 'a1',
    rule: 'NEEDS_DRIVER',
    severity: 'WARNING',
    status: 'OPEN',
    openedAt: NOW,
    notifiedAt: NOW,
    snoozedUntil: null,
    claimedBy: null,
    claimedAt: null,
    resolvedAt: null,
    resolution: null,
    resolutionNote: null,
    resolvedBy: null,
    lateMinutes: null,
    order: {
      id: 'c1',
      orderNo: 'DRZ-20261212-0012',
      status: 'UNASSIGNED',
      clientName: 'Daraz',
      pickupAfter: new Date(Date.now() + 45 * 60_000).toISOString(),
      pickupBefore: new Date(Date.now() + 75 * 60_000).toISOString(),
      deliverBefore: new Date(Date.now() + 240 * 60_000).toISOString(),
    },
    orders: [],
    driver: null,
    facts: { silenceSince: null, lastPositionAt: null },
    ...p,
  };
}

let open: AlertDto[] = [];
let completed: UpdateDto[] = [];
let messages: OrderMessageDto[] = [];
const body = () => ({
  data: { open, resolvedToday: [] },
  meta: { serverNow: new Date().toISOString(), lastRunAt: new Date().toISOString(), checkerStale: false, intervalSeconds: 30 },
});

let baseFetch: typeof fetch;
beforeEach(() => {
  queryClient.clear();
  open = [];
  completed = [];
  messages = [];
  baseFetch = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('/api/alerts')) {
        const answer = url.endsWith('/updates') ? { data: { completed, messages } } : body();
        return Promise.resolve(
          new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        );
      }
      return baseFetch(input, init);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.stubGlobal('fetch', baseFetch);
});

/** Reads a list again and lets the screen follow, so "nothing appeared" means something. */
const read = (key: string) =>
  act(async () => {
    await queryClient.invalidateQueries({ queryKey: [key] });
    await new Promise((done) => setTimeout(done, 0));
  });
const refresh = () => read('alerts');
const refreshUpdates = () => read('alert-updates');

/** Signs in, and waits until both lists have been read once. */
async function start() {
  render(
    <AppProviders>
      <TopNav />
    </AppProviders>,
  );
  await screen.findByRole('button', { name: /^Alerts/ });
  await waitFor(() => {
    expect(queryClient.getQueryState(['alerts'])?.status).toBe('success');
    expect(queryClient.getQueryState(['alert-updates'])?.status).toBe('success');
  });
}

const order = (id: string, p: Partial<AlertDto['orders'][number]> = {}) => ({
  ...alert({}).order!,
  id,
  orderNo: `DRZ-${id}`,
  status: 'AT_PICKUP',
  ...p,
});
/** A silent driver holding `n` orders: the first one is not among the live ones any more. */
const silent = (id: string, n: number, p: Partial<AlertDto> = {}) =>
  alert({
    id,
    rule: 'DRIVER_SILENT',
    order: order('gone'),
    orders: Array.from({ length: n }, (_, i) => order(`${id}-${i + 1}`)),
    driver: { id: `d-${id}`, name: `Driver ${id}`, userId: null },
    ...p,
  });
const late = (id: string) =>
  alert({ id, rule: 'LATE_PICKUP', severity: 'CRITICAL', order: order(id), driver: { id: 'd1', name: 'Hamza', userId: null } });
const waiting = (id: string) => alert({ id, order: order(id, { status: 'UNASSIGNED' }) });
const shown = () => screen.getAllByRole('alert').map((el) => el.getAttribute('aria-label'));

const proof = (id: string) => ({ id: `o-${id}`, orderNo: `TCS-${id}`, clientName: 'TCS', proofId: id });
const picked = (id: string, proofs: string[], p: Partial<UpdateDto> = {}): UpdateDto => ({
  id,
  kind: 'PICKUP_COMPLETED',
  at: NOW,
  driver: { id: 'd1', name: 'Ali' },
  orders: proofs.map(proof),
  ...p,
});

describe('AlertsProvider', () => {
  it('stays quiet on sign-in, pops new alerts, and drops a pop-up once someone claims it', async () => {
    open = [alert({})];
    render(
      <AppProviders>
        <TopNav />
      </AppProviders>,
    );

    // Catch-up: counted on the bell, no pop-up burst.
    expect(await screen.findByRole('button', { name: 'Alerts, 1 open' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();

    // Something new happens: it pops up.
    open = [
      alert({}),
      alert({
        id: 'a2',
        rule: 'LATE_PICKUP',
        severity: 'CRITICAL',
        notifiedAt: new Date().toISOString(),
        driver: { id: 'd1', name: 'Hamza Khan', userId: 'u9' },
      }),
    ];
    await refresh();
    const pop = await screen.findByRole('alert', { name: 'Late for pickup' });
    expect(within(pop).getByText('DRZ-20261212-0012')).toBeInTheDocument();
    expect(within(pop).getByRole('button', { name: /I'm on it/ })).toBeInTheDocument();
    expect(within(pop).getByRole('button', { name: /Live location/ })).toBeInTheDocument();
    expect(within(pop).queryByRole('button', { name: /Call/ })).toBeNull();

    // A colleague takes it: the pop-up leaves everyone else's screen.
    open = [alert({}), { ...open[1], status: 'CLAIMED', claimedBy: { id: 'u2', name: 'Sara' } }];
    await refresh();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());

    // …and the Alert Centre says who has it.
    await userEvent.click(screen.getByRole('button', { name: 'Alerts, 2 open' }));
    expect(await screen.findByText('Sara is handling this')).toBeInTheDocument();
  });
});

describe('the alert pop-ups', () => {
  it('fades a Warning after 8 seconds, but not once its list was opened', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await start();
    open = [silent('s1', 7), silent('s2', 7)];
    await refresh();
    const [first] = await screen.findAllByRole('alert', { name: 'Driver location not received' });
    expect(screen.getAllByRole('alert')).toHaveLength(2);

    await user.click(within(first).getByRole('button', { name: '+4 more' }));
    expect(within(first).getAllByTitle('Open the order')).toHaveLength(7);
    act(() => vi.advanceTimersByTime(9_000));

    const left = screen.getByRole('alert');
    expect(within(left).getByText('DRZ-s1-7')).toBeInTheDocument();
  });

  it('shows a Critical before the Warnings, and the pill opens the Open tab', async () => {
    const user = userEvent.setup();
    await start();
    // The Alert Centre was last used on another tab.
    await user.click(screen.getByRole('button', { name: /^Alerts/ }));
    await user.click(await screen.findByRole('tab', { name: /Mine/ }));
    await user.click(screen.getByRole('button', { name: /^Alerts/ }));

    open = [late('c1')];
    await refresh();
    await screen.findByRole('alert', { name: 'Late for pickup' });
    open = [waiting('w1'), waiting('w2'), waiting('w3'), late('c1')];
    await refresh();

    await waitFor(() => expect(shown()).toEqual(['Late for pickup', 'Needs a driver', 'Needs a driver']));
    await user.click(screen.getByRole('button', { name: '+1 more in Alerts' }));
    expect(await screen.findByRole('tab', { name: /Open/ })).toHaveAttribute('aria-selected', 'true');
    // Looking at the list settles nothing: the fourth still takes the place that comes free.
    await user.click(within(screen.getByRole('alert', { name: 'Late for pickup' })).getByLabelText('Hide this pop-up'));
    expect(shown()).toEqual(['Needs a driver', 'Needs a driver', 'Needs a driver']);
  });

  it.each(['WARNING', 'CRITICAL'] as const)('keeps a %s whose list is open when newer ones arrive', async (severity) => {
    const user = userEvent.setup();
    await start();
    open = [silent('s1', 5, { severity })];
    await refresh();
    await user.click(await screen.findByRole('button', { name: '+2 more' }));

    open = [...['n1', 'n2', 'n3'].map((id) => ({ ...waiting(id), severity })), ...open];
    await refresh();
    expect(await screen.findByRole('button', { name: '+1 more in Alerts' })).toBeInTheDocument();
    expect(screen.getByText('DRZ-s1-5')).toBeInTheDocument();
    expect(shown()).toEqual(['Needs a driver', 'Needs a driver', 'Driver location not received']);
  });
});

describe('while a window is open', () => {
  const onClose = vi.fn();
  const page = (window: boolean) => (
    <AppProviders>
      <TopNav />
      <Modal open={window} title="New consignment" onClose={onClose}>
        <input aria-label="Sender" />
      </Modal>
    </AppProviders>
  );
  // The window switches the pointer off for the page; CSS, which jsdom has not, switches it on for the pop-ups.
  const user = userEvent.setup({ pointerEventsCheck: 0 });

  it('the alerts become one pill, and using what lies above the window does not close it', async () => {
    onClose.mockClear();
    const { rerender } = render(page(true));
    await waitFor(() => {
      expect(queryClient.getQueryState(['alerts'])?.status).toBe('success');
      expect(queryClient.getQueryState(['alert-updates'])?.status).toBe('success');
    });
    open = [late('c1'), late('c2')];
    completed = [picked('u1', ['p1'])];
    await refresh();
    await refreshUpdates();
    const pill = await screen.findByText('2 alerts');
    for (const card of screen.getAllByRole('alert', { hidden: true })) expect(card).not.toBeVisible();

    await user.click(within(screen.getByText('Pickup completed').closest('.pointer-events-auto') as HTMLElement).getByLabelText('Hide this pop-up'));
    expect(screen.queryByText('Pickup completed')).toBeNull();
    await user.click(pill);
    await user.click(await screen.findByRole('tab', { name: /Mine/ }));
    expect(onClose).not.toHaveBeenCalled();

    // In a browser the card is already off the page when the window hears of the press on its ✕.
    const gone = document.createElement('button');
    gone.addEventListener('click', () => gone.parentElement!.remove());
    document.querySelector('[data-above-windows]')!.appendChild(document.createElement('div')).append(gone);
    await user.click(gone);
    expect(onClose).not.toHaveBeenCalled();

    // A click beside the Alert Centre closes the Centre alone, the next one the window.
    const beside = document.querySelector('[data-slot="dialog-overlay"]')!;
    await user.click(pill);
    await user.click(beside);
    expect(screen.queryByRole('tab', { name: /Mine/ })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await user.click(beside);
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(page(false));
    await waitFor(() => expect(shown()).toHaveLength(2));
  });

  it.each([
    ['arrived behind the window', true],
    ['was covered by it', false],
  ])('a Warning that %s has its 8 seconds once the window is closed', async (_, first) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { rerender } = render(page(first));
    await waitFor(() => expect(queryClient.getQueryState(['alerts'])?.status).toBe('success'));
    open = [waiting('w1')];
    await refresh();
    rerender(page(true));
    expect(await screen.findByText('1 alert')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(20_000));
    expect(screen.getByText('1 alert')).toBeInTheDocument();

    rerender(page(false));
    await waitFor(() => expect(screen.getByRole('alert', { name: 'Needs a driver' })).toBeVisible());
    act(() => vi.advanceTimersByTime(9_000));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the alerts hidden behind it do not keep a driver’s message off the screen', async () => {
    render(page(true));
    await waitFor(() => {
      expect(queryClient.getQueryState(['alerts'])?.status).toBe('success');
      expect(queryClient.getQueryState(['alert-updates'])?.status).toBe('success');
    });
    open = [waiting('w1'), waiting('w2'), waiting('w3')];
    await refresh();
    await screen.findByText('3 alerts');
    messages = [{ consignmentId: 'c1', orderNo: 'DRZ-1', clientReference: null, driverName: 'Ali', unread: 1, lastMessageAt: NOW }];
    await refreshUpdates();
    expect(await screen.findByText('New message from Ali')).toBeVisible();
  });
});

describe('a pop-up of each kind', () => {
  const ali = { id: 'd1', name: 'Ali', userId: 'u-ali', mobile: '+1 416 555 0100' };
  const HOUR_AGO = new Date(Date.now() - 60 * 60_000).toISOString();

  it.each<[string, string, string[], Partial<AlertDto>]>([
    ['NEEDS_DRIVER', 'Needs a driver', ['Assign', "I'm on it", 'Snooze'], {}],
    ['NOT_STARTED', "Driver hasn't started", ['Reassign', 'Chat', "I'm on it", 'Live location', 'Snooze'], { driver: ali }],
    ['LATE_PICKUP', 'Late for pickup', ['Chat', "I'm on it", 'Snooze', 'Live location'], { driver: ali }],
    ['LATE_DELIVERY', 'Late delivery', ['Chat', "I'm on it", 'Snooze', 'Live location'], { driver: ali }],
    ['DRIVER_SILENT', 'Driver location not received', ['Chat', 'Live location', "I'm on it"], { driver: ali, orders: [order('c1')] }],
    ['DRIVER_SIGNED_OUT', 'Driver signed out', ['Reassign', "I'm on it"], {
      driver: ali,
      orders: [order('c1')],
      facts: { silenceSince: null, lastPositionAt: null, signedOutAt: HOUR_AGO },
    }],
    ['LONG_WAIT', 'Long wait at stop', ['Chat', "I'm on it", 'Snooze', 'Live location'], {
      driver: ali,
      orders: [order('c1')],
      facts: { silenceSince: null, lastPositionAt: null, waitingSince: HOUR_AGO, stop: 'PICKUP' },
    }],
  ])('%s: "%s"', async (rule, title, buttons, p) => {
    await start();
    open = [alert({ rule, severity: 'CRITICAL', ...p })];
    await refresh();
    const pop = within(await screen.findByRole('alert', { name: title }));
    for (const name of buttons) expect(pop.getByRole('button', { name: new RegExp(name) })).toBeInTheDocument();
    if (rule === 'DRIVER_SIGNED_OUT') {
      expect(pop.getByRole('link', { name: /Call/ })).toHaveAttribute('href', 'tel:+14165550100');
    }
  });

  it('a delivery, a pickup and a message from a driver, all at once', async () => {
    await start();
    completed = [picked('d1', ['p1'], { kind: 'DELIVERY_COMPLETED' }), picked('b1', ['p2', 'p3'])];
    messages = [{ consignmentId: 'c1', orderNo: 'DRZ-1', clientReference: null, driverName: 'Ali', unread: 1, lastMessageAt: NOW }];
    await refreshUpdates();
    expect(await screen.findByText('1 order delivered by Ali')).toBeInTheDocument();
    expect(screen.getByText('2 orders picked up by Ali')).toBeInTheDocument();
    expect(screen.getByText('New message from Ali')).toBeInTheDocument();
  });
});

describe('the info pop-ups', () => {
  it('stay quiet about what was there on sign-in, then announce a new group for 6 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    completed = [picked('b1', ['p1'])];
    await start();
    expect(screen.queryByText('Pickup completed')).toBeNull();

    completed = [picked('b2', ['p2', 'p3']), ...completed];
    await refreshUpdates();
    expect(await screen.findByText('2 orders picked up by Ali')).toBeInTheDocument();
    // Nothing here asks for an answer, and nothing makes a sound for it.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: /I'm on it|Snooze/ })).toBeNull();

    act(() => vi.advanceTimersByTime(6_500));
    expect(screen.queryByText('2 orders picked up by Ali')).toBeNull();

    // It stays in the Updates tab for the day, and the bell does not count it.
    await user.click(screen.getByRole('button', { name: 'Alerts' }));
    await user.click(await screen.findByRole('tab', { name: /Updates/ }));
    expect(screen.getByText('2 orders picked up by Ali')).toBeInTheDocument();
    expect(screen.getByText('1 order picked up by Ali')).toBeInTheDocument();
  });

  it('go by the proofs: the same ones in another group, or a group that grew, are not news', async () => {
    completed = [picked('b1', ['p1', 'p2'])];
    await start();

    // A late proof moved the group's start, so it has another id now.
    completed = [picked('p0', ['p0', 'p1', 'p2'])];
    await refreshUpdates();
    expect(screen.queryByText('Pickup completed')).toBeNull();
    // Dispatch corrected the first ones, and brought one of them back later.
    completed = [picked('p2', ['p2'])];
    await refreshUpdates();
    completed = [picked('p2', ['p2']), picked('p1', ['p1'])];
    await refreshUpdates();
    expect(screen.queryByText('Pickup completed')).toBeNull();
    completed = [picked('p9', ['p9'], { kind: 'DELIVERY_COMPLETED' }), ...completed];
    await refreshUpdates();

    expect(await screen.findByText('1 order delivered by Ali')).toBeInTheDocument();
    expect(screen.queryByText('Pickup completed')).toBeNull();
  });

  it('never push an alert off the screen', async () => {
    await start();
    open = [late('c1'), late('c2'), late('c3')];
    await refresh();
    await waitFor(() => expect(shown()).toHaveLength(3));

    completed = [picked('b1', ['p1'])];
    await refreshUpdates();
    expect(queryClient.getQueryData(['alert-updates'])).toEqual({ data: { completed, messages: [] } });
    expect(shown()).toHaveLength(3);
    expect(screen.queryByText('Pickup completed')).toBeNull();

    // A place is free again: only what completes from now on uses it.
    open = [late('c1'), late('c2')];
    await refresh();
    await waitFor(() => expect(shown()).toHaveLength(2));
    expect(screen.queryByText('Pickup completed')).toBeNull();
    completed = [picked('b2', ['p2'], { kind: 'DELIVERY_COMPLETED' }), picked('b3', ['p3']), ...completed];
    await refreshUpdates();
    expect(await screen.findByText('Delivery completed')).toBeInTheDocument();
    expect(screen.queryByText('Pickup completed')).toBeNull();
    expect(shown()).toHaveLength(2);
  });

  it('make way when an alert needs the place, a list being read last of all', async () => {
    const user = userEvent.setup();
    await start();
    completed = [picked('b1', ['p1', 'p2', 'p3', 'p4'])];
    await refreshUpdates();
    await user.click(await screen.findByRole('button', { name: '+1 more' }));
    completed = [picked('b2', ['p5'], { kind: 'DELIVERY_COMPLETED' }), ...completed];
    await refreshUpdates();
    expect(await screen.findByText('Delivery completed')).toBeInTheDocument();

    open = [late('c1'), late('c2')];
    await refresh();
    await waitFor(() => expect(shown()).toHaveLength(2));
    expect(screen.getByText('TCS-p4')).toBeInTheDocument();
    expect(screen.queryByText('Delivery completed')).toBeNull();

    open = [late('c1'), late('c2'), late('c3')];
    await refresh();
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(screen.queryByText('TCS-p4')).toBeNull();
  });

  it('say so when today’s updates could not be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        String(input).endsWith('/api/alerts/updates')
          ? Promise.resolve(new Response('{}', { status: 404 }))
          : baseFetch(input, init),
      ),
    );
    const user = userEvent.setup();
    render(
      <AppProviders>
        <TopNav />
      </AppProviders>,
    );
    await user.click(await screen.findByRole('button', { name: 'Alerts' }));
    await user.click(await screen.findByRole('tab', { name: /Updates/ }));
    expect(await screen.findByText("Couldn't load today's updates.")).toBeInTheDocument();
  });
});

describe('a driver’s message in an order chat', () => {
  const message = (p: Partial<OrderMessageDto> = {}): OrderMessageDto => ({
    consignmentId: 'c1',
    orderNo: 'DRZ-1',
    clientReference: 'PO-1001',
    driverName: 'Ali',
    unread: 1,
    lastMessageAt: NOW,
    ...p,
  });

  it('pops when it is new, by its time, and leaves once it was read', async () => {
    messages = [message()];
    await start();
    expect(screen.queryByText('New message from Ali')).toBeNull();

    messages = [message({ unread: 2, lastMessageAt: new Date(Date.now() + 1000).toISOString() })];
    await refreshUpdates();
    expect(await screen.findByText('2 new messages from Ali')).toBeInTheDocument();
    expect(screen.getByText('PO-1001')).toBeInTheDocument();
    expect(screen.getByText('DRZ-1')).toBeInTheDocument();

    messages = [];
    await refreshUpdates();
    await waitFor(() => expect(screen.queryByText('2 new messages from Ali')).toBeNull());
  });

  it('does not pop for a chat this operator has open', async () => {
    await start();
    const watch = new QueryObserver(queryClient, { queryKey: ['order-chat', 'c1'], enabled: false });
    const stop = watch.subscribe(() => {});
    messages = [message(), message({ consignmentId: 'c2', driverName: 'Bilal' })];
    await refreshUpdates();
    expect(await screen.findByText('New message from Bilal')).toBeInTheDocument();
    expect(screen.queryByText('New message from Ali')).toBeNull();
    stop();
  });
});
