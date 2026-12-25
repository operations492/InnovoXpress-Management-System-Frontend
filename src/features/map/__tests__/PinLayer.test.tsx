import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { MapPinDto } from '@/lib/api';
import { groupByCoord } from '../pins/grouping';
import { PinLayer } from '../pins/PinLayer';

/*
 * Which pins fade while one of a driver's routes is on screen: the ones that sit
 * on another of their routes. `otherRouteStops` picks the orders; this is what a
 * marker makes of them, and one marker can stand for several orders.
 */

/** Every icon a marker was handed, by place. */
const icons = new Map<string, unknown[]>();

vi.mock('react-leaflet', () => ({
  Marker: ({ position, icon, opacity }: { position: [number, number]; icon: unknown; opacity?: number }) => {
    const at = position.join(',');
    icons.set(at, [...(icons.get(at) ?? []), icon]);
    return <div data-testid={at} data-opacity={opacity} />;
  },
  Polyline: () => null,
}));

vi.mock('leaflet', () => ({ default: { divIcon: (options: object) => ({ options }) } }));

const pin = (id: string, lat: number): MapPinDto => ({
  id,
  orderNo: `DRZ-${id}`,
  status: 'ASSIGNED',
  taskType: 'DELIVERY',
  priority: 'NORMAL',
  lat,
  lng: -79,
  senderLat: 43.6,
  senderLng: -79.6,
  receiverLat: lat,
  receiverLng: -79,
  clientName: 'Daraz',
  senderName: 'Daraz Hub',
  senderLine1: '1 Warehouse Way',
  senderProvince: 'ON',
  senderCity: 'Mississauga',
  receiverName: 'Someone',
  receiverLine1: '88 Christie Street',
  receiverProvince: 'ON',
  receiverCity: 'Toronto',
  totalQty: 1,
  pickupAfter: '2026-08-18T07:00:00.000Z',
  pickupBefore: '2026-08-18T09:00:00.000Z',
  deliverAfter: '2026-08-18T09:00:00.000Z',
  deliverBefore: '2026-08-18T21:00:00.000Z',
  driver: { id: 'd1', name: 'Bilal Ahmed', colorIndex: 2 },
});

/** `a` and `b` stand alone; `c` and `d` share a building. */
const GROUPS = groupByCoord([pin('a', 43.1), pin('b', 43.2), pin('c', 43.3), pin('d', 43.3)]);
const colorIndexOf = () => 2;
const onSelect = () => {};

const layer = (dimmed: string[], over: { openTaskId?: string; selectedTaskIds?: string[] } = {}) => (
  <PinLayer
    groups={GROUPS}
    plotEnd="delivery"
    colourMode="status"
    colorIndexOf={colorIndexOf}
    openTaskId={over.openTaskId ?? null}
    selectedTaskIds={over.selectedTaskIds ?? []}
    dimmedTaskIds={new Set(dimmed)}
    onSelect={onSelect}
    openPin={null}
  />
);

const opacityAt = (lat: number) => Number(screen.getByTestId(`${lat},-79`).dataset.opacity);

beforeEach(() => icons.clear());

describe('fading the pins of the other routes', () => {
  it('fades the orders on another route and no others', () => {
    render(layer(['a']));
    expect(opacityAt(43.1)).toBeLessThan(0.5);
    expect(opacityAt(43.2)).toBe(1);
  });

  it('leaves a shared building at full strength while one of its orders is not on another route', () => {
    const { rerender } = render(layer(['c']));
    expect(opacityAt(43.3)).toBe(1);

    rerender(layer(['c', 'd']));
    expect(opacityAt(43.3)).toBeLessThan(0.5);
  });

  it('shows an opened or selected order at full strength', () => {
    const { rerender } = render(layer(['a', 'b'], { openTaskId: 'a' }));
    expect(opacityAt(43.1)).toBe(1);
    expect(opacityAt(43.2)).toBeLessThan(0.5);

    rerender(layer(['a', 'b'], { selectedTaskIds: ['b'] }));
    expect(opacityAt(43.1)).toBeLessThan(0.5);
    expect(opacityAt(43.2)).toBe(1);
  });

  it('keeps the same icon, because a new one rebuilds the marker under the operator’s click', () => {
    const { rerender } = render(layer([]));
    rerender(layer(['a']));
    const seen = icons.get('43.1,-79')!;
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(seen[0]);
  });
});
