import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProviders } from '@/app/providers';
import { TopNav } from '@/components/TopNav/TopNav';
import { playAlertTone } from '@/components/alerts/alertTone';
import { clockSeconds } from '@/domain/shifts';
import type { ShiftDto, ShiftUpdateDto } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { emitChatBroadcast } from '@/test/setup';

/*
 * Customer shifts outside their own page: the cards that stay until somebody acts, the ones
 * that fade, the places they share with the alerts, and the number in the menu.
 */

vi.mock('@/components/alerts/alertTone', () => ({ playAlertTone: vi.fn() }));
const tone = vi.mocked(playAlertTone);

const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const shift = (id: string, over: Partial<ShiftDto> = {}): ShiftDto => ({
  id,
  status: 'WAITING',
  origin: 'DRIVER',
  client: { id: 'dyn', name: 'Dynacare' },
  driver: { id: `d-${id}`, name: `Driver ${id}`, mobile: null, userId: `u-${id}`, active: true, onDuty: true },
  plannedStartAt: null,
  expiresAt: null,
  note: null,
  requestedAt: ago(MIN),
  requestedBy: `Driver ${id}`,
  approvedAt: null,
  approvedBy: null,
  readyAt: null,
  startedAt: null,
  endedAt: null,
  startTappedAt: null,
  endTappedAt: null,
  startedBy: null,
  startedByName: null,
  endedBy: null,
  endedByName: null,
  startPoint: null,
  endPoint: null,
  breakSeconds: 0,
  workedSeconds: null,
  paidSeconds: null,
  correction: null,
  closedAt: null,
  closedBy: null,
  closeReason: null,
  issue: null,
  remindedAt: null,
  version: 0,
  onInvoice: false,
  ...over,
});
const ali = (over: Partial<ShiftDto> = {}) =>
  shift('ali', { driver: { ...shift('ali').driver, name: 'Ali' }, ...over });
const problem = (id: string, text: string, over: Partial<ShiftDto['issue'] & object> = {}) =>
  shift(id, { status: 'ENDED', issue: { at: ago(MIN), from: 'DRIVER', text, ...over } });

const update = (id: string, kind: ShiftUpdateDto['kind'], over: Partial<ShiftUpdateDto> = {}): ShiftUpdateDto => ({
  id,
  shiftId: 'ali',
  at: ago(1000),
  kind,
  reason: null,
  client: 'Dynacare',
  driver: 'Ali',
  startedAt: null,
  endedAt: null,
  breakSeconds: 0,
  ...over,
});

const critical = (id: string) => ({
  id,
  rule: 'LATE_PICKUP',
  severity: 'CRITICAL',
  status: 'OPEN',
  openedAt: ago(0),
  notifiedAt: ago(0),
  snoozedUntil: null,
  claimedBy: null,
  orders: [],
  order: null,
  driver: null,
  facts: { silenceSince: null, lastPositionAt: null },
});

let shifts: ShiftDto[] | null = [];
let updates: ShiftUpdateDto[] = [];
let alerts: unknown[] = [];
/** How far the server's clock is ahead of this computer's. */
let serverAheadMs = 0;
let reads = 0;
/** What the server answers when a colleague was first. */
let refusal: string | null = null;
const sent = vi.fn();

let baseFetch: typeof fetch;
beforeEach(() => {
  queryClient.clear();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.clearAllMocks();
  shifts = [];
  updates = [];
  alerts = [];
  serverAheadMs = 0;
  reads = 0;
  refusal = null;
  baseFetch = globalThis.fetch;
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/customer-shifts/live') {
        reads += 1;
        // A backend from before the shifts.
        if (!shifts) return json({ error: { code: 'NOT_FOUND', message: 'No such route' } }, 404);
        const now = new Date(Date.now() + serverAheadMs).toISOString();
        return json({ data: { now, shifts, updates, toBill: 0 } });
      }
      if (path.startsWith('/api/customer-shifts/')) {
        sent(path, init?.body ? JSON.parse(String(init.body)) : undefined);
        if (refusal) return json({ error: { code: 'SHIFT_CHANGED', message: refusal } }, 409);
        return json({ data: shift('ali'), outcome: 'done' });
      }
      if (path === '/api/alerts/updates') return json({ data: { completed: [], messages: [] } });
      if (path === '/api/alerts') return json({ data: { open: alerts, resolvedToday: [] }, meta: null });
      return baseFetch(input, init);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.stubGlobal('fetch', baseFetch);
});

/** Reads again and lets the screen follow, so "nothing appeared" means something. */
const read = (key: string) =>
  act(async () => {
    await queryClient.invalidateQueries({ queryKey: [key] });
    await new Promise((done) => setTimeout(done, 0));
  });
const refresh = () => read('shifts');

async function start() {
  render(
    <AppProviders>
      <TopNav />
    </AppProviders>,
  );
  await screen.findByRole('button', { name: /^Alerts/ });
  await waitFor(() => {
    expect(queryClient.getQueryState(['alerts'])?.status).toBe('success');
    expect(queryClient.getQueryState(['shifts', 'live'])?.status).toBe(shifts ? 'success' : 'error');
  });
}
const cards = () => screen.queryAllByRole('alert').map((el) => el.getAttribute('aria-label'));

describe('the realtime signal', () => {
  // First in this file: the stub keeps the handlers of screens that are gone.
  it('reads the shifts once for a burst of changes', async () => {
    await start();
    expect(reads).toBe(1);
    shifts = [ali()];
    for (let i = 0; i < 5; i++) emitChatBroadcast('shifts.changed', { id: 'ali', op: 'insert', ids: ['ali'] });
    expect(await screen.findByRole('alert', { name: 'Ali asks for a Dynacare shift' })).toBeInTheDocument();
    expect(reads).toBe(2);
  });
});

describe('the cards that stay', () => {
  it('shows a request with one sound, until somebody answers it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await start();
    shifts = [ali({ note: 'They need two more hours' })];
    await refresh();
    const card = await screen.findByRole('alert', { name: 'Ali asks for a Dynacare shift' });
    expect(within(card).getByText('They need two more hours')).toBeInTheDocument();
    expect(within(card).getByText(clockSeconds(shifts[0].requestedAt))).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(30_000));
    await refresh();
    expect(card).toBeInTheDocument();
    expect(tone).toHaveBeenCalledTimes(1);

    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(sent).toHaveBeenCalledWith('/api/customer-shifts/ali/approve', undefined);

    // Approved here or by a colleague: it is the list that takes the card away.
    shifts = [ali({ status: 'READY', readyAt: ago(0) })];
    await refresh();
    await waitFor(() => expect(cards()).toEqual([]));
  });

  it('asks why before it refuses', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    shifts = [ali()];
    await start();
    await user.click(await screen.findByRole('button', { name: 'Refuse' }));
    const dialog = await screen.findByRole('dialog', { name: 'Refuse the Dynacare shift' });
    await user.type(within(dialog).getByRole('textbox'), 'Not today');
    // Too late: the window says why, for as long as it takes to read it.
    refusal = 'This shift was already approved by Omar at 9:02:13 AM.';
    await user.click(within(dialog).getByRole('button', { name: 'Refuse' }));
    expect(await within(dialog).findByText(refusal)).toBeInTheDocument();

    refusal = null;
    await user.click(within(dialog).getByRole('button', { name: 'Refuse' }));
    expect(sent).toHaveBeenLastCalledWith('/api/customer-shifts/ali/refuse', { reason: 'Not today' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows what waited before sign-in without a sound, and a closed card stays closed after a reload', async () => {
    const user = userEvent.setup();
    shifts = [ali(), problem('bo', 'I forgot to press End')];
    await start();
    await waitFor(() => expect(cards()).toEqual(['Ali asks for a Dynacare shift', 'Driver bo reported a problem']));
    expect(screen.getByText('I forgot to press End')).toBeInTheDocument();
    expect(tone).not.toHaveBeenCalled();

    const close = (name: string) =>
      user.click(within(screen.getByRole('alert', { name })).getByLabelText('Hide this pop-up'));
    await close('Driver bo reported a problem');
    expect(cards()).toEqual(['Ali asks for a Dynacare shift']);

    cleanup();
    queryClient.clear();
    await start();
    await waitFor(() => expect(cards()).toEqual(['Ali asks for a Dynacare shift']));

    // The driver adds to it: that is new again.
    shifts = [ali(), problem('bo', 'I forgot to press End\nIt was 5 o’clock', { at: ago(0) })];
    await refresh();
    await waitFor(() => expect(cards()).toContain('Driver bo reported a problem'));
    expect(tone).toHaveBeenCalledTimes(1);
  });

  it('opens the shift on its page, which has no cards over its buttons, and offers a chat only to a driver with a login', async () => {
    const user = userEvent.setup();
    const late = problem('bo', 'The phone says End was pressed at 5:00:00 PM.', { from: 'SYSTEM' });
    shifts = [{ ...late, driver: { ...late.driver, userId: null } }, problem('cy', 'Wrong time'), ali()];
    await start();
    const card = within(await screen.findByRole('alert', { name: "Please check Driver bo's times" }));
    expect(card.getByRole('button', { name: 'Message driver' })).toBeDisabled();
    await user.click(card.getByRole('button', { name: 'Open' }));
    expect(window.location.pathname + window.location.search).toBe('/shifts?shift=bo');
    expect(cards()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Drivers' }));
    expect(cards()).toHaveLength(3);
  });
});

describe('the cards that fade', () => {
  it('say what a driver just did, once, for 6 seconds and without a sound', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    updates = [update('e1', 'ACCEPTED')];
    await start();
    expect(screen.queryByText(/accepted/)).toBeNull();

    const startedAt = '2027-01-04T14:02:13.000Z';
    const endedAt = '2027-01-04T22:10:18.000Z';
    updates = [
      update('e4', 'ENDED', { at: endedAt, startedAt, endedAt }),
      update('e3', 'STARTED', { at: startedAt, startedAt, endedAt }),
      update('e2', 'DECLINED', { reason: 'My van is broken' }),
      ...updates,
    ];
    await refresh();
    expect(await screen.findByText('Ali ended the Dynacare shift')).toBeInTheDocument();
    expect(screen.getByText('5:10:18 PM')).toBeInTheDocument();
    expect(screen.getByText('Worked 8:08:05')).toBeInTheDocument();
    expect(screen.getByText('Ali started the Dynacare shift')).toBeInTheDocument();
    expect(screen.getByText('9:02:13 AM')).toBeInTheDocument();
    expect(screen.getByText('Ali declined the Dynacare shift')).toBeInTheDocument();
    expect(screen.getByText('My van is broken')).toBeInTheDocument();
    expect(cards()).toEqual([]);

    act(() => vi.advanceTimersByTime(6_500));
    await refresh();
    expect(screen.queryByText(/the Dynacare shift/)).toBeNull();
    expect(tone).not.toHaveBeenCalled();
  });

  it('leave to the cards that stay what those already say', async () => {
    await start();
    updates = [update('e1', 'REQUESTED'), update('e2', 'REPORTED'), update('e3', 'LATE_TAP'), update('e4', 'WITHDRAWN')];
    await refresh();
    expect(await screen.findByText('Ali withdrew from the Dynacare shift')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Hide this pop-up')).toHaveLength(1);
  });
});

describe('the three places', () => {
  it('go to requests, then alerts, then what fades, then problems; the rest is counted', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await start();
    shifts = [problem('bo', 'Wrong time'), ali()];
    alerts = [critical('c1')];
    updates = [update('e1', 'ACCEPTED')];
    await read('alerts');
    await refresh();
    await waitFor(() => expect(cards()).toEqual(['Ali asks for a Dynacare shift', 'Late for pickup']));
    expect(screen.getByText('Ali accepted the Dynacare shift')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+1 more in Shifts' })).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(6_500));
    await waitFor(() =>
      expect(cards()).toEqual(['Ali asks for a Dynacare shift', 'Driver bo reported a problem', 'Late for pickup']),
    );

    shifts = [...shifts, shift('cy')];
    await refresh();
    await waitFor(() =>
      expect(cards()).toEqual(['Ali asks for a Dynacare shift', 'Driver cy asks for a Dynacare shift', 'Late for pickup']),
    );
    await user.click(screen.getByRole('button', { name: '+1 more in Shifts' }));
    expect(window.location.pathname).toBe('/shifts');
  });

  it('are never taken from a Warning by problems that nobody has settled', async () => {
    const old = ['a', 'b', 'c'].map((id) => problem(id, 'Wrong time'));
    shifts = old;
    await start();
    await waitFor(() => expect(cards()).toHaveLength(3));
    // One that was reported just now is seen, though it comes last in the list.
    shifts = [...old, problem('new', 'Wrong time', { at: ago(0) })];
    await refresh();
    await waitFor(() => expect(cards()[0]).toBe('Driver new reported a problem'));

    alerts = [{ ...critical('w1'), severity: 'WARNING' }];
    await read('alerts');
    await waitFor(() => expect(cards()).toContain('Late for pickup'));
    expect(cards()).toHaveLength(3);
    expect(screen.getByRole('button', { name: '+2 more in Shifts' })).toBeInTheDocument();
  });

  it('are all for the alerts when the server does not know the shifts', async () => {
    shifts = null;
    await start();
    alerts = [critical('c1')];
    await read('alerts');
    await waitFor(() => expect(cards()).toEqual(['Late for pickup']));
    expect(screen.getByRole('button', { name: 'Shifts' })).toBeInTheDocument();
  });
});

describe('the number after Shifts', () => {
  it('counts each shift that needs somebody once, by the server’s clock, here and in the phone menu', async () => {
    const user = userEvent.setup();
    serverAheadMs = 15 * MIN;
    shifts = [
      // No answer for 11 minutes on the server's clock, though only for -4 on this computer's.
      shift('a', { status: 'ASKED', requestedAt: ago(-4 * MIN) }),
      shift('b', { status: 'ASKED', requestedAt: ago(-10 * MIN) }),
      shift('c', { status: 'WAITING', driver: { ...shift('c').driver, active: false } }),
      shift('d', { status: 'RUNNING', startedAt: ago(60 * MIN) }),
    ];
    await start();
    expect(await screen.findByRole('button', { name: 'Shifts 2' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Menu' }));
    expect(await screen.findByRole('menuitem', { name: 'Shifts 2' })).toBeInTheDocument();
  });
});
