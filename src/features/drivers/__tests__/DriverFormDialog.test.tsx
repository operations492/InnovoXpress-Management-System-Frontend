import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import type { Driver } from '@/domain/driver';
import { DriverFormDialog } from '@/features/drivers/components/DriverFormDialog';
import { queryClient } from '@/lib/queryClient';

/** What the window sends: an External ID may stay empty, and In-house is a switch. */

// No pause between keystrokes: these tests type a lot.
const user = userEvent.setup({ delay: null });

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  );

const BILAL: Driver = {
  id: 'd1',
  name: 'Bilal Ahmed',
  code: 'DRV-002',
  mobile: '+1 416 555 0100',
  active: true,
  activeLoad: 0,
  email: 'bilal@example.com',
  onShift: false,
  shiftStartedAt: null,
  shiftEndedAt: null,
  photoUrl: null,
  loginEmail: 'bilal@example.com',
  inHouse: false,
  defaultPassword: false,
};

/** Every write the window made, as "METHOD path" and its JSON body. */
let writes: Array<{ call: string; body: unknown }>;
const onClose = vi.fn();

async function openDialog(driver: Driver | null) {
  render(
    <AppProviders>
      <DriverFormDialog open driver={driver} onClose={onClose} />
    </AppProviders>,
  );
  return screen.findByRole('dialog');
}

const inHouse = (dialog: HTMLElement) =>
  within(dialog).getByRole('switch', { name: /^In-house driver/ });

/** Everything a new driver needs, so without an External ID. */
async function fillNewDriver(dialog: HTMLElement) {
  const field = (label: RegExp) => within(dialog).getByLabelText(label);
  await user.type(field(/^Name/), 'Imran Khalid');
  await user.type(field(/^Mobile/), '+1 416 555 0134');
  await user.type(field(/^Email/), 'imran@example.com');
  await user.type(field(/^Password/), 'sunny-day-7');
}

async function press(dialog: HTMLElement, name: string) {
  await user.click(within(dialog).getByRole('button', { name }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
  queryClient.clear();
  onClose.mockClear();
  writes = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input), 'http://x');
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        writes.push({ call: `${method} ${pathname}`, body });
      }
      if (pathname === '/api/auth/me') {
        return json({
          user: {
            id: 'u-operator',
            email: 'operator@innovoxpress.com',
            name: 'operator',
            role: 'operator',
            active: true,
            driver: null,
          },
        });
      }
      if (pathname === '/api/users/drivers') {
        return json({ driverId: 'd9', email: 'imran@example.com' }, 201);
      }
      if (pathname === '/api/drivers/d1/documents') {
        return json({ driverId: 'd1', photoUrl: null, idCardUrl: null });
      }
      if (pathname === '/api/drivers/d1') return json(BILAL);
      return json({ data: [], meta: {} });
    }),
  );
});

afterEach(cleanup);

describe('DriverFormDialog', () => {
  it('adds a driver without an External ID and leaves it out', async () => {
    const dialog = await openDialog(null);
    await fillNewDriver(dialog);
    expect(inHouse(dialog)).not.toBeChecked();
    await press(dialog, 'Add driver');

    expect(writes).toEqual([
      {
        call: 'POST /api/users/drivers',
        body: {
          name: 'Imran Khalid',
          mobile: '+1 416 555 0134',
          email: 'imran@example.com',
          password: 'sunny-day-7',
        },
      },
    ]);
  });

  it('sends the in-house switch with a new driver', async () => {
    const dialog = await openDialog(null);
    await fillNewDriver(dialog);
    await user.click(inHouse(dialog));
    await press(dialog, 'Add driver');

    expect(writes).toEqual([
      {
        call: 'POST /api/users/drivers',
        body: expect.objectContaining({ name: 'Imran Khalid', inHouse: true }),
      },
    ]);
  });

  it('sends only the switch when nothing else changed', async () => {
    const dialog = await openDialog(BILAL);
    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await user.click(inHouse(dialog));
    await press(dialog, 'Save changes');

    expect(writes).toEqual([{ call: 'PATCH /api/drivers/d1', body: { inHouse: true } }]);
  });

  it('saves a driver who has no phone, and never empties a phone that is there', async () => {
    let dialog = await openDialog({ ...BILAL, mobile: null });
    await user.click(inHouse(dialog));
    await press(dialog, 'Save changes');
    expect(writes).toEqual([{ call: 'PATCH /api/drivers/d1', body: { inHouse: true } }]);

    cleanup();
    dialog = await openDialog(BILAL);
    await user.clear(within(dialog).getByLabelText(/^Mobile/));
    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('sends null for an External ID that was cleared', async () => {
    const dialog = await openDialog(BILAL);
    await user.clear(within(dialog).getByLabelText(/^External ID/));
    await press(dialog, 'Save changes');

    expect(writes).toEqual([{ call: 'PATCH /api/drivers/d1', body: { code: null } }]);
  });
});
