/**
 * Step 3 — every row with its status, and the two fixes an operator can make
 * here: a pin by hand, or leaving the row out.
 */
import { memo, useEffect, useRef, useState } from 'react';
import { Badge, Button } from '@/ui';
import { cn } from '@/lib/utils';
import { minutesToLabel, shortDate } from '@/domain/format';
import { AddressField } from '../components/AddressAutocomplete';
import type { AddressValue } from '../components/AddressAutocomplete';
import type { ImportRow, Pin } from './parseSheet';
import type { ReviewRow, RowStatus } from './reviewModel';

interface Props {
  rows: ReviewRow[];
  statuses: Map<number, RowStatus>;
  /** The level a row will get: its own, else the one picked for the file. */
  levelNameOf: (row: ImportRow) => string;
  /** True while orders are being sent: every row action is frozen. */
  busy: boolean;
  onPin: (key: number, pin: Pin) => void;
  onRemove: (key: number, removed: boolean) => void;
}

const addressValueFor = (r: ReviewRow): AddressValue => ({
  line1: r.pin?.line1 ?? r.row.values.address ?? '',
  city: r.pin?.city ?? r.row.values.city ?? '',
  province: r.pin?.province ?? r.row.values.province ?? '',
  postcode: r.pin?.postcode ?? r.row.values.postcode ?? '',
  lat: r.pin?.lat ?? null,
  lng: r.pin?.lng ?? null,
});

/** "2026-12-11T14:30" → "Dec 11, 2026 2:30 PM". The year shows, so a wrong one is seen. */
const deadlineLabel = (wall: string) =>
  `${shortDate(wall)}, ${wall.slice(0, 4)} ${minutesToLabel(Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14)))}`;

export function ReviewStep({ rows, statuses, levelNameOf, busy, onPin, onRemove }: Props) {
  const [fixingKey, setFixingKey] = useState<number | null>(null);
  const fixing = fixingKey === null ? null : (rows.find((r) => r.key === fixingKey) ?? null);
  const fixRef = useRef<HTMLDivElement | null>(null);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const withErrors = rows.filter((r) => ['error', 'failed'].includes(statuses.get(r.key)?.kind ?? ''));
  // With the last one gone the others come back, and stay when one is restored.
  if (onlyErrors && withErrors.length === 0) setOnlyErrors(false);
  const shown = onlyErrors ? withErrors : rows;

  /*
   * Open the picker straight away. The picker modal itself is private to
   * AddressAutocomplete — only the summary field that opens it is exported —
   * so this presses that field's button on the operator's behalf. The panel
   * stays as a way back in if they cancel the picker.
   */
  useEffect(() => {
    if (fixingKey === null) return;
    fixRef.current?.querySelector<HTMLButtonElement>('button')?.click();
  }, [fixingKey]);

  useEffect(() => {
    if (busy) setFixingKey(null);
  }, [busy]);

  return (
    <div className="flex flex-col gap-2">
      {fixing && (
        <div ref={fixRef} className="flex items-end gap-2 rounded-lg border border-border bg-muted/40 p-3">
          <div className="min-w-0 flex-1">
            <AddressField
              key={fixing.key}
              label={`Delivery address — row ${fixing.row.sourceRow}`}
              tone="drop"
              value={addressValueFor(fixing)}
              onSave={(v) => {
                if (v.lat !== null && v.lng !== null) {
                  onPin(fixing.key, {
                    line1: v.line1,
                    city: v.city,
                    province: v.province,
                    postcode: v.postcode,
                    lat: v.lat,
                    lng: v.lng,
                  });
                }
                setFixingKey(null);
              }}
            />
          </div>
          <Button variant="ghost" size="sm" className="max-md:h-9" onClick={() => setFixingKey(null)}>
            Close
          </Button>
        </div>
      )}

      {withErrors.length > 0 && (
        <Button variant="utility" size="sm" className="self-start max-md:h-9" onClick={() => setOnlyErrors((o) => !o)}>
          {onlyErrors ? 'Show all rows' : 'Show errors only'}
        </Button>
      )}

      <div className="max-h-[48vh] overflow-auto rounded-lg border border-border">
        {/* Fixed, so that a long address or message wraps or is cut and never pushes the buttons out of sight. */}
        <table className="w-full min-w-[1000px] table-fixed border-collapse text-sm">
          <thead className="sticky top-0 z-[1] bg-table-strip text-left text-xs text-muted-foreground">
            <tr>
              <th className="w-12 px-3 py-2 font-medium">Row</th>
              <th className="w-[140px] px-3 py-2 font-medium">Receiver</th>
              <th className="px-3 py-2 font-medium">Address</th>
              <th className="w-[100px] px-3 py-2 font-medium">City</th>
              <th className="w-12 px-3 py-2 text-right font-medium">Pcs</th>
              <th className="w-[130px] px-3 py-2 font-medium">Deliver before</th>
              <th className="w-[110px] px-3 py-2 font-medium">Service level</th>
              <th className="w-[230px] px-3 py-2 font-medium">Status</th>
              <th className="w-[150px] px-3 py-2" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <Row
                key={r.key}
                r={r}
                s={statuses.get(r.key) ?? LOOKING}
                levelName={levelNameOf(r.row)}
                busy={busy}
                onFix={() => setFixingKey(r.key)}
                onRemove={(removed) => {
                  if (removed) setFixingKey((k) => (k === r.key ? null : k));
                  onRemove(r.key, removed);
                }}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const LOOKING: RowStatus = { kind: 'looking', needsCity: false };

interface RowProps {
  r: ReviewRow;
  s: RowStatus;
  levelName: string;
  busy: boolean;
  onFix: () => void;
  onRemove: (removed: boolean) => void;
}

/**
 * Several pins land every second and a file has up to 1,000 rows, so only the
 * row that changed is drawn again. The two callbacks are left out of the
 * comparison on purpose: all they carry is the row's key, which never changes.
 */
const Row = memo(
  function Row({ r, s, levelName, busy, onFix, onRemove }: RowProps) {
    const v = r.row.values;
    const pinText = r.pin ? [r.pin.line1, r.pin.city].filter(Boolean).join(', ') : '';
    const removed = s.kind === 'removed';
    return (
      <tr className={cn('border-t border-border align-top', removed && 'text-muted-foreground')}>
        <td className="px-3 py-2 font-mono text-xs">{r.row.sourceRow}</td>
        <td className="px-3 py-2">
          <span className={cn('block truncate', removed && 'line-through')} title={v.receiverName}>
            {v.receiverName ?? '—'}
          </span>
        </td>
        <td className="px-3 py-2">
          <span className={cn('block truncate', removed && 'line-through')} title={v.address}>
            {v.address ?? '—'}
          </span>
          {pinText && (
            <span className="block truncate text-[11px] text-muted-foreground" title={pinText}>
              Pin: {pinText}
            </span>
          )}
        </td>
        <td className="px-3 py-2">
          <span className="block truncate">{v.city ?? r.pin?.city ?? '—'}</span>
        </td>
        <td className="px-3 py-2 text-right tabular-nums">{v.pieces ?? '1'}</td>
        <td className="px-3 py-2 break-words">
          {r.times.deliverBefore ? deadlineLabel(r.times.deliverBefore) : (v.deliverBefore ?? '—')}
          {r.times.standard && r.times.deliverBefore && (
            <span className="block text-[11px] text-muted-foreground">Standard time</span>
          )}
        </td>
        <td className="px-3 py-2">
          <span className="block truncate" title={levelName}>
            {levelName}
          </span>
        </td>
        <td className="px-3 py-2 break-words">
          <StatusBadge status={s} />
          {s.kind === 'error' && (
            <ul className="mt-1 flex flex-col gap-0.5 text-[11px] text-danger">
              {s.messages.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
          {(s.kind === 'failed' || s.kind === 'not-sent' || s.kind === 'unknown') && (
            <p className="mt-1 text-[11px] text-danger">{s.message}</p>
          )}
          {/* Created before its address was found: nothing else says which orders end up without a pin. */}
          {s.kind === 'created' && !r.pin && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              {r.pin === undefined ? 'Finding the address…' : r.lookupFailed ? 'No pin yet: lookup failed' : 'No pin: no match'}
            </p>
          )}
        </td>
        <td className="px-3 py-2 text-right">
          {s.kind === 'created' ? null : s.kind === 'removed' ? (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => onRemove(false)}>
              Restore
            </Button>
          ) : (
            <span className="inline-flex gap-1">
              {/* An unanswered row may already be an order with this pin; another one would be lost without a word. */}
              {!(s.kind === 'unknown' && r.pin) && (
                <Button variant="ghost" size="sm" disabled={busy} onClick={onFix}>
                  Fix pin
                </Button>
              )}
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => onRemove(true)}>
                Remove
              </Button>
            </span>
          )}
        </td>
      </tr>
    );
  },
  (a, b) =>
    a.r === b.r && a.busy === b.busy && a.levelName === b.levelName && JSON.stringify(a.s) === JSON.stringify(b.s),
);

function StatusBadge({ status }: { status: RowStatus }) {
  switch (status.kind) {
    case 'looking':
      return <Badge tone="neutral">Looking up…</Badge>;
    case 'ready':
      return <Badge tone="info">Ready</Badge>;
    case 'lookup-failed':
      return <Badge tone="warning">Lookup failed</Badge>;
    case 'no-pin':
      return <Badge tone="warning">No match</Badge>;
    case 'error':
      return <Badge tone="danger">Error</Badge>;
    case 'created':
      return <Badge tone="accent">Created · {status.orderNo}</Badge>;
    case 'failed':
      return <Badge tone="danger">Failed</Badge>;
    case 'not-sent':
      return <Badge tone="warning">Not sent</Badge>;
    case 'unknown':
      return <Badge tone="warning">Unconfirmed</Badge>;
    case 'removed':
      return <Badge tone="neutral">Removed</Badge>;
  }
}
