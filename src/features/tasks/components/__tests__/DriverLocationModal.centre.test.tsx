import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Task } from '@/domain/types';

const latest = {
  driverId: 'd1',
  name: 'Abdullah Khan',
  lat: 43.59,
  lng: -79.64,
  accuracyM: null,
  speedMps: null,
  headingDeg: null,
  recordedAt: '2026-12-11T16:44:37.000Z',
};
let current: { latest: typeof latest | null } = { latest };

vi.mock('../../hooks/useDriverLocation', () => ({
  useDriverLocation: () => ({ latest: current.latest, isLoading: false, error: null }),
}));

import { DriverLocationModal } from '../DriverLocationModal';

const task = {
  id: 'c1',
  orderNo: 'APE-20261207-0003',
  externalId: 'PO-1001',
  driver: 'Abdullah Khan',
  driverId: 'd1',
  dispatchLat: 43.6,
  dispatchLng: -79.6,
  destLat: null,
  destLng: null,
} as unknown as Task;

describe('DriverLocationModal centre buttons', () => {
  it('keeps Recentre and adds Driver / Pickup / Drop-off, greying out a point with no location', () => {
    current = { latest };
    render(<DriverLocationModal open task={task} onClose={() => {}} />);
    expect(screen.getByRole('dialog', { name: /^Driver live location — PO-1001\s*APE-20261207-0003$/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Recentre' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Driver' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Pickup' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Drop-off' })).toBeDisabled();
    expect(screen.getByText(/Last seen/)).toBeInTheDocument();
  });

  it('greys out Driver when the driver has no location', () => {
    current = { latest: null };
    render(<DriverLocationModal open task={task} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: 'Driver' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Pickup' })).toBeEnabled();
    expect(screen.getByText(/No location from this driver/)).toBeInTheDocument();
  });
});
