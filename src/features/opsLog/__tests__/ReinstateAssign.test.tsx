import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '@/lib/api';
import type { OverrideResultDto } from '@/lib/api';
import { ToastProvider } from '@/components/Toast';
import { ReinstateAssignProvider, useReinstateAssign } from '../ReinstateAssignProvider';

/**
 * "Reinstate & assign". A Cancelled order is reopened with its driver by ONE
 * status change; an order that only has a standing cancellation note keeps the
 * older way, withdraw then assign. Which of the two it is comes from a fresh
 * read of the order, because the refusal that opens the window does not say.
 */

const apiMock = vi.hoisted(() => ({
  getConsignment: vi.fn(),
  overrideStatus: vi.fn(),
  listOpsNotes: vi.fn(),
  withdrawOpsNote: vi.fn(),
  assignDriver: vi.fn(),
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { ...actual.api, ...apiMock } };
});

const CID = 'c1';
const DRIVER = 'd9';
const REFUSAL = 'This order is cancelled. Reinstate it to assign a driver.';

const order = (over: Record<string, unknown> = {}) => ({
  id: CID,
  orderNo: 'TCS-20261220-0001',
  status: 'CANCELLED',
  pickedUpAt: null,
  proofs: [],
  ...over,
});

const log = (standing: boolean) => ({
  data: [],
  summary: { total: 0, openActions: 0, cancellation: standing ? { id: 'cx1' } : null },
  bookingNote: null,
});

const result = (over: Partial<OverrideResultDto> = {}): OverrideResultDto => ({
  status: 'ASSIGNED',
  updated: [CID],
  skipped: [],
  failed: [],
  counts: { requested: 1, updated: 1, skipped: 0, failed: 0 },
  ...over,
});

function Opener() {
  const { prompt } = useReinstateAssign();
  return (
    <button onClick={() => prompt({ consignmentId: CID, driverId: DRIVER, message: REFUSAL })}>open</button>
  );
}

/** Opens the window and types the reason; returns what the tests act on. */
async function openWith(reason: string) {
  const user = userEvent.setup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ReinstateAssignProvider>
          <Opener />
        </ReinstateAssignProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'open' }));
  expect(await screen.findByText(REFUSAL)).toBeInTheDocument();
  await user.type(screen.getByRole('textbox'), reason);
  return { user, invalidate, confirm: screen.getByRole('button', { name: 'Reinstate & assign' }) };
}

const windowClosed = () => waitFor(() => expect(screen.queryByText(REFUSAL)).not.toBeInTheDocument());

beforeEach(() => {
  for (const fn of Object.values(apiMock)) fn.mockReset();
  apiMock.getConsignment.mockResolvedValue(order());
  apiMock.overrideStatus.mockResolvedValue(result());
  apiMock.listOpsNotes.mockResolvedValue(log(false));
  apiMock.withdrawOpsNote.mockResolvedValue({});
  apiMock.assignDriver.mockResolvedValue({});
});

describe('Reinstate & assign — a Cancelled order', () => {
  it('reopens it as Assigned with the chosen driver in one call', async () => {
    const { user, confirm, invalidate } = await openWith('  Customer called back  ');
    await user.click(confirm);
    await windowClosed();

    expect(apiMock.overrideStatus).toHaveBeenCalledTimes(1);
    expect(apiMock.overrideStatus).toHaveBeenCalledWith({
      consignmentIds: [CID],
      status: 'ASSIGNED',
      reason: 'Customer called back',
      driverId: DRIVER,
      driverForAll: true,
    });
    // The server closes a standing cancellation in the same move.
    expect(apiMock.withdrawOpsNote).not.toHaveBeenCalled();
    expect(apiMock.assignDriver).not.toHaveBeenCalled();

    const keys = invalidate.mock.calls.map((c) => c[0]?.queryKey?.[0]);
    for (const key of ['consignments', 'consignment', 'consignment-notes', 'drivers', 'routes', 'pod']) {
      expect(keys).toContain(key);
    }
  });

  it.each([
    ['its pickup time is set', { pickedUpAt: '2026-12-20T15:00:00.000Z' }],
    ['it has a pickup proof', { proofs: [{ leg: 'PICKUP', capturedAt: '2026-12-20T15:00:00.000Z' }] }],
  ])('reopens it as Picked Up when %s', async (_why, over) => {
    apiMock.getConsignment.mockResolvedValue(order(over));
    apiMock.overrideStatus.mockResolvedValue(result({ status: 'PICKED_UP' }));
    const { user, confirm } = await openWith('Customer called back');
    await user.click(confirm);
    await windowClosed();

    expect(apiMock.overrideStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'PICKED_UP', driverId: DRIVER, driverForAll: true }),
    );
  });

  it('a delivery proof alone does not count as collected', async () => {
    apiMock.getConsignment.mockResolvedValue(order({ proofs: [{ leg: 'DELIVERY', capturedAt: 'x' }] }));
    const { user, confirm } = await openWith('Customer called back');
    await user.click(confirm);
    await windowClosed();
    expect(apiMock.overrideStatus).toHaveBeenCalledWith(expect.objectContaining({ status: 'ASSIGNED' }));
  });

  it('stays open with the reason when the server refuses the order inside its 200', async () => {
    apiMock.overrideStatus.mockResolvedValue(
      result({
        updated: [],
        failed: [{ id: CID, orderNo: 'TCS-20261220-0001', code: 'CONFLICT', message: 'Bilal Khan is off shift' }],
        counts: { requested: 1, updated: 0, skipped: 0, failed: 1 },
      }),
    );
    const { user, confirm } = await openWith('Customer called back');
    await user.click(confirm);

    expect(await screen.findByRole('alert')).toHaveTextContent('Bilal Khan is off shift');
    expect(screen.getByText(REFUSAL)).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('Customer called back');
    expect(confirm).toBeEnabled();
  });

  it('stays open and changes nothing when the order cannot be read', async () => {
    apiMock.getConsignment.mockRejectedValue(new ApiError(503, 'UNAVAILABLE', 'The server is not answering'));
    const { user, confirm } = await openWith('Customer called back');
    await user.click(confirm);

    expect(await screen.findByRole('alert')).toHaveTextContent('The server is not answering');
    expect(apiMock.overrideStatus).not.toHaveBeenCalled();
    expect(apiMock.withdrawOpsNote).not.toHaveBeenCalled();
    expect(apiMock.assignDriver).not.toHaveBeenCalled();
  });

  it('needs a reason of 3 characters before it does anything', async () => {
    const { user, confirm } = await openWith('ok');
    expect(confirm).toBeDisabled();
    await user.type(screen.getByRole('textbox'), '{Control>}{Enter}{/Control}');
    expect(apiMock.getConsignment).not.toHaveBeenCalled();
    expect(apiMock.overrideStatus).not.toHaveBeenCalled();
  });
});

describe('Reinstate & assign — an order that is not Cancelled', () => {
  beforeEach(() => apiMock.getConsignment.mockResolvedValue(order({ status: 'UNASSIGNED' })));

  it('withdraws the standing cancellation, then assigns', async () => {
    apiMock.listOpsNotes.mockResolvedValue(log(true));
    const { user, confirm } = await openWith('Customer called back');
    await user.click(confirm);
    await windowClosed();

    expect(apiMock.withdrawOpsNote).toHaveBeenCalledWith(CID, 'cx1', 'Customer called back');
    expect(apiMock.assignDriver).toHaveBeenCalledWith(CID, DRIVER);
    expect(apiMock.withdrawOpsNote.mock.invocationCallOrder[0]).toBeLessThan(
      apiMock.assignDriver.mock.invocationCallOrder[0],
    );
    expect(apiMock.overrideStatus).not.toHaveBeenCalled();
  });

  it('only retries the assign when someone has reinstated it since', async () => {
    const { user, confirm } = await openWith('Customer called back');
    await user.click(confirm);
    await windowClosed();
    expect(apiMock.withdrawOpsNote).not.toHaveBeenCalled();
    expect(apiMock.assignDriver).toHaveBeenCalledWith(CID, DRIVER);
  });

  it('says the cancellation was withdrawn when only the assign failed', async () => {
    apiMock.listOpsNotes.mockResolvedValue(log(true));
    apiMock.assignDriver.mockRejectedValue(new ApiError(409, 'CONFLICT', 'Bilal Khan is off shift'));
    const { user, confirm } = await openWith('Customer called back');
    await user.click(confirm);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The cancellation was withdrawn, but the assign failed: Bilal Khan is off shift',
    );
  });
});
