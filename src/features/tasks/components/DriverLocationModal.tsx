/**
 * Driver location for one consignment — current location only.
 *
 * Shows the pickup and delivery pins and the driver's latest position. There is
 * no trail. Polls every 5 seconds — see useDriverLocation for why this is not
 * Realtime.
 *
 * A driver who stopped reporting is still shown, greyed, at their last known
 * position with "Last seen …" (see useDriverLocation's fallback). "No location"
 * is a first-class state, not an error: it means there is no position to show.
 *
 * The map frames its pins once, when it mounts. A poll moves the driver's marker
 * but never the view — re-fitting on every tick undid whatever pan or zoom the
 * operator had just made. "Recentre" re-frames on demand; Driver / Pickup /
 * Drop-off centre on that one point.
 */
import { useEffect, useRef, useState } from 'react';
import { Circle, MapContainer, Marker, TileLayer, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Button, Icon, Modal } from '@/ui';
import { mainNumber } from '@/domain/format';
import type { Task } from '@/domain/types';
import { OrderTitle } from './OrderTitle';
import { driverIcon, placeIcon } from '@/components/map/markers';
import { POSITION_LIVE_SECONDS } from '@/features/map/hooks/useDriverPositions';
import { useDriverLocation } from '../hooks/useDriverLocation';

export interface DriverLocationModalProps {
  open: boolean;
  task: Task | null;
  onClose: () => void;
}

type LatLng = [number, number];
/** What the view was last asked to show: every pin, or one of them. */
type FocusTarget = 'all' | 'driver' | 'pickup' | 'drop';
type Focus = { target: FocusTarget; nonce: number };

/** How often "12s ago" and the live/stale test are re-evaluated. */
const CLOCK_MS = 15_000;

export function DriverLocationModal({ open, task, onClose }: DriverLocationModalProps) {
  // `null` switches the poll off, so a closed window costs no requests.
  const { latest, isLoading, error } = useDriverLocation(open ? task?.driverId || null : null);

  // A query whose data has not changed does not re-render, so "ago" text read
  // from Date.now() at render froze on screen. This clock keeps it moving — a
  // driver who stops reporting visibly ages, and drops from "Live" on time.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(id);
  }, []);

  // Bumped by "Recentre" (frame every pin) or a Driver / Pickup / Drop-off button
  // (centre on that point); FitToContent moves the view when it changes and at no
  // other time.
  const [focus, setFocus] = useState<Focus>({ target: 'all', nonce: 0 });
  const focusOn = (target: FocusTarget) => setFocus((f) => ({ target, nonce: f.nonce + 1 }));

  if (!task) return null;

  const pickup = coord(task.dispatchLat, task.dispatchLng);
  const drop = coord(task.destLat, task.destLng);
  const driver = latest ? coord(latest.lat, latest.lng) : null;
  const acc = latest?.accuracyM;
  const accuracyM = acc != null && Number.isFinite(acc) ? acc : null;

  const hasAnchors = !!(pickup || drop || driver);
  // Wait for the first answer before mounting the map, so the one-time fit can
  // include the driver rather than framing only the two pins.
  const showMap = !isLoading && hasAnchors;

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={880}
      title={<OrderTitle order={task}>Driver live location — {mainNumber(task)}</OrderTitle>}
      footer={
        <Button variant="utility" size="sm" className="max-md:h-9" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <StatusStrip
          task={task}
          latest={latest}
          accuracyM={accuracyM}
          isLoading={isLoading}
          now={now}
          error={error}
          onRecentre={showMap ? () => focusOn('all') : undefined}
          centreOn={
            showMap ? { driver: !!driver, pickup: !!pickup, drop: !!drop, go: focusOn } : undefined
          }
        />

        {isLoading ? (
          <div
            className={`${MAP_HEIGHT} w-full rounded-xl border border-border bg-muted/30`}
            aria-busy="true"
          />
        ) : !hasAnchors ? (
          <EmptyMap />
        ) : (
          <LiveMap
            key={task.id}
            pickup={pickup}
            drop={drop}
            driver={driver}
            accuracyM={accuracyM}
            headingDeg={latest?.headingDeg ?? null}
            stale={
              !!latest &&
              (now - new Date(latest.recordedAt).getTime()) / 1000 > POSITION_LIVE_SECONDS
            }
            focus={focus}
          />
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          <Legend colour="#45455C" label="Pickup" />
          <Legend colour="#4B3FCF" label="Delivery" />
          <Legend colour="#16A34A" label="Driver" />
          <span>Updates every 5s</span>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */

function LiveMap({
  pickup,
  drop,
  driver,
  accuracyM,
  headingDeg,
  stale,
  focus,
}: {
  pickup: LatLng | null;
  drop: LatLng | null;
  driver: LatLng | null;
  accuracyM: number | null;
  headingDeg: number | null;
  /** Older than the live threshold: the pin stops pulsing and greys, matching "Last seen". */
  stale: boolean;
  focus: Focus;
}) {
  const shellRef = useRef<HTMLDivElement>(null);

  // Leaflet derives its pixel origin from the container size at init. Inside a
  // dialog that is still animating in, a zero-sized container gives half-painted
  // tiles and markers placed off-screen, and resizing afterwards does not move
  // the markers back. So the map is not created until the wrapper has a size.
  // `clientWidth`, not getBoundingClientRect: the dialog's entrance transform
  // distorts the latter.
  const [measured, setMeasured] = useState(false);
  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const check = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) setMeasured(true);
    };
    if (typeof ResizeObserver === 'undefined') {
      check();
      return;
    }
    const observer = new ResizeObserver(check);
    observer.observe(el);
    check();
    return () => observer.disconnect();
  }, []);

  const anchors = [pickup, drop, driver].filter((a): a is LatLng => a !== null);

  return (
    <div
      ref={shellRef}
      className={`${MAP_HEIGHT} w-full overflow-hidden rounded-xl border border-border`}
    >
      {measured && (
        <MapContainer
          center={anchors[0]}
          zoom={13}
          scrollWheelZoom
          style={{ height: '100%', width: '100%' }}
        >
          <TileLayer
            attribution="&copy; OpenStreetMap contributors"
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <FitToContent anchors={anchors} focus={focus} points={{ driver, pickup, drop }} />

          {pickup && <Marker position={pickup} icon={placeIcon('#45455C', 'P')} />}
          {drop && <Marker position={drop} icon={placeIcon('#4B3FCF', 'D')} />}

          {/* How sure we are, drawn to scale. A ±200m fix should look like
              "roughly here", not a confident dot. */}
          {driver && accuracyM !== null && accuracyM > 25 && (
            <Circle
              center={driver}
              radius={accuracyM}
              pathOptions={{ color: '#16A34A', weight: 1, opacity: 0.5, fillOpacity: 0.08 }}
            />
          )}
          {driver && <Marker position={driver} icon={driverIcon(headingDeg, stale)} />}
        </MapContainer>
      )}
    </div>
  );
}

function StatusStrip({
  task,
  latest,
  accuracyM,
  isLoading,
  now,
  error,
  onRecentre,
  centreOn,
}: {
  task: Task;
  latest: { recordedAt: string } | null;
  accuracyM: number | null;
  isLoading: boolean;
  now: number;
  error: Error | null;
  /** Shown only while there is a map to re-frame. */
  onRecentre?: () => void;
  /** Driver / Pickup / Drop-off; each is disabled when that point has no location. */
  centreOn?: {
    driver: boolean;
    pickup: boolean;
    drop: boolean;
    go: (target: Exclude<FocusTarget, 'all'>) => void;
  };
}) {
  if (error) {
    return (
      <div className="rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">
        {error.message}
      </div>
    );
  }

  // Same threshold as the dispatch map, so "live" means one thing everywhere.
  const ageSec = latest ? (now - new Date(latest.recordedAt).getTime()) / 1000 : null;
  const live = ageSec !== null && ageSec <= POSITION_LIVE_SECONDS;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border bg-muted/40 px-3 py-2">
      <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Icon name="truck" size={15} />
        {task.driver || 'Unassigned'}
      </span>

      {!task.driverId ? (
        <span className="text-xs text-muted-foreground">No driver assigned yet.</span>
      ) : isLoading ? (
        <span className="text-xs text-muted-foreground">Finding the driver…</span>
      ) : latest ? (
        <>
          {live ? (
            <span className="flex items-center gap-1.5 text-xs text-success">
              <span className="inline-block size-2 animate-pulse rounded-full bg-success" />
              Live · {ago(latest.recordedAt, now)}
            </span>
          ) : (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="inline-block size-2 rounded-full bg-muted-foreground" />
              Last seen {ago(latest.recordedAt, now)}
            </span>
          )}
          {accuracyM !== null && (
            <span className="font-mono text-xs text-muted-foreground">
              ±{Math.round(accuracyM)} m
            </span>
          )}
        </>
      ) : (
        <span className="text-xs text-muted-foreground">
          No location from this driver — their app may be closed or offline.
        </span>
      )}

      {onRecentre && (
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" onClick={onRecentre} title="Show every pin">
            Recentre
          </Button>
          {centreOn &&
            (
              [
                ['driver', 'Driver', 'No location from the driver'],
                ['pickup', 'Pickup', 'The pickup has no map pin'],
                ['drop', 'Drop-off', 'The drop-off has no map pin'],
              ] as const
            ).map(([target, label, missing]) => (
              <Button
                key={target}
                variant="ghost"
                size="sm"
                disabled={!centreOn[target]}
                title={centreOn[target] ? `Centre the map on the ${label.toLowerCase()}` : missing}
                onClick={() => centreOn.go(target)}
              >
                {label}
              </Button>
            ))}
        </div>
      )}
    </div>
  );
}

function EmptyMap() {
  return (
    <div
      className={`${MAP_HEIGHT} flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 px-4 text-center`}
    >
      <Icon name="pin" size={22} />
      <p className="text-sm font-medium text-foreground">Nothing to plot yet</p>
      <p className="max-w-sm text-xs text-muted-foreground">
        This order has no pickup or delivery coordinates, and the driver has not reported a position.
        Edit the order and set both map pins to see it here.
      </p>
    </div>
  );
}

function Legend({ colour, label }: { colour: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="inline-block size-2.5 rounded-full" style={{ background: colour }} />
      {label}
    </span>
  );
}

/* ------------------------------------------------------------------ */

/*
 * One height for the map and its empty state, definite at every width (Leaflet
 * needs that). 440px from lg up, as before. Below that it is shorter on a phone
 * sheet, and between sm and lg it is capped by the viewport height so a landscape
 * phone still sees the status strip and legend — Leaflet's own window-resize
 * tracking re-measures when that cap moves.
 */
const MAP_HEIGHT = 'h-[300px] sm:h-[min(440px,62dvh)] lg:h-[440px]';

/** A usable coordinate, or null. NaN or undefined would crash Leaflet. */
const coord = (
  lat: number | null | undefined,
  lng: number | null | undefined,
): LatLng | null =>
  typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)
    ? [lat, lng]
    : null;

// placeIcon and driverIcon moved to components/map/markers.ts when the assign
// screen needed the same marks — two screens drawing "the pickup" differently is
// how an operator learns to distrust both.

/**
 * Frames every anchor when the map mounts, and on each focus request either
 * frames them all ("Recentre") or centres on one point (Driver / Pickup /
 * Drop-off) — never because a poll moved a coordinate.
 */
function FitToContent({
  anchors,
  focus,
  points,
}: {
  anchors: LatLng[];
  focus: Focus;
  points: { driver: LatLng | null; pickup: LatLng | null; drop: LatLng | null };
}) {
  const map = useMap();
  // The first frame is always "everything", whatever was last asked for.
  const mounted = useRef(false);

  useEffect(() => {
    // Re-measure in case the dialog settled after the map was created, then fire
    // viewreset so layers already placed reposition — invalidateSize alone does
    // not move them.
    map.invalidateSize();
    map.fire('viewreset');
    const target = mounted.current ? focus.target : 'all';
    mounted.current = true;
    // Read at click time, so "Driver" goes to where the driver is now.
    const one = target === 'all' ? null : points[target];
    if (one) {
      map.setView(one, 16);
    } else if (anchors.length === 1) {
      map.setView(anchors[0], 15);
    } else if (anchors.length > 1) {
      map.fitBounds(L.latLngBounds(anchors), { padding: [40, 40], maxZoom: 16 });
    }
    // Deliberately not keyed on `anchors`/`points`: a poll must not move the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, focus.nonce]);

  return null;
}

function ago(iso: string, now: number): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return 'at an unknown time';
  const secs = Math.max(0, Math.round((now - t) / 1000));
  if (secs < 10) return 'just now';
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
