/**
 * Step 3 — every row with its status, and the two fixes an operator can make
 * here: a pin by hand, or leaving the row out.
 */
import { useEffect, useRef, useState } from 'react';
import { Badge, Button } from '@/ui';
import { cn } from '@/lib/utils';
import { AddressField } from '../components/AddressAutocomplete';
import type { AddressValue } from '../components/AddressAutocomplete';
import type { Pin } from './parseSheet';
import type { ReviewRow, RowStatus } from './reviewModel';

interface Props {
  rows: ReviewRow[];
  statuses: Map<number, RowStatus>;
  /** True while orders are being sent: every row action is frozen. */
  busy: boolean;
  onPin: (key: number, pin: Pin) => void;
  onRemove: (key: number, removed: boolean) => void;
  /** `unknown` rows only: the operator checked the orders table and wants it sent again. */
  onResend: (key: number) => void;
}

const addressValueFor = (r: ReviewRow): AddressValue => ({
  line1: r.pin?.line1 ?? r.row.values.address ?? '',
  city: r.pin?.city ?? r.row.values.city ?? '',
  province: r.pin?.province ?? r.row.values.province ?? '',
  postcode: r.pin?.postcode ?? r.row.values.postcode ?? '',
  lat: r.pin?.lat ?? null,
  lng: r.pin?.lng ?? null,
});

export function ReviewStep({ rows, statuses, busy, onPin, onRemove, onResend }: Props) {
  const [fixingKey, setFixingKey] = useState<number | null>(null);
  const fixing = fixingKey === null ? null : (rows.find((r) => r.key === fixingKey) ?? null);
  const fixRef = useRef<HTMLDivElement | null>(null);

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

      <div className="max-h-[48vh] overflow-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0 z-[1] bg-muted text-left text-xs text-muted-foreground">
            <tr>
              <th className="w-12 px-3 py-2 font-medium">Row</th>
              <th className="px-3 py-2 font-medium">Receiver</th>
              <th className="px-3 py-2 font-medium">Address</th>
              <th className="px-3 py-2 font-medium">City</th>
              <th className="w-12 px-3 py-2 text-right font-medium">Pcs</th>
              <th className="w-[220px] px-3 py-2 font-medium">Status</th>
              <th className="w-[150px] px-3 py-2" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const s = statuses.get(r.key) ?? { kind: 'looking' as const };
              const v = r.row.values;
              const pinText = r.pin ? [r.pin.line1, r.pin.city].filter(Boolean).join(', ') : '';
              const removed = s.kind === 'removed';
              return (
                <tr
                  key={r.key}
                  className={cn('border-t border-border align-top', removed && 'text-muted-foreground')}
                >
                  <td className="px-3 py-2 font-mono text-xs">{r.row.sourceRow}</td>
                  <td className="max-w-[180px] px-3 py-2">
                    <span className={cn('block truncate', removed && 'line-through')} title={v.receiverName}>
                      {v.receiverName ?? '—'}
                    </span>
                  </td>
                  <td className="max-w-[280px] px-3 py-2">
                    <span className={cn('block truncate', removed && 'line-through')} title={v.address}>
                      {v.address ?? '—'}
                    </span>
                    {pinText && (
                      <span className="block truncate text-[11px] text-muted-foreground" title={pinText}>
                        Pin: {pinText}
                      </span>
                    )}
                  </td>
                  <td className="max-w-[140px] px-3 py-2">
                    <span className="block truncate">{v.city ?? r.pin?.city ?? '—'}</span>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{v.pieces ?? '1'}</td>
                  <td className="px-3 py-2">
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
                  </td>
                  <td className="px-3 py-2 text-right">
                    {s.kind === 'created' ? null : s.kind === 'removed' ? (
                      <Button variant="ghost" size="sm" disabled={busy} onClick={() => onRemove(r.key, false)}>
                        Restore
                      </Button>
                    ) : (
                      <span className="inline-flex gap-1">
                        {s.kind === 'unknown' && (
                          <Button variant="ghost" size="sm" disabled={busy} onClick={() => onResend(r.key)}>
                            Resend
                          </Button>
                        )}
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setFixingKey(r.key)}>
                          Fix pin
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            if (fixingKey === r.key) setFixingKey(null);
                            onRemove(r.key, true);
                          }}
                        >
                          Remove
                        </Button>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: RowStatus }) {
  switch (status.kind) {
    case 'looking':
      return <Badge tone="neutral">Looking up…</Badge>;
    case 'ready':
      return <Badge tone="info">Ready</Badge>;
    case 'no-pin':
      return <Badge tone="warning">No pin</Badge>;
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
