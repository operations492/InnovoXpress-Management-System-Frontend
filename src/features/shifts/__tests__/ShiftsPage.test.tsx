import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/lib/queryClient';
import { ShiftsPage } from '../ShiftsPage';
import { ago, ended, roster, sent, server, shift, startServer, waiting } from './fakeShifts';

// The map has its own tests; jsdom gives it no room, so it is never drawn here.
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

const openPage = (path = '/shifts') => {
  window.history.replaceState(null, '', path);
  render(
    <AppProviders>
      <ShiftsPage />
    </AppProviders>,
  );
  return userEvent.setup();
};

const tab = (name: RegExp) => screen.getByRole('tab', { name });
const openTab = () => screen.getByRole('tab', { selected: true }).textContent;
const details = () => within(screen.getByRole('complementary', { name: 'Shift details' }));
const dialog = async (name: string | RegExp) => within(await screen.findByRole('dialog', { name }));
/** The row of a driver. */
const row = (driver: string) =>
  waitFor(() => {
    const found = screen.getAllByTitle(driver).find((e) => e.closest('tr'));
    return found!.closest('tr')!;
  });
const rowCount = () => screen.getAllByRole('row').length - 1;

beforeEach(() => {
  queryClient.clear();
  window.localStorage.clear();
  startServer();
});
afterEach(cleanup);

describe('the Shifts page', () => {
  it('opens on Waiting when somebody needs approval, with both counts', async () => {
    server.live = [
      shift('r1', 'Bilal Ahmed', { startedAt: ago(61), openOrders: 3 }),
      shift('a1', 'Omar Khan', { status: 'READY' }),
      waiting('w1', 'Ali Raza', { note: 'Night route' }),
    ];
    openPage();
    const first = await row('Ali Raza');
    expect(openTab()).toBe('Waiting2');
    expect(tab(/Running/)).toHaveTextContent('Running1');
    // What an operator must answer is on top, although it came last.
    expect(screen.getAllByRole('row')[1]).toBe(first);
    expect(within(first).getByText('Needs approval')).toBeInTheDocument();
    expect(within(first).getByText('Night route')).toBeInTheDocument();
    expect(within(await row('Omar Khan')).getByRole('button', { name: 'Remind' })).toBeEnabled();
  });

  it('opens on Running otherwise, and the time runs to the second', async () => {
    server.live = [
      shift('r1', 'Bilal Ahmed', { startedAt: ago(61), openOrders: 3, startedBy: 'DISPATCH', startedByName: 'Sara Ops' }),
    ];
    openPage();
    const bilal = within(await row('Bilal Ahmed'));
    expect(openTab()).toBe('Running1');
    expect(bilal.getByText('Sara (asked)')).toHaveAttribute('title', 'Sara Ops (asked)');
    expect(bilal.getByText('3')).toBeInTheDocument();
    expect(bilal.getByRole('img', { name: 'Start typed by Sara Ops' })).toBeInTheDocument();
    const before = bilal.getByRole('timer').textContent;
    expect(before).toMatch(/^1:01:0\d$/);
    await waitFor(() => expect(bilal.getByRole('timer').textContent).not.toBe(before));
  });

  it('approves with one press', async () => {
    server.live = [waiting('w1', 'Ali Raza')];
    const user = openPage();
    await user.click(within(await row('Ali Raza')).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(sent()).toEqual([{ what: 'POST /api/customer-shifts/w1/approve', body: undefined }]));
    // Pressing a button in a row does not open the row.
    expect(window.location.search).toBe('');
  });

  it('refuses only with a reason, and keeps the words of the server on screen', async () => {
    server.live = [waiting('w1', 'Ali Raza')];
    server.refuse = 'This shift was already approved by Sara Ops at 9:02:13 AM.';
    const user = openPage();
    await user.click(within(await row('Ali Raza')).getByRole('button', { name: 'Refuse' }));
    const window = await dialog('Refuse the Dynacare shift');
    expect(window.getByRole('button', { name: 'Refuse' })).toBeDisabled();
    await user.type(window.getByRole('textbox'), 'No van today');
    await user.click(window.getByRole('button', { name: 'Refuse' }));
    expect(await window.findByRole('alert')).toHaveTextContent(server.refuse);

    server.refuse = null;
    await user.click(window.getByRole('button', { name: 'Refuse' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toEqual({
      what: 'POST /api/customer-shifts/w1/refuse',
      body: { reason: 'No van today' },
    });
  });

  it('ends a shift now, with a break', async () => {
    server.live = [shift('r1', 'Bilal Ahmed', { startedAt: ago(120) })];
    const user = openPage();
    await user.click(within(await row('Bilal Ahmed')).getByRole('button', { name: 'End now' }));
    const window = await dialog('End now: Bilal Ahmed');
    await user.type(window.getByLabelText(/^Break/), '0:30:00');
    expect(window.getByText(/^1:30:0\d$/)).toBeInTheDocument();
    await user.type(window.getByLabelText(/^Reason/), 'Phone is dead');
    await user.click(window.getByRole('button', { name: 'End shift' }));
    // No time was typed: the server uses its own.
    await waitFor(() =>
      expect(sent()).toEqual([
        {
          what: 'POST /api/customer-shifts/r1/end',
          body: { breakSeconds: 1800, reason: 'Phone is dead', version: 0 },
        },
      ]),
    );
  });

  it('does not take another day without a time for "now"', async () => {
    server.live = [shift('r1', 'Bilal Ahmed', { startedAt: ago(120) })];
    const user = openPage();
    await user.click(within(await row('Bilal Ahmed')).getByRole('button', { name: 'End now' }));
    const window = await dialog('End now: Bilal Ahmed');
    await user.type(window.getByLabelText(/^Reason/), 'Phone is dead');
    fireEvent.change(window.getByLabelText('Ended: day'), { target: { value: '2026-01-05' } });
    await user.click(window.getByRole('button', { name: 'End shift' }));
    expect(window.getByLabelText('Ended: time')).toBeInvalid();
    expect(sent()).toEqual([]);
  });

  it('corrects times to the second in the business zone, and sends only what changed', async () => {
    server.past = [ended('e1', 'Ali Raza')];
    const user = openPage();
    await user.click(await screen.findByRole('tab', { name: 'Ended' }));
    const ali = within(await row('Ali Raza'));
    expect(ali.getByText('Jan 5')).toBeInTheDocument();
    expect(ali.getByText('9:02:13 AM')).toBeInTheDocument();
    expect(ali.getByText('5:10:18 PM')).toBeInTheDocument();
    expect(ali.getByText('8:08:05')).toBeInTheDocument();

    await user.click(ali.getByRole('button', { name: 'More for Ali Raza' }));
    await user.click(screen.getByRole('button', { name: 'Correct times' }));
    const window = await dialog('Correct times: Ali Raza');
    expect(window.getByLabelText('Started: day')).toHaveValue('2026-01-05');
    expect(window.getByLabelText('Started: time')).toHaveValue('09:02:13');
    fireEvent.change(window.getByLabelText('Ended: time'), { target: { value: '17:30:07' } });
    // Old and new, before it is saved.
    expect(window.getByText('8:08:05')).toBeInTheDocument();
    expect(window.getByText('8:27:54')).toBeInTheDocument();
    await user.type(window.getByLabelText(/^Reason/), 'Ended too early');
    await user.click(window.getByRole('button', { name: 'Save times' }));
    await waitFor(() =>
      expect(sent()).toEqual([
        {
          what: 'POST /api/customer-shifts/e1/correct',
          body: { endedAt: '2026-01-05T22:30:07.000Z', reason: 'Ended too early', version: 0 },
        },
      ]),
    );
  });

  it('starts a shift by hand at a typed time', async () => {
    server.live = [waiting('w1', 'Ali Raza')];
    const user = openPage();
    await user.click(within(await row('Ali Raza')).getByRole('button', { name: 'More for Ali Raza' }));
    await user.click(screen.getByRole('button', { name: 'Start by hand' }));
    const window = await dialog('Start by hand: Ali Raza');
    expect(window.getByText(/This also approves it/)).toBeInTheDocument();
    fireEvent.change(window.getByLabelText('Started: day'), { target: { value: '2026-07-04' } });
    fireEvent.change(window.getByLabelText('Started: time'), { target: { value: '00:00:09' } });
    await user.type(window.getByLabelText(/^Reason/), 'Phone is dead');
    await user.click(window.getByRole('button', { name: 'Start shift' }));
    await waitFor(() =>
      expect(sent()).toEqual([
        {
          what: 'POST /api/customer-shifts/w1/start',
          body: { at: '2026-07-04T04:00:09.000Z', reason: 'Phone is dead' },
        },
      ]),
    );
  });

  it('opens the chat with the driver from the menu', async () => {
    server.live = [shift('r1', 'Bilal Ahmed', { startedAt: ago(5) })];
    const user = openPage();
    await user.click(within(await row('Bilal Ahmed')).getByRole('button', { name: 'More for Bilal Ahmed' }));
    expect(screen.getByRole('link', { name: 'Call' })).toHaveAttribute('href', 'tel:+14165550101');
    await user.click(screen.getByRole('button', { name: 'Message driver' }));
    await waitFor(() =>
      expect(sent()).toEqual([
        { what: 'POST /api/chat/conversations/direct', body: { userId: 'u-r1' } },
      ]),
    );
    expect(screen.queryByRole('button', { name: 'Message driver' })).not.toBeInTheDocument();
  });

  it('asks a driver, and says why the others cannot be asked', async () => {
    server.live = [shift('r1', 'Bilal Ahmed', { startedAt: ago(5) })];
    server.drivers = [
      roster('d-r1', 'Bilal Ahmed'),
      roster('d2', 'Gone Away', { active: false }),
      roster('d3', 'No Phone', { loginEmail: null }),
      roster('d4', 'Zara Khan'),
    ];
    const user = openPage();
    await row('Bilal Ahmed');
    await user.click(screen.getByRole('button', { name: 'Ask a driver' }));
    const window = await dialog('Ask a driver');
    // The only customer is picked already.
    expect(await window.findByLabelText(/^Customer/)).toHaveValue('dyn');
    expect(window.getAllByRole('radio').map((r) => r.closest('label')!.textContent)).toEqual([
      'ZKZara Khan',
      'BABilal AhmedHas an open shift',
      'GAGone AwayDeactivated',
      'NPNo PhoneNo app login',
    ]);
    expect(window.getByRole('radio', { name: /Gone Away/ })).toBeDisabled();
    await user.click(window.getByRole('radio', { name: /Zara Khan/ }));
    await user.type(window.getByLabelText(/^Note/), 'Use the back door');
    await user.click(window.getByRole('button', { name: 'Ask Zara Khan' }));
    await waitFor(() =>
      expect(sent()).toEqual([
        {
          what: 'POST /api/customer-shifts/ask',
          body: { clientId: 'dyn', driverId: 'd4', note: 'Use the back door' },
        },
      ]),
    );
  });

  it('adds a shift that runs from now when no time is typed', async () => {
    server.drivers = [roster('d4', 'Zara Khan', { loginEmail: null })];
    const user = openPage();
    await user.click(await screen.findByRole('button', { name: 'More options' }));
    await user.click(screen.getByRole('button', { name: 'Add by hand' }));
    const window = await dialog('Add a shift by hand');
    await user.click(await window.findByRole('radio', { name: /Zara Khan/ }));
    await user.type(window.getByLabelText(/^Reason/), 'Has no phone');
    await user.click(window.getByRole('button', { name: 'Add shift' }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    const { startedAt, ...rest } = sent()[0].body!;
    expect(rest).toEqual({ clientId: 'dyn', driverId: 'd4', reason: 'Has no phone' });
    expect(Math.abs(Date.parse(String(startedAt)) - Date.now())).toBeLessThan(5_000);
  });

  it('adds a whole shift by hand', async () => {
    server.drivers = [roster('d2', 'Gone Away', { active: false })];
    const user = openPage();
    await user.click(await screen.findByRole('button', { name: 'More options' }));
    await user.click(screen.getByRole('button', { name: 'Add by hand' }));
    const window = await dialog('Add a shift by hand');
    expect(await window.findByRole('radio', { name: /Gone Away/ })).toBeDisabled();
    // What is over can also be added for somebody who has left.
    await user.click(window.getByRole('tab', { name: 'A whole shift' }));
    await user.click(window.getByRole('radio', { name: /Gone Away/ }));
    const type = (label: string, value: string) =>
      fireEvent.change(window.getByLabelText(label), { target: { value } });
    type('Started: day', '2026-07-04');
    type('Started: time', '09:00:01');
    type('Ended: day', '2026-07-04');
    type('Ended: time', '17:00');
    expect(window.getByText('7:59:59')).toBeInTheDocument();
    await user.type(window.getByLabelText(/^Reason/), 'Forgot his phone');
    await user.click(window.getByRole('button', { name: 'Add shift' }));
    await waitFor(() =>
      expect(sent()).toEqual([
        {
          what: 'POST /api/customer-shifts/manual',
          body: {
            clientId: 'dyn',
            driverId: 'd2',
            startedAt: '2026-07-04T13:00:01.000Z',
            endedAt: '2026-07-04T21:00:00.000Z',
            breakSeconds: 0,
            reason: 'Forgot his phone',
          },
        },
      ]),
    );
  });

  it('opens the shift of a link on its own tab, also when it is over', async () => {
    server.live = [waiting('w1', 'Omar Khan')];
    server.past = [
      ended('e1', 'Ali Raza', {
        startPoint: { lat: 43.653226, lng: -79.383184, accuracyM: 11.6, fixAt: '2026-01-05T14:02:11.000Z' },
        startTappedAt: '2026-01-05T14:05:00.000Z',
      }),
    ];
    server.details.e1 = {
      events: [
        {
          id: 'v1',
          at: '2026-01-05T22:20:30.000Z',
          kind: 'CORRECTED',
          by: 'Sara Ops',
          role: 'operator',
          reason: 'Pressed late',
          before: { startedAt: '2026-01-05T14:05:00.000Z', endedAt: '2026-01-05T22:10:18.000Z', breakSeconds: 0 },
          after: { startedAt: '2026-01-05T14:02:13.000Z', endedAt: '2026-01-05T22:10:18.000Z', breakSeconds: 0 },
        },
      ],
    };
    openPage('/shifts?shift=e1');
    expect(await screen.findByRole('heading', { name: 'Ali Raza' })).toBeInTheDocument();
    expect(openTab()).toBe('Ended');
    expect(await row('Ali Raza')).toHaveAttribute('aria-current', 'true');

    const pane = details();
    expect(pane.getByText('8:08:05')).toBeInTheDocument();
    expect(pane.getByText('Jan 5, 9:02:13 AM to 5:10:18 PM')).toBeInTheDocument();
    expect(pane.getByText('43.653226, -79.383184')).toBeInTheDocument();
    expect(pane.getByText('±12 m')).toBeInTheDocument();
    expect(pane.getByText('Location not recorded')).toBeInTheDocument();
    expect(pane.getByText('9:05:00 AM')).toHaveTextContent('9:05:00 AM (used: 9:02:13 AM)');
    const history = within(await pane.findByRole('region', { name: 'History' }));
    expect(history.getByText('Start 9:05:00 AM → 9:02:13 AM')).toBeInTheDocument();
    expect(history.getByText('Pressed late')).toBeInTheDocument();
    expect(history.getByText('Sara Ops, Jan 5, 5:20:30 PM')).toBeInTheDocument();
  });

  it('shows no hours for a shift that was cancelled while it ran', async () => {
    server.past = [
      shift('c1', 'Ali Raza', {
        status: 'CANCELLED',
        startedAt: '2026-01-05T14:02:13.000Z',
        closedAt: '2026-01-05T14:20:00.000Z',
        closedBy: 'Sara Ops',
        closeReason: 'Started by mistake',
      }),
    ];
    openPage('/shifts?shift=c1');
    expect(await screen.findByText('Started Jan 5, 9:02:13 AM')).toBeInTheDocument();
    expect(openTab()).toBe('Closed');
    expect(details().queryByText('0:00:00')).not.toBeInTheDocument();
    expect(details().queryByRole('button', { name: 'End now' })).not.toBeInTheDocument();
  });

  it('says so when the shift of a link does not exist', async () => {
    openPage('/shifts?shift=nope');
    expect(await screen.findByText('Shift not found')).toBeInTheDocument();
    expect(openTab()).toBe('Running0');
  });

  it('opens a row with Enter and closes the details again', async () => {
    server.live = [shift('r1', 'Bilal Ahmed', { startedAt: ago(5) })];
    const user = openPage();
    const bilal = await row('Bilal Ahmed');
    bilal.focus();
    await user.keyboard('{Enter}');
    expect(window.location.search).toBe('?shift=r1');
    await user.click(details().getByRole('button', { name: 'Close the details' }));
    expect(window.location.search).toBe('');
  });

  it('stays on the tab where a shift is opened that was looked at before it started', async () => {
    server.live = [shift('r1', 'Bilal Ahmed', { status: 'READY' })];
    const user = openPage('/shifts?shift=r1');
    await screen.findByRole('region', { name: 'History' });
    await user.click(details().getByRole('button', { name: 'Close the details' }));

    server.live = [shift('r1', 'Bilal Ahmed', { startedAt: ago(5) })];
    await act(() => queryClient.invalidateQueries({ queryKey: ['shifts'] }));
    await user.click(tab(/Running/));
    await user.click(await row('Bilal Ahmed'));
    expect(openTab()).toBe('Running1');
    expect(details().getByText('Running')).toBeInTheDocument();
  });

  it('shows only an admin which invoice a shift is on', async () => {
    server.past = [ended('e1', 'Ali Raza', { onInvoice: true })];
    openPage('/shifts?shift=e1');
    const ali = within(await row('Ali Raza'));
    expect(await details().findByRole('region', { name: 'History' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'INV-7' })).not.toBeInTheDocument();
    // Nothing can be done with it here, and the hover text says why.
    expect(ali.queryByRole('button')).not.toBeInTheDocument();
    expect(ali.getByText('On an invoice')).toHaveAttribute('title', expect.stringContaining('An admin can'));
    cleanup();

    queryClient.clear();
    server.role = 'admin';
    server.details.e1 = { invoice: { id: 'i7', number: 'INV-7' } };
    openPage('/shifts?shift=e1');
    expect(await screen.findByRole('link', { name: 'INV-7' })).toHaveAttribute('href', '/finance/invoices/i7');
  });

  it('loads the past in pages, and filters it on the server', async () => {
    server.past = Array.from({ length: 5 }, (_, i) => ended(`e${i}`, `Driver ${i}`));
    server.pageSize = 2;
    server.toBill = 4;
    const user = openPage();
    await user.click(await screen.findByRole('tab', { name: 'Ended' }));
    await row('Driver 1');
    expect(rowCount()).toBe(2);
    expect(screen.getByText('2+')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await row('Driver 3');
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await row('Driver 4');
    expect(rowCount()).toBe(5);
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();

    server.calls = [];
    await user.click(screen.getByRole('button', { name: 'Not billed 4' }));
    await user.type(screen.getByLabelText('Search shifts'), 'ali');
    fireEvent.change(screen.getByLabelText('From day'), { target: { value: '2026-01-02' } });
    await waitFor(() =>
      expect(server.calls.map((c) => c.what)).toContain(
        'GET /api/customer-shifts?state=ended&q=ali&from=2026-01-02&billed=no',
      ),
    );
    // One question after the typing, not one for each letter.
    expect(server.calls.some((c) => c.what.includes('q=al&'))).toBe(false);

    // The browser calls 0202-01-02 a day too, while the year is still being typed.
    for (const value of ['0002-01-02', '0020-01-02', '0202-01-02', '2025-01-02']) {
      fireEvent.change(screen.getByLabelText('From day'), { target: { value } });
    }
    await waitFor(() => expect(server.calls.at(-1)!.what).toContain('from=2025-01-02'));
    expect(server.calls.some((c) => c.what.includes('from=0'))).toBe(false);
  });

  it('brings the problems of past shifts together, and settles one', async () => {
    const issue = { at: ago(3), from: 'DRIVER' as const, text: 'I forgot my break' };
    server.live = [ended('e1', 'Ali Raza', { issue })];
    server.past = [ended('e2', 'Omar Khan'), server.live[0]];
    const user = openPage();
    await user.click(await screen.findByRole('tab', { name: /Something to check.*Ended/ }));
    await row('Omar Khan');
    await user.click(screen.getByRole('button', { name: 'To check 1' }));
    expect(rowCount()).toBe(1);
    await user.click(await row('Ali Raza'));
    expect(details().getByText('I forgot my break')).toBeInTheDocument();
    await user.click(details().getByRole('button', { name: 'Settled' }));
    const window = await dialog('Settle this problem');
    await user.click(window.getByRole('button', { name: 'Settled' }));
    await waitFor(() =>
      expect(sent()).toEqual([{ what: 'POST /api/customer-shifts/e1/resolve-issue', body: { version: 0 } }]),
    );
  });

  it('says what to do when no customer is billed by the hour', async () => {
    server.customers = [];
    openPage();
    expect(await screen.findByText('An admin can switch it on under Finance, Clients.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ask a driver' })).toBeDisabled();
    // An operator has no such page.
    expect(screen.queryByRole('button', { name: 'Open Clients' })).not.toBeInTheDocument();
    cleanup();

    // Back from Finance, where an admin has just done it.
    server.customers = [{ id: 'dyn', name: 'Dynacare' }];
    openPage();
    expect(await screen.findByText('No shift is running')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ask a driver' })).toBeEnabled();
  });
});
