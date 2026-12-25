/**
 * Ops Log — labels, tones and small pure helpers shared by the panel, the
 * cancellation banner and the table badges. No React here.
 *
 * The definitions mirror the server's (backend consignmentNotes rules):
 *  - standing cancellation = CANCELLATION, not withdrawn, not retracted
 *  - open action           = needsAction, not resolved, not retracted
 * Retracted entries stay listed (struck through) but never count.
 */
import type { CSSProperties } from 'react';
import type { OpsContactChannel, OpsNoteDto, OpsNoteKind, OpsNotesFilter } from '@/lib/api';
import type { BadgeProps } from '@/ui';
import { formatInZone } from '@/domain/businessTime';
import { statusLabel } from '@/domain/status';

/* ------------------------------------------------------------------ limits */

/** Server bounds (consignmentNote.schema.ts / the table CHECKs). */
export const OPS_BODY_MAX = 2000;
export const OPS_CONTACT_MAX = 120;
export const OPS_REASON_MIN = 3;
export const OPS_REASON_MAX = 500;

/* ------------------------------------------------------------------- kinds */

export const KIND_ORDER: readonly OpsNoteKind[] = ['NOTE', 'CUSTOMER', 'EXCEPTION', 'CANCELLATION'];

export const KIND_LABEL: Record<OpsNoteKind, string> = {
  NOTE: 'Note',
  CUSTOMER: 'Customer contact',
  EXCEPTION: 'Exception',
  CANCELLATION: 'Cancellation',
};

export type OpsTone = NonNullable<BadgeProps['tone']>;

export const KIND_TONE: Record<OpsNoteKind, OpsTone> = {
  NOTE: 'neutral',
  CUSTOMER: 'info',
  EXCEPTION: 'warning',
  CANCELLATION: 'danger',
};

/**
 * `Badge` renders `info` and `warning` with the same outline variant, so the
 * colour is carried by an inline style to keep the two kinds apart.
 */
export const TONE_STYLE: Partial<Record<OpsTone, CSSProperties>> = {
  info: { color: 'var(--color-info)', borderColor: 'var(--color-info)' },
  warning: { color: 'var(--color-warning)', borderColor: 'var(--color-warning)' },
};

/** Placeholder for the composer, by kind. */
export const KIND_PLACEHOLDER: Record<OpsNoteKind, string> = {
  NOTE: 'What should the team know about this order?',
  CUSTOMER: 'What did the customer ask for or tell us?',
  EXCEPTION: 'What went wrong, and what needs to happen next?',
  CANCELLATION: 'Why is the customer cancelling?',
};

/* ---------------------------------------------------------------- channels */

export const CHANNEL_ORDER: readonly OpsContactChannel[] = ['PHONE', 'EMAIL', 'PORTAL', 'IN_PERSON', 'OTHER'];

export const CHANNEL_LABEL: Record<OpsContactChannel, string> = {
  PHONE: 'Phone',
  EMAIL: 'Email',
  PORTAL: 'Portal',
  IN_PERSON: 'In person',
  OTHER: 'Other',
};

/** Label for a channel that may arrive as a plain string or be missing. */
export function channelLabel(channel: string | null | undefined): string {
  if (!channel) return '';
  return CHANNEL_LABEL[channel as OpsContactChannel] ?? channel;
}

/* ------------------------------------------------------------------ people */

/** "Sara Khan" → "SK", "ops@x.com" → "O", "" → "?". */
export function initials(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = (words[0] ?? '').charAt(0);
  const last = words.length > 1 ? (words[words.length - 1] ?? '').charAt(0) : '';
  return (first + last).toUpperCase();
}

export function roleLabel(role: string | null | undefined): string {
  if (role === 'admin') return 'Admin';
  if (role === 'operator') return 'Operator';
  return role ?? '';
}

/* ------------------------------------------------------------ status, time */

/** The console's status label ("En Route to Pickup"), tolerant of unknowns. */
export function opsStatusLabel(status: string | null | undefined): string {
  return status ? statusLabel(status) : '';
}

/** "Dec 15, 3:02 PM" in the business time zone, whatever the device zone. */
export function formatOpsTime(at: string | Date | null | undefined): string {
  if (!at) return '';
  return formatInZone(at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, 'en-US');
}

/* ------------------------------------------------------------- definitions */

export function isRetracted(note: Pick<OpsNoteDto, 'retracted'>): boolean {
  return note.retracted != null;
}

export function isOpenAction(note: Pick<OpsNoteDto, 'needsAction' | 'resolved' | 'retracted'>): boolean {
  return note.needsAction && note.resolved == null && note.retracted == null;
}

export function isStandingCancellation(note: Pick<OpsNoteDto, 'kind' | 'withdrawn' | 'retracted'>): boolean {
  return note.kind === 'CANCELLATION' && note.withdrawn == null && note.retracted == null;
}

/** Client-side filter over the full (filter=all) list. */
/**
 * What lifting a standing cancellation does to the order itself, which the
 * server decides from its status. Reinstate and Retract both lift it.
 */
export function reinstateEffect(status: string): string {
  if (status === 'CANCELLED')
    return 'the order goes back to Picked Up if its driver has the goods, otherwise to Unassigned';
  if (status === 'FAILED') return 'the order stays Failed';
  return 'drivers can be assigned again';
}

export function filterNotes(notes: readonly OpsNoteDto[], filter: OpsNotesFilter): OpsNoteDto[] {
  switch (filter) {
    case 'open':
      return notes.filter(isOpenAction);
    case 'cancellation':
      return notes.filter((n) => n.kind === 'CANCELLATION');
    case 'exception':
      return notes.filter((n) => n.kind === 'EXCEPTION');
    default:
      return [...notes];
  }
}

export const FILTER_LABEL: Record<OpsNotesFilter, string> = {
  all: 'All',
  open: 'Open actions',
  cancellation: 'Cancellations',
  exception: 'Exceptions',
};

export const FILTER_ORDER: readonly OpsNotesFilter[] = ['all', 'open', 'cancellation', 'exception'];

/** Best human message for a failed request. */
export function errorText(err: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}
