/**
 * The invoice panel's Job details tab: where the job went, how long it stood at
 * each stop, what was carried, the proof and the timeline. It is what an
 * operator checks before trusting a price, read from the order itself.
 *
 * Both queries are shared with the task screens. ['consignment', id] holds the
 * raw detail (useTask maps it outside its queryFn, so the cache shape is the
 * same) and ['pod', id] the raw proof list PodPanel reads. While the detail
 * loads, or if it fails, the addresses and items fall back to what the invoice
 * line already carries.
 */
import { Fragment, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Icon } from '@/ui';
import {
  api,
  type ConsignmentDto,
  type InvoiceLineDto,
  type ItemDto,
  type PodLegDto,
  type TimelineDto,
} from '@/lib/api';
import { businessClock, businessDate, formatInZone, zonedParts } from '@/domain/businessTime';
import { stepOf } from '@/domain/status';
import { cn } from '@/lib/utils';
import { Label, NUM, SUBCARD, T_TD, T_TH } from './invoiceUi';

export interface JobDetailsTabProps {
  line: InvoiceLineDto;
}

/* ------------------------------------------------------------------ format */

const pad = (n: number) => String(n).padStart(2, '0');

/** "2:27:24 PM" on the business clock. */
function clockSec(at: string): string {
  const { hour, minute, second } = zonedParts(at);
  return `${hour % 12 || 12}:${pad(minute)}:${pad(second)} ${hour >= 12 ? 'PM' : 'AM'}`;
}

/** "Dec 7" on the business calendar. */
const dayMonth = (at: string) => formatInZone(at, { month: 'short', day: 'numeric' }, 'en-US');

/** "Dec 7, 2026" on the business calendar. */
const fullDay = (at: string) =>
  formatInZone(at, { month: 'short', day: 'numeric', year: 'numeric' }, 'en-US');

/** "Dec 7, 2:17 PM". */
const stamp = (at: string) => `${dayMonth(at)}, ${businessClock(at)}`;

/** Up to two decimals, no trailing zeros: 58.56, 12, 0.5. */
const num = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** A pin as the address picker stores it, plain minus so it pastes into a map. */
const coord = (lat: number, lng: number) => `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

/** "PICKUP_AND_DELIVERY" → "Pickup & delivery", "NORMAL" → "Normal". */
function humanize(code: string): string {
  const words = code
    .toLowerCase()
    .split('_')
    .map((w) => (w === 'and' ? '&' : w))
    .join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const Dash = () => <span className="text-muted-foreground">—</span>;

/** Oldest first. */
const inOrder = (events: TimelineDto[]) =>
  [...events].sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));

/**
 * One stop's wait, by the rule the server bills by (backend utils/stopWait.ts):
 * from the last arrival before the current proof, to that proof. An order can be
 * moved back and driven again, and moving it back before the stop forgets the
 * earlier arrival. Without a proof nothing says when the wait ended.
 */
function waitSpan(
  detail: ConsignmentDto | undefined,
  leg: PodLegDto['leg'],
): { arrived: string | null; proof: string | null } {
  const proof = detail?.proofs?.find((p) => p.leg === leg)?.capturedAt ?? null;
  const stop = leg === 'PICKUP' ? 'AT_PICKUP' : 'AT_DELIVERY';
  let arrived: string | null = null;
  for (const e of inOrder(detail?.timeline ?? [])) {
    if (proof && Date.parse(e.recordedAt) > Date.parse(proof)) break;
    const step = stepOf(e.toStatus);
    if (e.toStatus === stop) arrived = e.recordedAt;
    // -1 is Failed or Cancelled: neither says the driver left the stop.
    else if (step !== -1 && step < stepOf(stop)) arrived = null;
  }
  return { arrived, proof };
}

/* -------------------------------------------------------------------- tab */

export function JobDetailsTab({ line }: JobDetailsTabProps) {
  const id = line.consignment.id;

  const detailQuery = useQuery({
    queryKey: ['consignment', id],
    queryFn: () => api.getConsignment(id),
  });
  const podQuery = useQuery({
    queryKey: ['pod', id],
    queryFn: () => api.getPod(id),
    // Matches PodPanel, which shares this cache entry for its signed links.
    staleTime: 60_000,
  });

  const detail = detailQuery.data;
  const legs = podQuery.data?.proof ?? [];
  const pickupProof = legs.find((l) => l.leg === 'PICKUP');
  const deliveryProof = legs.find((l) => l.leg === 'DELIVERY');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-[18px] pb-[18px] pt-4 text-[13px] leading-[1.45] text-body">
        {detailQuery.isPending && (
          <p className="mb-3 text-[12.5px] text-muted-foreground">Loading job details…</p>
        )}
        {detailQuery.isError && (
          <p className="mb-3 text-[12.5px] text-tag-danger-text">
            Couldn't load this job's details: {detailQuery.error.message}
          </p>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <AddressCard
            heading="Pickup from"
            icon="pin"
            party={detail?.sender ?? line.consignment.sender}
            timeWindow={detail ? [detail.pickupAfter, detail.pickupBefore] : null}
          />
          <AddressCard
            heading="Deliver to"
            icon="navigation"
            party={detail?.receiver ?? line.consignment.receiver}
            timeWindow={detail ? [detail.deliverAfter, detail.deliverBefore] : null}
          />
        </div>

        <OrderBlock line={line} detail={detail} />

        <section className="mt-[18px]">
          <Label>Waiting</Label>
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={T_TH}>Stop</th>
                <th className={T_TH}>
                  Arrived <span className="font-sans">→</span> proof taken
                </th>
                <th className={cn(T_TH, 'text-right')}>Minutes</th>
              </tr>
            </thead>
            <tbody>
              <WaitRow stop="Pickup" {...waitSpan(detail, 'PICKUP')} minutes={line.pickupWaitMinutes} />
              <WaitRow stop="Delivery" {...waitSpan(detail, 'DELIVERY')} minutes={line.deliveryWaitMinutes} />
            </tbody>
            {/* Waiting is charged on the whole job: the two stops are added,
                and the free minutes come off that sum once, not per stop. */}
            <tfoot>
              <WaitSumRow
                label="Total"
                note="Pickup + delivery"
                minutes={line.waitMinutes}
                strong
              />
              <WaitSumRow label="Free" note="Taken off once per job" minutes={line.freeWaitMinutes} />
              <WaitSumRow
                label="Charged"
                note="Total less free minutes"
                minutes={line.chargedWaitMinutes}
                strong
              />
            </tfoot>
          </table>
        </section>

        <ItemsBlock line={line} items={detail?.items} />

        <section className="mt-[18px]">
          <Label>Proof of delivery</Label>
          {podQuery.isPending ? (
            <p className="text-[12.5px] text-muted-foreground">Loading proof…</p>
          ) : podQuery.isError ? (
            <p className="text-[12.5px] text-tag-danger-text">
              Couldn't load the proof: {podQuery.error.message}
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              <ProofCard title="Pickup" proof={pickupProof} />
              <ProofCard title="Delivery" proof={deliveryProof} />
            </div>
          )}
        </section>

        {detail && detail.timeline.length > 0 && <TimelineBlock events={detail.timeline} />}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- sections */

interface Party {
  name: string;
  line1: string;
  city: string;
  province: string | null;
  postcode: string | null;
  lat?: number | null;
  lng?: number | null;
}

function AddressCard({
  heading,
  icon,
  party,
  timeWindow,
}: {
  heading: string;
  icon: 'pin' | 'navigation';
  party: Party;
  /** The stop's time window, or null while only the invoice line is known. */
  timeWindow: [string, string] | null;
}) {
  const region = [party.province, party.postcode].filter(Boolean).join(' ');
  const [from, to] = timeWindow ?? [];
  return (
    <div className={SUBCARD}>
      <div className="flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-[0.04em] text-muted-foreground">
        <Icon name={icon} size={13} />
        {heading}
      </div>
      <div className="mt-1.5 text-[14px] font-bold text-foreground">{party.name}</div>
      <div className="mt-0.5">
        {party.line1}
        <br />
        {[party.city, region].filter(Boolean).join(', ')}
      </div>
      {from && to && (
        <div className="mt-2 flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <Icon name="clock" size={13} />
          Window {businessClock(from)} –{' '}
          {businessDate(from) === businessDate(to) ? businessClock(to) : stamp(to)}
        </div>
      )}
      {party.lat != null && party.lng != null && (
        <div className="mt-1 font-mono text-[11.5px] text-muted-foreground">
          {coord(party.lat, party.lng)}
        </div>
      )}
    </div>
  );
}

function OrderBlock({
  line,
  detail,
}: {
  line: InvoiceLineDto;
  detail: ConsignmentDto | undefined;
}) {
  const rows: Array<[string, ReactNode]> = [];
  const ref = detail?.clientReference ?? line.consignment.clientReference;
  // The order number is already the row's title; a reference equal to it says nothing.
  if (ref && ref !== line.consignment.orderNo) {
    rows.push(['Client ref', <span className="font-mono text-[12px]">{ref}</span>]);
  }
  rows.push([
    'Service level',
    (detail ? detail.serviceLevel : line.consignment.serviceLevel)?.name ?? <Dash />,
  ]);
  if (detail) {
    rows.push(['Task type', humanize(detail.taskType)]);
    rows.push(['Priority', humanize(detail.priority)]);
    rows.push([
      'Driver',
      detail.driver ? (
        <>
          {detail.driver.name}
          {detail.driver.code && (
            <span className="text-muted-foreground"> ({detail.driver.code})</span>
          )}
        </>
      ) : (
        <Dash />
      ),
    ]);
  }
  rows.push([
    'Billable distance',
    line.distanceKm == null ? <Dash /> : `${num(line.distanceKm)} km`,
  ]);
  if (detail) {
    rows.push(['Logged', stamp(detail.createdAt)]);
    if (typeof detail.hasReleaseLetter === 'boolean') {
      rows.push(['Release letter', detail.hasReleaseLetter ? 'Yes' : 'None']);
    }
  }

  return (
    <section className="mt-[18px]">
      <Label>Order</Label>
      <dl className="m-0 grid grid-cols-[108px_minmax(0,1fr)_108px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[12.5px]">
        {rows.map(([label, value]) => (
          <Fragment key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="m-0 font-medium text-foreground">{value}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

function WaitRow({
  stop,
  arrived,
  proof,
  minutes,
}: {
  stop: string;
  arrived: string | null;
  proof: string | null;
  minutes: number | null;
}) {
  let span: ReactNode = <Dash />;
  if (arrived || proof) {
    let from = arrived ? clockSec(arrived) : '—';
    let to = proof ? clockSec(proof) : 'no proof';
    if (arrived && proof) {
      if (businessDate(arrived) !== businessDate(proof)) {
        // A wait across midnight names both days.
        from = `${dayMonth(arrived)}, ${from}`;
        to = `${dayMonth(proof)}, ${to}`;
      } else if (from.slice(-2) === to.slice(-2)) {
        // One AM/PM when both share it: "2:27:24 → 2:27:43 PM".
        from = from.slice(0, -3);
      }
    }
    span = (
      <>
        {from} <span className="font-sans">→</span> {to}
      </>
    );
  }
  return (
    <tr>
      <td className={T_TD}>{stop}</td>
      <td className={cn(T_TD, 'font-mono')}>{span}</td>
      <td className={cn(T_TD, NUM, 'text-right')}>{minutes ?? <Dash />}</td>
    </tr>
  );
}

/** One of the job-wide wait figures under the stops: total, free or charged. */
function WaitSumRow({
  label,
  note,
  minutes,
  strong = false,
}: {
  label: string;
  note: string;
  minutes: number | null;
  strong?: boolean;
}) {
  return (
    <tr>
      <td className={cn(T_TD, strong && 'font-semibold text-foreground')}>{label}</td>
      <td className={cn(T_TD, 'text-[12px] text-muted-foreground')}>{note}</td>
      <td className={cn(T_TD, NUM, 'text-right', strong && 'font-semibold')}>
        {minutes ?? <Dash />}
      </td>
    </tr>
  );
}

interface ItemRow {
  key: string;
  qty: number;
  description: string;
  ref: string | null;
  weightLb: number | null;
  dims: string | null;
}

/** "12×8×6 in", a missing side as a dash; null when no side is known. */
function dimsOf(i: ItemDto): string | null {
  const sides = [i.lengthIn, i.widthIn, i.heightIn];
  if (sides.every((s) => s == null)) return null;
  return `${sides.map((s) => (s == null ? '—' : num(Number(s)))).join('×')} in`;
}

function ItemsBlock({ line, items }: { line: InvoiceLineDto; items: ItemDto[] | undefined }) {
  const rows: ItemRow[] = items
    ? items.map((i) => ({
        key: i.id,
        qty: i.qty,
        description: i.description,
        ref: i.barcode,
        weightLb: i.weightLb,
        dims: dimsOf(i),
      }))
    : line.consignment.items.map((i, n) => ({
        key: String(n),
        qty: i.qty,
        description: i.description,
        ref: null,
        weightLb: i.weightLb,
        dims: null,
      }));

  return (
    <section className="mt-[18px]">
      <Label>Items</Label>
      <table className="w-full border-collapse">
        <thead>
          <tr>
            <th className={cn(T_TH, 'text-right')}>Qty</th>
            <th className={T_TH}>Description</th>
            <th className={T_TH}>Ref</th>
            <th className={cn(T_TH, 'text-right')}>Weight</th>
            <th className={T_TH}>L×W×H</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={5} className={cn(T_TD, 'text-muted-foreground')}>
                No items on this order
              </td>
            </tr>
          ) : (
            rows.map((r) => (
              <tr key={r.key}>
                <td className={cn(T_TD, NUM, 'text-right')}>{r.qty}</td>
                <td className={T_TD}>{r.description}</td>
                <td className={T_TD}>{r.ref ?? <Dash />}</td>
                <td className={cn(T_TD, NUM, 'whitespace-nowrap text-right')}>
                  {r.weightLb == null ? <Dash /> : `${num(Number(r.weightLb))} lb`}
                </td>
                <td className={cn(T_TD, 'whitespace-nowrap')}>{r.dims ?? <Dash />}</td>
              </tr>
            ))
          )}
        </tbody>
        {rows.length > 1 && (
          <tfoot>
            <tr>
              <td className={cn(T_TD, NUM, 'text-right font-semibold')}>{line.consignment.qty}</td>
              <td colSpan={2} className={T_TD} />
              <td className={cn(T_TD, NUM, 'whitespace-nowrap text-right font-semibold')}>
                {num(Number(line.consignment.weightLb))} lb
              </td>
              <td className={T_TD} />
            </tr>
          </tfoot>
        )}
      </table>
    </section>
  );
}

function ProofCard({
  title,
  proof,
}: {
  title: 'Pickup' | 'Delivery';
  proof: PodLegDto | undefined;
}) {
  const pieces =
    proof?.itemCount == null
      ? ''
      : ` · ${proof.itemCount} ${proof.itemCount === 1 ? 'piece' : 'pieces'}`;
  return (
    <div className={SUBCARD}>
      <div className="mb-2 flex flex-wrap items-center gap-2 font-bold text-foreground">
        <Icon name="camera" size={15} />
        {proof?.signedByName ? `${title} · signed by ${proof.signedByName}` : title}
      </div>
      {proof ? (
        <div className="text-[12.5px] text-foreground">
          <p className="py-0.5">
            <span className="text-muted-foreground">Captured</span>{' '}
            {clockSec(proof.capturedAt)}
            {pieces}
          </p>
          {proof.gps && (
            <p className="py-0.5">
              <span className="text-muted-foreground">Driver was at</span>{' '}
              <span className="font-mono text-[12px]">{coord(proof.gps.lat, proof.gps.lng)}</span>
              {proof.gps.accuracyM != null && (
                <span className="text-muted-foreground"> ±{Math.round(proof.gps.accuracyM)} m</span>
              )}
            </p>
          )}
          {proof.gps?.fixAt && (
            <p className="py-0.5">
              <span className="text-muted-foreground">GPS fix</span>{' '}
              {businessDate(proof.gps.fixAt) === businessDate(proof.capturedAt)
                ? clockSec(proof.gps.fixAt)
                : `${dayMonth(proof.gps.fixAt)}, ${clockSec(proof.gps.fixAt)}`}
            </p>
          )}
        </div>
      ) : (
        <p className="text-[12.5px] text-muted-foreground">No proof captured</p>
      )}
    </div>
  );
}

function TimelineBlock({ events }: { events: TimelineDto[] }) {
  const ordered = inOrder(events);
  const first = ordered[0].recordedAt;
  const last = ordered[ordered.length - 1].recordedAt;
  const multiDay = businessDate(first) !== businessDate(last);

  return (
    <section className="mt-[18px]">
      <Label>
        Timeline · {multiDay ? `${dayMonth(first)} – ${fullDay(last)}` : fullDay(first)}
      </Label>
      <ol className="m-0 list-none p-0">
        {ordered.map((e, i) => (
          <li key={e.id} className="relative grid grid-cols-[18px_1fr_auto] gap-2.5 pb-3">
            {i < ordered.length - 1 && (
              <span
                aria-hidden
                className="absolute bottom-[-2px] left-2 top-3.5 w-0.5 bg-line-subtle"
              />
            )}
            <span
              aria-hidden
              className={cn(
                'relative ml-[3px] mt-[3px] size-3 rounded-full border-2',
                e.toStatus === 'DELIVERED'
                  ? 'border-success bg-success'
                  : 'border-primary bg-accent-line',
              )}
            />
            <div className="min-w-0">
              <div className="font-semibold text-foreground">
                {e.fromStatus == null ? 'Logged' : e.toStatusLabel}
              </div>
              <div className="whitespace-pre-line text-[12px] text-muted-foreground">
                by{' '}
                {/* The driver on a step dispatch set is whose job it is, not who did it. */}
                {(e.isOverride || e.toStatus === 'ASSIGNED' || e.toStatus === 'UNASSIGNED'
                  ? null
                  : e.driver?.name) ??
                  e.actorEmail ??
                  'System'}
                {e.note ? ` · ${e.note}` : ''}
              </div>
            </div>
            <span className="whitespace-nowrap font-mono text-[12px]">
              {multiDay
                ? `${dayMonth(e.recordedAt)}, ${clockSec(e.recordedAt)}`
                : clockSec(e.recordedAt)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
