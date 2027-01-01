import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import {
  api,
  ApiError,
  type InvoiceDetailDto,
  type InvoiceLineDto,
  type InvoiceShiftLineDto,
  type ShiftCandidateDto,
} from '@/lib/api';
import { ToastProvider } from '@/components/Toast';
import { InvoiceDetailPage } from '../InvoiceDetailPage';
import { InvoicesPage } from '../InvoicesPage';
import { invoiceCounts, parseRate, shiftCents } from '../components/invoice-shifts/shiftMoney';

/*
 * Driver shifts on an invoice: the hours are exact to the second, the amount shown while
 * typing is the one the server saves, and an invoice without shifts looks as it always did.
 */

vi.mock('@/state/AuthProvider', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'a@innovoxpress.com', name: 'Admin', role: 'admin', active: true, driver: null },
    signOut: vi.fn(),
  }),
}));

const background = {
  origin: 'DISPATCH' as const,
  approvedBy: 'Sara Khan',
  startTappedAt: '2026-12-04T14:02:13.000Z',
  endTappedAt: '2026-12-04T22:10:18.000Z',
  correction: null,
  issue: null,
};

/** 9:02:13 AM to 5:10:18 PM in Toronto: 8:08:05, 29,285 seconds. */
function candidate(n: number, over: Partial<ShiftCandidateDto> = {}): ShiftCandidateDto {
  return {
    ...background,
    id: `shift-${n}`,
    driver: { id: `d${n}`, name: `Driver ${n}` },
    startedAt: '2026-12-04T14:02:13.000Z',
    endedAt: '2026-12-04T22:10:18.000Z',
    startPoint: { lat: 43.653226, lng: -79.383184 },
    endPoint: null,
    workedSeconds: 29285,
    breakSeconds: 0,
    billedSeconds: 29285,
    amount: 366.06,
    ...over,
  };
}

function shift(n: number, over: Partial<InvoiceShiftLineDto> = {}): InvoiceShiftLineDto {
  return {
    ...candidate(n),
    id: `sl-${n}`,
    shiftId: `shift-${n}`,
    hourlyRate: 45,
    taxPct: 13,
    taxAmount: 47.59,
    grandTotal: 413.65,
    edit: null,
    ...over,
  };
}

const job = (n: number): InvoiceLineDto =>
  ({
    id: `line-${n}`,
    consignment: {
      id: `c${n}`,
      orderNo: `DYN-20261201-000${n}`,
      status: 'DELIVERED',
      deliveredAt: '2026-12-01T15:00:00.000Z',
      sender: { name: 'Lab', line1: '1 King St', city: 'Toronto', province: 'ON', postcode: 'M5H 1A1' },
      receiver: { name: `Receiver ${n}`, line1: '2 Queen St', city: 'Ajax', province: 'ON', postcode: 'L1S 1A1' },
      qty: 1,
      weightLb: 10,
      items: [],
      serviceLevel: null,
    },
    rateCardId: 'card-1',
    rateCard: null,
    rateTerms: { card: null, quote: null },
    levyPct: 0,
    taxPct: 13,
    baseAmount: 80,
    serviceAmount: 0,
    levyAmount: 0,
    taxAmount: 10.4,
    grandTotal: 90.4,
    priceSource: 'CARD',
    quote: null,
    priceLines: [],
  }) as unknown as InvoiceLineDto;

/** The header figures are the sums that the server works out. */
function invoice(
  jobs: InvoiceLineDto[],
  shiftLines: InvoiceShiftLineDto[],
  over: Partial<InvoiceDetailDto> = {},
): InvoiceDetailDto {
  const sum = (list: number[]) => Math.round(list.reduce((a, b) => a + b, 0) * 100) / 100;
  const total = sum([...jobs, ...shiftLines].map((l) => l.grandTotal));
  return {
    id: 'inv-1',
    number: 'INV-12',
    client: { id: 'cl1', name: 'Dynacare', code: 'DYN' },
    billTo: { name: 'Dynacare', email: null, ccEmails: [], line1: null, line2: null, cityLine: '' },
    billToOverride: null,
    invoiceDate: '2026-12-07T00:00:00.000Z',
    dueDate: '2027-01-06T00:00:00.000Z',
    status: 'OPEN',
    currency: 'CAD',
    taxPct: 13,
    baseTotal: sum(jobs.map((l) => l.baseAmount)),
    serviceTotal: 0,
    levyTotal: 0,
    shiftTotal: sum(shiftLines.map((l) => l.amount)),
    taxTotal: sum([...jobs, ...shiftLines].map((l) => l.taxAmount)),
    grandTotal: total,
    totalBeforeDiscount: total,
    notes: null,
    createdAt: '2026-12-07T15:00:00.000Z',
    createdBy: null,
    approvedBy: null,
    approvedAt: null,
    consignmentCount: jobs.length,
    shiftCount: shiftLines.length,
    priceChangeCount: 0,
    lines: jobs,
    shiftLines,
    sends: [],
    levyBreakdown: [],
    quoteSummary: { quotedJobs: 0, changedPrices: 0, deltaVsCard: 0, jobsWithoutCardPrice: 0, mismatchedQuotes: 0 },
    totalQty: jobs.length,
    totalWeightLb: 10 * jobs.length,
    ...over,
  } as InvoiceDetailDto;
}

const toBill = (hourlyRate: number | null, ...data: ShiftCandidateDto[]) =>
  vi.spyOn(api, 'shiftCandidates').mockResolvedValue({ billByHours: hourlyRate !== null, hourlyRate, data });

async function open(inv: InvoiceDetailDto) {
  const get = vi.spyOn(api, 'getInvoice').mockResolvedValue(inv);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const refreshed = vi.spyOn(qc, 'invalidateQueries');
  render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/finance/invoices/inv-1']}>
          <Routes>
            <Route path="/finance/invoices/:invoiceId" element={<InvoiceDetailPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: 'Invoice INV-12' });
  return { get, refreshed };
}

const section = () => screen.getByRole('region', { name: 'Driver shifts' });
const noSection = () => screen.queryByRole('region', { name: 'Driver shifts' });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** A row of the price summary: its label and amount. */
const summary = (label: string) => screen.getByText(label, { selector: 'span' }).parentElement;
const row = (name: string) => within(section()).getByText(name).closest('tr')!;

beforeEach(() => {
  toBill(45);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the amount of a shift', () => {
  it('is rounded once, halves up, exactly as the server does it', () => {
    expect(shiftCents(29_280, 4500)).toBe(36_600);
    expect(shiftCents(29_285, 4500)).toBe(36_606);
    expect(shiftCents(1800, 4501)).toBe(2251); // 2250.5 cents
    expect(shiftCents(1799, 4501)).toBe(2249); // 2249.2…

    for (let seconds = 1; seconds <= 1_209_600; seconds += 7919) {
      for (const cents of [1, 333, 4599, 999_999]) {
        const exact = BigInt(seconds) * BigInt(cents);
        const halfUp = exact / 3600n + ((exact % 3600n) * 2n >= 3600n ? 1n : 0n);
        expect(shiftCents(seconds, cents)).toBe(Number(halfUp));
      }
    }
  });

  it('takes a rate of at most two decimals, above zero', () => {
    expect(['45', '45.5', '45.05', '0.29', ' 45.00 '].map(parseRate)).toEqual([4500, 4550, 4505, 29, 4500]);
    expect(['', '0', '45.005', '-45', '45,50', 'x'].map(parseRate)).toEqual(Array(6).fill(null));
  });
});

describe('an invoice without shifts', () => {
  it('looks as it always did', async () => {
    const asked = toBill(null);
    await open(invoice([job(1), job(2)], []));
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));

    expect(noSection()).toBeNull();
    expect(screen.getByText('Open — jobs can be added')).toBeInTheDocument();
    expect(screen.getByText(/· 2 jobs · created/)).toBeInTheDocument();
    expect(screen.queryByText(/shift/i)).toBeNull();
    expect(summary('Subtotal')).toHaveTextContent('Subtotal$160.00');
    const total = screen.getAllByText('Total', { selector: 'td' })[0].closest('tr')!;
    expect(within(total).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      'Total', '2', '160.00', '0.00', '20.80', '180.80',
    ]);
  });

  it('is never asked about shifts once it is not open', async () => {
    const asked = toBill(45, candidate(1));
    await open(invoice([job(1)], [], { status: 'APPROVED' }));
    expect(asked).not.toHaveBeenCalled();
    expect(noSection()).toBeNull();
  });

  it('with nothing on it says 0 jobs and cannot be approved or sent', async () => {
    toBill(null);
    await open(invoice([], []));
    expect(screen.getByText(/· 0 jobs · created/)).toBeInTheDocument();
    expect(button(/Approve & lock/)).toBeDisabled();
  });

  it('offers the shifts of a customer that has some to bill, also without an hourly rate', async () => {
    toBill(null, candidate(1));
    await open(invoice([job(1)], []));
    expect(await screen.findByText('1 ended shift of Dynacare is not on an invoice yet.')).toBeInTheDocument();
    expect(within(section()).getByText('No driver shifts on this invoice. Press Add shifts.')).toBeInTheDocument();
    expect(screen.getByText('Open — jobs and shifts can be added')).toBeInTheDocument();
  });
});

describe('the driver shifts of an invoice', () => {
  it('shows each one exactly, with its places', async () => {
    await open(invoice([], [shift(1)]));
    expect(within(row('Driver 1')).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      'Dec 4',
      'Driver 1',
      'Sara Khan (asked)',
      '9:02:13 AM43.653226, -79.383184',
      '5:10:18 PMLocation not recorded',
      '8:08:05',
      '0:00:00',
      '8:08:05',
      '$45.00',
      '$366.06',
      'EditRemove',
    ]);
  });

  it('marks corrected times, problems and edited billing, with the details in the tooltip', async () => {
    await open(
      invoice([], [
        shift(1, {
          origin: 'MANUAL',
          approvedBy: null,
          endTappedAt: null,
          correction: { at: '2026-12-05T14:00:00.000Z', by: 'Omar Ali', reason: 'Forgot to end' },
          edit: { at: '2026-12-06T14:00:00.000Z', by: 'Admin', reason: 'Agreed by phone' },
        }),
        shift(2, {
          origin: 'DRIVER',
          issue: { at: '2026-12-05T14:00:00.000Z', from: 'DRIVER', text: 'No parking', resolvedAt: null, resolvedBy: null, resolution: null },
        }),
        shift(3, {
          issue: { at: '2026-12-05T14:00:00.000Z', from: 'DRIVER', text: 'Wrong end', resolvedAt: '2026-12-05T15:00:00.000Z', resolvedBy: 'Omar Ali', resolution: 'Fixed' },
        }),
      ]),
    );
    const one = within(row('Driver 1'));
    expect(one.getByText('added by hand')).toBeInTheDocument();
    expect(one.getByText('Times corrected')).toHaveAttribute(
      'title',
      'Corrected by Omar Ali: Forgot to end\nOn the phone: start 9:02:13 AM, end not pressed',
    );
    expect(one.getByText('Billing edited')).toHaveAttribute('title', 'Changed by Admin: Agreed by phone');
    expect(within(row('Driver 2')).getByText('Sara Khan (approved)')).toBeInTheDocument();
    expect(within(row('Driver 2')).getByText('Problem')).toHaveAttribute('title', 'No parking');
    expect(within(row('Driver 3')).getByText('Problem settled')).toHaveAttribute(
      'title',
      'Wrong end\nSettled by Omar Ali: Fixed',
    );
  });

  it('counts them in the totals, while the jobs table still adds up its own rows', async () => {
    await open(invoice([job(1), job(2)], [shift(1), shift(2)], { discountPct: 10, discountAmount: 100.81, grandTotal: 907.29 }));

    expect(screen.getByText(/· 2 jobs · 2 driver shifts · created/)).toBeInTheDocument();
    expect(summary('Base')).toHaveTextContent('Base$160.00');
    expect(screen.getByText('$732.12', { selector: 'span' })).toBeInTheDocument();
    expect(summary('Subtotal')).toHaveTextContent('Subtotal$892.12');
    expect(summary('Tax 13%')).toHaveTextContent('Tax 13%$115.98');

    const jobs = screen.getAllByText('Total', { selector: 'td' })[0].closest('tr')!;
    expect(within(jobs).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      'Total', '2', '160.00', '0.00', '20.80', '180.80',
    ]);
    const shifts = screen.getByText('Total before tax').closest('tr')!;
    expect(within(shifts).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      'Total before tax', '16:16:10', '0:00:00', '16:16:10', '', '$732.12', '',
    ]);
  });

  it('while closed can be edited only, and approved not at all', async () => {
    await open(invoice([], [shift(1)], { status: 'CLOSED' }));
    expect(button('Edit: Driver 1, Dec 4')).toBeEnabled();
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add shifts' })).toBeNull();

    cleanup();
    await open(invoice([], [shift(1)], { status: 'APPROVED' }));
    expect(within(section()).queryAllByRole('button')).toEqual([]);
  });
});

describe('approving and sending', () => {
  it('works with only shifts, and does not say 0 jobs', async () => {
    const approve = vi
      .spyOn(api, 'approveInvoice')
      .mockResolvedValue(invoice([], [shift(1)], { status: 'APPROVED' }));
    await open(invoice([], [shift(1)]));
    expect(screen.getByText(/· 1 driver shift · created/)).toBeInTheDocument();
    expect(screen.queryByText('Jobs')).toBeNull();

    fireEvent.click(button(/Approve & lock/));
    await waitFor(() => expect(approve).toHaveBeenCalledWith('inv-1'));
    expect(await screen.findByRole('button', { name: 'Un-approve' })).toBeInTheDocument();
    expect(button('Send invoice')).toBeEnabled();
  });

  it('says why it cannot be approved while a shift has no rate', async () => {
    await open(invoice([job(1)], [shift(1, { hourlyRate: null, amount: 0, taxAmount: 0, grandTotal: 0 })]));
    expect(button(/Approve & lock/)).toBeDisabled();
    expect(screen.getByText('Set the rate of every shift to approve')).toBeInTheDocument();
    expect(within(row('Driver 1')).getByText('No rate yet')).toBeInTheDocument();
  });
});

describe('adding shifts', () => {
  it('ticks, adds up and sends the shifts, then shows the invoice that came back', async () => {
    const asked = toBill(45, candidate(1), candidate(2), candidate(3, { breakSeconds: 1800, billedSeconds: 27485, amount: 343.56 }));
    const add = vi
      .spyOn(api, 'addInvoiceShifts')
      .mockResolvedValue(invoice([], [shift(1), shift(3)]));
    const { refreshed } = await open(invoice([], []));

    fireEvent.click(await screen.findByRole('button', { name: 'Add shifts' }));
    const dialog = screen.getByRole('dialog', { name: 'Add driver shifts to this invoice' });
    expect(within(dialog).getByRole('button', { name: 'Add 0 shifts' })).toBeDisabled();
    expect(within(dialog).getAllByText('9:02:13 AM – 5:10:18 PM')).toHaveLength(3);

    fireEvent.click(within(dialog).getByLabelText('Driver 1, Dec 4'));
    fireEvent.click(within(dialog).getByLabelText('Driver 3, Dec 4'));
    expect(within(dialog).getByText('2 selected · 15:46:10 · $709.62 before tax')).toBeInTheDocument();

    const before = asked.mock.calls.length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add 2 shifts' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(add).toHaveBeenCalledWith('inv-1', ['shift-1', 'shift-3']);
    expect(row('Driver 3')).toBeInTheDocument();
    expect(refreshed).toHaveBeenCalledWith({ queryKey: ['shifts'] });
    expect(refreshed).toHaveBeenCalledWith({ queryKey: ['invoices'] });
    await waitFor(() => expect(asked.mock.calls.length).toBeGreaterThan(before));
  });

  it('asks for the chosen days only', async () => {
    const asked = toBill(45, candidate(1));
    await open(invoice([], []));
    fireEvent.click(await screen.findByRole('button', { name: 'Add shifts' }));
    expect(asked).toHaveBeenLastCalledWith({ clientId: 'cl1', from: undefined, to: undefined });

    expect(screen.queryByRole('option', { name: 'Last 24 Hours' })).toBeNull();
    type('Started', 'custom');
    type('From', '2026-12-01');
    type('To', '2026-12-05');
    await waitFor(() =>
      expect(asked).toHaveBeenLastCalledWith({ clientId: 'cl1', from: '2026-12-01', to: '2026-12-05' }),
    );
  });

  it('says it when the customer has no hourly rate, and shows an open problem', async () => {
    toBill(null, candidate(1, {
      amount: 0,
      issue: { at: '2026-12-05T14:00:00.000Z', from: 'DRIVER', text: 'Started at 8', resolvedAt: null, resolvedBy: null, resolution: null },
    }));
    await open(invoice([], []));
    fireEvent.click(await screen.findByRole('button', { name: 'Add shifts' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Dynacare has no hourly rate yet/)).toBeInTheDocument();
    expect(within(dialog).getByText('Started at 8')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByLabelText('Select all 1'));
    expect(within(dialog).getByText('1 selected · 8:08:05')).toBeInTheDocument();
  });

  it('keeps the dialog and reads everything again when the server refuses', async () => {
    toBill(45, candidate(1));
    vi.spyOn(api, 'addInvoiceShifts').mockRejectedValue(
      new ApiError(409, 'CONFLICT', 'A shift of Driver 1 is already on an invoice.'),
    );
    const { get } = await open(invoice([], []));
    fireEvent.click(await screen.findByRole('button', { name: 'Add shifts' }));
    toBill(45);
    fireEvent.click(screen.getByLabelText('Driver 1, Dec 4'));
    fireEvent.click(button('Add 1 shift'));

    expect(await screen.findByText('A shift of Driver 1 is already on an invoice.')).toBeInTheDocument();
    expect(await screen.findByText(/No ended shifts are waiting for an invoice in that range/)).toBeInTheDocument();
    expect(button('Add 0 shifts')).toBeDisabled();
    expect(get).toHaveBeenCalledTimes(2);
  });
});

describe('editing a shift', () => {
  const edit = () => vi.spyOn(api, 'editInvoiceShift').mockResolvedValue(invoice([], [shift(1)]));
  const amount = () => screen.getByText('Amount before tax').parentElement;

  it('shows the new amount while typing and needs a reason', async () => {
    const saved = edit();
    await open(invoice([], [shift(1)]));
    fireEvent.click(button('Edit: Driver 1, Dec 4'));
    expect(button('Save')).toBeDisabled();

    type('Billed hours', '8:15:07');
    type('Rate per hour', '45.55');
    expect(amount()).toHaveTextContent('$375.88'); // 29,707 × 45.55 ÷ 3600 = 375.8760…
    expect(button('Save')).toBeDisabled();

    type('Reason', 'Agreed by phone');
    fireEvent.click(button('Save'));
    await waitFor(() =>
      expect(saved).toHaveBeenCalledWith('inv-1', 'sl-1', {
        billedSeconds: 29_707,
        hourlyRate: 45.55,
        reason: 'Agreed by phone',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('refuses times and rates that are not one', async () => {
    await open(invoice([], [shift(1)]));
    fireEvent.click(button('Edit: Driver 1, Dec 4'));
    type('Reason', 'Agreed by phone');
    type('Billed hours', '8:75');
    expect(screen.getByText('Type it like 8:08:05')).toBeInTheDocument();
    expect(amount()).toHaveTextContent('–');
    type(/^Billed hours/, '400');
    expect(screen.getByText('At most 336 hours')).toBeInTheDocument();
    type(/^Billed hours/, '8');
    type('Rate per hour', '45.005');
    expect(screen.getByText('Type it like 45.00')).toBeInTheDocument();
    expect(button('Save')).toBeDisabled();
  });

  it('fills in a missing rate without a reason, but not new hours with it', async () => {
    const saved = edit();
    await open(invoice([], [shift(1, { hourlyRate: null, amount: 0, taxAmount: 0, grandTotal: 0 })]));
    fireEvent.click(button('Set rate: Driver 1, Dec 4'));
    expect(screen.getByLabelText('Rate per hour')).toHaveFocus();

    type('Billed hours', '8:00:00');
    type('Rate per hour', '45');
    expect(button('Save')).toBeDisabled();
    expect(screen.getByLabelText('Reason')).toBeInTheDocument();

    type('Billed hours', '8:08:05');
    expect(screen.getByLabelText('Reason (optional)')).toBeInTheDocument();
    expect(amount()).toHaveTextContent('$366.06');
    fireEvent.click(button('Save'));
    await waitFor(() => expect(saved).toHaveBeenCalledWith('inv-1', 'sl-1', { hourlyRate: 45 }));
  });
});

describe('a dialog that is open while somebody else locks the invoice', () => {
  const locked = new ApiError(409, 'CONFLICT', 'Invoice INV-12 is approved and locked. Un-approve it first.');

  it.each(['Edit', 'Remove'])('closes when the server refuses: %s', async (what) => {
    vi.spyOn(api, 'editInvoiceShift').mockRejectedValue(locked);
    vi.spyOn(api, 'removeInvoiceShift').mockRejectedValue(locked);
    const { get } = await open(invoice([], [shift(1)]));
    fireEvent.click(button(`${what}: Driver 1, Dec 4`));
    get.mockResolvedValue(invoice([], [shift(1)], { status: 'APPROVED' }));
    if (what === 'Edit') {
      type('Billed hours', '8');
      type('Reason', 'Agreed by phone');
    }
    fireEvent.click(button(what === 'Edit' ? 'Save' : 'Remove shift'));
    expect(await screen.findByText(locked.message)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('removing a shift', () => {
  it('asks first', async () => {
    const remove = vi.spyOn(api, 'removeInvoiceShift').mockResolvedValue(invoice([], []));
    await open(invoice([], [shift(1)]));
    fireEvent.click(button('Remove: Driver 1, Dec 4'));
    const dialog = screen.getByRole('dialog', { name: 'Remove this shift?' });
    expect(dialog).toHaveTextContent('Driver 1, Dec 4, 8:08:05.');
    expect(remove).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove shift' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith('inv-1', 'sl-1'));
    expect(await screen.findByText(/No driver shifts on this invoice/)).toBeInTheDocument();
  });
});

describe('the invoice list', () => {
  it('counts what is on an invoice', () => {
    expect(invoiceCounts(0, 0)).toBe('0 jobs');
    expect(invoiceCounts(1, 0)).toBe('1 job');
    expect(invoiceCounts(2, 1)).toBe('2 jobs · 1 driver shift');
    expect(invoiceCounts(0, 3)).toBe('3 driver shifts');
  });

  it('shows the shifts of an invoice and what they come to', async () => {
    vi.spyOn(api, 'listClients').mockResolvedValue([]);
    vi.spyOn(api, 'listInvoices').mockResolvedValue([
      invoice([], [shift(1)]),
      invoice([job(1)], [], { id: 'inv-2', number: 'INV-13' }),
    ]);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <MemoryRouter>
            <InvoicesPage />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('1 driver shift ($366.06)')).toBeInTheDocument();
    expect(screen.getByText('1 job')).toBeInTheDocument();
  });
});
