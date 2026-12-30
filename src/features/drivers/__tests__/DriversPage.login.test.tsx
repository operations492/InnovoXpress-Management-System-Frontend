import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { DriversPage } from '@/features/drivers/DriversPage';
import { queryClient } from '@/lib/queryClient';

/**
 * Dispatch types a driver's app email and password. Operators and admins get the
 * same page: the server refuses neither of them anything on it.
 */

// No pause between keystrokes: these tests type a lot.
const user = userEvent.setup({ delay: null });

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  );

const refuse = (status: number, code: string, message: string) => () =>
  json({ error: { code, message } }, status);

const driver = (id: string, name: string, code: string, loginEmail: string | null) => ({
  id,
  name,
  code,
  mobile: '+1 416 555 0100',
  active: true,
  activeLoad: 0,
  email: loginEmail,
  onShift: false,
  shiftStartedAt: null,
  shiftEndedAt: null,
  photoUrl: null,
  loginEmail,
  inHouse: false,
  defaultPassword: false,
});

const BILAL = driver('d1', 'Bilal Ahmed', 'DRV-002', 'bilal@example.com');
const HAMZA = driver('d2', 'Hamza Sheikh', 'DRV-004', null);

let roster: Array<ReturnType<typeof driver>>;
let addReply: () => Promise<Response>;
let passwordReply: () => Promise<Response>;
let uploadReply: () => Promise<Response>;
/** Every write the page made, as "METHOD path" and its JSON body. */
let writes: Array<{ call: string; body: unknown }>;

function openPage(role: 'admin' | 'operator') {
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
            id: `u-${role}`,
            email: `${role}@innovoxpress.com`,
            name: role,
            role,
            active: true,
            driver: null,
          },
        });
      }
      if (pathname === '/api/users/drivers' && method === 'POST') return addReply();
      if (/^\/api\/users\/drivers\/[^/]+\/password$/.test(pathname)) return passwordReply();
      if (/^\/api\/drivers\/[^/]+\/documents\/(photo|id-card)$/.test(pathname)) return uploadReply();
      if (/^\/api\/drivers\/[^/]+\/documents$/.test(pathname)) {
        return json({ driverId: 'd1', photoUrl: null, idCardUrl: null });
      }
      if (pathname === '/api/drivers') return json({ data: roster });
      return json({ data: [], meta: {} });
    }),
  );
  render(
    <AppProviders>
      <DriversPage />
    </AppProviders>,
  );
}

const rowOf = async (name: string) =>
  (await screen.findByText(name)).closest('tr') as HTMLTableRowElement;

const press = async (scope: HTMLElement, name: string) =>
  user.click(within(scope).getByRole('button', { name }));

async function openNewDriver() {
  await user.click(await screen.findByRole('button', { name: 'New driver' }));
  return screen.findByRole('dialog');
}

async function openSetPassword(name: string) {
  await press(await rowOf(name), 'Set password');
  return screen.findByRole('dialog');
}

async function fillNewDriver(dialog: HTMLElement, password = 'sunny-day-7') {
  const field = (label: RegExp) => within(dialog).getByLabelText(label);
  await user.type(field(/^Name/), 'Imran Khalid');
  await user.type(field(/^External ID/), 'DRV-009');
  await user.type(field(/^Mobile/), '+1 416 555 0134');
  await user.type(field(/^Email/), '  Imran@Example.com ');
  await user.type(field(/^Password/), password);
}

beforeEach(() => {
  queryClient.clear();
  roster = [BILAL, HAMZA];
  writes = [];
  addReply = () => json({ driverId: 'd9', email: 'imran@example.com' }, 201);
  passwordReply = () => json({ driverId: 'd1', email: 'bilal@example.com' });
  uploadReply = refuse(500, 'INTERNAL', 'Storage is down');
});

afterEach(cleanup);

describe('Drivers page, as an operator', () => {
  it('offers New driver, Edit, Set password and Deactivate, and no way to delete a driver', async () => {
    openPage('operator');
    const row = await rowOf('Bilal Ahmed');

    expect(screen.getByRole('button', { name: 'New driver' })).toBeInTheDocument();
    expect(within(row).getAllByRole('button')).toEqual(
      ['Edit', 'Set password', 'More for Bilal Ahmed'].map((name) =>
        within(row).getByRole('button', { name }),
      ),
    );
    await press(row, 'More for Bilal Ahmed');
    expect(await screen.findByText('Deactivate')).toBeInTheDocument();
    expect(screen.queryByText(/^(Remove|Delete)/)).not.toBeInTheDocument();
  });

  it('adds a driver with the typed login, then closes the window', async () => {
    openPage('operator');
    const dialog = await openNewDriver();
    expect(within(dialog).getByText('Driver photo')).toBeInTheDocument();

    await fillNewDriver(dialog);
    await press(dialog, 'Add driver');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(writes).toEqual([
      {
        call: 'POST /api/users/drivers',
        body: {
          name: 'Imran Khalid',
          code: 'DRV-009',
          mobile: '+1 416 555 0134',
          email: 'imran@example.com',
          password: 'sunny-day-7',
        },
      },
    ]);
  });

  it('shows the password while typing, with Hide', async () => {
    openPage('operator');
    const dialog = await openNewDriver();
    const field = within(dialog).getByLabelText(/^Password/);
    expect(field).toHaveAttribute('type', 'text');

    await press(dialog, 'Hide');
    expect(field).toHaveAttribute('type', 'password');
  });

  it('explains a short password in the window and sends nothing', async () => {
    openPage('operator');
    const dialog = await openNewDriver();
    await fillNewDriver(dialog, 'seven77');
    await press(dialog, 'Add driver');

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Password must be at least 8 characters',
    );
    expect(writes).toEqual([]);
  });

  it("shows the server's reason when the email is taken, keeping what was typed", async () => {
    addReply = refuse(409, 'CONFLICT', 'That email already has an account');
    openPage('operator');
    const dialog = await openNewDriver();
    await fillNewDriver(dialog);
    await press(dialog, 'Add driver');

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'That email already has an account',
    );
    expect(within(dialog).getByLabelText(/^Name/)).toHaveValue('Imran Khalid');
    expect(within(dialog).getByLabelText(/^Password/)).toHaveValue('sunny-day-7');
    expect(within(dialog).getByRole('button', { name: 'Add driver' })).toBeEnabled();
  });

  it('sets a password for a driver who has a login, without sending an email', async () => {
    openPage('operator');
    const dialog = await openSetPassword('Bilal Ahmed');
    expect(within(dialog).getByText('bilal@example.com')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/^Email/)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/This signs the driver out of the app/)).toBeInTheDocument();

    // Never trimmed: the phone sends exactly what the driver types.
    await user.type(within(dialog).getByLabelText(/^New password/), ' new secret ');
    await press(dialog, 'Set password');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(writes).toEqual([
      { call: 'POST /api/users/drivers/d1/password', body: { password: ' new secret ' } },
    ]);
  });

  it('asks for the email too when the driver has no login', async () => {
    openPage('operator');
    const dialog = await openSetPassword('Hamza Sheikh');
    const submit = within(dialog).getByRole('button', { name: 'Set password' });

    await user.type(within(dialog).getByLabelText(/^New password/), 'sunny-day-7');
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/^Email/), 'Hamza@Example.com');
    await user.click(submit);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(writes).toEqual([
      {
        call: 'POST /api/users/drivers/d2/password',
        body: { email: 'hamza@example.com', password: 'sunny-day-7' },
      },
    ]);
  });

  it('stays open with the reason when the login belongs to staff', async () => {
    const message = 'This login belongs to a staff account. An admin can change it on the Users page.';
    passwordReply = refuse(403, 'FORBIDDEN', message);
    openPage('operator');
    const dialog = await openSetPassword('Bilal Ahmed');
    await user.type(within(dialog).getByLabelText(/^New password/), 'sunny-day-7');
    await press(dialog, 'Set password');

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('follows the roster when someone else created the login meanwhile', async () => {
    openPage('operator');
    const dialog = await openSetPassword('Hamza Sheikh');
    await user.type(within(dialog).getByLabelText(/^Email/), 'wrong@example.com');
    await user.type(within(dialog).getByLabelText(/^New password/), 'sunny-day-7');

    roster = [BILAL, { ...HAMZA, loginEmail: 'hamza@example.com' }];
    passwordReply = refuse(409, 'CONFLICT', 'This driver already signs in as hamza@example.com');
    await press(dialog, 'Set password');

    expect(await within(dialog).findByText('hamza@example.com')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/^Email/)).not.toBeInTheDocument();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('already signs in as');
  });

  it('still shows the reason when the driver has been removed meanwhile', async () => {
    openPage('operator');
    const dialog = await openSetPassword('Bilal Ahmed');
    await user.type(within(dialog).getByLabelText(/^New password/), 'sunny-day-7');

    roster = [HAMZA];
    passwordReply = refuse(404, 'NOT_FOUND', 'Driver not found');
    await press(dialog, 'Set password');

    // Once the roster has been read again and the row is gone.
    await waitFor(() => expect(screen.queryByText('DRV-002')).not.toBeInTheDocument());
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent(
      'Driver not found',
    );
  });

  it('does not report success when an older server set a password of its own', async () => {
    // What POST /password answered before passwords were typed: the one sent is ignored.
    passwordReply = () => json({ email: 'bilal@example.com', password: 'made-by-server' });
    openPage('operator');
    const dialog = await openSetPassword('Bilal Ahmed');
    await user.type(within(dialog).getByLabelText(/^New password/), 'sunny-day-7');
    await press(dialog, 'Set password');

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The server is still being updated and set a different password',
    );
    expect(screen.queryByText('New password set for Bilal Ahmed')).not.toBeInTheDocument();
  });

  describe('a save that finishes after its window was closed', () => {
    it("leaves another driver's Set password window open", async () => {
      let finish = (_r: Response) => {};
      passwordReply = () => new Promise((resolve) => (finish = resolve));
      openPage('operator');
      const first = await openSetPassword('Bilal Ahmed');
      await user.type(within(first).getByLabelText(/^New password/), 'sunny-day-7');
      await press(first, 'Set password');
      await press(first, 'Cancel');

      const second = await openSetPassword('Hamza Sheikh');
      await user.type(within(second).getByLabelText(/^New password/), 'half-typed');
      finish(await json({ driverId: 'd1', email: 'bilal@example.com' }));

      expect(await screen.findByText('New password set for Bilal Ahmed')).toBeInTheDocument();
      expect(within(second).getByLabelText(/^New password/)).toHaveValue('half-typed');
      expect(second).toBeInTheDocument();
    });

    it('leaves the same driver open when Set password was pressed again', async () => {
      let finish = (_r: Response) => {};
      passwordReply = () => new Promise((resolve) => (finish = resolve));
      openPage('operator');
      const first = await openSetPassword('Bilal Ahmed');
      await user.type(within(first).getByLabelText(/^New password/), 'sunny-day-7');
      await press(first, 'Set password');
      await press(first, 'Cancel');

      const second = await openSetPassword('Bilal Ahmed');
      await user.type(within(second).getByLabelText(/^New password/), 'half-typed');
      finish(await json({ driverId: 'd1', email: 'bilal@example.com' }));

      expect(await screen.findByText('New password set for Bilal Ahmed')).toBeInTheDocument();
      expect(second).toBeInTheDocument();
    });

    it('leaves a New driver window opened since', async () => {
      let finish = (_r: Response) => {};
      addReply = () => new Promise((resolve) => (finish = resolve));
      openPage('operator');
      const first = await openNewDriver();
      await fillNewDriver(first);
      await press(first, 'Add driver');
      await press(first, 'Cancel');

      const second = await openNewDriver();
      await user.type(within(second).getByLabelText(/^Name/), 'Next Driver');
      finish(await json({ driverId: 'd9', email: 'imran@example.com' }, 201));

      expect(await screen.findByText(/Imran Khalid added/)).toBeInTheDocument();
      expect(second).toBeInTheDocument();
      expect(within(second).getByLabelText(/^Name/)).toHaveValue('Next Driver');
    });
  });

  it("stops typing at the server's length limits", async () => {
    openPage('operator');
    const dialog = await openNewDriver();
    for (const [label, max] of [
      [/^Name/, 120],
      [/^External ID/, 20],
      [/^Mobile/, 40],
    ] as const) {
      const field = within(dialog).getByLabelText(label);
      await user.click(field);
      await user.paste('9'.repeat(max + 1));
      expect(field).toHaveValue('9'.repeat(max));
    }
  });

  it('does not keep a typed password in memory once it is sent', async () => {
    openPage('operator');
    const dialog = await openSetPassword('Bilal Ahmed');
    await user.type(within(dialog).getByLabelText(/^New password/), 'sunny-day-7');
    await press(dialog, 'Set password');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await waitFor(() => {
      const kept = queryClient.getMutationCache().getAll();
      expect(JSON.stringify(kept.map((m) => m.state.variables))).not.toContain('sunny-day-7');
    });
  });
});

describe('Drivers page, as an admin', () => {
  it('has the same actions, and Edit shows the email but no password', async () => {
    openPage('admin');
    const row = await rowOf('Bilal Ahmed');
    expect(screen.getByRole('button', { name: 'New driver' })).toBeInTheDocument();
    for (const name of ['Edit', 'Set password', 'More for Bilal Ahmed']) {
      expect(within(row).getByRole('button', { name })).toBeInTheDocument();
    }

    await press(row, 'Edit');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('bilal@example.com')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/^Password/)).not.toBeInTheDocument();
    expect(within(dialog).getByText('Driver photo')).toBeInTheDocument();
  });

  it('stays open on the new driver when a photo did not upload', async () => {
    // jsdom has neither; the staged photo's preview uses both.
    URL.createObjectURL = () => 'blob:photo';
    URL.revokeObjectURL = () => {};
    openPage('admin');
    const dialog = await openNewDriver();
    await fillNewDriver(dialog);
    const png = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])],
      'face.png',
      { type: 'image/png' },
    );
    await user.upload(
      dialog.querySelectorAll<HTMLInputElement>('input[type="file"]')[0]!,
      png,
    );
    await within(dialog).findByText('Uploads when you add the driver.');
    await press(dialog, 'Add driver');

    expect(await screen.findByText('Edit Imran Khalid')).toBeInTheDocument();
    expect(await within(dialog).findByRole('button', { name: 'Save changes' })).toBeEnabled();
    expect(within(dialog).getByText('imran@example.com')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/^Password/)).not.toBeInTheDocument();
  });
});
