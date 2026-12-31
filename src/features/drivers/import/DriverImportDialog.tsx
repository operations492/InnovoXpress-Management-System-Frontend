/**
 * Import drivers from an Excel / CSV list: Upload › Match › Review.
 *
 * The same window and the same first steps as the consignment import. Review
 * says of every row whether it is a new driver, one who is there already (Skip
 * unless Update is chosen) or one that needs fixing. Rows are sent 50 at a time
 * and reported one by one: what was saved stays saved, and "Retry failed" sends
 * only the rest. Passwords are never shown, and gone when the window closes.
 */
import { useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckIcon, TriangleAlertIcon } from 'lucide-react';
import { Button, Icon, Input, Modal, Switch } from '@/ui';
import { cn } from '@/lib/utils';
import { ApiError, api } from '@/lib/api';
import { DRIVERS_KEY } from '@/store/TasksProvider';
import { FileDropZone } from '@/features/tasks/import/FileDropZone';
import type { SheetInfo } from '@/features/tasks/import/FileDropZone';
import { MatchStep } from '@/features/tasks/import/MatchStep';
import { autoMatch, findHeaderRow } from '@/features/tasks/import/parseSheet';
import type { SheetCells } from '@/features/tasks/import/parseSheet';
import { downloadTemplate, readSheetFile } from '@/features/tasks/import/readWorkbook';
import { chunk } from '@/features/tasks/import/reviewModel';
import {
  DRIVER_FIELDS,
  DRIVER_TEMPLATE,
  EMAIL_MISSING,
  cleanEmail,
  defaultPasswordNote,
  driverFieldFor,
  importLabel,
  isDone,
  isEmail,
  judgeRows,
  readDriverRows,
  resultLine,
  settle,
  toPayload,
} from './driverImport';
import type { DriverChange, DriverFieldKey, DriverMapping, DriverOutcome, DriverRow, RowState } from './driverImport';

const MAX_ROWS = 1000;
const SEND_CHUNK = 50;

type Step = 'upload' | 'match' | 'review';
const STEPS: Array<{ key: Step; label: string }> = [
  { key: 'upload', label: 'Upload' },
  { key: 'match', label: 'Match' },
  { key: 'review', label: 'Review' },
];

const CONNECTION_MESSAGE =
  'Connection or server problem. Some drivers may already be saved. Press Retry failed: no driver is added twice.';

const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'Something went wrong');

/** The drivers page's own list, inactive drivers included. */
const loadDrivers = () => api.listDrivers({ includeInactive: 'true' });

interface Line {
  row: DriverRow;
  state: RowState;
  outcome: DriverOutcome | undefined;
  done: boolean;
  /** Its email is typed here, because the file has none that works. */
  asksEmail: boolean;
}

export function DriverImportDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  // Read again as the window opens: who is there already is judged from this list.
  const driversQuery = useQuery({ queryKey: DRIVERS_KEY, queryFn: loadDrivers, staleTime: 0 });
  const drivers = driversQuery.data?.data;

  const [step, setStep] = useState<Step>('upload');
  const [sheet, setSheet] = useState<SheetInfo | null>(null);
  const [parsing, setParsing] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [allInHouse, setAllInHouse] = useState(false);
  const [mapping, setMapping] = useState<DriverMapping | null>(null);
  /** Emails typed here and rows to update, by sheet row: both outlive Back → Match → Review. */
  const [typed, setTyped] = useState<ReadonlyMap<number, string>>(new Map());
  const [updates, setUpdates] = useState<ReadonlySet<number>>(new Set());
  /** What became of each row that was sent or skipped, by sheet row. */
  const [outcomes, setOutcomes] = useState<ReadonlyMap<number, DriverOutcome>>(new Map());
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [stopped, setStopped] = useState<string | null>(null);

  /* ----------------------------------------------------------------- file */

  const handleFile = async (file: File) => {
    setFileError(null);
    setParsing(true);
    const fail = (message: string) => {
      setSheet(null);
      setFileError(message);
    };
    try {
      const cells: SheetCells = await readSheetFile(file);
      const { grid } = cells;
      const headerRow = findHeaderRow(grid, 15, driverFieldFor);
      if (headerRow < 0) {
        fail("Couldn't find the header row. The table needs column names like Name, Email, Phone");
        return;
      }
      const dataRows = readDriverRows(grid, headerRow, autoMatch(grid[headerRow] ?? [], driverFieldFor)).length;
      if (dataRows === 0) {
        fail('There are no drivers under the header row.');
        return;
      }
      if (dataRows > MAX_ROWS) {
        const max = MAX_ROWS.toLocaleString('en-US');
        fail(`This file has ${dataRows.toLocaleString('en-US')} rows. Max ${max} drivers per file: split the file`);
        return;
      }
      setSheet({ fileName: file.name, ...cells, headerRow, dataRows });
      setMapping(null);
      setTyped(new Map());
      setUpdates(new Set());
    } catch {
      fail(`Couldn't read “${file.name}”. Save it as .xlsx or .csv and try again.`);
    } finally {
      setParsing(false);
    }
  };

  const getTemplate = async () => {
    setTemplateError(null);
    try {
      await downloadTemplate(DRIVER_TEMPLATE);
    } catch (e) {
      setTemplateError(`Couldn't make the template: ${messageOf(e)}`);
    }
  };

  /* ---------------------------------------------------------------- match */

  const goToMatch = () => {
    if (!sheet) return;
    if (!mapping) setMapping(autoMatch(sheet.grid[sheet.headerRow] ?? [], driverFieldFor));
    setStep('match');
  };

  const setColumn = (column: number, field: DriverFieldKey | null) =>
    setMapping((m) => m && m.map((k, i) => (i === column ? field : field && k === field ? null : k)));

  const missingRequired = DRIVER_FIELDS.filter((f) => f.required && !(mapping ?? []).includes(f.key));

  /* --------------------------------------------------------------- review */

  const fileRows = useMemo(
    () =>
      step === 'review' && sheet && mapping ? readDriverRows(sheet.grid, sheet.headerRow, mapping, allInHouse) : [],
    [step, sheet, mapping, allInHouse],
  );

  const lines = useMemo((): Line[] => {
    const known = drivers ?? [];
    const rows = fileRows.map((r) => {
      const text = typed.get(r.sourceRow);
      return text === undefined || isEmail(r.email) ? r : { ...r, email: cleanEmail(text) };
    });
    const results = rows.map((r) => {
      const outcome = outcomes.get(r.sourceRow);
      return outcome && settle(outcome, known);
    });
    // Drivers this window added are left out: a row still to send must not be taken for one of them.
    const added = new Set(results.map((o) => (o?.kind === 'added' ? o.id : o?.kind === 'unknown' ? o.driverId : null)));
    const states = judgeRows(rows, known.filter((d) => !added.has(d.id)));
    return rows.map((row, i) => {
      const state = states[i]!;
      const done = isDone(results[i]);
      return {
        row,
        state,
        outcome: results[i],
        done,
        asksEmail:
          !done && !isEmail(fileRows[i]!.email) && (state.kind !== 'existing' || typed.has(row.sourceRow)),
      };
    });
  }, [fileRows, typed, outcomes, drivers]);

  const open = lines.filter((l) => !l.done);
  const news = open.filter((l) => l.state.kind === 'new');
  const existing = open.filter((l) => l.state.kind === 'existing');
  const bad = open.filter((l) => l.state.kind === 'bad');
  const changed = existing.filter((l) => l.state.kind === 'existing' && l.state.changes.length > 0);
  const toUpdate = changed.filter((l) => updates.has(l.row.sourceRow));
  const todo = [...news, ...toUpdate];
  const withoutPassword = news.filter((l) => !l.row.password).length;
  const hasSent = outcomes.size > 0;

  const setUpdate = (update: boolean, rows: Line[]) =>
    setUpdates((s) => {
      const next = new Set(s);
      for (const l of rows) {
        if (update) next.add(l.row.sourceRow);
        else next.delete(l.row.sourceRow);
      }
      return next;
    });

  /* ----------------------------------------------------------------- send */

  const send = async () => {
    if (inFlight.current || todo.length === 0) return;
    inFlight.current = true;
    setSending(true);
    setStopped(null);

    let entries = todo.map((l) => ({ key: l.row.sourceRow, outcome: l.outcome, payload: toPayload(l.row, l.state) }));
    const next = new Map(outcomes);
    for (const l of existing) {
      if (!l.outcome && !todo.includes(l)) next.set(l.row.sourceRow, { kind: 'skipped' });
    }
    const readAgain = async () => {
      const fresh = await loadDrivers();
      qc.setQueryData(DRIVERS_KEY, fresh);
      return fresh.data;
    };

    try {
      if (entries.some((e) => e.outcome?.kind === 'unknown')) {
        // Some of these may be saved after all: look before sending them again.
        setProgress('Checking what was saved…');
        const now = await readAgain();
        entries = entries.filter((e) => {
          const outcome = e.outcome && settle(e.outcome, now);
          // One that only waits for its login is not sent again either: that would make a second driver.
          return !isDone(outcome) && !(outcome?.kind === 'unknown' && outcome.driverId);
        });
      }
      const batches = chunk(entries, SEND_CHUNK);
      for (let b = 0; b < batches.length; b++) {
        const batch = batches[b]!;
        setProgress(`Saving ${Math.min((b + 1) * SEND_CHUNK, entries.length)} of ${entries.length}…`);
        // Until the server says otherwise, each of these may or may not be saved.
        for (const e of batch) next.set(e.key, { kind: 'unknown', payload: e.payload });
        const later = batches.slice(b + 1).flat();
        try {
          const res = await api.importDrivers(batch.map((e) => e.payload));
          // `index` is the row's position in THIS request.
          const keep = (index: number, outcome: DriverOutcome) => {
            const e = batch[index];
            if (e) next.set(e.key, outcome);
          };
          for (const c of res.created) keep(c.index, { kind: 'added', id: c.id });
          for (const u of res.updated) keep(u.index, { kind: 'updated' });
          for (const f of res.failed) keep(f.index, { kind: 'failed', message: f.message });
        } catch (e) {
          for (const l of later) next.set(l.key, { kind: 'failed', message: 'Not sent' });
          // A 4xx refuses the whole request. Anything else may have died after the
          // server saved some of it, and only the drivers list can tell which.
          if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
            const message = messageOf(e);
            for (const l of batch) next.set(l.key, { kind: 'failed', message });
            setStopped(message);
          } else {
            setStopped(CONNECTION_MESSAGE);
            // If this fails too, the next retry reads it first.
            await readAgain().catch(() => {});
          }
          break;
        }
        setOutcomes(new Map(next));
      }
    } catch {
      // The list could not be read, so nothing was sent.
      setStopped(CONNECTION_MESSAGE);
    } finally {
      setOutcomes(new Map(next));
      void qc.invalidateQueries({ queryKey: DRIVERS_KEY });
      setProgress(null);
      inFlight.current = false;
      setSending(false);
    }
  };

  /* --------------------------------------------------------------- chrome */

  const requestClose = () => {
    if (!sending) onClose();
  };

  const title = (
    <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span>Import drivers</span>
      <span className="flex items-center gap-1.5 text-xs font-normal" aria-label="Steps">
        {STEPS.map((s, i) => {
          const at = STEPS.findIndex((x) => x.key === step);
          return (
            <span key={s.key} className="flex items-center gap-1.5">
              {i > 0 && <span className="text-muted-foreground">›</span>}
              <span
                aria-current={s.key === step ? 'step' : undefined}
                className={cn(
                  s.key === step ? 'font-semibold text-primary' : i < at ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                {s.label}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );

  let back: ReactNode;
  let note: string | null = null;
  let go: ReactNode = null;
  if (step === 'upload') {
    back = (
      <Button variant="ghost" size="sm" className="max-md:h-9" onClick={requestClose}>
        Cancel
      </Button>
    );
    go = (
      <Button variant="primary" size="sm" className="max-md:h-9" disabled={!sheet || parsing} onClick={goToMatch}>
        Match columns →
      </Button>
    );
  } else if (step === 'match') {
    back = (
      <Button variant="ghost" size="sm" className="max-md:h-9" onClick={() => setStep('upload')}>
        ← Back
      </Button>
    );
    if (missingRequired.length > 0) note = `Choose a column for: ${missingRequired.map((f) => f.label).join(', ')}`;
    else if (!drivers) {
      // Without it every row would look like a new driver.
      note = driversQuery.isError
        ? "Couldn't load the drivers list. Close this window and try again"
        : 'Loading the drivers list…';
    }
    go = (
      <Button
        variant="primary"
        size="sm"
        className="max-md:h-9"
        disabled={note !== null}
        onClick={() => setStep('review')}
      >
        Review →
      </Button>
    );
  } else {
    const retry = todo.some((l) => l.outcome);
    note = progress;
    back = hasSent ? null : (
      <Button variant="ghost" size="sm" className="max-md:h-9" disabled={sending} onClick={() => setStep('match')}>
        ← Back
      </Button>
    );
    go = (
      <>
        {hasSent && (
          <Button
            variant={todo.length > 0 ? 'utility' : 'primary'}
            size="sm"
            className="max-md:h-9"
            disabled={sending}
            onClick={requestClose}
          >
            Done
          </Button>
        )}
        {(!hasSent || sending || todo.length > 0) && (
          <Button
            variant="primary"
            size="sm"
            className="max-md:h-9"
            disabled={todo.length === 0 || sending}
            onClick={() => void send()}
            leadingIcon={<CheckIcon />}
          >
            {sending
              ? 'Saving…'
              : retry
                ? `Retry failed (${todo.length})`
                : importLabel(news.length, toUpdate.length)}
          </Button>
        )}
      </>
    );
  }
  const footer = (
    <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
      {back}
      {note && (
        <span className="min-w-0 text-xs text-muted-foreground max-lg:order-first max-lg:basis-full">{note}</span>
      )}
      <div className="ml-auto flex items-center gap-2">{go}</div>
    </div>
  );

  const saved = lines.some((l) => l.outcome?.kind === 'added' || l.outcome?.kind === 'updated');

  return (
    <Modal open onClose={requestClose} width={step === 'review' ? 1200 : 1000} title={title} footer={footer}>
      {step === 'upload' && (
        <div className="flex flex-col gap-4">
          <FileDropZone
            sheet={sheet}
            parsing={parsing}
            fileError={fileError}
            onFile={(f) => void handleFile(f)}
            onTemplate={() => void getTemplate()}
            templateError={templateError}
            noun={['driver', 'drivers']}
            hint="One driver per row"
          />
          <label className="flex cursor-pointer items-center gap-3.5 rounded-lg border px-3.5 py-3">
            <Icon name="truck" size={20} className="shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-foreground">These are in-house drivers</span>
              <span className="block text-xs text-muted-foreground">
                For the whole file. An In-house column in the file wins.
              </span>
            </span>
            <Switch checked={allInHouse} onChange={(e) => setAllInHouse(e.target.checked)} />
          </label>
        </div>
      )}

      {step === 'match' && sheet && mapping && (
        <MatchStep
          fields={DRIVER_FIELDS}
          grid={sheet.grid}
          headerRow={sheet.headerRow}
          mapping={mapping}
          onChange={setColumn}
        />
      )}

      {step === 'review' &&
        (lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No drivers to import with this column choice. Go back and check the Name and Email columns.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {hasSent && !sending ? (
              <div
                role="status"
                className={cn(
                  'flex items-start gap-2 rounded-md px-3 py-2.5 text-sm',
                  saved ? 'bg-success/10 text-success' : 'bg-danger/5 text-danger',
                )}
              >
                {saved ? (
                  <CheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                ) : (
                  <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                )}
                <span className="min-w-0">
                  <span className="block font-medium">
                    {resultLine(lines.map((l) => l.outcome))}
                    {open.length > 0 && <span className="text-danger"> · {open.length} not added</span>}
                  </span>
                  {stopped && todo.length > 0 && <span className="block text-xs text-danger">{stopped}</span>}
                </span>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2.5 text-sm">
                  <Pill count={news.length}>new</Pill>
                  <Pill count={existing.length}>
                    already in the system
                    {changed.length > 0 && (
                      <SkipOrUpdate
                        labels={['Skip all', 'Update all']}
                        value={toUpdate.length === 0 ? false : toUpdate.length === changed.length ? true : null}
                        disabled={sending}
                        onChange={(update) => setUpdate(update, changed)}
                      />
                    )}
                  </Pill>
                  {bad.length > 0 && <Pill count={bad.length}>{bad.length === 1 ? 'needs' : 'need'} fixing</Pill>}
                </div>
                {withoutPassword > 0 && (
                  <p className="flex items-center gap-2 rounded-md bg-warning/5 px-3 py-2 text-xs font-medium text-warning">
                    <TriangleAlertIcon className="size-4 shrink-0" aria-hidden />
                    {defaultPasswordNote(withoutPassword)}
                  </p>
                )}
              </>
            )}

            <div className="max-h-[48vh] overflow-auto rounded-lg border border-border">
              <table className="w-full min-w-[1010px] table-fixed border-collapse text-sm">
                <thead className="sticky top-0 z-[1] bg-table-strip text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="w-[150px] px-3 py-2" aria-label="State" />
                    <th className="w-[160px] px-3 py-2 font-medium">Name</th>
                    <th className="px-3 py-2 font-medium">Email</th>
                    <th className="w-[155px] px-3 py-2 font-medium">Phone</th>
                    <th className="w-[110px] px-3 py-2 font-medium">External ID</th>
                    <th className="w-[176px] px-3 py-2" aria-label="What to do" />
                  </tr>
                </thead>
                <tbody>
                  {[...lines]
                    .sort((a, b) => rankOf(a) - rankOf(b))
                    .map((line) => (
                      <ReviewLine
                        key={line.row.sourceRow}
                        line={line}
                        typedEmail={typed.get(line.row.sourceRow)}
                        update={updates.has(line.row.sourceRow)}
                        busy={sending}
                        onEmail={(text) => setTyped((m) => new Map(m).set(line.row.sourceRow, text))}
                        onUpdate={(update) => setUpdate(update, [line])}
                      />
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
    </Modal>
  );
}

/* ------------------------------------------------------------------ */

type Tag = 'new' | 'existing' | 'bad';
const TAGS: Record<Tag, { label: string; tint: string }> = {
  new: { label: 'New', tint: 'bg-success/10 text-success' },
  existing: { label: 'Already in system', tint: 'bg-accent-tint text-primary' },
  bad: { label: 'Needs fixing', tint: 'bg-danger/10 text-danger' },
};

/** A finished row keeps saying what it was; the drivers list has it now, and would call it something else. */
function tagOf({ done, outcome, state }: Line): Tag {
  if (!done) return state.kind;
  return outcome?.kind === 'added' ? 'new' : 'existing';
}

/** Rows that need somebody first. A row being typed in stays among them, so it does not jump away from the cursor. */
function rankOf(line: Line): number {
  const tag = tagOf(line);
  if (tag === 'bad' || line.asksEmail || (line.outcome && !line.done)) return 0;
  return tag === 'existing' || (line.state.kind === 'new' && line.state.phoneOf) ? 1 : 2;
}

const DONE_LABEL: Partial<Record<DriverOutcome['kind'], string>> = {
  added: 'Added',
  updated: 'Updated',
  skipped: 'Skipped',
};

function ReviewLine({
  line,
  typedEmail,
  update,
  busy,
  onEmail,
  onUpdate,
}: {
  line: Line;
  typedEmail: string | undefined;
  update: boolean;
  busy: boolean;
  onEmail: (text: string) => void;
  onUpdate: (update: boolean) => void;
}) {
  const { row, state, outcome, done, asksEmail } = line;
  const tag = TAGS[tagOf(line)];
  const changes = !done && state.kind === 'existing' ? state.changes : [];
  const change = (field: DriverChange['field']) => changes.find((c) => c.field === field);
  const inHouse = change('inHouse');
  /** Who was found for this row. */
  const found = state.kind === 'existing' ? state.driver : null;

  const problems: string[] = [];
  if (!done) {
    if (outcome?.kind === 'failed') problems.push(outcome.message);
    if (outcome?.kind === 'unknown') {
      problems.push(outcome.driverId ? 'Saved, but without a login yet. Retry, or use Set password' : 'No answer from the server');
    }
    // The empty email field says this one itself.
    if (state.kind === 'bad') problems.push(...state.reasons.filter((r) => !(asksEmail && r === EMAIL_MISSING)));
  }

  return (
    <tr className="border-t border-border">
      <td className="px-3 py-2">
        <span
          className={cn('inline-flex h-[22px] items-center rounded px-2 text-xs font-semibold whitespace-nowrap', tag.tint)}
        >
          {tag.label}
        </span>
      </td>
      <td className="px-3 py-2 font-medium break-words">
        <Cell text={row.name} change={change('name')} />
        {(inHouse || row.inHouse) && (
          <span className="block text-xs font-normal text-muted-foreground">
            <Cell text="In-house" change={inHouse} />
          </span>
        )}
        {found && !found.active && <span className="block text-xs font-normal text-muted-foreground">Inactive</span>}
      </td>
      <td className="px-3 py-2 break-words">
        {asksEmail ? (
          <Input
            inputMode="email"
            placeholder="Email is missing, type it here"
            aria-label={`Email for ${row.name || `row ${row.sourceRow}`}`}
            value={typedEmail ?? row.email}
            disabled={busy}
            onChange={(e) => onEmail(e.target.value)}
          />
        ) : (
          row.email
        )}
        {found && found.loginEmail?.toLowerCase() !== row.email && (
          <span className="block text-xs text-muted-foreground">
            {found.loginEmail ? `Signs in with ${found.loginEmail}` : 'No login'}
          </span>
        )}
      </td>
      <td className="px-3 py-2 break-words tabular-nums">
        <Cell text={row.phone} change={change('phone')} />
      </td>
      <td className="px-3 py-2 break-words">
        <Cell text={row.code} change={change('code')} />
      </td>
      <td className="px-3 py-2">
        {problems.length > 0 && <span className="block text-xs text-danger">{problems.join('. ')}</span>}
        {!done && state.kind === 'new' && state.phoneOf && (
          <span className="block text-xs text-warning">Same phone as {state.phoneOf}</span>
        )}
        {done && outcome && (
          <span
            className={cn(
              'inline-flex h-[22px] items-center rounded px-2 text-xs font-semibold',
              outcome.kind === 'skipped' ? 'bg-muted text-muted-foreground' : 'bg-success/10 text-success',
            )}
          >
            {DONE_LABEL[outcome.kind]}
          </span>
        )}
        {!done &&
          state.kind === 'existing' &&
          (changes.length > 0 ? (
            <SkipOrUpdate labels={['Skip', 'Update']} value={update} disabled={busy} onChange={onUpdate} />
          ) : (
            <span className="text-muted-foreground">Nothing to change</span>
          ))}
      </td>
    </tr>
  );
}

function Cell({ text, change }: { text: string; change: DriverChange | undefined }) {
  if (!change) return <>{text}</>;
  return (
    <>
      <s className="text-muted-foreground">{change.from || 'empty'}</s>
      <br />
      <b className="font-semibold text-foreground">{change.to}</b>
    </>
  );
}

function Pill({ count, children }: { count: number; children: ReactNode }) {
  return (
    <span className="inline-flex min-h-[30px] items-center gap-1.5 rounded-md bg-muted px-2.5 font-medium">
      <b className="font-bold tabular-nums">{count}</b> {children}
    </span>
  );
}

/** `value`: true = Update, false = Skip, null = some of each. */
function SkipOrUpdate({
  labels,
  value,
  disabled,
  onChange,
}: {
  labels: [skip: string, update: string];
  value: boolean | null;
  disabled: boolean;
  onChange: (update: boolean) => void;
}) {
  return (
    <span className="inline-flex overflow-hidden rounded-md border border-border bg-background">
      {[false, true].map((update) => (
        <button
          key={String(update)}
          type="button"
          aria-pressed={value === update}
          disabled={disabled}
          onClick={() => onChange(update)}
          className={cn(
            'h-7 px-3 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset disabled:opacity-60',
            update && 'border-l border-border',
            value === update ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-muted',
          )}
        >
          {labels[update ? 1 : 0]}
        </button>
      ))}
    </span>
  );
}
