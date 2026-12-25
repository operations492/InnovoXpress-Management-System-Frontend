import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import {
  api,
  ApiError,
  type InvoiceDetailDto,
  type InvoiceLineDto,
  type InvoicePriceLineDto,
} from '@/lib/api';
import { ToastProvider } from '@/components/Toast';
import { InvoiceDetailPage } from '../InvoiceDetailPage';

/*
 * Dispatch can move an order off Delivered after it was invoiced. The invoice
 * is never changed by that: the job is marked, Approve names it first, and
 * nothing offers to price it again. Every other job works as before.
 */

vi.mock('@/state/AuthProvider', () => ({
  useAuth: () => ({
    user: {
      id: 'u1',
      email: 'someone@innovoxpress.com',
      name: 'Someone',
      role: 'admin',
      active: true,
      driver: null,
    },
    signOut: vi.fn(),
  }),
}));

const MARK = 'No longer Delivered';

function row(
  over: Partial<InvoicePriceLineDto> & Pick<InvoicePriceLineDto, 'key' | 'kind' | 'label'>,
): InvoicePriceLineDto {
  return {
    id: `p-${over.key}`,
    detail: null,
    amount: 0,
    sortOrder: 0,
    editable: true,
    cardAmount: null,
    quotedAmount: null,
    source: null,
    reason: null,
    reasonBy: null,
    ...over,
  };
}

/** A job priced from its quote; `reason` is what makes Approve list a price change. */
function job(
  n: number,
  status: string,
  { reason = null, ...over }: Partial<InvoiceLineDto> & { reason?: string | null } = {},
): InvoiceLineDto {
  return {
    id: `line-${n}`,
    consignment: {
      id: `c${n}`,
      orderNo: `DRZ-20261201-000${n}`,
      clientReference: null,
      status,
      deliveredAt: status === 'DELIVERED' ? '2026-12-01T15:00:00.000Z' : null,
      pickedUpAt: '2026-12-01T13:00:00.000Z',
      date: '2026-12-01T00:00:00.000Z',
      sender: { name: 'Daraz', line1: '1 King St', city: 'Toronto', province: 'ON', postcode: 'M5H 1A1' },
      receiver: { name: `Receiver ${n}`, line1: '2 Queen St', city: 'Mississauga', province: 'ON', postcode: 'L5B 1A1' },
      qty: 1,
      weightLb: 10,
      items: [],
      serviceLevel: null,
    },
    rateCardId: 'card-1',
    rateCard: { id: 'card-1', name: 'Daraz 2026', isGeneric: false },
    rateCardPriced: true,
    rateCardProblem: null,
    cardChanged: false,
    rateTerms: { card: null, quote: null },
    levyPct: 0,
    taxPct: 13,
    cardOnly: false,
    pickedQuoteId: null,
    distanceKm: 25,
    waitMinutes: null,
    pickupWaitMinutes: null,
    deliveryWaitMinutes: null,
    freeWaitMinutes: null,
    chargedWaitMinutes: null,
    baseAmount: 80,
    serviceAmount: 0,
    levyAmount: 0,
    taxAmount: 10.4,
    grandTotal: 90.4,
    ratingNotes: null,
    edited: false,
    priceSource: 'QUOTE',
    quote: { id: `q${n}`, ref: `Q-00000${n}`, version: 1, createdAt: '2026-11-30T12:00:00.000Z', createdBy: 'Sara Khan' },
    quoteNote: null,
    cardLevyPct: null,
    quotedLevyPct: null,
    cardGrandTotal: 107.35,
    quotedGrandTotal: 90.4,
    priceLines: [
      row({ key: 'base', kind: 'BASE', label: 'Base', amount: 80, cardAmount: 95, quotedAmount: 80, source: 'QUOTE', reason }),
    ],
    ...over,
  } as InvoiceLineDto;
}

function invoice(lines: InvoiceLineDto[], over: Partial<InvoiceDetailDto> = {}): InvoiceDetailDto {
  return {
    id: 'inv-1',
    number: 'INV-12',
    client: { id: 'cl1', name: 'Daraz', code: 'DRZ' },
    billTo: { name: 'Daraz', email: null, ccEmails: [], line1: null, line2: null, cityLine: '' },
    billToOverride: null,
    invoiceDate: '2026-12-07T00:00:00.000Z',
    dueDate: '2027-01-06T00:00:00.000Z',
    status: 'OPEN',
    currency: 'CAD',
    taxPct: 13,
    baseTotal: 160,
    serviceTotal: 0,
    levyTotal: 0,
    taxTotal: 20.8,
    grandTotal: 180.8,
    notes: null,
    createdAt: '2026-12-07T15:00:00.000Z',
    createdBy: null,
    approvedBy: null,
    approvedAt: null,
    consignmentCount: lines.length,
    priceChangeCount: 0,
    lines,
    sends: [],
    levyBreakdown: [],
    quoteSummary: {
      quotedJobs: lines.length,
      changedPrices: 0,
      deltaVsCard: -16.95,
      jobsWithoutCardPrice: 0,
      mismatchedQuotes: 0,
    },
    totalQty: lines.length,
    totalWeightLb: 10,
    ...over,
  } as unknown as InvoiceDetailDto;
}

/** Opens the page on these invoices: each read answers the next one, then the last. */
async function open(...reads: InvoiceDetailDto[]) {
  const get = vi.spyOn(api, 'getInvoice');
  reads.slice(0, -1).forEach((r) => get.mockResolvedValueOnce(r));
  get.mockResolvedValue(reads[reads.length - 1]);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
  return get;
}

/** The job's row in the list, found by its receiver (the panel shows the order number too). */
function jobRow(n: number): HTMLElement {
  return within(screen.getAllByRole('table')[0]).getByText(`Receiver ${n}`).closest('tr')!;
}
const panel = () => screen.getByRole('complementary');
const approveButton = () => screen.getByRole('button', { name: /Approve & lock/ });
const picker = () => within(panel()).findByLabelText('Priced from');

beforeEach(() => {
  vi.spyOn(api, 'getOrderQuotes').mockResolvedValue({
    versions: [{ id: 'q1', ref: 'Q-000001', version: 1, isCurrent: true, total: 90.4 }],
  } as unknown as Awaited<ReturnType<typeof api.getOrderQuotes>>);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('InvoiceDetailPage — an order that is no longer Delivered', () => {
  it('marks only the job whose order moved, in the list and in the panel', async () => {
    await open(invoice([job(1, 'DELIVERED'), job(2, 'CANCELLED')]));

    expect(within(jobRow(1)).queryByText(MARK)).toBeNull();
    expect(within(jobRow(2)).getByText(MARK)).toHaveAttribute(
      'title',
      'This order is now Cancelled. Its price is kept as invoiced.',
    );

    // The Delivered job is open first: its panel is as it always was.
    expect(within(panel()).queryByText(MARK)).toBeNull();
    fireEvent.click(jobRow(2));
    expect(within(panel()).getByText(MARK)).toBeInTheDocument();
    expect(
      within(panel()).getByText(
        'This order is now Cancelled, no longer Delivered. Its price is kept as invoiced, so Reprice and the card and quote switches are off.',
      ),
    ).toBeInTheDocument();
  });

  it('marks a plain card-priced job as well, which shows no other chip', async () => {
    await open(
      invoice([job(1, 'AT_DELIVERY', { priceSource: 'CARD', quote: null, cardGrandTotal: null })]),
    );
    expect(within(jobRow(1)).getByText(MARK)).toBeInTheDocument();
  });

  it('turns Reprice, the quote picker and the row switches off, with the reason', async () => {
    const reprice = vi.spyOn(api, 'repriceInvoiceLine');
    const pick = vi.spyOn(api, 'setInvoiceLineQuote');
    await open(invoice([job(1, 'PICKED_UP', { cardChanged: true })]));
    const reason = 'DRZ-20261201-0001 is no longer Delivered. Its price is kept as invoiced.';

    const button = within(panel()).getByRole('button', { name: /Reprice/ });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', reason);
    fireEvent.click(button);

    expect(await picker()).toBeDisabled();
    expect(await picker()).toHaveAttribute('title', reason);

    expect(within(panel()).queryByRole('button', { name: 'Use card price' })).toBeNull();
    expect(within(panel()).queryByRole('button', { name: 'Use quoted price' })).toBeNull();

    // Nobody is told to press a button that is off.
    expect(within(panel()).getByText('The rate card changed after this job was priced.')).toBeInTheDocument();
    expect(reprice).not.toHaveBeenCalled();
    expect(pick).not.toHaveBeenCalled();
  });

  it('leaves the rest of the job alone: it can still be edited by hand and removed', async () => {
    const remove = vi
      .spyOn(api, 'removeInvoiceLine')
      .mockResolvedValue(invoice([]));
    await open(invoice([job(1, 'FAILED')]));

    expect(within(panel()).getByLabelText('Base')).toBeEnabled();
    fireEvent.click(within(panel()).getByTitle('Remove from invoice'));
    await waitFor(() => expect(remove).toHaveBeenCalledWith('inv-1', 'line-1'));
  });

  it('a Delivered job keeps Reprice, the picker and the row switches', async () => {
    const reprice = vi
      .spyOn(api, 'repriceInvoiceLine')
      .mockResolvedValue(invoice([job(1, 'DELIVERED')]));
    await open(invoice([job(1, 'DELIVERED'), job(2, 'CANCELLED')]));

    expect(await picker()).toBeEnabled();
    expect(within(panel()).getByRole('button', { name: 'Use card price' })).toBeEnabled();
    fireEvent.click(within(panel()).getByRole('button', { name: /Reprice/ }));
    await waitFor(() => expect(reprice).toHaveBeenCalledWith('inv-1', 'line-1'));
  });

  it('reads the invoice again when the server refuses because the order has just moved', async () => {
    vi.spyOn(api, 'repriceInvoiceLine').mockRejectedValue(
      new ApiError(409, 'JOB_NOT_DELIVERED', 'DRZ-20261201-0001 is no longer Delivered. Its price is kept as invoiced.'),
    );
    const get = await open(invoice([job(1, 'DELIVERED')]), invoice([job(1, 'AT_PICKUP')]));

    fireEvent.click(within(panel()).getByRole('button', { name: /Reprice/ }));
    expect(await within(panel()).findByText(MARK)).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('does not read it again for any other refusal', async () => {
    vi.spyOn(api, 'repriceInvoiceLine').mockRejectedValue(
      new ApiError(400, 'BAD_REQUEST', 'Its postcode is not valid'),
    );
    const get = await open(invoice([job(1, 'DELIVERED')]));

    fireEvent.click(within(panel()).getByRole('button', { name: /Reprice/ }));
    expect(await screen.findByText('Its postcode is not valid')).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('on an approved invoice the mark stays and only says the price is kept', async () => {
    await open(invoice([job(1, 'UNASSIGNED')], { status: 'APPROVED' }));

    expect(within(jobRow(1)).getByText(MARK)).toBeInTheDocument();
    expect(
      within(panel()).getByText(
        'This order is now Unassigned, no longer Delivered. Its price is kept as invoiced.',
      ),
    ).toBeInTheDocument();
  });
});

describe('InvoiceDetailPage — use card price for all jobs', () => {
  const ask = async () => {
    fireEvent.click(screen.getByRole('button', { name: /Use card price for all jobs/ }));
    return screen.findByRole('dialog', { name: 'Use rate card prices?' });
  };

  it('does not promise a price for a job that is no longer Delivered', async () => {
    await open(invoice([job(1, 'DELIVERED'), job(2, 'CANCELLED')]));
    const dialog = await ask();
    expect(dialog).not.toHaveTextContent('Every job on this invoice');
    expect(dialog).toHaveTextContent('Every Delivered job on this invoice is priced from the rate card');
    expect(dialog).toHaveTextContent('1 job is no longer Delivered and keeps its price.');
  });

  it('says every job while all of them are Delivered', async () => {
    await open(invoice([job(1, 'DELIVERED')]));
    const dialog = await ask();
    expect(dialog).toHaveTextContent('Every job on this invoice is priced from the rate card');
    expect(dialog).not.toHaveTextContent('no longer Delivered');
  });
});

describe('InvoiceDetailPage — approving', () => {
  it('names the jobs no longer Delivered first, and approves only once confirmed', async () => {
    const approve = vi
      .spyOn(api, 'approveInvoice')
      .mockResolvedValue(invoice([job(1, 'DELIVERED')], { status: 'APPROVED' }));
    await open(invoice([job(1, 'DELIVERED'), job(2, 'CANCELLED'), job(3, 'AT_DELIVERY')]));

    fireEvent.click(approveButton());
    const dialog = await screen.findByRole('dialog', { name: 'Approve with jobs no longer Delivered?' });
    expect(
      within(dialog).getByText('2 jobs are no longer Delivered. They stay on the invoice at their prices:'),
    ).toBeInTheDocument();
    expect(within(dialog).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'DRZ-20261201-0002 · now Cancelled · $90.40',
      'DRZ-20261201-0003 · now At Delivery · $90.40',
    ]);
    // No price differs from the card, so nothing is said about it.
    expect(within(dialog).queryByText(/Total vs rate card/)).toBeNull();
    expect(approve).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve invoice' }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith('inv-1'));
  });

  it('reads the invoice again first, so a job moved while the page was open is named', async () => {
    const approve = vi.spyOn(api, 'approveInvoice');
    const get = await open(invoice([job(1, 'DELIVERED')]), invoice([job(1, 'FAILED')]));
    expect(within(jobRow(1)).queryByText(MARK)).toBeNull();

    fireEvent.click(approveButton());
    const dialog = await screen.findByRole('dialog', { name: 'Approve with jobs no longer Delivered?' });
    expect(within(dialog).getByText('DRZ-20261201-0001 · now Failed · $90.40')).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(2);
    expect(approve).not.toHaveBeenCalled();
  });

  it('approves nothing when the invoice cannot be read again', async () => {
    const approve = vi.spyOn(api, 'approveInvoice');
    const get = await open(invoice([job(1, 'DELIVERED')]));
    get.mockRejectedValue(new ApiError(503, 'UNAVAILABLE', 'The server is not answering'));

    fireEvent.click(approveButton());
    expect(await screen.findByText('The server is not answering')).toBeInTheDocument();
    expect(approve).not.toHaveBeenCalled();
    expect(approveButton()).toBeEnabled();
  });

  it('cancelling the warning approves nothing', async () => {
    const approve = vi.spyOn(api, 'approveInvoice');
    await open(invoice([job(1, 'FAILED')]));

    fireEvent.click(approveButton());
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText('1 job is no longer Delivered. It stays on the invoice at its price:'),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(approve).not.toHaveBeenCalled();
  });

  it('shows both warnings when there are price changes too', async () => {
    await open(invoice([job(1, 'DELIVERED', { reason: 'Regular customer' }), job(2, 'CANCELLED')]));

    fireEvent.click(approveButton());
    const dialog = await screen.findByRole('dialog', { name: 'Approve this invoice?' });
    expect(within(dialog).getByText('DRZ-20261201-0002 · now Cancelled · $90.40')).toBeInTheDocument();
    expect(
      within(dialog).getByText('DRZ-20261201-0001 · Base: rate card $95.00 → charged $80.00 — Regular customer'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/Total vs rate card/)).toBeInTheDocument();
  });

  it('price changes alone keep their own warning', async () => {
    await open(invoice([job(1, 'DELIVERED', { reason: 'Regular customer' })]));

    fireEvent.click(approveButton());
    const dialog = await screen.findByRole('dialog', { name: 'Approve with price changes?' });
    expect(within(dialog).queryByText(/no longer Delivered/)).toBeNull();
  });

  it('with nothing to warn about it approves at once, as before', async () => {
    const approve = vi
      .spyOn(api, 'approveInvoice')
      .mockResolvedValue(invoice([job(1, 'DELIVERED')], { status: 'APPROVED' }));
    await open(invoice([job(1, 'DELIVERED')]));

    fireEvent.click(approveButton());
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
