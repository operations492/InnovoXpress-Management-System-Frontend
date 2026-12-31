import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import L from 'leaflet';
import { Icon } from '@/ui';
import type { DashboardPosition } from '@/lib/api';
import { FitBounds } from '@/components/map/FitBounds';
import { InvalidateOnResize } from '@/components/map/InvalidateOnResize';
import { MapCanvas } from '@/components/map/MapCanvas';
import { DriverLayer } from '@/features/map/DriverLayer';
import { CardFrame } from '../CardFrame';
import { useNow } from '../parts';
import { useCard, useSample } from '../useDashboard';

/** Where each driver last was today. Comes with the other cards: no live feed of its own. */
export function DriverMapCard() {
  const sample = useSample();
  const { data: positions, failed } = useCard((d) => d.positions);
  const count = positions?.length ?? 0;
  return (
    <CardFrame
      title="Last Known Locations"
      more="/map"
      aside={
        count > 0 && (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {count === 1 ? '1 driver today' : `${count} drivers today`}
          </span>
        )
      }
      loading={!positions}
      failed={failed}
      empty={!sample && count === 0}
      flush
    >
      {sample ? (
        <div className="grid h-full place-items-center bg-accent-tint text-primary">
          <Icon name="pin" size={28} />
        </div>
      ) : (
        positions && <PositionsMap positions={positions} />
      )}
    </CardFrame>
  );
}

const noPhoto = () => null;

function PositionsMap({ positions }: { positions: DashboardPosition[] }) {
  const navigate = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const now = useNow();

  /*
   * The map is built once somebody scrolls to it, so opening the page costs no
   * tiles, and only into a box that has a size: Leaflet places everything from
   * the size it starts with (see DriverProximityMap).
   */
  useEffect(() => {
    const el = box.current;
    if (!el || ready) return;
    let seen = typeof IntersectionObserver === 'undefined';
    const check = () => {
      if (seen && el.clientWidth > 0 && el.clientHeight > 0) setReady(true);
    };
    const size = new ResizeObserver(check);
    size.observe(el);
    const view = seen
      ? null
      : new IntersectionObserver((entries) => {
          seen = seen || entries.some((e) => e.isIntersecting);
          check();
        });
    view?.observe(el);
    check();
    return () => {
      size.disconnect();
      view?.disconnect();
    };
  }, [ready]);

  const anchors = useMemo(() => positions.map((p): [number, number] => [p.lat, p.lng]), [positions]);
  // The layer works out "12m ago" and which pins fade only when it is drawn again,
  // so it gets a new array on every tick. The pins themselves are kept.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const drawn = useMemo(() => [...positions], [positions, now]);
  const colorIndexOf = useCallback(
    (id: string) => positions.find((p) => p.driverId === id)?.mapColorIndex ?? 0,
    [positions],
  );
  // The position goes along: the Map page's own feed leaves out whoever is silent or off shift.
  const open = useCallback(
    (id: string) =>
      void navigate(`/map?tab=drivers&driver=${id}`, {
        state: { position: positions.find((p) => p.driverId === id) },
      }),
    [navigate, positions],
  );
  // A driver who joins frames everyone again, until somebody touches the map: from then on it is theirs.
  const [held, setHeld] = useState<number | null>(null);
  const hold = () => setHeld((h) => h ?? anchors.length);

  return (
    // Isolated, or Leaflet's panes (z-index up to 700) lie over menus and windows.
    <div ref={box} className="relative isolate h-full" onPointerDownCapture={hold} onKeyDownCapture={hold}>
      {ready && (
        <MapCanvas initialCenter={anchors[0]} wheelZoom={false} dragging={!L.Browser.mobile}>
          <InvalidateOnResize />
          {/* One intent for good: new positions never move the map, only a new driver does. */}
          <FitBounds intent="dashboard" anchors={anchors} fitToken={held ?? anchors.length} />
          <DriverLayer
            positions={drawn}
            colorIndexOf={colorIndexOf}
            photoOf={noPhoto}
            onSelect={open}
            openDriverId={null}
          />
        </MapCanvas>
      )}
    </div>
  );
}
