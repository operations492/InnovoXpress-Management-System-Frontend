import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { clockSeconds } from '@/domain/shifts';
import { DriversPage } from '@/features/drivers/DriversPage';
import { queryClient } from '@/lib/queryClient';

const json = (body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );

const driver = (id: string, name: string, over: object = {}) => ({
  id,
  name,
  code: null,
  mobile: null,
  active: true,
  activeLoad: 0,
  email: null,
  onShift: false,
  shiftStartedAt: null,
  shiftEndedAt: null,
  photoUrl: null,
  loginEmail: `${id}@example.com`,
  inHouse: false,
  defaultPassword: false,
  ...over,
});

const openPage = () =>
  render(
    <AppProviders>
      <DriversPage />
    </AppProviders>,
  );

/** The names in the table, top to bottom. */
const names = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0].querySelector('[title]')?.textContent);

beforeEach(() => queryClient.clear());
afterEach(cleanup);

describe('DriversPage', () => {
  /** What renders whatever the server returns, here an error. */
  it('renders the roster chrome', async () => {
    openPage();
    expect(await screen.findByRole('heading', { name: 'Drivers' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Name, ID, phone or email')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New driver' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(6);
  });

  it('sorts drivers into tabs, filters on the default password, and never offers to delete', async () => {
    const roster = [
      driver('d1', 'Bilal Ahmed', { defaultPassword: true, code: 'manpreetkaurdhillon1' }),
      driver('d2', 'Gone Away', { active: false }),
      driver('d3', 'Zara Khan', { inHouse: true, onShift: true }),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const { pathname } = new URL(String(input), 'http://x');
        if (pathname === '/api/auth/me') {
          const me = { id: 'u1', email: 'op@test.local', name: 'Op', role: 'operator' };
          return json({ user: { ...me, active: true, driver: null } });
        }
        return json(pathname === '/api/drivers' ? { data: roster } : { data: [], meta: {} });
      }),
    );
    const user = userEvent.setup();
    openPage();

    // On shift first, although Z comes last.
    await screen.findByText('Bilal Ahmed');
    expect(names()).toEqual(['Zara Khan', 'Bilal Ahmed']);
    // It does not fit its column, so the whole of it is in the hover text.
    expect(screen.getByText('manpreetkaurdhillon1')).toHaveAttribute('title', 'manpreetkaurdhillon1');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'All2',
      'In-house1',
      'Normal1',
      'On shift1',
      'Off shift1',
      'Inactive1',
    ]);

    await user.click(screen.getByRole('tab', { name: /^Inactive/ }));
    expect(names()).toEqual(['Gone Away']);

    await user.click(screen.getByRole('tab', { name: /^All/ }));
    await user.click(screen.getByRole('button', { name: 'Default password 1' }));
    expect(names()).toEqual(['Bilal Ahmed']);

    await user.click(screen.getByRole('button', { name: 'More for Bilal Ahmed' }));
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove|delete/i })).not.toBeInTheDocument();
  });

  it('marks who has a customer shift open, and leaves the Shift column to their sign-in', async () => {
    const startedAt = new Date().toISOString();
    const shift = (driverId: string, over: object) => ({
      id: `s-${driverId}`,
      client: { id: 'dyn', name: 'Dynacare' },
      driver: { id: driverId, name: driverId, active: true },
      startedAt: null,
      plannedStartAt: null,
      issue: null,
      ...over,
    });
    const shifts = [
      shift('d1', { status: 'RUNNING', startedAt }),
      shift('d2', { status: 'READY', plannedStartAt: '2027-01-05T14:00:00.000Z' }),
      // Over, and only still listed for its problem.
      shift('d3', { status: 'ENDED', startedAt, issue: { at: startedAt, from: 'DRIVER', text: 'x' } }),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const { pathname } = new URL(String(input), 'http://x');
        if (pathname === '/api/auth/me') {
          const me = { id: 'u1', email: 'op@test.local', name: 'Op', role: 'operator' };
          return json({ user: { ...me, active: true, driver: null } });
        }
        if (pathname === '/api/customer-shifts/live') {
          return json({ data: { now: startedAt, shifts, updates: [], toBill: 0 } });
        }
        const roster = [driver('d1', 'Ali'), driver('d2', 'Bo'), driver('d3', 'Cy')];
        return json(pathname === '/api/drivers' ? { data: roster } : { data: [], meta: {} });
      }),
    );
    openPage();

    const tag = await screen.findByText('Dynacare shift');
    expect(tag).toHaveAttribute('title', `Started at ${clockSeconds(startedAt)}`);
    expect(screen.getByText('Dynacare shift, not started')).toHaveAttribute(
      'title',
      'Ready to start. Agreed start: Jan 5, 9:00 AM',
    );
    expect(names()).toEqual(['Ali', 'Bo', 'Cy']);
    expect(screen.getAllByText('Off shift', { selector: 'td *' })).toHaveLength(3);
  });
});
