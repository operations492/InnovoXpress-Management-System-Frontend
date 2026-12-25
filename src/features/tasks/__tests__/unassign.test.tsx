import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import { api } from '@/lib/api';
import type { OverrideResultDto } from '@/lib/api';
import { makeTask } from '@/test/factory';
import { ChangeStatusModal } from '../components/ChangeStatusModal';

/**
 * Taking the driver off from the status window. Plan, Problem 1: "Change status
 * offers all 10 statuses at any time" and asks for a reason, so Unassigned is one
 * of them, not a separate "remove X" choice offered only while Assigned.
 */

const assigned = makeTask({
  id: 't1',
  orderNo: 'DRZ-1',
  status: 'ASSIGNED',
  driver: 'Bilal',
  driverId: 'd1',
  driverAssigned: true,
});

const answer = (extra: Partial<OverrideResultDto> = {}): OverrideResultDto => ({
  status: 'UNASSIGNED',
  updated: ['t1'],
  skipped: [],
  failed: [],
  counts: { requested: 1, updated: 1, skipped: 0, failed: 0 },
  ...extra,
});

function open(onClose = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <ChangeStatusModal open tasks={[assigned]} onClose={onClose} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return onClose;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, 'listDrivers').mockResolvedValue({ data: [] });
});

describe('ChangeStatusModal: unassign', () => {
  it('says who will be taken off, and only once Unassigned is chosen', async () => {
    open();
    expect(screen.queryByText(/taken off/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: 'Unassigned' }));

    expect(screen.getByText('Bilal will be taken off this order.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('sends Unassigned with the reason and no driver, then closes', async () => {
    const send = vi.spyOn(api, 'overrideStatus').mockResolvedValue(answer());
    const onClose = open();

    await userEvent.click(screen.getByRole('radio', { name: 'Unassigned' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Reason' }), 'Wrong driver');
    await userEvent.click(screen.getByRole('button', { name: 'Change to Unassigned' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledExactlyOnceWith({
      consignmentIds: ['t1'],
      status: 'UNASSIGNED',
      reason: 'Wrong driver',
    });
  });

  it('keeps the window open and shows the refusal when the server says no', async () => {
    const message = 'Could not change this order';
    vi.spyOn(api, 'overrideStatus').mockResolvedValue(
      answer({
        updated: [],
        failed: [{ id: 't1', orderNo: 'DRZ-1', code: 'INTERNAL', message }],
        counts: { requested: 1, updated: 0, skipped: 0, failed: 1 },
      }),
    );
    const onClose = open();

    await userEvent.click(screen.getByRole('radio', { name: 'Unassigned' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Reason' }), 'Wrong driver');
    await userEvent.click(screen.getByRole('button', { name: 'Change to Unassigned' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(`This order was not changed: ${message}`);
    expect(onClose).not.toHaveBeenCalled();
  });
});
