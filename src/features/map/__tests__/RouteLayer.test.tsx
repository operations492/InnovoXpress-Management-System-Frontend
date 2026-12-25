import { expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { MapContainer } from 'react-leaflet';
import type { RouteDto } from '@/lib/api';
import { RouteLayer } from '../RouteLayer';

/** With the real Leaflet, because it keeps every style option that a new style does not name. */
const route = {
  start: { lat: 43.6, lng: -79.4, label: 'Depot' },
  end: null,
  stops: [],
  points: [
    [43.6, -79.4],
    [43.7, -79.5],
  ],
} as unknown as RouteDto;

const page = (accurate: boolean) => (
  <MapContainer center={[43.65, -79.45]} zoom={10}>
    <RouteLayer route={{ ...route, accurate }} activeConsignmentId={null} onSelectStop={() => {}} />
  </MapContainer>
);

it('draws a solid line again once the route is accurate', () => {
  const { container, rerender } = render(page(false));
  const dashed = () => [...container.querySelectorAll('.leaflet-overlay-pane path')].map((p) => p.getAttribute('stroke-dasharray'));
  expect(dashed()).toEqual([null, '6 8']);

  rerender(page(true));
  expect(dashed()).toEqual([null, null]);
});
