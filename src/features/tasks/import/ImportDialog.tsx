/**
 * Import orders from an Excel / CSV manifest — Upload › Match › Review.
 *
 *  1. Upload: the file, plus what every order in it shares (customer, pickup,
 *     date and windows, service level, optional driver).
 *  2. Match: which column feeds which field, remembered per customer.
 *  3. Review: every row looked up on the map (one at a time — TomTom answers
 *     429 to parallel bursts), checked, then sent in chunks of 25 to
 *     `POST /api/consignments/import`. The server reports
 *     per row and never rolls back, so this window does the same: what was
 *     created stays created, and "Retry failed" re-sends only the rest.
 *
 * Same modal shell as New consignment. Messages are inline, never toasts.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckIcon } from 'lucide-react';
import { Button, Modal } from '@/ui';
import type { SelectOption } from '@/ui';
import { cn } from '@/lib/utils';
import { ApiError, api } from '@/lib/api';
import type { DriverDto } from '@/lib/api';
import { CONSIGNMENTS_KEY, DRIVERS_KEY, useServiceLevels } from '@/store/TasksProvider';
import type { PickedCustomer } from '@/features/quotes/components/CustomerPicker';
import type { AddressValue } from '../components/AddressAutocomplete';
import { IMPORT_FIELDS, normaliseHeader } from './importFields';
import type { ImportFieldKey } from './importFields';
import { autoMatch, buildPayload, extractRows, findHeaderRow, geocodeQuery } from './parseSheet';
import type { CreateOrderPayload, FileDefaults, Grid, Mapping, Pin } from './parseSheet';
import { downloadTemplate, readSheetFile } from './readWorkbook';
import { readClientPrefs, readLastClient, saveImportPrefs } from './importStorage';
import type { StoredPickup } from './importStorage';
import { defaultImportTimes, resolveImportTimes } from './importTimes';
import { cachedPin, runPinLookups } from './pinLookup';
import { chunk, countStatuses, markForResend, rowStatuses, sendableRows } from './reviewModel';
import type { Outcome, ReviewRow } from './reviewModel';
import { UploadStep } from './UploadStep';
import type { FileSettings, SheetInfo } from './UploadStep';
import { MatchStep } from './MatchStep';
import { ReviewStep } from './ReviewStep';

/** The server's own limit per request is 200; one file never exceeds it either. */
const MAX_ROWS = 200;
/** ~3 s per order from a far client: small chunks keep the progress line moving. */
const SEND_CHUNK = 25;
const ASSIGN_CHUNK = 200;

type Step = 'upload' | 'match' | 'review';
const STEPS: Array<{ key: Step; label: string }> = [
  { key: 'upload', label: 'Upload' },
  { key: 'match', label: 'Match' },
  { key: 'review', label: 'Review' },
];

const EMPTY_ADDRESS: AddressValue = { line1: '', province: '', city: '', postcode: '', lat: null, lng: null };
const CONNECTION_MESSAGE =
  'Connection or server problem — orders in the batch being sent may have been created. They are marked below: check the orders table, then use Resend only on those that are missing.';

const messageOf = (e: unknown, fallback = 'Something went wrong'): string =>
  e instanceof Error && e.message ? e.message : fallback;

const isBlankRow = (row: string[] | undefined) => !row || row.every((c) => String(c ?? '').trim() === '');

/**
 * The starting mapping: what this customer's last import said about a header
 * first, then automatic matching for the columns it never saw. A field is
 * used once; the first claim wins.
 */
function initialMapping(headers: string[], remembered: Record<string, ImportFieldKey | null>): Mapping {
  const auto = autoMatch(headers);
  const out: Mapping = headers.map(() => null);
  const used = new Set<ImportFieldKey>();
  const decided = new Set<number>();

  headers.forEach((h, i) => {
    const text = String(h ?? '').trim();
    if (!text) return;
    const norm = normaliseHeader(text);
    if (!Object.prototype.hasOwnProperty.call(remembered, norm)) return;
    decided.add(i);
    const k = remembered[norm] ?? null;
    if (k && !used.has(k)) {
      out[i] = k;
      used.add(k);
    }
  });
  headers.forEach((h, i) => {
    if (decided.has(i) || !String(h ?? '').trim()) return;
    const k = auto[i] ?? null;
    if (k && !used.has(k)) {
      out[i] = k;
      used.add(k);
    }
  });
  return out;
}

interface RunNote {
  /** Set when a request threw and the run stopped. */
  stopped: string | null;
  assign: { ok: boolean; text: string } | null;
}

/** A retry adds to what earlier runs said about assigning — "5 left unassigned" is still true. */
const mergeAssign = (before: RunNote['assign'], now: RunNote['assign']): RunNote['assign'] =>
  before && now ? { ok: before.ok && now.ok, text: `${before.text}. ${now.text}` } : (before ?? now);

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const serviceLevels = useServiceLevels();
  const driversQuery = useQuery({
    queryKey: DRIVERS_KEY,
    queryFn: () => api.listDrivers(),
    staleTime: 60_000,
  });
  // The server refuses work for anyone off shift; offering them would only produce failures.
  const drivers = useMemo(
    () => (driversQuery.data?.data ?? []).filter((d) => d.active && d.onShift),
    [driversQuery.data],
  );

  const [step, setStep] = useState<Step>('upload');
  const [sheet, setSheet] = useState<SheetInfo | null>(null);
  const [parsing, setParsing] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [settings, setSettings] = useState<FileSettings>(() => ({
    customer: null,
    pickup: EMPTY_ADDRESS,
    contactName: '',
    contactPhone: '',
    times: defaultImportTimes(),
    serviceLevelId: '',
    driverId: '',
  }));
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [lookupRun, setLookupRun] = useState(0);
  /** Rows the current Review run had to look up (cached answers excluded). */
  const [lookupTotal, setLookupTotal] = useState(0);
  const pinCache = useRef(new Map<string, Pin | null>());
  /** Pins fixed by hand and rows removed, by sheet row: both outlive Back → Match → Review. */
  const manualPins = useRef(new Map<number, Pin>());
  const removedRows = useRef(new Set<number>());
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [runNote, setRunNote] = useState<RunNote | null>(null);

  const patchSettings = (patch: Partial<FileSettings>) => setSettings((s) => ({ ...s, ...patch }));

  /* ------------------------------------------------------------- customer */

  /**
   * Picking a customer brings back the pickup saved with their last import.
   * With nothing saved, whatever pickup is already set is left alone.
   */
  const applyCustomer = (c: PickedCustomer, onlyIfNone = false) => {
    setSettings((s) => {
      if (onlyIfNone && s.customer) return s;
      const p = readClientPrefs(c.id).pickup;
      if (!p) return { ...s, customer: c };
      return {
        ...s,
        customer: c,
        pickup: {
          line1: p.line1,
          city: p.city,
          province: p.province ?? '',
          postcode: p.postcode ?? '',
          lat: p.lat,
          lng: p.lng,
        },
        contactName: p.name ?? '',
        contactPhone: p.phone ?? '',
      };
    });
    // The remembered column mapping belongs to the customer too. A late guess
    // never clears it: handleFile already did, and by the time the search
    // answers the operator may have picked a customer and matched columns.
    if (!onlyIfNone) setMapping(null);
  };

  /** "BHAS_Innovo_Delivery_Manifest (1).xlsx" → search "BHAS"; one hit wins, else the last customer used. */
  const guessCustomer = async (fileName: string) => {
    const token = /^[A-Za-z0-9]+/.exec(fileName)?.[0] ?? '';
    let hit: PickedCustomer | null = null;
    if (token.length >= 2) {
      try {
        const found = await api.searchClients(token);
        if (found.length === 1) {
          const c = found[0]!;
          hit = { id: c.id, name: c.name, code: c.code, phone: c.phone };
        }
      } catch {
        /* the fallback below still applies */
      }
    }
    if (!hit) {
      const last = readLastClient();
      if (last) hit = { id: last.id, name: last.name };
    }
    if (hit) applyCustomer(hit, true);
  };

  /* ----------------------------------------------------------------- file */

  const handleFile = async (file: File) => {
    setFileError(null);
    setParsing(true);
    const fail = (message: string) => {
      setSheet(null);
      setFileError(message);
    };
    try {
      let grid: Grid;
      try {
        grid = await readSheetFile(file);
      } catch {
        fail(`Couldn't read “${file.name}”. Save it as .xlsx or .csv and try again.`);
        return;
      }
      const headerRow = findHeaderRow(grid);
      if (headerRow < 0) {
        fail("Couldn't find the header row — the table needs column names like Name, Address, City");
        return;
      }
      const dataRows = grid.slice(headerRow + 1).filter((r) => !isBlankRow(r)).length;
      if (dataRows === 0) {
        fail('There are no orders under the header row.');
        return;
      }
      if (dataRows > MAX_ROWS) {
        fail(`This file has ${dataRows} rows. Max ${MAX_ROWS} orders per file — split the file`);
        return;
      }
      setSheet({ fileName: file.name, grid, headerRow, dataRows });
      setMapping(null);
      setRows([]);
      setRunNote(null);
      manualPins.current.clear();
      removedRows.current.clear();
      if (!settings.customer) void guessCustomer(file.name);
    } catch {
      // Anything the parsing throws stays an inline message, never an unhandled rejection.
      fail(`Couldn't read “${file.name}”. Save it as .xlsx or .csv and try again.`);
    } finally {
      setParsing(false);
    }
  };

  const getTemplate = async () => {
    setTemplateError(null);
    try {
      await downloadTemplate();
    } catch (e) {
      setTemplateError(`Couldn't make the template: ${messageOf(e)}`);
    }
  };

  /* ------------------------------------------------------- upload checks */

  const { customer, pickup } = settings;
  const timeCheck = useMemo(() => resolveImportTimes(settings.times), [settings.times]);
  const pickupPinned = pickup.lat !== null && pickup.lng !== null && pickup.line1.trim() !== '';
  const uploadBlockers = [
    ...(sheet ? [] : ['A file']),
    ...(customer ? [] : ['Customer']),
    ...(!pickupPinned ? ['Pickup address'] : !pickup.city.trim() ? ['Pickup city (open the pickup address)'] : []),
    ...(timeCheck.instants ? [] : ['Valid date and times']),
  ];

  const serviceLevelOptions: SelectOption[] = [
    { value: '', label: '— None —' },
    ...serviceLevels.map((s) => ({ value: s.id, label: s.name })),
  ];
  const driverOptions: SelectOption[] = [
    { value: '', label: "— Don't assign —" },
    ...drivers.map((d) => ({ value: d.id, label: d.code ? `${d.name} (${d.code})` : d.name })),
  ];

  /* ---------------------------------------------------------------- match */

  const headers = useMemo(
    () => (sheet ? (sheet.grid[sheet.headerRow] ?? []).map((h) => String(h ?? '')) : []),
    [sheet],
  );

  const goToMatch = () => {
    if (!sheet || !customer || uploadBlockers.length) return;
    if (!mapping || mapping.length !== headers.length) {
      setMapping(initialMapping(headers, readClientPrefs(customer.id).mapping));
    }
    setStep('match');
  };

  const setColumn = (column: number, field: ImportFieldKey | null) =>
    setMapping((m) => m && m.map((k, i) => (i === column ? field : field && k === field ? null : k)));

  const missingRequired = IMPORT_FIELDS.filter((f) => f.required && !(mapping ?? []).includes(f.key));

  /* --------------------------------------------------------------- review */

  const goToReview = () => {
    if (!sheet || !mapping || missingRequired.length) return;
    const extracted = extractRows(sheet.grid, sheet.headerRow, mapping);
    const next: ReviewRow[] = extracted.map((row, key) => ({
      key,
      row,
      // A pin fixed by hand wins over the lookup cache.
      pin: manualPins.current.get(row.sourceRow) ?? cachedPin(geocodeQuery(row), pinCache.current),
      removed: removedRows.current.has(row.sourceRow),
      outcome: null,
    }));
    setRows(next);
    setLookupTotal(next.filter((r) => r.pin === undefined).length);
    setRunNote(null);
    setLookupRun((n) => n + 1);
    setStep('review');
  };

  // Address lookups for every row still without an answer; all aborted on
  // leaving Review or closing the window.
  useEffect(() => {
    if (step !== 'review') return;
    const jobs = rows.filter((r) => r.pin === undefined).map((r) => ({ key: r.key, query: geocodeQuery(r.row) }));
    if (!jobs.length) return;
    const controller = new AbortController();
    void runPinLookups(jobs, controller.signal, pinCache.current, (key, pin) =>
      // A pin fixed by hand meanwhile wins over a late lookup.
      setRows((rs) => rs.map((r) => (r.key === key && r.pin === undefined ? { ...r, pin } : r))),
    );
    return () => controller.abort();
    // Keyed on the run, not on `rows`: every answer updates `rows`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookupRun, step]);

  const statuses = useMemo(() => rowStatuses(rows), [rows]);
  const counts = countStatuses(statuses);
  const toSend = sendableRows(rows, statuses);
  const hasSent = rows.some((r) => r.outcome !== null);
  const createdNos = rows
    .flatMap((r) => (r.outcome?.kind === 'created' ? [r.outcome.orderNo] : []))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const unsent = rows.filter((r) => {
    const k = statuses.get(r.key)?.kind;
    return k === 'failed' || k === 'not-sent' || k === 'unknown';
  });

  const sourceRowOf = (key: number) => rows.find((r) => r.key === key)?.row.sourceRow;
  const setPin = (key: number, pin: Pin) => {
    const src = sourceRowOf(key);
    if (src !== undefined) manualPins.current.set(src, pin);
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, pin } : r)));
  };
  const setRemoved = (key: number, removed: boolean) => {
    const src = sourceRowOf(key);
    if (src !== undefined) {
      if (removed) removedRows.current.add(src);
      else removedRows.current.delete(src);
    }
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, removed } : r)));
  };
  /** The operator's explicit choice — the only way a row that may already exist is sent again. */
  const resend = (key: number) => setRows((rs) => markForResend(rs, key));

  /* ----------------------------------------------------------------- send */

  const assignAll = async (ids: string[], driver: DriverDto): Promise<RunNote['assign']> => {
    let assigned = 0;
    const problems = new Map<string, number>();
    try {
      for (const part of chunk(ids, ASSIGN_CHUNK)) {
        const res = await api.assignBulk(part, driver.id);
        assigned += res.assigned.length;
        for (const f of res.failed) problems.set(f.message, (problems.get(f.message) ?? 0) + 1);
      }
    } catch (e) {
      const before = assigned ? `Assigned ${assigned} to ${driver.name}, then the rest failed` : `Could not assign to ${driver.name}`;
      return { ok: false, text: `${before}: ${messageOf(e)}. Those orders were created unassigned.` };
    }
    if (!problems.size) return { ok: true, text: `Assigned ${assigned} to ${driver.name}` };
    const why = [...problems].map(([m, n]) => `${m} (${n})`).join('; ');
    const notAssigned = ids.length - assigned;
    return {
      ok: false,
      text: `Assigned ${assigned} to ${driver.name}; ${notAssigned} left unassigned — ${why}`,
    };
  };

  const send = async () => {
    if (inFlight.current || !sheet || !mapping || !customer || !timeCheck.instants || !pickupPinned) return;
    const batchRows = sendableRows(rows, statuses);
    if (!batchRows.length) return;
    inFlight.current = true;
    setSending(true);

    const stored: StoredPickup = {
      name: settings.contactName.trim() || undefined,
      line1: pickup.line1.trim(),
      city: pickup.city.trim(),
      province: pickup.province || undefined,
      postcode: pickup.postcode || undefined,
      phone: settings.contactPhone.trim() || undefined,
      lat: pickup.lat as number,
      lng: pickup.lng as number,
    };
    const headerMap: Record<string, ImportFieldKey | null> = {};
    headers.forEach((h, i) => {
      if (h.trim()) headerMap[normaliseHeader(h)] = mapping[i] ?? null;
    });
    saveImportPrefs({ id: customer.id, name: customer.name }, stored, headerMap);

    const defaults: FileDefaults = {
      clientId: customer.id,
      customerName: customer.name,
      pickup: { ...stored, name: stored.name ?? customer.name, phone: stored.phone ?? customer.phone ?? undefined },
      ...timeCheck.instants,
      serviceLevelId: settings.serviceLevelId || null,
    };
    const driver = drivers.find((d) => d.id === settings.driverId) ?? null;

    const createdIds: string[] = [];
    let stopped: string | null = null;
    const outcomes = new Map<number, Outcome>();
    const flush = () => {
      const snapshot = new Map(outcomes);
      setRows((rs) => rs.map((r) => (snapshot.has(r.key) ? { ...r, outcome: snapshot.get(r.key)! } : r)));
    };

    try {
      const entries: Array<{ key: number; payload: CreateOrderPayload }> = [];
      for (const r of batchRows) {
        try {
          entries.push({ key: r.key, payload: buildPayload(r.row, defaults, r.pin ?? null) });
        } catch (e) {
          outcomes.set(r.key, { kind: 'failed', code: 'BUILD', message: messageOf(e, 'Could not read this row') });
        }
      }

      const batches = chunk(entries, SEND_CHUNK);
      let done = 0;
      for (let b = 0; b < batches.length; b++) {
        const batch = batches[b]!;
        setProgress(`Creating ${done + batch.length} of ${entries.length}…`);
        try {
          const res = await api.importConsignments(batch.map((e) => e.payload));
          // `index` is the row's position in THIS request.
          for (const c of res.created) {
            const e = batch[c.index];
            if (!e) continue;
            outcomes.set(e.key, { kind: 'created', id: c.id, orderNo: c.orderNo });
            createdIds.push(c.id);
          }
          for (const f of res.failed) {
            const e = batch[f.index];
            if (e) outcomes.set(e.key, { kind: 'failed', code: f.code, message: f.message });
          }
          // The server answered but never mentioned the row: it may exist.
          for (const e of batch) {
            if (!outcomes.has(e.key)) outcomes.set(e.key, { kind: 'unknown' });
          }
        } catch (e) {
          // A 4xx refuses the whole request (nothing in it was created), so this
          // batch and the rest may simply be sent again. Anything else may have
          // died after the server had already saved some of this batch: those
          // rows wait for the operator's Resend. Later batches never left.
          const refused = e instanceof ApiError && e.status >= 400 && e.status < 500;
          stopped = refused ? `The server refused this batch: ${messageOf(e)}` : CONNECTION_MESSAGE;
          if (refused) {
            const message = messageOf(e);
            for (const left of batches.slice(b).flat()) outcomes.set(left.key, { kind: 'not-sent', message });
          } else {
            for (const sent of batch) outcomes.set(sent.key, { kind: 'unknown' });
            for (const left of batches.slice(b + 1).flat()) {
              outcomes.set(left.key, { kind: 'not-sent', message: 'Not sent — connection problem' });
            }
          }
          break;
        }
        done += batch.length;
        flush();
      }
      flush();

      let assign: RunNote['assign'] = null;
      if (driver && createdIds.length) {
        setProgress(`Assigning ${createdIds.length} to ${driver.name}…`);
        assign = await assignAll(createdIds, driver);
      } else if (settings.driverId && !driver && createdIds.length) {
        assign = { ok: false, text: 'The chosen driver is no longer on shift — the orders were created unassigned' };
      }
      // A retry keeps what earlier runs said about assigning; the stop note is this run's own.
      setRunNote((prev) => ({ stopped, assign: mergeAssign(prev?.assign ?? null, assign) }));
    } finally {
      if (createdIds.length) {
        // The orders table and the map pins (['consignments', 'map']) both sit
        // under CONSIGNMENTS_KEY; drivers carry live load counts.
        void qc.invalidateQueries({ queryKey: CONSIGNMENTS_KEY });
        void qc.invalidateQueries({ queryKey: DRIVERS_KEY });
      }
      setProgress(null);
      inFlight.current = false;
      setSending(false);
    }
  };

  /* ------------------------------------------------------------- chrome */

  const requestClose = () => {
    if (!sending) onClose();
  };

  const title = (
    <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span>Import orders</span>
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

  let footer: ReactNode;
  if (step === 'upload') {
    footer = (
      <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
        <Button variant="ghost" size="sm" className="max-md:h-9" onClick={requestClose}>
          Cancel
        </Button>
        {uploadBlockers.length > 0 && (
          <span className="min-w-0 text-xs text-muted-foreground max-lg:order-first max-lg:basis-full">
            Still needed: {uploadBlockers.join(', ')}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            className="max-md:h-9"
            disabled={uploadBlockers.length > 0 || parsing}
            onClick={goToMatch}
          >
            Match columns →
          </Button>
        </div>
      </div>
    );
  } else if (step === 'match') {
    footer = (
      <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
        <Button variant="ghost" size="sm" className="max-md:h-9" onClick={() => setStep('upload')}>
          ← Back
        </Button>
        {missingRequired.length > 0 && (
          <span className="min-w-0 text-xs text-muted-foreground max-lg:order-first max-lg:basis-full">
            Choose a column for: {missingRequired.map((f) => f.label).join(', ')}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            className="max-md:h-9"
            disabled={missingRequired.length > 0}
            onClick={goToReview}
          >
            Review →
          </Button>
        </div>
      </div>
    );
  } else {
    const lookupsRunning = counts.looking > 0;
    const lookupProgress = `Finding addresses ${Math.max(0, lookupTotal - counts.looking)} / ${lookupTotal}…`;
    footer = (
      <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
        {!hasSent ? (
          <Button variant="ghost" size="sm" className="max-md:h-9" disabled={sending} onClick={() => setStep('match')}>
            ← Back
          </Button>
        ) : (
          <Button variant="utility" size="sm" className="max-md:h-9" disabled={sending} onClick={requestClose}>
            Done
          </Button>
        )}
        {(progress || lookupsRunning) && (
          <span className="min-w-0 text-xs text-muted-foreground max-lg:order-first max-lg:basis-full">
            {progress ?? lookupProgress}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {(!hasSent || toSend.length > 0) && (
            <Button
              variant="primary"
              size="sm"
              className="max-md:h-9"
              disabled={toSend.length === 0 || lookupsRunning || sending}
              onClick={() => void send()}
              leadingIcon={<CheckIcon />}
            >
              {sending
                ? 'Creating…'
                : hasSent
                  ? `Retry failed (${toSend.length})`
                  : `Create ${toSend.length} ${toSend.length === 1 ? 'order' : 'orders'}`}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <Modal open onClose={requestClose} width={1000} title={title} footer={footer}>
      {step === 'upload' && (
        <UploadStep
          sheet={sheet}
          parsing={parsing}
          fileError={fileError}
          onFile={(f) => void handleFile(f)}
          onTemplate={() => void getTemplate()}
          templateError={templateError}
          settings={settings}
          onSettings={patchSettings}
          onCustomer={(c) => applyCustomer(c)}
          timeErrors={timeCheck.errors}
          serviceLevelOptions={serviceLevelOptions}
          driverOptions={driverOptions}
        />
      )}

      {step === 'match' && sheet && mapping && (
        <MatchStep grid={sheet.grid} headerRow={sheet.headerRow} mapping={mapping} onChange={setColumn} />
      )}

      {step === 'review' && (
        <div className="flex flex-col gap-3">
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No orders to import with this column choice — go back and check the Receiver name and Address columns.
            </p>
          ) : (
            <>
              <div className="flex flex-col gap-0.5">
                <p className="text-sm text-foreground">
                  {counts.ready} ready · {counts.noPin} no pin · {counts.errors}{' '}
                  {counts.errors === 1 ? 'error' : 'errors'}
                  {counts.looking > 0 && (
                    <span className="text-muted-foreground">
                      {' '}
                      · Finding addresses {Math.max(0, lookupTotal - counts.looking)} / {lookupTotal}…
                    </span>
                  )}
                  {counts.removed > 0 && <span className="text-muted-foreground"> · {counts.removed} removed</span>}
                </p>
                {counts.noPin > 0 && (
                  <p className="text-[11px] text-muted-foreground">
                    “No pin” orders are still created — pin them later by editing the order, or use Fix pin now.
                  </p>
                )}
              </div>

              {hasSent && (
                <ResultBanner
                  created={createdNos}
                  failed={unsent.map((r) => {
                    const s = statuses.get(r.key);
                    return { sourceRow: r.row.sourceRow, message: s && 'message' in s ? s.message : '' };
                  })}
                  unconfirmed={counts.unknown}
                  note={runNote}
                />
              )}

              <ReviewStep
                rows={rows}
                statuses={statuses}
                busy={sending}
                onPin={setPin}
                onRemove={setRemoved}
                onResend={resend}
              />
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ */

function ResultBanner({
  created,
  failed,
  unconfirmed,
  note,
}: {
  created: string[];
  /** Every row not created, `unconfirmed` (may exist) included. */
  failed: Array<{ sourceRow: number; message: string }>;
  unconfirmed: number;
  note: RunNote | null;
}) {
  const SHOWN = 6;
  return (
    <div
      className={cn(
        'flex flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-sm',
        failed.length || note?.stopped ? 'border-danger/40 bg-danger/5' : 'border-border bg-muted/40',
      )}
    >
      <p className="font-medium text-foreground">
        {created.length} created · {failed.length - unconfirmed} failed
        {unconfirmed > 0 && ` · ${unconfirmed} unconfirmed`}
      </p>
      {created.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {created.length === 1 ? created[0] : `${created[0]} … ${created[created.length - 1]}`}
        </p>
      )}
      {note?.stopped && <p className="text-xs text-danger">{note.stopped}</p>}
      {note?.assign && (
        <p className={cn('text-xs', note.assign.ok ? 'text-foreground' : 'text-danger')}>{note.assign.text}</p>
      )}
      {failed.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-xs text-danger">
          {failed.slice(0, SHOWN).map((f) => (
            <li key={f.sourceRow}>
              Row {f.sourceRow}: {f.message}
            </li>
          ))}
          {failed.length > SHOWN && (
            <li className="text-muted-foreground">…and {failed.length - SHOWN} more in the table below</li>
          )}
        </ul>
      )}
    </div>
  );
}
