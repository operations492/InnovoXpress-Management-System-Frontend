import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { api, type ConsignmentDto, type InvoiceLineDto, type TimelineDto } from '@/lib/api';
import { JobDetailsTab } from '../components/invoice-panel/JobDetailsTab';

/*
 * The Waiting table explains the minutes that were billed, so its two times must
 * be the ones the server counts between: the last arrival before the current
 * proof, and that proof. An order can be moved back, driven again, or marked
 * delivered by dispatch without a proof.
 */

/** 2026-12-01, in Toronto (UTC-5). */
const at = (clock: string) => `2026-12-01T${clock}:00.000-05:00`;

function step(clock: string, toStatus: string, over: Partial<TimelineDto> = {}): TimelineDto {
  return {
    id: `${clock}-${toStatus}`,
    fromStatus: 'ASSIGNED',
    toStatus,
    fromStatusLabel: 'Assigned',
    toStatusLabel: toStatus,
    driver: { id: 'd1', name: 'Bilal Khan', code: 'D1' },
    actorEmail: 'driver@test.local',
    note: null,
    recordedAt: at(clock),
    ...over,
  } as TimelineDto;
}

function renderJob(
  detail: Pick<ConsignmentDto, 'timeline' | 'proofs'>,
  minutes: Pick<InvoiceLineDto, 'pickupWaitMinutes' | 'deliveryWaitMinutes'>,
) {
  vi.spyOn(api, 'getPod').mockResolvedValue({ proof: [] });
  vi.spyOn(api, 'getConsignment').mockResolvedValue({
    id: 'c1',
    orderNo: 'DRZ-20261201-0001',
    // Dispatch can set these by hand, so they never stand in for a proof.
    pickedUpAt: at('19:00'),
    deliveredAt: at('20:00'),
    sender: { name: 'Daraz', line1: '1 King St', city: 'Toronto', province: 'ON', postcode: 'M5H 1A1' },
    receiver: { name: 'Ali', line1: '2 Queen St', city: 'Mississauga', province: 'ON', postcode: 'L5B 1A1' },
    pickupAfter: at('08:00'),
    pickupBefore: at('12:00'),
    deliverAfter: at('08:00'),
    deliverBefore: at('21:00'),
    createdAt: at('07:00'),
    priority: 'NORMAL',
    taskType: 'PICKUP_AND_DELIVERY',
    additionalServices: [],
    items: [],
    totals: { totalQty: 1, totalWeightLb: 0, totalCubic: 0 },
    ...detail,
  } as unknown as ConsignmentDto);

  const line = {
    id: 'line-1',
    consignment: {
      id: 'c1',
      orderNo: 'DRZ-20261201-0001',
      status: 'DELIVERED',
      pickedUpAt: at('19:00'),
      deliveredAt: at('20:00'),
      sender: { name: 'Daraz', line1: '1 King St', city: 'Toronto', province: 'ON', postcode: 'M5H 1A1' },
      receiver: { name: 'Ali', line1: '2 Queen St', city: 'Mississauga', province: 'ON', postcode: 'L5B 1A1' },
      items: [],
    },
    waitMinutes: null,
    freeWaitMinutes: null,
    chargedWaitMinutes: null,
    ...minutes,
  } as unknown as InvoiceLineDto;

  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <JobDetailsTab line={line} />
    </QueryClientProvider>,
  );
}

const waitRow = (stop: 'Pickup' | 'Delivery') =>
  within(screen.getAllByRole('table')[0]).getByRole('cell', { name: stop }).closest('tr') as HTMLElement;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('JobDetailsTab: waiting', () => {
  it('runs from the arrival to the proof', async () => {
    renderJob(
      {
        timeline: [step('10:00', 'AT_PICKUP'), step('10:20', 'PICKED_UP'), step('14:00', 'AT_DELIVERY')],
        proofs: [
          { leg: 'PICKUP', capturedAt: at('10:20') },
          { leg: 'DELIVERY', capturedAt: at('14:05') },
        ],
      },
      { pickupWaitMinutes: 20, deliveryWaitMinutes: 5 },
    );
    await waitFor(() => expect(waitRow('Pickup')).toHaveTextContent('10:00:00 → 10:20:00 AM'));
    expect(waitRow('Delivery')).toHaveTextContent('2:00:00 → 2:05:00 PM');
  });

  it('counts the second visit of an order that was moved back, not the first', async () => {
    renderJob(
      {
        timeline: [
          step('09:00', 'AT_DELIVERY'),
          step('09:30', 'ASSIGNED', { isOverride: true }),
          step('15:00', 'AT_DELIVERY'),
          // After the proof: another correction, which is not this wait's start.
          step('18:00', 'AT_DELIVERY', { isOverride: true }),
        ],
        proofs: [{ leg: 'DELIVERY', capturedAt: at('15:10') }],
      },
      { pickupWaitMinutes: 0, deliveryWaitMinutes: 10 },
    );
    await waitFor(() => expect(waitRow('Delivery')).toHaveTextContent('3:00:00 → 3:10:00 PM'));
  });

  it('shows no start when the order was moved back and never arrived again', async () => {
    renderJob(
      {
        timeline: [step('09:00', 'AT_DELIVERY'), step('09:30', 'ASSIGNED', { isOverride: true })],
        proofs: [{ leg: 'DELIVERY', capturedAt: at('15:10') }],
      },
      { pickupWaitMinutes: 0, deliveryWaitMinutes: null },
    );
    await waitFor(() => expect(waitRow('Delivery')).toHaveTextContent('— → 3:10:00 PM'));
  });

  it('says there is no proof instead of showing the time dispatch marked it delivered', async () => {
    renderJob(
      {
        timeline: [
          step('10:00', 'AT_DELIVERY'),
          step('20:00', 'DELIVERED', { isOverride: true, actorEmail: 'sara@test.local', note: 'Confirmed by phone' }),
        ],
        proofs: [],
      },
      { pickupWaitMinutes: 0, deliveryWaitMinutes: 0 },
    );
    await waitFor(() => expect(waitRow('Delivery')).toHaveTextContent('10:00:00 AM → no proof'));
    expect(waitRow('Delivery')).not.toHaveTextContent('8:00');
    expect(waitRow('Delivery')).toHaveTextContent(/0$/);
  });
});

describe('JobDetailsTab: timeline', () => {
  it('names the operator, not the driver, for a step dispatch set', async () => {
    renderJob(
      {
        timeline: [
          step('10:00', 'AT_DELIVERY'),
          step('20:00', 'DELIVERED', { isOverride: true, actorEmail: 'sara@test.local', note: 'Confirmed by phone' }),
        ],
        proofs: [],
      },
      { pickupWaitMinutes: 0, deliveryWaitMinutes: 0 },
    );
    expect(await screen.findByText('by sara@test.local · Confirmed by phone')).toBeInTheDocument();
    expect(screen.getByText('by Bilal Khan')).toBeInTheDocument();
  });
});
