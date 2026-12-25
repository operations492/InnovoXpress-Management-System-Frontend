import { Marker, Polyline, Tooltip } from 'react-leaflet';
import type { PathOptions } from 'leaflet';
import type { RouteDto } from '@/lib/api';
import { placeIcon } from '@/components/map/markers';
import { routeStopState, seqIcon } from './pins/pinIcon';

/**
 * A planned route drawn over the map: the line, the depot, and numbered stops.
 *
 * Rendered only while a driver is selected in the DRIVERS tab, one route at a time.
 * A route that was just planned opens there by itself, because that is where Send is.
 *
 * The line is drawn as a casing plus a stroke because a single thin line disappears
 * over a busy city map, and it sits under the markers so the numbers stay readable.
 *
 * When `accurate === false` the points are straight segments between the stops (a
 * change was saved without a metered routing call), so the stroke is dashed and
 * muted: it shows the order, not the road.
 */

// Module-level so a poll does not hand react-leaflet a fresh object each render,
// which would call setStyle() on the line every tick.
const CASING: PathOptions = { color: '#ffffff', weight: 8, opacity: 0.9 };
// `dashArray` is named: Leaflet keeps an option that a new style leaves out, so a line
// that was dashed once would stay dashed.
const STROKE: PathOptions = { color: '#4B3FCF', weight: 4, opacity: 0.95, dashArray: undefined };
const CASING_ROUGH: PathOptions = { color: '#ffffff', weight: 7, opacity: 0.6 };
const STROKE_ROUGH: PathOptions = { color: '#4B3FCF', weight: 3, opacity: 0.55, dashArray: '6 8' };

interface RouteLayerProps {
  route: RouteDto;
  /** Highlighted stop, kept in step with the sidebar. */
  activeConsignmentId: string | null;
  onSelectStop: (consignmentId: string) => void;
}

export function RouteLayer({ route, activeConsignmentId, onSelectStop }: RouteLayerProps) {
  const rough = route.accurate === false;
  return (
    <>
      {route.points.length > 1 && (
        <>
          <Polyline
            positions={route.points}
            pathOptions={rough ? CASING_ROUGH : CASING}
            interactive={false}
          />
          <Polyline
            positions={route.points}
            pathOptions={rough ? STROKE_ROUGH : STROKE}
            interactive={false}
          />
        </>
      )}

      {/* The depot. A teardrop, like every other fixed place in the app — stops are
          circles, and the two must never be confusable at a glance. */}
      <Marker
        position={[route.start.lat, route.start.lng]}
        icon={placeIcon('#45455C', 'S')}
        zIndexOffset={600}
      >
        <Tooltip direction="top" offset={[0, -22]}>
          <span className="text-[11px]">Start — {route.start.label ?? 'collection point'}</span>
        </Tooltip>
      </Marker>

      {route.end && (
        <Marker
          position={[route.end.lat, route.end.lng]}
          icon={placeIcon('#4B3FCF', 'E')}
          zIndexOffset={600}
        >
          <Tooltip direction="top" offset={[0, -22]}>
            <span className="text-[11px]">End — {route.end.label ?? 'finish'}</span>
          </Tooltip>
        </Marker>
      )}

      {route.stops.map((stop) => {
        const active = activeConsignmentId === stop.consignmentId;
        const look = routeStopState(stop, route.nextSeq);
        return (
          <Marker
            key={stop.consignmentId}
            position={[stop.lat, stop.lng]}
            icon={seqIcon(
              stop.seq,
              active,
              look.done ? 'done' : look.flagged ? 'flagged' : 'plan',
              look.next,
            )}
            // Done stops sink under live ones; the next stop rises above its neighbours.
            zIndexOffset={active ? 500 : look.next ? 300 : look.done ? 50 : 100}
            eventHandlers={{ click: () => onSelectStop(stop.consignmentId) }}
          >
            <Tooltip direction="top" offset={[0, -16]}>
              <span className="text-[11px]">
                {stop.seq}. {stop.receiverLine1}
              </span>
            </Tooltip>
          </Marker>
        );
      })}
    </>
  );
}
