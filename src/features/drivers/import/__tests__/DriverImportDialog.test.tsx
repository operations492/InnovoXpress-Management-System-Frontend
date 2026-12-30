import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as XLSX from 'xlsx';

import { ApiError, api } from '@/lib/api';
import type { DriverDto, ImportDriverRow, ImportDriversResult } from '@/lib/api';
import { DriverImportDialog } from '../DriverImportDialog';

/*
 * The whole window: a real spreadsheet goes in, and what is checked is the
 * request that would add the drivers and what the operator is told about it.
 */

const driver = (id: string, name: string, code: string, mobile: string, loginEmail: string): DriverDto => ({
  id,
  name,
  code,
  mobile,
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

const ANA = driver('a', 'Ana Reyes', 'DRV-001', '+1 416 555 0101', 'ana@example.com');
const BEN = driver('b', 'Ben Cole', 'DRV-002', '+1 416 555 0102', 'ben@example.com');

const HEAD = ['Display Name', 'Login Name', 'Mobile Number', 'Email Address'];
const NADIA = ['Nadia Stone', 'nadia@company', '2495550122', 'nadia@example.com'];
const OMAR = ['Omar Field', 'omar@company', '2495550133', 'omar@example.com, office@example.com'];
/** Ana with a new phone, and Ben exactly as he is. */
const ANA_ROW = ['Ana Reyes', 'DRV-001@company', '4165550199', 'ana@example.com'];
const BEN_ROW = ['Ben Cole', 'DRV-002@company', '4165550102', 'ben@example.com'];

const NADIA_SENT = { name: 'Nadia Stone', email: 'nadia@example.com', mobile: '2495550122', code: 'nadia' };
const OMAR_SENT = { name: 'Omar Field', email: 'omar@example.com', mobile: '2495550133', code: 'omar' };

function xlsxFile(table: unknown[][]): File {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(table), 'Drivers');
  const data = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  // jsdom's File has no `arrayBuffer`.
  return Object.assign(new File([data], 'drivers.xlsx'), { arrayBuffer: async () => data });
}

/** What the server says when it takes everything. */
const saveAll = async (rows: ImportDriverRow[]): Promise<ImportDriversResult> => {
  const all = rows.map((r, index) => ({ index, id: 'updateId' in r ? r.updateId : `new-${r.email}`, isNew: !('updateId' in r) }));
  const created = all.filter((r) => r.isNew).map(({ index, id }) => ({ index, id }));
  const updated = all.filter((r) => !r.isNew).map(({ index, id }) => ({ index, id }));
  return {
    created,
    updated,
    failed: [],
    counts: { requested: rows.length, created: created.length, updated: updated.length, failed: 0 },
  };
};

const onClose = vi.fn();
const sent = (call: number) => vi.mocked(api.importDrivers).mock.calls[call]![0];
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const line = (name: string) => within(screen.getByText(name).closest('tr')!);
/** The line on top once the rows were sent. */
const result = async (text: string) => {
  const status = await screen.findByRole('status');
  await waitFor(() => expect(status).toHaveTextContent(text));
  return status;
};

async function openMatch(table: unknown[][], inHouse = false) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DriverImportDialog onClose={onClose} />
    </QueryClientProvider>,
  );
  if (inHouse) fireEvent.click(screen.getByRole('switch', { name: /^These are in-house drivers/ }));
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [xlsxFile(table)] } });
  await waitFor(() => expect(button(/Match columns/)).toBeEnabled());
  fireEvent.click(button(/Match columns/));
}

async function openReview(rows: unknown[][], { head = HEAD, inHouse = false } = {}) {
  await openMatch([head, ...rows], inHouse);
  await waitFor(() => expect(button(/^Review/)).toBeEnabled());
  fireEvent.click(button(/^Review/));
}

beforeEach(() => {
  onClose.mockReset();
  vi.spyOn(api, 'listDrivers').mockResolvedValue({ data: [ANA, BEN] });
  vi.spyOn(api, 'importDrivers').mockImplementation(saveAll);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('match, review, save', () => {
  it('adds the new drivers and skips those who are there already', async () => {
    await openReview([NADIA, ANA_ROW, OMAR, BEN_ROW]);

    expect(line('Nadia Stone').getByText('New')).toBeInTheDocument();
    expect(line('Ana Reyes').getByText('+1 416 555 0101')).toBeInTheDocument();
    expect(line('Ana Reyes').getByText('4165550199')).toBeInTheDocument();
    expect(line('Ana Reyes').getByRole('button', { name: 'Skip' })).toHaveAttribute('aria-pressed', 'true');
    expect(line('Ben Cole').getByText('Nothing to change')).toBeInTheDocument();
    expect(screen.getByText(/^2 new drivers will get the default password test1234/)).toBeInTheDocument();

    fireEvent.click(button('Add 2'));
    expect(await screen.findByText('2 added · 0 updated · 2 skipped')).toBeInTheDocument();
    expect(api.importDrivers).toHaveBeenCalledTimes(1);
    expect(sent(0)).toEqual([NADIA_SENT, OMAR_SENT]);
    expect(line('Nadia Stone').getByText('Added')).toBeInTheDocument();
    expect(line('Ana Reyes').getByText('Skipped')).toBeInTheDocument();

    fireEvent.click(button('Done'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('updates a driver when told to, with only what changes', async () => {
    await openReview([NADIA, ANA_ROW, BEN_ROW]);
    fireEvent.click(line('Ana Reyes').getByRole('button', { name: 'Update' }));
    fireEvent.click(button('Add 1, update 1'));

    expect(await screen.findByText('1 added · 1 updated · 1 skipped')).toBeInTheDocument();
    expect(sent(0)).toEqual([NADIA_SENT, { updateId: 'a', mobile: '4165550199' }]);
  });

  it('says who was found: their real sign-in email, and whether they left', async () => {
    vi.mocked(api.listDrivers).mockResolvedValue({ data: [ANA, { ...BEN, active: false }] });
    await openReview([['Ana Reyes', 'DRV-001', '4165550101', 'ana.new@example.com'], BEN_ROW]);
    expect(line('Ana Reyes').getByText('Signs in with ana@example.com')).toBeInTheDocument();
    expect(line('Ana Reyes').queryByText('Inactive')).not.toBeInTheDocument();
    expect(line('Ben Cole').getByText('Inactive')).toBeInTheDocument();
    expect(line('Ben Cole').queryByText(/^Signs in with/)).not.toBeInTheDocument();
  });

  it('adds a new person on a phone somebody else had, and says whose it is', async () => {
    await openReview([['Nadia Stone', 'nadia', '4165550101', 'nadia@example.com']]);
    expect(line('Nadia Stone').getByText('Same phone as Ana Reyes')).toBeInTheDocument();
    fireEvent.click(button('Add 1'));
    await result('1 added');
    expect(sent(0)).toEqual([{ ...NADIA_SENT, mobile: '4165550101' }]);
  });

  it('chooses Update or Skip for all at once', async () => {
    await openReview([ANA_ROW, ['Benjamin Cole', '', '', 'ben@example.com']]);
    expect(button('Nothing to import')).toBeDisabled();
    fireEvent.click(button('Update all'));
    expect(button('Update 2')).toBeEnabled();
    fireEvent.click(button('Skip all'));
    expect(button('Nothing to import')).toBeDisabled();
  });

  it('marks the whole file as in-house, except a row that says no', async () => {
    await openReview(
      [
        [...NADIA, ''],
        [...OMAR, 'No'],
      ],
      { head: [...HEAD, 'In-house'], inHouse: true },
    );
    fireEvent.click(button('Add 2'));
    await screen.findByText(/^2 added/);
    expect(sent(0)).toEqual([
      { ...NADIA_SENT, inHouse: true },
      { ...OMAR_SENT, inHouse: false },
    ]);
  });

  it('sends a password from the file and never shows it', async () => {
    await openMatch([
      [...HEAD, 'Password'],
      [...NADIA, 'plainsecret'],
    ]);
    expect(document.body).not.toHaveTextContent('plainsecret');
    await waitFor(() => expect(button(/^Review/)).toBeEnabled());
    fireEvent.click(button(/^Review/));
    expect(document.body).not.toHaveTextContent('plainsecret');
    expect(screen.queryByText(/default password/)).not.toBeInTheDocument();

    fireEvent.click(button('Add 1'));
    await screen.findByText(/^1 added/);
    expect(sent(0)).toEqual([{ ...NADIA_SENT, password: 'plainsecret' }]);
  });

  it('takes a missing email typed right there', async () => {
    await openReview([['Gita Marsh', 'gita@company', '2495550144', '']]);
    expect(line('Gita Marsh').getByText('Needs fixing')).toBeInTheDocument();
    expect(button('Nothing to import')).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Email for Gita Marsh'), { target: { value: 'gita@example' } });
    expect(line('Gita Marsh').getByText('Email is not valid')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Email for Gita Marsh'), { target: { value: 'Gita@example.com' } });
    expect(line('Gita Marsh').getByText('New')).toBeInTheDocument();

    fireEvent.click(button('Add 1'));
    await screen.findByText(/^1 added/);
    expect(sent(0)).toEqual([{ name: 'Gita Marsh', email: 'gita@example.com', mobile: '2495550144', code: 'gita' }]);
  });

  it('sends 50 rows a request', async () => {
    await openReview(Array.from({ length: 60 }, (_, i) => [`Driver ${i}`, `d${i}`, '', `d${i}@example.com`]));
    fireEvent.click(button('Add 60'));
    await screen.findByText(/^60 added/);
    expect(vi.mocked(api.importDrivers).mock.calls.map(([rows]) => rows.length)).toEqual([50, 10]);
  });
});

describe('when something goes wrong', () => {
  it('keeps the reason of a refused row and sends only that row again', async () => {
    vi.mocked(api.importDrivers).mockResolvedValueOnce({
      created: [{ index: 0, id: 'n1' }],
      updated: [],
      failed: [{ index: 1, code: 'CONFLICT', message: 'omar@example.com is already in use' }],
      counts: { requested: 2, created: 1, updated: 0, failed: 1 },
    });
    await openReview([NADIA, OMAR]);
    fireEvent.click(button('Add 2'));

    // Most of it worked, so only what did not is red.
    const status = await result('1 added · 0 updated · 0 skipped · 1 not added');
    expect(status).toHaveClass('text-success');
    expect(within(status).getByText(/1 not added/)).toHaveClass('text-danger');
    expect(line('Omar Field').getByText('omar@example.com is already in use')).toBeInTheDocument();

    fireEvent.click(button('Retry failed (1)'));
    expect(await screen.findByText('2 added · 0 updated · 0 skipped')).toBeInTheDocument();
    expect(sent(1)).toEqual([OMAR_SENT]);
  });

  it('reads the list again after no clear answer, and retries only who is not there', async () => {
    vi.mocked(api.importDrivers).mockRejectedValueOnce(new ApiError(502, 'REQUEST_FAILED', 'Request failed (502)'));
    await openReview([NADIA, OMAR]);
    // The server had saved Nadia before the answer got lost.
    vi.mocked(api.listDrivers).mockResolvedValue({
      data: [ANA, BEN, driver('n1', 'Nadia Stone', 'nadia', '2495550122', 'nadia@example.com')],
    });
    fireEvent.click(button('Add 2'));

    await result('1 added · 0 updated · 0 skipped · 1 not added');
    expect(line('Nadia Stone').getByText('Added')).toBeInTheDocument();
    expect(screen.getByText(/^Connection or server problem/)).toBeInTheDocument();

    fireEvent.click(button('Retry failed (1)'));
    expect(await screen.findByText('2 added · 0 updated · 0 skipped')).toBeInTheDocument();
    expect(sent(1)).toEqual([OMAR_SENT]);
  });

  it('waits for a login the server is still making, and does not add the driver again', async () => {
    vi.mocked(api.importDrivers).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await openReview([NADIA]);
    const saved = driver('n1', 'Nadia Stone', 'nadia', '2495550122', 'nadia@example.com');
    // The drivers are saved first and their logins after.
    vi.mocked(api.listDrivers).mockResolvedValue({ data: [ANA, BEN, { ...saved, loginEmail: null }] });
    fireEvent.click(button('Add 1'));
    await result('0 added · 0 updated · 0 skipped · 1 not added');
    expect(line('Nadia Stone').getByText(/^Saved, but without a login yet/)).toBeInTheDocument();
    fireEvent.click(button('Retry failed (1)'));
    await waitFor(() => expect(button('Saving…')).toBeDisabled());
    await waitFor(() => expect(button('Retry failed (1)')).toBeEnabled());

    vi.mocked(api.listDrivers).mockResolvedValue({ data: [ANA, BEN, saved] });
    fireEvent.click(button('Retry failed (1)'));
    await result('1 added · 0 updated · 0 skipped');
    expect(api.importDrivers).toHaveBeenCalledTimes(1);
  });

  it('sends nothing again while the list cannot be read', async () => {
    vi.mocked(api.importDrivers).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await openReview([NADIA]);
    vi.mocked(api.listDrivers).mockRejectedValue(new TypeError('Failed to fetch'));
    fireEvent.click(button('Add 1'));
    await result('0 added · 0 updated · 0 skipped · 1 not added');

    const reads = vi.mocked(api.listDrivers).mock.calls.length;
    fireEvent.click(button('Retry failed (1)'));
    await waitFor(() => expect(vi.mocked(api.listDrivers).mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() => expect(button('Retry failed (1)')).toBeEnabled());
    expect(api.importDrivers).toHaveBeenCalledTimes(1);
  });

  it('stops at a refused request and says why', async () => {
    vi.mocked(api.importDrivers).mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'You may not add drivers'));
    await openReview(Array.from({ length: 60 }, (_, i) => [`Driver ${i}`, `d${i}`, '', `d${i}@example.com`]));
    fireEvent.click(button('Add 60'));

    const status = await result('60 not added');
    expect(status).toHaveClass('text-danger');
    expect(status).toHaveTextContent('You may not add drivers');
    expect(api.importDrivers).toHaveBeenCalledTimes(1);
    expect(button('Retry failed (60)')).toBeEnabled();
  });

  it('cannot be sent twice or closed while it is saving', async () => {
    let answer = () => {};
    vi.mocked(api.importDrivers).mockImplementationOnce(
      (rows) => new Promise((resolve) => (answer = () => void saveAll(rows).then(resolve))),
    );
    await openReview([NADIA]);
    const add = button('Add 1');
    fireEvent.click(add);
    fireEvent.click(add);
    expect(await screen.findByText('Saving 1 of 1…')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(api.importDrivers).toHaveBeenCalledTimes(1);

    answer();
    await screen.findByText(/^1 added/);
    fireEvent.click(button('Done'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('refuses a file without column names', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DriverImportDialog onClose={onClose} />
      </QueryClientProvider>,
    );
    const file = xlsxFile([NADIA, OMAR]);
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    expect(await screen.findByText(/^Couldn't find the header row/)).toBeInTheDocument();
    expect(button(/Match columns/)).toBeDisabled();
  });
});
