import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import L from 'leaflet';
import { CopyIcon } from 'lucide-react';
import { Marker, Tooltip, useMap } from 'react-leaflet';
import { IconButton } from '@/ui';
import { cn } from '@/lib/utils';
import { api, type DriverLatestDto, type ShiftDto } from '@/lib/api';
import { clockSeconds, placeText, shiftDay } from '@/domain/shifts';
import { useToast } from '@/components/Toast';
import { InvalidateOnResize } from '@/components/map/InvalidateOnResize';
import { MapCanvas } from '@/components/map/MapCanvas';
import { driverDotIcon, driverIcon, placeIcon } from '@/components/map/markers';
import { POSITION_LIVE_SECONDS, useDriverPositions } from '@/features/map/hooks/useDriverPositions';
import { useServerNow } from '../live';

type LatLng = [number, number];

const START = 'var(--status-info)';
const END = 'var(--status-danger)';
const DRIVER = 'var(--status-success)';

interface ShiftsMapProps {
  /** Everybody who is on a shift now: on the map while no shift is selected. */
  running: ShiftDto[];
  selected: ShiftDto | null;
  offset: number;
  onSelect: (shiftId: string) => void;
}

/**
 * Where the drivers are, live, or the places of one shift. It is one map that stays while
 * the selection changes: the live positions come over a channel that only one component
 * may hold, and joining it again for every row would cost a round trip each time.
 */
export function ShiftsMap({ running, selected, offset, onSelect }: ShiftsMapProps) {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  // Leaflet places everything from the size it starts with: no map before the box has one.
  useEffect(() => {
    const el = box.current;
    if (!el || ready) return;
    const check = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) setReady(true);
    };
    const size = new ResizeObserver(check);
    size.observe(el);
    check();
    return () => size.disconnect();
  }, [ready]);

  const followed = selected ? (selected.status === 'RUNNING' ? [selected] : []) : running;
  const { data: positions, isPending: looking } = useDriverPositions(followed.length > 0);
  const now = useServerNow(offset, 15_000);
  const live = followed.flatMap((shift) => {
    const at = positions?.find((p) => p.driverId === shift.driver.id);
    return at ? [{ shift, at }] : [];
  });

  // The live list leaves out whoever is silent: then the last place there is, asked for once.
  const silent = selected?.status === 'RUNNING' && !looking && live.length === 0;
  const last = useQuery({
    queryKey: ['driver-last-position', selected?.driver.id],
    queryFn: () => api.driverLastPosition(selected!.driver.id),
    enabled: silent,
    staleTime: 60_000,
    retry: false,
  });
  const fix = selected ? (live[0]?.at ?? (silent ? (last.data?.data ?? null) : null)) : null;

  const isStale = (at: DriverLatestDto) =>
    (now - Date.parse(at.recordedAt)) / 1000 > POSITION_LIVE_SECONDS;
  const start = selected?.startPoint ?? null;
  const end = selected?.endPoint ?? null;
  const points = [start, end, fix, ...(selected ? [] : live.map((l) => l.at))].flatMap(
    (p): LatLng[] => (p ? [[p.lat, p.lng]] : []),
  );
  const subject = selected?.id ?? 'all';
  // Once somebody moved the map it is theirs, until another shift is selected.
  const held = useRef(false);
  const hold = () => {
    held.current = true;
  };

  const searching = (followed.length > 0 && looking) || last.isFetching;
  const nowhere = searching
    ? 'Looking for the location…'
    : selected
      ? 'No location yet'
      : running.length === 0
        ? 'Nobody is on a customer shift now'
        : 'No live location now';
  const unseen = running.filter((s) => !live.some((l) => l.shift.id === s.id));

  return (
    <>
      <div
        ref={box}
        onPointerDownCapture={hold}
        onKeyDownCapture={hold}
        onWheelCapture={hold}
        className={cn(
          // Isolated, or Leaflet's panes lie over menus and windows.
          'relative isolate shrink-0 overflow-hidden rounded-md border bg-soft',
          selected ? 'h-[240px]' : 'min-h-[240px] flex-1',
          selected && followed.length === 0 && points.length === 0 && 'hidden',
        )}
      >
        {ready && points.length > 0 ? (
          <MapCanvas initialCenter={points[0]} initialZoom={13}>
            <InvalidateOnResize />
            <Frame subject={subject} points={points} held={held} />
            {start && <Marker position={[start.lat, start.lng]} icon={placeIcon(START, 'S')} />}
            {end && <Marker position={[end.lat, end.lng]} icon={placeIcon(END, 'E')} />}
            {fix && (
              <Marker
                position={[fix.lat, fix.lng]}
                icon={driverIcon(fix.headingDeg, isStale(fix))}
                zIndexOffset={1000}
              />
            )}
            {!selected &&
              live.map(({ shift, at }) => (
                <Marker
                  key={shift.id}
                  position={[at.lat, at.lng]}
                  icon={driverDotIcon({ name: shift.driver.name, muted: isStale(at) })}
                  eventHandlers={{ click: () => onSelect(shift.id) }}
                >
                  <Tooltip direction="top" offset={[0, -14]}>
                    {shift.driver.name}, {shift.client.name}
                  </Tooltip>
                </Marker>
              ))}
          </MapCanvas>
        ) : (
          <p className="absolute inset-0 grid place-items-center px-6 text-center text-sm text-muted-foreground">
            {nowhere}
          </p>
        )}
      </div>

      {!selected && live.length > 0 && unseen.length > 0 && (
        <p className="shrink-0 pt-2 text-xs text-muted-foreground">
          No live location: {unseen.map((s) => s.driver.name).join(', ')}
        </p>
      )}

      {selected?.startedAt && (
        <div className="flex shrink-0 flex-col divide-y divide-row-line py-1">
          <Place colour={START} label="Started" at={start} none="Location not recorded" />
          {selected.endedAt && (
            <Place colour={END} label="Ended" at={end} none="Location not recorded" />
          )}
          {selected.status === 'RUNNING' && (
            <Place
              colour={DRIVER}
              label="Driver"
              at={fix}
              none={nowhere}
            >
              {fix &&
                (isStale(fix) ? (
                  `Last seen ${shiftDay(fix.recordedAt)}, ${clockSeconds(fix.recordedAt)}`
                ) : (
                  <SeenAgo at={fix.recordedAt} offset={offset} />
                ))}
            </Place>
          )}
        </div>
      )}
    </>
  );
}

/** Shows every pin when another shift is selected, and when a pin comes or goes. */
function Frame({
  subject,
  points,
  held,
}: {
  subject: string;
  points: LatLng[];
  held: { current: boolean };
}) {
  const map = useMap();
  useEffect(() => {
    held.current = false;
  }, [subject, held]);
  useEffect(() => {
    if (held.current) return;
    // The box may just have changed its height together with the selection.
    map.invalidateSize({ animate: false });
    map.fire('viewreset');
    // Not animated: while it zooms, Leaflet drops the next call, and a pin would stay outside.
    map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 15, animate: false });
    // Not on `points`: a driver who moves must not move the map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, subject, points.length, held]);
  return null;
}

function SeenAgo({ at, offset }: { at: string; offset: number }) {
  const seconds = Math.max(0, Math.round((useServerNow(offset, 5000) - Date.parse(at)) / 1000));
  return <>{seconds < 60 ? `Seen ${seconds} s ago` : `Seen ${Math.floor(seconds / 60)} min ago`}</>;
}

/** One place as numbers that can be copied. */
function Place({
  colour,
  label,
  at,
  none,
  children,
}: {
  colour: string;
  label: string;
  at: { lat: number; lng: number; accuracyM: number | null } | null;
  none: string;
  children?: ReactNode;
}) {
  const { flash } = useToast();
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => flash('Location copied'),
      () => flash('Could not copy the location'),
    );
  return (
    <div className="flex min-h-10 items-center gap-2 text-[13px]">
      <span aria-hidden className="ix-light size-2.5 shrink-0 rounded-full" style={{ background: colour }} />
      <span className="w-14 shrink-0 text-muted-foreground">{label}</span>
      {at ? (
        <>
          <span className="min-w-0 flex-1 tabular-nums">
            <span className="select-all">{placeText(at)}</span>
            {at.accuracyM !== null && (
              <span className="text-muted-foreground"> ±{Math.round(at.accuracyM)} m</span>
            )}
            {children && <span className="block text-xs text-muted-foreground">{children}</span>}
          </span>
          <IconButton
            size="sm"
            title="Copy the location"
            aria-label={`Copy the location: ${label}`}
            onClick={() => void copy(placeText(at))}
          >
            <CopyIcon className="size-3.5" />
          </IconButton>
        </>
      ) : (
        <span className="text-muted-foreground">{none}</span>
      )}
    </div>
  );
}
