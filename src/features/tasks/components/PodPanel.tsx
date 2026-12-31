/**
 * Proof of delivery, read-only.
 *
 * Deliberately has no delete or replace: proof is the evidence a job happened,
 * and an operator being able to remove it from the record would defeat the
 * point. (Swapping a blurry file is an admin-only API call, not a console
 * action.)
 *
 * When dispatch moves an order back, its proofs leave the current ones and are
 * kept as history. They are shown apart, under Earlier proofs, so a reader can
 * never take one for the evidence of the job as it stands now.
 *
 * The image links are SIGNED and expire in about five minutes, so this refetches
 * whenever the tab is opened rather than caching them.
 */
import { useCallback, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Icon } from '@/ui';
import { api } from '@/lib/api';
import type { EarlierProofDto, PodFileDto, PodLegDto } from '@/lib/api';
import { businessClock, businessDate, businessTimeZone, formatInZone } from '@/domain/businessTime';

const LEG_LABEL: Record<PodLegDto['leg'], string> = {
  PICKUP: 'Pickup',
  DELIVERY: 'Delivery',
};

export function PodPanel({
  consignmentId,
  orderNo,
}: {
  consignmentId: string;
  orderNo: string;
}) {
  const pod = useQuery({
    queryKey: ['pod', consignmentId],
    queryFn: () => api.getPod(consignmentId),
    // Shorter than the ~5 minute signature lifetime, so a stale link is never
    // handed to the browser.
    staleTime: 60_000,
    refetchOnMount: 'always',
  });

  const legs = pod.data?.proof ?? [];
  const earlier = pod.data?.earlier ?? [];

  if (pod.isPending) {
    return (
      <div className="grid gap-3">
        {[0, 1].map((i) => (
          <div key={i} className="h-44 animate-pulse rounded-xl bg-muted" />
        ))}
      </div>
    );
  }

  if (pod.isError) {
    return (
      <div className="rounded-xl border border-danger/30 bg-danger/5 p-4 text-sm text-danger">
        Could not load proof of delivery: {(pod.error as Error).message}
        <div className="mt-3">
          <Button variant="utility" size="sm" onClick={() => void pod.refetch()}>
            Try again
          </Button>
        </div>
      </div>
    );
  }

  const refresh = () => void pod.refetch();

  if (legs.length === 0 && earlier.length === 0) {
    return (
      <EmptyProof title="No proof captured yet">
        The driver captures a photo and a signature at pickup, and again at delivery. Each appears
        here the moment it is uploaded. An order that dispatch marked Picked&nbsp;up or Delivered by
        hand has none until then.
      </EmptyProof>
    );
  }

  return (
    <div className="grid gap-3">
      {legs.length === 0 && (
        <EmptyProof title="No current proof">
          Dispatch has changed this order, so the proof below is kept as history and does not count
          for the job as it stands now.
        </EmptyProof>
      )}

      {legs.map((leg) => (
        <LegCard
          key={leg.leg}
          leg={leg}
          filename={`${orderNo}-${leg.leg.toLowerCase()}`}
          onExpired={refresh}
        />
      ))}

      {earlier.length > 0 && (
        <EarlierProofs proofs={earlier} orderNo={orderNo} onExpired={refresh} />
      )}

      <p className="text-[11px] text-muted-foreground">
        Proof is part of the permanent record and cannot be edited or removed here. Image links are
        signed and expire after a few minutes — reopen this tab to refresh them.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function EmptyProof({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 px-4 py-10 text-center sm:px-6 sm:py-14">
      <Icon name="camera" size={22} />
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="max-w-md text-xs text-muted-foreground">{children}</p>
    </div>
  );
}

/** Proofs kept as history, newest first as the server sends them. */
function EarlierProofs({
  proofs,
  orderNo,
  onExpired,
}: {
  proofs: EarlierProofDto[];
  orderNo: string;
  onExpired: () => void;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="mt-2 grid gap-3">
      <div>
        <h3 id={headingId} className="text-sm font-semibold text-foreground">
          Earlier proofs ({proofs.length})
        </h3>
        <p className="text-xs text-muted-foreground">
          Kept as history after dispatch changed the order. They are not this order&apos;s current
          proof.
        </p>
      </div>
      {/* Keyed by id: one stop can have several earlier proofs. */}
      {proofs.map((p) => (
        <LegCard
          key={p.id}
          leg={p}
          history={{ since: p.supersededAt, reason: p.supersededReason }}
          filename={`${orderNo}-${p.leg.toLowerCase()}-earlier-${fileStamp(p.capturedAt)}`}
          onExpired={onExpired}
        />
      ))}
    </section>
  );
}

/** "2026-08-15-801AM": tells an order's saved files apart, in the time shown on screen. */
function fileStamp(at: string): string {
  return `${businessDate(at)}-${businessClock(at).replace(/[: ]/g, '')}`;
}

/** What a current and an earlier proof have in common. */
type ProofLeg = Omit<PodLegDto, 'replacedAt'> & Partial<Pick<PodLegDto, 'replacedAt'>>;

function LegCard({
  leg,
  history,
  filename,
  onExpired,
}: {
  leg: ProofLeg;
  /** Set on an earlier proof: when it stopped being the current one, and why. */
  history?: { since: string; reason: string | null };
  /** Start of the download names; the file's own name is added. */
  filename: string;
  onExpired: () => void;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2.5 sm:px-4">
        <span
          className={
            leg.leg === 'DELIVERY'
              ? 'rounded-full bg-accent-tint px-2.5 py-0.5 text-xs font-semibold text-primary'
              : 'rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold text-muted-foreground'
          }
        >
          {LEG_LABEL[leg.leg]}
        </span>

        <span className="font-mono text-xs text-muted-foreground">
          {formatInZone(leg.capturedAt)}
        </span>

        {leg.capturedByDriver && (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon name="truck" size={13} />
            {leg.capturedByDriver.name}
          </span>
        )}

        {leg.replacedAt && (
          <span className="rounded-full bg-warning/10 px-2 py-0.5 text-[11px] text-warning">
            File replaced{' '}
            {new Date(leg.replacedAt).toLocaleDateString(undefined, {
              timeZone: businessTimeZone(),
            })}
          </span>
        )}
      </header>

      {history && (
        <p className="border-b border-border bg-muted/40 px-3 py-2 text-xs text-foreground sm:px-4">
          <span className="text-muted-foreground">
            {`In history since ${formatInZone(history.since)}: `}
          </span>
          <span className="break-words">{history.reason?.trim() || 'no reason recorded'}</span>
        </p>
      )}

      <LegDetails leg={leg} />

      {/* Stacked on phones: two ~140px tiles would shrink a wide signature to a sliver. */}
      <div className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2 sm:p-4">
        <FileTile
          title="Photo"
          file={leg.photo}
          filename={`${filename}-photo`}
          onExpired={onExpired}
        />
        <FileTile
          title="Signature"
          file={leg.signature}
          filename={`${filename}-signature`}
          checkered
          onExpired={onExpired}
        />
      </div>
    </section>
  );
}

/**
 * What was recorded alongside the files: who signed, how many pieces, which
 * parcel code the driver scanned, and whether one signature covered a whole
 * route's pickup. Every field is optional — older servers send none of them.
 */
function LegDetails({ leg }: { leg: ProofLeg }) {
  const pieces = leg.itemCount;
  const batchSize = leg.batch?.size ?? 0;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2 text-xs text-muted-foreground sm:px-4">
      {leg.signedByName && (
        <span className="flex items-center gap-1.5">
          <Icon name="pencil" size={13} />
          {`Signed by ${leg.signedByName}`}
        </span>
      )}

      {pieces != null && (
        <span className="flex items-center gap-1.5">
          <Icon name="package" size={13} />
          {`${pieces} ${pieces === 1 ? 'piece' : 'pieces'}`}
        </span>
      )}

      <span className="font-mono text-[11px]">{scanLine(leg)}</span>

      {batchSize > 1 && (
        <span className="rounded-full bg-accent-tint px-2 py-0.5 text-[11px] font-medium text-primary">
          {`Batch pickup · one signature for ${batchSize} orders`}
        </span>
      )}
    </div>
  );
}

/** "Scanned" means the camera read it; "Typed in" means the driver keyed it. */
function scanLine(leg: ProofLeg): string {
  const code = leg.scanCode?.trim();
  if (!code) return 'Not scanned';
  if (leg.scanMethod === 'SCANNED') return `Scanned ${code}`;
  if (leg.scanMethod === 'KEYED') return `Typed in: ${code}`;
  // The API accepts a code without a method; show it without claiming how it was taken.
  return `Code: ${code}`;
}

function FileTile({
  title,
  file,
  filename,
  checkered = false,
  onExpired,
}: {
  title: string;
  file: PodFileDto;
  filename: string;
  /** Signatures are dark-on-transparent; a plain background hides them. */
  checkered?: boolean;
  onExpired: () => void;
}) {
  const [broken, setBroken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      await saveFile(file, filename);
    } catch {
      // Almost always an expired signature; pulling fresh links usually fixes it.
      setError('Link expired — refreshing');
      onExpired();
    } finally {
      setSaving(false);
    }
  }, [file, filename, onExpired]);

  return (
    <figure className="m-0 flex flex-col gap-2">
      <figcaption className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">{title}</span>
        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{kb(file.bytes)}</span>
      </figcaption>

      <a
        href={file.url}
        target="_blank"
        rel="noreferrer"
        title="Open full size"
        className={[
          'flex h-48 items-center justify-center overflow-hidden rounded-lg border border-border sm:h-40',
          checkered ? 'bg-[repeating-conic-gradient(var(--paper-check)_0_25%,var(--paper)_0_50%)] bg-[length:16px_16px]' : 'bg-muted',
        ].join(' ')}
      >
        {broken ? (
          <span className="px-3 text-center text-[11px] text-muted-foreground">
            Preview unavailable — the signed link may have expired
          </span>
        ) : (
          <img
            src={file.url}
            alt={title}
            loading="lazy"
            className="max-h-full max-w-full object-contain"
            onError={() => setBroken(true)}
          />
        )}
      </a>

      <Button variant="utility" size="sm" onClick={() => void download()} disabled={saving}>
        <span className="flex items-center justify-center gap-1.5">
          <Icon name="download" size={14} />
          {saving ? 'Saving…' : 'Download'}
        </span>
      </Button>

      {error && <span className="text-[11px] text-danger">{error}</span>}
    </figure>
  );
}

/* ------------------------------------------------------------------ */

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * Fetch to a blob, then save.
 *
 * `<a download>` is IGNORED for cross-origin URLs — and these are signed links
 * on supabase.co, so a plain download attribute would just navigate to the
 * image instead of saving it. Going via a blob keeps it a real download.
 */
async function saveFile(file: PodFileDto, filename: string): Promise<void> {
  const res = await fetch(file.url);
  if (!res.ok) throw new Error(String(res.status));
  const blob = await res.blob();

  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = `${filename}.${EXT[file.mime] ?? 'bin'}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking immediately can cancel the save in some browsers.
  window.setTimeout(() => URL.revokeObjectURL(href), 2_000);
}

function kb(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
