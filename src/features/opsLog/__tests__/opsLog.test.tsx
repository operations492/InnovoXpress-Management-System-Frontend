import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type { ReactElement } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { OpsCancellationDto, OpsNoteDto, OpsNotesResponseDto } from '@/lib/api';
import { OpsLogPanel } from '../OpsLogPanel';
import { OpsLogBanner } from '../OpsLogBanner';

/**
 * The Ops Log console: the panel (composer, filter chips, thread, per-entry
 * close-outs, booking note) and the red cancellation banner.
 *
 * Only the five notes endpoints are mocked; everything else in `@/lib/api`
 * (ApiError, the types) is the real module. Each render gets its own
 * QueryClient so one test's cache never feeds the next.
 */

const apiMock = vi.hoisted(() => ({
  listOpsNotes: vi.fn(),
  addOpsNote: vi.fn(),
  resolveOpsNote: vi.fn(),
  withdrawOpsNote: vi.fn(),
  retractOpsNote: vi.fn(),
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { ...actual.api, ...apiMock } };
});

const CID = 'c1';
const AT = '2026-12-15T14:02:00.000Z';
const NO_ACTIONS = { resolve: false, withdraw: false, retract: false };

function note(over: Partial<OpsNoteDto> & Pick<OpsNoteDto, 'id' | 'body'>): OpsNoteDto {
  return {
    kind: 'NOTE',
    contact: null,
    statusAtWrite: 'ASSIGNED',
    driverAtWrite: { id: 'd1', name: 'Bilal Khan' },
    needsAction: false,
    author: { id: 'u1', name: 'Sara K', role: 'operator' },
    createdAt: AT,
    resolved: null,
    withdrawn: null,
    retracted: null,
    can: NO_ACTIONS,
    ...over,
  };
}

const PLAIN = note({ id: 'n1', body: 'Gate code is 4412' });
const EXCEPTION = note({
  id: 'n2',
  kind: 'EXCEPTION',
  body: 'Receiver closed for lunch',
  needsAction: true,
  can: { resolve: true, withdraw: false, retract: true },
});
const CANCEL = note({
  id: 'n3',
  kind: 'CANCELLATION',
  body: 'Customer no longer needs it',
  contact: { name: 'Ali Raza', channel: 'PHONE' },
  can: { resolve: false, withdraw: true, retract: false },
});
const CUSTOMER_DONE = note({
  id: 'n4',
  kind: 'CUSTOMER',
  body: 'Asked for an ETA',
  needsAction: true,
  resolved: { at: AT, byName: 'Omar J', resolution: 'Sent the ETA by email' },
});
const RETRACTED = note({
  id: 'n5',
  body: 'Wrong order entry',
  retracted: { at: AT, byName: 'Sara K', reason: 'Logged on the wrong order' },
});

const ALL_NOTES = [EXCEPTION, CANCEL, CUSTOMER_DONE, RETRACTED, PLAIN];

const CANCELLATION: OpsCancellationDto = {
  id: 'cx1',
  at: AT,
  byName: 'Sara K',
  statusAtWrite: 'ASSIGNED',
  contactName: 'Ali Raza',
  contactChannel: 'PHONE',
  body: 'Customer no longer needs it',
};

function response(over: Partial<OpsNotesResponseDto> = {}): OpsNotesResponseDto {
  return {
    data: [],
    summary: { total: 0, openActions: 0, cancellation: null },
    bookingNote: null,
    ...over,
  };
}

function renderWithClient(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeAll(() => {
  // Radix's Checkbox measures itself; jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  for (const fn of Object.values(apiMock)) fn.mockReset();
  apiMock.listOpsNotes.mockResolvedValue(response());
  apiMock.addOpsNote.mockImplementation(async (_id: string, input: { body: string }) =>
    note({ id: 'new', body: input.body }),
  );
  apiMock.resolveOpsNote.mockResolvedValue(note({ id: 'n2', body: 'x' }));
  apiMock.withdrawOpsNote.mockResolvedValue(note({ id: 'cx1', body: 'x' }));
  apiMock.retractOpsNote.mockResolvedValue(note({ id: 'n2', body: 'x' }));
});

/* =================================================================== panel */

describe('OpsLogPanel — composer', () => {
  it('keeps "Add to log" disabled while the text is empty or blank', async () => {
    const user = userEvent.setup();
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    await screen.findByText('Nothing logged yet.');

    const add = screen.getByRole('button', { name: 'Add to log' });
    expect(add).toBeDisabled();

    await user.type(screen.getByLabelText('Note text'), '   ');
    expect(add).toBeDisabled();

    await user.type(screen.getByLabelText('Note text'), 'Gate code');
    expect(add).toBeEnabled();
  });

  it('posts a NOTE with the trimmed body and clears the composer', async () => {
    const user = userEvent.setup();
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    await screen.findByText('Nothing logged yet.');

    const textarea = screen.getByLabelText('Note text');
    await user.type(textarea, '  Receiver prefers the side door  ');
    await user.click(screen.getByRole('button', { name: 'Add to log' }));

    await waitFor(() => expect(apiMock.addOpsNote).toHaveBeenCalledTimes(1));
    expect(apiMock.addOpsNote).toHaveBeenCalledWith(
      CID,
      expect.objectContaining({ kind: 'NOTE', body: 'Receiver prefers the side door', needsAction: false }),
    );
    const input = apiMock.addOpsNote.mock.calls[0][1];
    expect(input.contactName).toBeUndefined();
    expect(input.contactChannel).toBeUndefined();
    await waitFor(() => expect(screen.getByLabelText('Note text')).toHaveValue(''));
  });

  it('adds with Ctrl+Enter from the textarea', async () => {
    const user = userEvent.setup();
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    await screen.findByText('Nothing logged yet.');

    await user.type(screen.getByLabelText('Note text'), 'Quick one');
    await user.keyboard('{Control>}{Enter}{/Control}');

    await waitFor(() =>
      expect(apiMock.addOpsNote).toHaveBeenCalledWith(CID, expect.objectContaining({ body: 'Quick one' })),
    );
  });

  it('shows contact fields for a CANCELLATION and requires both name and channel', async () => {
    const user = userEvent.setup();
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    await screen.findByText('Nothing logged yet.');

    expect(screen.queryByLabelText(/Contact name/)).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Type'), 'CANCELLATION');
    const name = screen.getByLabelText('Contact name (required)');
    const channel = screen.getByLabelText('Contact channel (required)');
    const add = screen.getByRole('button', { name: 'Add to log' });

    await user.type(screen.getByLabelText('Cancellation text'), 'Customer cancelled by phone');
    expect(add).toBeDisabled();

    await user.type(name, 'Ali Raza');
    expect(add).toBeDisabled();

    await user.selectOptions(channel, 'PHONE');
    expect(add).toBeEnabled();

    await user.click(add);
    await waitFor(() => expect(apiMock.addOpsNote).toHaveBeenCalledTimes(1));
    expect(apiMock.addOpsNote).toHaveBeenCalledWith(CID, {
      kind: 'CANCELLATION',
      body: 'Customer cancelled by phone',
      contactName: 'Ali Raza',
      contactChannel: 'PHONE',
      needsAction: false,
    });
  });

  it('says that a CANCELLATION sets the order to Cancelled', async () => {
    const user = userEvent.setup();
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    await screen.findByText('Nothing logged yet.');

    expect(screen.queryByText(/sets the order to Cancelled/)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Type'), 'CANCELLATION');
    expect(screen.getByText(/sets the order to Cancelled/)).toBeInTheDocument();
    // Plan, Problem 1, Ops Log: "A cancellation sets Cancelled".
    expect(screen.queryByText(/keeps its status/)).not.toBeInTheDocument();
  });

  it('a CUSTOMER contact shows the contact fields but does not require them', async () => {
    const user = userEvent.setup();
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    await screen.findByText('Nothing logged yet.');

    await user.selectOptions(screen.getByLabelText('Type'), 'CUSTOMER');
    expect(screen.getByLabelText('Contact name')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Customer contact text'), 'Asked for an ETA');
    expect(screen.getByRole('button', { name: 'Add to log' })).toBeEnabled();
  });

  it('forces Needs action on (and locks it) for an EXCEPTION', async () => {
    const user = userEvent.setup();
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    await screen.findByText('Nothing logged yet.');

    const before = screen.getByRole('checkbox', { name: /needs action/i });
    expect(before).not.toBeChecked();
    expect(before).toBeEnabled();

    await user.selectOptions(screen.getByLabelText('Type'), 'EXCEPTION');
    const forced = screen.getByRole('checkbox', { name: /needs action/i });
    expect(forced).toBeChecked();
    expect(forced).toBeDisabled();

    await user.type(screen.getByLabelText('Exception text'), 'Receiver closed');
    await user.click(screen.getByRole('button', { name: 'Add to log' }));
    await waitFor(() =>
      expect(apiMock.addOpsNote).toHaveBeenCalledWith(
        CID,
        expect.objectContaining({ kind: 'EXCEPTION', needsAction: true }),
      ),
    );
  });

  it('shows the server error inline when adding fails', async () => {
    const user = userEvent.setup();
    apiMock.addOpsNote.mockRejectedValueOnce(new Error('A cancellation is already on file.'));
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    await screen.findByText('Nothing logged yet.');

    await user.type(screen.getByLabelText('Note text'), 'Something');
    await user.click(screen.getByRole('button', { name: 'Add to log' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('A cancellation is already on file.');
  });
});

describe('OpsLogPanel — thread', () => {
  beforeEach(() => {
    apiMock.listOpsNotes.mockResolvedValue(
      response({
        data: ALL_NOTES,
        summary: { total: 4, openActions: 1, cancellation: CANCELLATION },
        bookingNote: 'Call 30 min before arrival',
      }),
    );
  });

  const entries = () => within(screen.getByRole('list', { name: 'Ops Log entries' })).getAllByRole('listitem');

  it('narrows the list with the filter chips', async () => {
    const user = userEvent.setup();
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    await screen.findByText('Gate code is 4412');
    expect(apiMock.listOpsNotes).toHaveBeenCalledWith(CID, 'all');

    expect(entries()).toHaveLength(5);

    await user.click(screen.getByRole('button', { name: /^Open actions/ }));
    expect(entries()).toHaveLength(1);
    expect(screen.getByText('Receiver closed for lunch')).toBeInTheDocument();
    expect(screen.queryByText('Gate code is 4412')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Cancellations/ }));
    expect(entries()).toHaveLength(1);
    expect(screen.getByText('Customer no longer needs it')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Exceptions/ }));
    expect(entries()).toHaveLength(1);
    expect(screen.getByText('Receiver closed for lunch')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^All/ }));
    expect(entries()).toHaveLength(5);
    // Filtering is client-side: switching chips costs no request.
    expect(apiMock.listOpsNotes).toHaveBeenCalledTimes(1);
  });

  it('renders a retracted entry struck through with who retracted it and why', async () => {
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    const body = await screen.findByText('Wrong order entry');
    expect(body).toHaveClass('line-through');

    const line = screen.getByText('Logged on the wrong order').closest('p');
    expect(line).toHaveTextContent(/Retracted by Sara K/);

    // A live entry is not struck through.
    expect(screen.getByText('Gate code is 4412')).not.toHaveClass('line-through');
  });

  it('offers only the actions the server allows (can.*)', async () => {
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    await screen.findByText('Gate code is 4412');

    expect(screen.getAllByRole('button', { name: /^Mark done:/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Mark done: Exception by Sara K' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Reinstate:/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Reinstate: Cancellation by Sara K' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Retract:/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Retract: Exception by Sara K' })).toBeInTheDocument();

    const plain = screen.getByText('Gate code is 4412').closest('li') as HTMLElement;
    expect(within(plain).queryAllByRole('button')).toHaveLength(0);
    const done = screen.getByText('Asked for an ETA').closest('li') as HTMLElement;
    expect(within(done).queryAllByRole('button')).toHaveLength(0);
  });

  it('Mark done asks for a reason of at least 3 characters before resolving', async () => {
    const user = userEvent.setup();
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    await screen.findByText('Gate code is 4412');

    await user.click(screen.getByRole('button', { name: 'Mark done: Exception by Sara K' }));
    const reason = screen.getByLabelText('What was done?');
    const form = reason.closest('form') as HTMLElement;
    const confirm = within(form).getByRole('button', { name: 'Mark done' });

    await user.type(reason, 'ok');
    expect(confirm).toBeDisabled();

    await user.type(reason, ' — receiver reopened');
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    await waitFor(() =>
      expect(apiMock.resolveOpsNote).toHaveBeenCalledWith(CID, 'n2', 'ok — receiver reopened'),
    );
  });

  /** What the reason form opened by this button says it will do. */
  async function formText(user: ReturnType<typeof userEvent.setup>, button: string) {
    await user.click(await screen.findByRole('button', { name: button }));
    return (screen.getByRole('textbox', { name: /^Why/ }).closest('form') as HTMLElement).textContent;
  }

  // Plan, "Effect on everything else": Reinstate moves the order back, and Retract does the same.
  it.each([
    ['CANCELLED', 'the order goes back to Picked Up if its driver has the goods, otherwise to Unassigned.'],
    ['FAILED', 'the order stays Failed.'],
    ['ASSIGNED', 'drivers can be assigned again.'],
  ])('says what closing a standing cancellation does to a %s order', async (status, effect) => {
    apiMock.listOpsNotes.mockResolvedValue(
      response({ data: [{ ...CANCEL, can: { resolve: false, withdraw: true, retract: true } }] }),
    );
    const user = userEvent.setup();
    renderWithClient(<OpsLogPanel consignmentId={CID} status={status} />);

    expect(await formText(user, 'Reinstate: Cancellation by Sara K')).toContain(
      `The cancellation stays in the log; ${effect}`,
    );
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await formText(user, 'Retract: Cancellation by Sara K')).toContain(
      `The entry stays in the log, struck through, and stops counting; ${effect}`,
    );
  });

  it('says nothing about the order when the entry does not hold it', async () => {
    const reinstated = { at: AT, byName: 'Omar J', reason: 'Customer called back' };
    apiMock.listOpsNotes.mockResolvedValue(
      response({
        data: [{ ...CANCEL, withdrawn: reinstated, can: { resolve: false, withdraw: false, retract: true } }, EXCEPTION],
      }),
    );
    const user = userEvent.setup();
    renderWithClient(<OpsLogPanel consignmentId={CID} status="CANCELLED" />);

    const plain = 'The entry stays in the log, struck through, and stops counting. At least';
    expect(await formText(user, 'Retract: Cancellation by Sara K')).toContain(plain);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await formText(user, 'Retract: Exception by Sara K')).toContain(plain);
  });

  it('shows the booking note, read-only, under the thread', async () => {
    renderWithClient(<OpsLogPanel consignmentId={CID} status="ASSIGNED" />);
    expect(await screen.findByText('Call 30 min before arrival')).toBeInTheDocument();
    expect(screen.getByText('Booking note (internal)')).toBeInTheDocument();
    expect(screen.getByText('Internal only — never shown to drivers or customers.')).toBeInTheDocument();
  });
});

/* ================================================================== banner */

describe('OpsLogBanner', () => {
  const standing = (statusAtWrite: OpsCancellationDto['statusAtWrite'] = 'ASSIGNED') =>
    apiMock.listOpsNotes.mockResolvedValue(
      response({
        data: [CANCEL],
        summary: { total: 1, openActions: 0, cancellation: { ...CANCELLATION, statusAtWrite } },
      }),
    );

  it('renders nothing when no cancellation stands', async () => {
    const { container } = renderWithClient(
      <OpsLogBanner consignmentId={CID} status="ASSIGNED" driverName="Bilal Khan" onUnassign={vi.fn()} />,
    );
    await waitFor(() => expect(apiMock.listOpsNotes).toHaveBeenCalledWith(CID, 'all'));
    // Let the query settle, then make sure it still rendered nothing.
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(/Cancelled by customer/i)).not.toBeInTheDocument();
  });

  it('ASSIGNED: shows the cancellation and an Unassign driver button that calls onUnassign', async () => {
    standing();
    const user = userEvent.setup();
    const onUnassign = vi.fn().mockResolvedValue(undefined);
    renderWithClient(
      <OpsLogBanner consignmentId={CID} status="ASSIGNED" driverName="Bilal Khan" onUnassign={onUnassign} />,
    );

    const banner = await screen.findByRole('region', { name: 'Cancelled by customer' });
    expect(banner).toHaveTextContent(/Cancelled by customer/i);
    expect(banner).toHaveTextContent(/Sara K/);
    expect(banner).toHaveTextContent(/Requested by Ali Raza \(Phone\): Customer no longer needs it/);

    await user.click(within(banner).getByRole('button', { name: 'Unassign driver' }));
    expect(onUnassign).toHaveBeenCalledTimes(1);
  });

  // Reversed by the plan, Problem 1 ("Change status offers all 10 statuses at any
  // time"): a started job can be taken back now, so the banner says how.
  it('EN_ROUTE_TO_PICKUP: says to call the driver and cancel through Change status, with no Unassign', async () => {
    standing();
    renderWithClient(
      <OpsLogBanner consignmentId={CID} status="EN_ROUTE_TO_PICKUP" driverName="Bilal Khan" onUnassign={vi.fn()} />,
    );

    expect(
      await screen.findByText(/already started — call Bilal Khan, then set it to Cancelled with Change status/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/can't be removed/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unassign driver' })).not.toBeInTheDocument();
  });

  it('CANCELLED: says the order was set to Cancelled and offers Reinstate, not Unassign', async () => {
    standing('ASSIGNED');
    renderWithClient(
      <OpsLogBanner consignmentId={CID} status="CANCELLED" driverName="Bilal Khan" onUnassign={vi.fn()} />,
    );

    const banner = await screen.findByRole('region', { name: 'Cancelled by customer' });
    expect(banner).toHaveTextContent(/Recording this set the order to Cancelled/);
    expect(banner).toHaveTextContent(/No driver can be assigned until it is reinstated/);
    expect(within(banner).getByRole('button', { name: 'Reinstate…' })).toBeInTheDocument();
    // The driver is kept for the record, and the server refuses to unassign one.
    expect(within(banner).queryByRole('button', { name: 'Unassign driver' })).not.toBeInTheDocument();
    expect(banner).not.toHaveTextContent(/is still assigned/);
    // Nobody had set off, so there is no one to call and nothing to return.
    expect(banner).not.toHaveTextContent(/already/);
  });

  it('CANCELLED after the driver set off: still says to call them', async () => {
    standing('EN_ROUTE_TO_PICKUP');
    renderWithClient(<OpsLogBanner consignmentId={CID} status="CANCELLED" driverName="Bilal Khan" />);

    const banner = await screen.findByRole('region', { name: 'Cancelled by customer' });
    expect(banner).toHaveTextContent(/The job had already started — call Bilal Khan\./);
    expect(banner).not.toHaveTextContent(/Change status/);
    expect(banner).not.toHaveTextContent(/return to sender/);
  });

  it('CANCELLED after collection: still says to return the goods', async () => {
    standing('EN_ROUTE_TO_DELIVERY');
    renderWithClient(<OpsLogBanner consignmentId={CID} status="CANCELLED" driverName="Bilal Khan" />);

    const banner = await screen.findByRole('region', { name: 'Cancelled by customer' });
    expect(banner).toHaveTextContent(/Goods already collected — treat as a return to sender/);
  });

  it('Reinstate on a CANCELLED order says where the order goes, and withdraws the cancellation', async () => {
    standing();
    const user = userEvent.setup();
    renderWithClient(<OpsLogBanner consignmentId={CID} status="CANCELLED" driverName={null} />);

    await user.click(await screen.findByRole('button', { name: 'Reinstate…' }));
    expect(
      screen.getByText(/goes back to Picked Up if its driver has the goods, otherwise to Unassigned/),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Why is the order going ahead after all?'), 'Customer called back');
    await user.click(screen.getByRole('button', { name: 'Reinstate order' }));
    await waitFor(() =>
      expect(apiMock.withdrawOpsNote).toHaveBeenCalledWith(CID, 'cx1', 'Customer called back'),
    );
  });

  it('FAILED: points to Change status, and does not promise that Reinstate reopens the order', async () => {
    standing();
    const user = userEvent.setup();
    renderWithClient(<OpsLogBanner consignmentId={CID} status="FAILED" driverName="Bilal Khan" />);

    expect(await screen.findByText(/marked Failed\. Use Change status to restart it/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reinstate…' }));
    expect(screen.getByText(/the order stays Failed/)).toBeInTheDocument();
    expect(screen.queryByText(/drivers can be assigned again/)).not.toBeInTheDocument();
  });

  it('Reinstate blocks a 2-character reason and withdraws the cancellation with a valid one', async () => {
    standing();
    const user = userEvent.setup();
    renderWithClient(
      <OpsLogBanner consignmentId={CID} status="UNASSIGNED" driverName={null} onUnassign={vi.fn()} />,
    );

    await user.click(await screen.findByRole('button', { name: 'Reinstate…' }));
    const reason = screen.getByLabelText('Why is the order going ahead after all?');
    const confirm = screen.getByRole('button', { name: 'Reinstate order' });

    await user.type(reason, 'ok');
    expect(confirm).toBeDisabled();
    await user.type(reason, '{Control>}{Enter}{/Control}');
    expect(apiMock.withdrawOpsNote).not.toHaveBeenCalled();

    await user.clear(reason);
    await user.type(reason, 'Customer called back');
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    await waitFor(() =>
      expect(apiMock.withdrawOpsNote).toHaveBeenCalledWith(CID, 'cx1', 'Customer called back'),
    );
  });
});

/* ================================================================== the order */

describe('what the rest of the screen reads again', () => {
  /** The order view underneath, which shows the status, the driver and the proofs. */
  const readOrder = vi.fn();
  function OrderView() {
    useQuery({ queryKey: ['consignment', CID], queryFn: readOrder });
    return null;
  }

  beforeEach(() => readOrder.mockReset().mockResolvedValue({ status: 'ASSIGNED' }));

  it('recording a cancellation reads the order again, because it sets the status', async () => {
    const user = userEvent.setup();
    renderWithClient(
      <>
        <OrderView />
        <OpsLogPanel consignmentId={CID} status="ASSIGNED" />
      </>,
    );
    await screen.findByText('Nothing logged yet.');
    expect(readOrder).toHaveBeenCalledTimes(1);

    await user.selectOptions(screen.getByLabelText('Type'), 'CANCELLATION');
    await user.type(screen.getByLabelText('Contact name (required)'), 'Ali Raza');
    await user.selectOptions(screen.getByLabelText('Contact channel (required)'), 'PHONE');
    await user.type(screen.getByLabelText('Cancellation text'), 'Customer cancelled');
    await user.click(screen.getByRole('button', { name: 'Add to log' }));

    await waitFor(() => expect(readOrder).toHaveBeenCalledTimes(2));
    // The log itself is read again once, not once per reason to read it.
    expect(apiMock.listOpsNotes).toHaveBeenCalledTimes(2);
  });

  it('reinstating reads the order again, because it reopens it', async () => {
    apiMock.listOpsNotes.mockResolvedValue(
      response({ summary: { total: 1, openActions: 0, cancellation: CANCELLATION } }),
    );
    const user = userEvent.setup();
    renderWithClient(
      <>
        <OrderView />
        <OpsLogBanner consignmentId={CID} status="CANCELLED" driverName={null} />
      </>,
    );

    await user.click(await screen.findByRole('button', { name: 'Reinstate…' }));
    await user.type(screen.getByLabelText('Why is the order going ahead after all?'), 'Customer called back');
    expect(readOrder).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Reinstate order' }));

    await waitFor(() => expect(readOrder).toHaveBeenCalledTimes(2));
  });

  it('an ordinary note leaves the order alone', async () => {
    const user = userEvent.setup();
    renderWithClient(
      <>
        <OrderView />
        <OpsLogPanel consignmentId={CID} status="ASSIGNED" />
      </>,
    );
    await screen.findByText('Nothing logged yet.');

    await user.type(screen.getByLabelText('Note text'), 'Gate code is 4412');
    await user.click(screen.getByRole('button', { name: 'Add to log' }));

    await waitFor(() => expect(apiMock.listOpsNotes).toHaveBeenCalledTimes(2));
    expect(readOrder).toHaveBeenCalledTimes(1);
  });
});
