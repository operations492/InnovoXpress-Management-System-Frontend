/**
 * Ops Log — the internal, signed, append-only notes on one order.
 *
 * Operators and admins only: the server answers 403 to a driver on every notes
 * route, and nothing here is ever sent to the driver app or a customer.
 *
 * One `useOpsLog` query (filter=all) feeds everything; the filter chips work
 * client-side so switching them costs no request. Every close-out (Mark done,
 * Reinstate, Retract) asks for a reason, and the buttons only appear when the
 * server says the caller may use them (`note.can.*`).
 *
 * Bodies, reasons and names are rendered as plain text only.
 */
import { useId, useMemo, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type { OpsContactChannel, OpsNoteDto, OpsNoteKind, OpsNotesFilter } from '@/lib/api';
import { Badge, Button, Checkbox, Input, Select, Textarea } from '@/ui';
import { cn } from '@/lib/utils';
import { useOpsLog, useOpsLogActions } from './useOpsLog';
import {
  CHANNEL_LABEL,
  CHANNEL_ORDER,
  FILTER_LABEL,
  FILTER_ORDER,
  KIND_LABEL,
  KIND_ORDER,
  KIND_PLACEHOLDER,
  KIND_TONE,
  OPS_BODY_MAX,
  OPS_CONTACT_MAX,
  OPS_REASON_MAX,
  OPS_REASON_MIN,
  TONE_STYLE,
  channelLabel,
  errorText,
  filterNotes,
  formatOpsTime,
  initials,
  isOpenAction,
  isRetracted,
  isStandingCancellation,
  opsStatusLabel,
  reinstateEffect,
  roleLabel,
} from './opsLogFormat';

export interface OpsLogPanelProps {
  consignmentId: string;
  /** The order's current status, which decides what lifting a cancellation does to it. */
  status: string;
  /** Focus the composer on mount (e.g. opened straight onto the Ops Log tab). */
  autoFocus?: boolean;
}

type NoteAction = 'resolve' | 'withdraw' | 'retract';

const ACTION_COPY: Record<
  NoteAction,
  { button: string; prompt: string; placeholder: string; confirm: string; busy: string; hint?: string }
> = {
  resolve: {
    button: 'Mark done',
    prompt: 'What was done?',
    placeholder: 'e.g. Called the receiver — new window 3–5 PM',
    confirm: 'Mark done',
    busy: 'Saving…',
  },
  withdraw: {
    button: 'Reinstate',
    prompt: 'Why is the order going ahead after all?',
    placeholder: 'e.g. Customer called back — ship as booked',
    confirm: 'Reinstate order',
    busy: 'Reinstating…',
    hint: 'The cancellation stays in the log',
  },
  retract: {
    button: 'Retract',
    prompt: 'Why retract this entry?',
    placeholder: 'e.g. Logged on the wrong order',
    confirm: 'Retract entry',
    busy: 'Retracting…',
    hint: 'The entry stays in the log, struck through, and stops counting',
  },
};

export function OpsLogPanel({ consignmentId, status, autoFocus }: OpsLogPanelProps) {
  const query = useOpsLog(consignmentId);
  const actions = useOpsLogActions(consignmentId);
  const [filter, setFilter] = useState<OpsNotesFilter>('all');
  const [openForm, setOpenForm] = useState<{ noteId: string; action: NoteAction } | null>(null);

  const data = query.data;
  const notes = useMemo(() => data?.data ?? [], [data]);
  const visible = useMemo(() => filterNotes(notes, filter), [notes, filter]);

  const counts: Record<OpsNotesFilter, number> = useMemo(
    () => ({
      all: notes.filter((n) => !isRetracted(n)).length,
      open: notes.filter(isOpenAction).length,
      cancellation: notes.filter((n) => n.kind === 'CANCELLATION' && !isRetracted(n)).length,
      exception: notes.filter((n) => n.kind === 'EXCEPTION' && !isRetracted(n)).length,
    }),
    [notes],
  );

  const runAction = (noteId: string, action: NoteAction, text: string) => {
    const m = action === 'resolve' ? actions.resolve : action === 'withdraw' ? actions.withdraw : actions.retract;
    return m.mutateAsync({ noteId, text });
  };

  // One reason form at a time. While a close-out is in flight the other entries'
  // buttons are locked, so its form stays mounted to show a failure.
  const closing = actions.resolve.isPending || actions.withdraw.isPending || actions.retract.isPending;

  return (
    <section aria-label="Ops Log" className="flex flex-col gap-3 text-[12.5px]">
      <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
        Internal only — never shown to drivers or customers.
      </p>

      <Composer autoFocus={autoFocus} onAdded={() => setFilter('all')} add={actions.add} />

      <div role="group" aria-label="Filter entries" className="flex flex-wrap items-center gap-1.5">
        {FILTER_ORDER.map((f) => {
          const active = filter === f;
          return (
            <button
              key={f}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(f)}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs transition-colors',
                active
                  ? 'border-primary bg-accent-tint font-medium text-primary'
                  : 'border-border bg-card text-muted-foreground hover:text-foreground',
              )}
            >
              {FILTER_LABEL[f]}
              {counts[f] > 0 && <span className="tabular-nums">({counts[f]})</span>}
            </button>
          );
        })}
      </div>

      {!data && query.isLoading && <p className="text-xs text-muted-foreground">Loading the Ops Log…</p>}

      {!data && query.isError && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <span>{errorText(query.error, 'Could not load the Ops Log.')}</span>
          <Button type="button" size="sm" variant="utility" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      )}

      {data && visible.length === 0 && (
        <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
          {notes.length === 0 ? 'Nothing logged yet.' : 'No entries match this filter.'}
        </p>
      )}

      {visible.length > 0 && (
        <ol aria-label="Ops Log entries" className="flex flex-col gap-2">
          {visible.map((note) => (
            <NoteEntry
              key={note.id}
              note={note}
              orderStatus={status}
              formAction={openForm?.noteId === note.id ? openForm.action : null}
              actionsLocked={closing}
              onOpenForm={(action) => setOpenForm({ noteId: note.id, action })}
              onCloseForm={() => setOpenForm(null)}
              onSubmit={async (action, text) => {
                await runAction(note.id, action, text);
                // Close only this entry's form, never one opened since.
                setOpenForm((cur) => (cur?.noteId === note.id ? null : cur));
              }}
            />
          ))}
        </ol>
      )}

      {data?.bookingNote && (
        <div className="rounded-lg border bg-muted/40 p-3">
          <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Booking note (internal)
          </div>
          <p className="whitespace-pre-wrap break-words text-foreground">{data.bookingNote}</p>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ composer */

type AddMutation = ReturnType<typeof useOpsLogActions>['add'];

function Composer({ autoFocus, add, onAdded }: { autoFocus?: boolean; add: AddMutation; onAdded: () => void }) {
  const uid = useId();
  const kindId = `${uid}-kind`;
  const bodyId = `${uid}-body`;
  const counterId = `${uid}-left`;

  const [kind, setKind] = useState<OpsNoteKind>('NOTE');
  const [body, setBody] = useState('');
  const [contactName, setContactName] = useState('');
  const [channel, setChannel] = useState<OpsContactChannel | ''>('');
  const [needsAction, setNeedsAction] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const showContact = kind === 'CUSTOMER' || kind === 'CANCELLATION';
  const contactRequired = kind === 'CANCELLATION';
  const forcedAction = kind === 'EXCEPTION';
  const trimmedBody = body.trim();
  const trimmedContact = contactName.trim();
  const left = OPS_BODY_MAX - body.length;

  const contactOk = !contactRequired || (trimmedContact.length > 0 && channel !== '');
  const canSubmit =
    !add.isPending && trimmedBody.length > 0 && trimmedBody.length <= OPS_BODY_MAX && contactOk;

  const submit = async () => {
    if (!canSubmit) {
      if (trimmedBody.length > 0 && !contactOk) setError('A cancellation needs who asked for it and how.');
      return;
    }
    setError(null);
    try {
      await add.mutateAsync({
        kind,
        body: trimmedBody,
        contactName: showContact && trimmedContact ? trimmedContact : undefined,
        contactChannel: showContact && channel ? channel : undefined,
        needsAction: forcedAction ? true : needsAction,
      });
      setBody('');
      setContactName('');
      setChannel('');
      setNeedsAction(false);
      setKind('NOTE');
      onAdded();
    } catch (err) {
      setError(errorText(err, 'Could not add to the log.'));
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <form onSubmit={onSubmit} aria-label="Add to the Ops Log" className="rounded-lg border bg-card p-3 shadow-xs">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={kindId} className="text-xs text-muted-foreground">
          Type
        </label>
        <Select
          id={kindId}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as OpsNoteKind);
            setError(null);
          }}
          options={KIND_ORDER.map((k) => ({ value: k, label: KIND_LABEL[k] }))}
          disabled={add.isPending}
          style={{ width: 190 }}
        />
      </div>

      {showContact && (
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_170px]">
          <Input
            aria-label={contactRequired ? 'Contact name (required)' : 'Contact name'}
            aria-required={contactRequired}
            placeholder={contactRequired ? 'Who asked to cancel? (required)' : 'Contact name (optional)'}
            value={contactName}
            maxLength={OPS_CONTACT_MAX}
            onChange={(e) => setContactName(e.target.value)}
            disabled={add.isPending}
          />
          <Select
            aria-label={contactRequired ? 'Contact channel (required)' : 'Contact channel'}
            aria-required={contactRequired}
            placeholder={contactRequired ? 'Channel (required)' : 'Channel'}
            value={channel}
            onChange={(e) => setChannel(e.target.value as OpsContactChannel | '')}
            options={CHANNEL_ORDER.map((c) => ({ value: c, label: CHANNEL_LABEL[c] }))}
            disabled={add.isPending}
          />
        </div>
      )}

      <label htmlFor={bodyId} className="sr-only">
        {KIND_LABEL[kind]} text
      </label>
      <Textarea
        id={bodyId}
        className="mt-2"
        rows={3}
        value={body}
        maxLength={OPS_BODY_MAX}
        placeholder={KIND_PLACEHOLDER[kind]}
        aria-describedby={counterId}
        autoFocus={autoFocus}
        disabled={add.isPending}
        onChange={(e) => {
          setBody(e.target.value);
          if (error) setError(null);
        }}
        onKeyDown={onKeyDown}
      />
      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span id={counterId} className={cn('tabular-nums', left < 100 && 'text-warning')}>
          {left.toLocaleString('en-US')} characters left
        </span>
        <span className="hidden sm:inline">Ctrl+Enter to add</span>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <Checkbox
          label={forcedAction ? 'Needs action (always, for an exception)' : 'Needs action'}
          checked={forcedAction || needsAction}
          disabled={forcedAction || add.isPending}
          onChange={(e) => setNeedsAction(e.target.checked)}
        />
        <Button type="submit" variant={kind === 'CANCELLATION' ? 'danger' : 'primary'} size="sm" disabled={!canSubmit}>
          {add.isPending ? 'Adding…' : 'Add to log'}
        </Button>
      </div>

      {kind === 'CANCELLATION' && (
        <p className="mt-2 text-[11.5px] text-muted-foreground">
          Records that the customer cancelled and sets the order to Cancelled. It leaves the driver&apos;s job list,
          and no driver can be assigned until it is reinstated. If a driver is attached it is flagged for action.
        </p>
      )}

      {error && (
        <p role="alert" className="mt-2 rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

/* --------------------------------------------------------------------- entry */

function NoteEntry({
  note,
  orderStatus,
  formAction,
  actionsLocked,
  onOpenForm,
  onCloseForm,
  onSubmit,
}: {
  note: OpsNoteDto;
  orderStatus: string;
  formAction: NoteAction | null;
  /** Another entry's close-out is in flight. */
  actionsLocked: boolean;
  onOpenForm: (action: NoteAction) => void;
  onCloseForm: () => void;
  onSubmit: (action: NoteAction, text: string) => Promise<void>;
}) {
  const retracted = isRetracted(note);
  const open = isOpenAction(note);
  const standing = isStandingCancellation(note);
  const done = note.needsAction && note.resolved != null;
  const tone = KIND_TONE[note.kind];
  const who = `${KIND_LABEL[note.kind]} by ${note.author.name}`;

  const available: NoteAction[] = [];
  if (note.can.resolve) available.push('resolve');
  if (note.can.withdraw) available.push('withdraw');
  if (note.can.retract) available.push('retract');

  return (
    <li
      className={cn(
        'flex gap-2.5 rounded-lg border bg-card p-3 shadow-xs',
        standing && 'border-danger/40 bg-danger/5',
        !standing && open && 'border-warning/50',
        retracted && 'opacity-75',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
          standing ? 'bg-danger/10 text-danger' : 'bg-accent-tint text-primary',
        )}
      >
        {initials(note.author.name)}
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <span className="font-medium text-foreground">{note.author.name}</span>
          <span className="text-muted-foreground">{roleLabel(note.author.role)}</span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <time dateTime={note.createdAt} className="text-muted-foreground">
            {formatOpsTime(note.createdAt)}
          </time>
          <span className="ml-auto flex flex-wrap items-center gap-1">
            <Badge tone={tone} style={TONE_STYLE[tone]}>
              {KIND_LABEL[note.kind]}
            </Badge>
            {open && (
              <Badge tone="warning" style={TONE_STYLE.warning}>
                OPEN
              </Badge>
            )}
            {done && !retracted && <Badge tone="neutral">DONE</Badge>}
          </span>
        </div>

        <div className="mt-0.5 text-[11.5px] text-muted-foreground">
          while {opsStatusLabel(note.statusAtWrite)}
          {note.driverAtWrite ? ` · driver ${note.driverAtWrite.name}` : ' · no driver'}
        </div>

        {note.contact && (
          <div className={cn('mt-1 text-[11.5px]', retracted && 'line-through')}>
            <span className="text-muted-foreground">Contact: </span>
            <span className="font-medium">{note.contact.name}</span>
            {note.contact.channel && (
              <span className="text-muted-foreground"> ({channelLabel(note.contact.channel)})</span>
            )}
          </div>
        )}

        <p
          className={cn(
            'mt-1.5 whitespace-pre-wrap break-words text-foreground',
            retracted && 'text-muted-foreground line-through',
          )}
        >
          {note.body}
        </p>

        {note.resolved && (
          <p className="mt-1.5 text-[11.5px] text-muted-foreground">
            <span className="font-medium text-foreground">Done</span> by {note.resolved.byName} at{' '}
            {formatOpsTime(note.resolved.at)}:{' '}
            <span className="whitespace-pre-wrap break-words text-foreground">{note.resolved.resolution}</span>
          </p>
        )}

        {note.withdrawn && (
          <p className="mt-1.5 text-[11.5px] text-muted-foreground">
            <span className="font-medium text-foreground">Reinstated</span> by {note.withdrawn.byName} at{' '}
            {formatOpsTime(note.withdrawn.at)}:{' '}
            <span className="whitespace-pre-wrap break-words text-foreground">{note.withdrawn.reason}</span>
          </p>
        )}

        {note.retracted && (
          <p className="mt-1.5 text-[11.5px] text-muted-foreground">
            <span className="font-medium text-foreground">Retracted</span> by {note.retracted.byName} at{' '}
            {formatOpsTime(note.retracted.at)}:{' '}
            <span className="whitespace-pre-wrap break-words text-foreground">{note.retracted.reason}</span>
          </p>
        )}

        {available.length > 0 && !formAction && (
          <div className="mt-2 flex flex-wrap items-center gap-1 border-t pt-2">
            {available.map((a) => (
              <Button
                key={a}
                type="button"
                size="sm"
                variant={a === 'retract' ? 'ghost' : 'utility'}
                aria-label={`${ACTION_COPY[a].button}: ${who}`}
                disabled={actionsLocked}
                onClick={() => onOpenForm(a)}
              >
                {ACTION_COPY[a].button}
              </Button>
            ))}
          </div>
        )}

        {formAction && (
          <ReasonForm
            action={formAction}
            context={who}
            // Retracting a cancellation that still stands reopens the order too.
            effect={standing ? reinstateEffect(orderStatus) : undefined}
            onCancel={onCloseForm}
            onSubmit={(text) => onSubmit(formAction, text)}
          />
        )}
      </div>
    </li>
  );
}

/* --------------------------------------------------------------- reason form */

function ReasonForm({
  action,
  context,
  effect,
  onCancel,
  onSubmit,
}: {
  action: NoteAction;
  context: string;
  /** What it does to the order, when this entry is what holds it. */
  effect?: string;
  onCancel: () => void;
  onSubmit: (text: string) => Promise<void>;
}) {
  const uid = useId();
  const copy = ACTION_COPY[action];
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = text.trim();
  const valid = trimmed.length >= OPS_REASON_MIN && trimmed.length <= OPS_REASON_MAX;

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(trimmed);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <form
      aria-label={`${copy.confirm}: ${context}`}
      className="mt-2 flex flex-col gap-1.5 border-t pt-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={`${uid}-reason`} className="text-[11.5px] font-medium text-foreground">
        {copy.prompt}
      </label>
      <Textarea
        id={`${uid}-reason`}
        rows={2}
        autoFocus
        value={text}
        maxLength={OPS_REASON_MAX}
        placeholder={copy.placeholder}
        aria-describedby={`${uid}-hint`}
        disabled={busy}
        onChange={(e) => {
          setText(e.target.value);
          if (error) setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void submit();
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      <p id={`${uid}-hint`} className="text-[11px] text-muted-foreground">
        {copy.hint ? `${copy.hint}${effect ? `; ${effect}` : ''}. ` : ''}At least {OPS_REASON_MIN} characters.
      </p>
      {error && (
        <p role="alert" className="rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          variant={action === 'resolve' ? 'primary' : action === 'retract' ? 'danger' : 'utility'}
          disabled={!valid || busy}
        >
          {busy ? copy.busy : copy.confirm}
        </Button>
      </div>
    </form>
  );
}
