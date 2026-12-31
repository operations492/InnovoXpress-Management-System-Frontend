/*
 * Price history tab of the invoice panel — every price change on one job, read
 * from the append-only price log. The server already returns the rows newest
 * first; this only lays them out. Nothing here edits anything: the log is
 * permanent by design.
 */
import { Icon, type IconName } from '@/ui';
import type { PriceLogDto } from '@/lib/api';
import { formatInZone } from '@/domain/businessTime';
import { money } from '@/features/quotes/format';
import { NUM } from './invoiceUi';

export interface PriceHistoryTabProps {
  rows: PriceLogDto[] | undefined;
  loading: boolean;
  error: Error | null;
}

interface Tile {
  icon: IconName;
  className: string;
}

// One icon tile per kind of entry. An event this build does not know yet falls
// back to a plain note rather than breaking the list.
const TILES: Partial<Record<string, Tile>> = {
  LINE_SOURCE_SWITCHED: { icon: 'refresh', className: 'bg-accent text-primary' },
  VALUE_CHANGED: { icon: 'pencil', className: 'bg-tag-warning text-tag-warning-text' },
  QUOTE_SAVED: { icon: 'check', className: 'bg-tag-success text-tag-success-text' },
};
const FALLBACK_TILE: Tile = { icon: 'note', className: 'bg-muted text-muted-foreground' };

/** "Dec 7, 5:02 PM", in the business time zone whatever the browser's is. */
function stamp(iso: string): string {
  return formatInZone(iso, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, 'en-US');
}

/** Who made the change: name, else email, else the system itself. */
function actorOf(actor: PriceLogDto['actor']): string {
  return actor.name?.trim() || actor.email?.trim() || 'System';
}

export function PriceHistoryTab({ rows, loading, error }: PriceHistoryTabProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-[18px] pb-[18px] pt-4">
        <p className="mb-1.5 text-[12.5px] text-muted-foreground">
          Every price change on this job — permanent, newest first.
        </p>
        {loading ? (
          <p className="text-[12.5px] text-muted-foreground">Loading…</p>
        ) : error ? (
          <p role="alert" className="text-[12.5px] text-destructive">
            {error.message}
          </p>
        ) : !rows?.length ? (
          <p className="text-[12.5px] text-muted-foreground">No price changes on this job yet.</p>
        ) : (
          <ul>
            {rows.map((r) => (
              <HistoryRow key={r.id} row={r} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function HistoryRow({ row }: { row: PriceLogDto }) {
  const tile = TILES[row.event] ?? FALLBACK_TILE;
  // A labelled value change reads as "Label  from → to". A quote save is built
  // from its fields ("Quote Q-000001 v1 saved for …") because the server's
  // sentence ends in the total, which the right-hand column already shows.
  // Anything else shows the sentence the server wrote. A value with nothing
  // before it — typed where the card had none — shows "—", as the server's own
  // message does.
  const change = row.label && row.to !== null ? { label: row.label, from: row.from ?? '—', to: row.to } : null;

  return (
    <li className="grid grid-cols-[86px_26px_minmax(0,1fr)_auto] items-start gap-2.5 border-b border-line-subtle py-2.5">
      <span className="pt-0.5 font-mono text-[12px] text-muted-foreground">{stamp(row.at)}</span>
      <span className={`grid h-[26px] w-[26px] place-items-center rounded-lg ${tile.className}`}>
        <Icon name={tile.icon} size={14} />
      </span>
      <div className="min-w-0 text-[13px] text-foreground">
        {change ? (
          <>
            <b className="font-semibold">{change.label}</b>{' '}
            <span className="font-mono">
              {change.from} → {change.to}
            </span>
          </>
        ) : row.event === 'QUOTE_SAVED' && row.quoteRef ? (
          <>
            Quote{' '}
            <b className="font-semibold">
              {row.quoteRef}
              {row.quoteVersion !== null ? ` v${row.quoteVersion}` : ''}
            </b>{' '}
            saved{row.orderNo ? ` for ${row.orderNo}` : ''}
          </>
        ) : (
          row.message
        )}
        <div className="mt-0.5 text-[12px] text-muted-foreground">
          {actorOf(row.actor)}
          {row.invoiceNumber && ` · invoice ${row.invoiceNumber}`}
          {row.reason && ` · reason “${row.reason}”`}
        </div>
      </div>
      <span className={`pt-0.5 text-[12px] text-body ${NUM}`}>
        {row.amount !== null ? money(row.amount) : null}
      </span>
    </li>
  );
}
