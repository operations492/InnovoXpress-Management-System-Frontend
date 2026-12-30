/**
 * Import orders from an Excel / CSV manifest — Upload › Match › Review.
 *
 *  1. Upload: the file, plus what its orders share (customer, pickup, date,
 *     optional driver, and the service level of rows that name none).
 *  2. Match: which column feeds which field, remembered per customer.
 *  3. Review: every row is checked and looked up on the map, then sent in
 *     chunks of 100 to `POST /api/consignments/import`. Create does not wait for
 *     the lookups: an order created without its pin gets it in the background
 *     (pinBacklog.ts), also after this window is closed. The server reports per
 *     row and never rolls back, so this window does the same: what was created
 *     stays created, and "Retry failed" re-sends only the rest. Every row carries
 *     a key made when the file was read, so re-sending never creates it twice.
 *
 * Same modal shell as New consignment. Messages are inline, never toasts.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckIcon } from 'lucide-react';
import { Button, Modal } from '@/ui';
import type { SelectOption } from '@/ui';
import { cn } from '@/lib/utils';
import { shortDate } from '@/domain/format';
import { ApiError, api } from '@/lib/api';
import type { DriverDto } from '@/lib/api';
import type { SummaryRow } from '@/domain/mappers';
import { newClientMessageId } from '@/lib/chatCache';
import { CONSIGNMENTS_KEY, DRIVERS_KEY, useServiceLevels } from '@/store/TasksProvider';
import type { PickedCustomer } from '@/features/quotes/components/CustomerPicker';
import type { AddressValue } from '../components/AddressAutocomplete';
import { IMPORT_FIELDS, normaliseHeader } from './importFields';
import type { ImportFieldKey } from './importFields';
import {
  autoMatch,
  buildPayload,
  extractRows,
  findHeaderRow,
  geocodeQuery,
  matchServiceLevel,
  unreadTimeColumns,
} from './parseSheet';
import type { CreateOrderPayload, FileDefaults, ImportRow, Mapping, Pin, SheetCells } from './parseSheet';
import { downloadTemplate, readSheetFile } from './readWorkbook';
import { readClientPrefs, readLastClient, saveImportPrefs } from './importStorage';
import type { PinJob, StoredPickup } from './importStorage';
import { businessInstant, defaultImportDate, resolveRowTimes } from './importTimes';
import { kickPinBacklog, ordersWaiting, queuePins, watchPinBacklog } from './pinBacklog';
import { cachedPin, runPinLookups } from './pinLookup';
import { chunk, countStatuses, rowStatuses, sendableRows, withAnswer } from './reviewModel';
import type { Outcome, ReviewRow } from './reviewModel';
import { UploadStep } from './UploadStep';
import type { FileSettings, SheetInfo } from './UploadStep';
import { MatchStep } from './MatchStep';
import { ReviewStep } from './ReviewStep';

const MAX_ROWS = 1000;
/** One block on the server: saved together, one change signal. */
const SEND_CHUNK = 100;
/** The server's limit per request (MAX_BULK_ASSIGN). */
const ASSIGN_CHUNK = 500;
/** The most orders the server lists at once. */
const LIST_PAGE = 500;

type Step = 'upload' | 'match' | 'review';
const STEPS: Array<{ key: Step; label: string }> = [
  { key: 'upload', label: 'Upload' },
  { key: 'match', label: 'Match' },
  { key: 'review', label: 'Review' },
];

const EMPTY_ADDRESS: AddressValue = { line1: '', province: '', city: '', postcode: '', lat: null, lng: null };
const CONNECTION_MESSAGE =
  'Connection or server problem — some orders may already be saved. Press Retry failed: no order is created twice.';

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

/** One collator: `localeCompare` with options builds a new one per comparison, ~230 ms for 1,000 orders. */
const byOrderNo = new Intl.Collator(undefined, { numeric: true }).compare;

interface RunNote {
  /** Set when a request threw and the run stopped. */
  stopped: string | null;
  /**
   * Over every run of this window. `left`: the orders created and still without a driver.
   * `elsewhere`: how many somebody else gave to another driver before a retry got to them.
   */
  assign: { assigned: number; elsewhere: number; left: string[]; text: string } | null;
}

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const serviceLevels = useServiceLevels();
  const driversQuery = useQuery({
    queryKey: DRIVERS_KEY,
    queryFn: () => api.listDrivers({ includeInactive: 'true' }),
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
    date: defaultImportDate(),
    serviceLevelId: '',
    driverId: '',
  }));
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [lookupRun, setLookupRun] = useState(0);
  /** Rows the current Review run had to look up (cached answers excluded). */
  const [lookupTotal, setLookupTotal] = useState(0);
  /** Made when a file is read; with the sheet row it is the row's retry key. The same file next week gets a new one. */
  const importId = useRef('');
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
      let cells: SheetCells;
      try {
        cells = await readSheetFile(file);
      } catch {
        fail(`Couldn't read “${file.name}”. Save it as .xlsx or .csv and try again.`);
        return;
      }
      const { grid } = cells;
      const headerRow = findHeaderRow(grid);
      if (headerRow < 0) {
        fail("Couldn't find the header row — the table needs column names like Name, Address, City");
        return;
      }
      // The lines Review will show, so without a TOTAL. None if no column could be matched yet: count them all.
      const dataRows =
        extractRows(grid, headerRow, autoMatch(grid[headerRow] ?? [])).length ||
        grid.slice(headerRow + 1).filter((r) => !isBlankRow(r)).length;
      if (dataRows === 0) {
        fail('There are no orders under the header row.');
        return;
      }
      if (dataRows > MAX_ROWS) {
        const max = MAX_ROWS.toLocaleString('en-US');
        fail(`This file has ${dataRows.toLocaleString('en-US')} rows. Max ${max} orders per file — split the file`);
        return;
      }
      importId.current = newClientMessageId();
      setSheet({ fileName: file.name, ...cells, headerRow, dataRows });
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
  const pickupPinned = pickup.lat !== null && pickup.lng !== null && pickup.line1.trim() !== '';
  const uploadBlockers = [
    ...(sheet ? [] : ['A file']),
    ...(customer ? [] : ['Customer']),
    ...(!pickupPinned ? ['Pickup address'] : !pickup.city.trim() ? ['Pickup city (open the pickup address)'] : []),
    ...(businessInstant(settings.date, '00:00') ? [] : ['Date']),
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

  const unreadTimes = useMemo(
    () => (sheet && mapping ? unreadTimeColumns(sheet, sheet.headerRow, mapping) : []),
    [sheet, mapping],
  );
  const timesNote = unreadTimes.length > 0 && (
    <p className="rounded-md bg-warning/5 px-3 py-2 text-xs text-warning">
      Not used: {unreadTimes.map((h) => `“${h}”`).join(', ')}. Each time is read from one column, so write its date and hour
      in the same cell, like 2026-12-26 11:00. An hour alone gets this file&apos;s date, {shortDate(settings.date)},{' '}
      {settings.date.slice(0, 4)}; a date alone gets the standard hour.
    </p>
  );

  const missingRequired = IMPORT_FIELDS.filter((f) => f.required && !(mapping ?? []).includes(f.key));

  /* --------------------------------------------------------------- review */

  const goToReview = () => {
    if (!sheet || !mapping || missingRequired.length) return;
    const extracted = extractRows(sheet.grid, sheet.headerRow, mapping, sheet.exact);
    const next: ReviewRow[] = extracted.map((row, key) => ({
      key,
      row,
      times: resolveRowTimes(row.values, settings.date),
      // A pin fixed by hand wins over the lookup cache.
      pin: manualPins.current.get(row.sourceRow) ?? cachedPin(geocodeQuery(row)),
      removed: removedRows.current.has(row.sourceRow),
      outcome: null,
    }));
    setRows(next);
    setLookupTotal(next.filter((r) => r.pin === undefined).length);
    setRunNote(null);
    setLookupRun((n) => n + 1);
    setStep('review');
  };

  // Address lookups for every row still without an answer, for this window only:
  // stopped on leaving Review or closing. Orders already created are looked up
  // by pinBacklog, which shares these answers, so nothing is asked twice.
  useEffect(() => {
    if (step !== 'review') return;
    const jobs = rows
      .filter((r) => r.pin === undefined)
      // A row with no city holds Create back until its address is found, so those go first.
      .sort((a, b) => Number(Boolean(a.row.values.city)) - Number(Boolean(b.row.values.city)))
      .map((r) => ({ key: r.key, query: geocodeQuery(r.row) }));
    if (!jobs.length) return;
    const controller = new AbortController();
    void runPinLookups(jobs, controller.signal, (key, answer) =>
      setRows((rs) => rs.map((r) => (r.key === key ? withAnswer(r, answer) : r))),
    );
    return () => controller.abort();
    // Keyed on the run, not on `rows`: every answer updates `rows`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookupRun, step]);

  const statuses = useMemo(() => rowStatuses(rows, serviceLevels), [rows, serviceLevels]);
  const levelNameOf = (row: ImportRow): string => {
    const text = row.values.serviceLevel;
    if (text !== undefined) return matchServiceLevel(text, serviceLevels)?.name ?? text;
    return serviceLevels.find((s) => s.id === settings.serviceLevelId)?.name ?? '—';
  };
  const counts = countStatuses(statuses);
  const toSend = sendableRows(rows, statuses);
  const hasSent = rows.some((r) => r.outcome !== null);
  // Created orders count here too: their address may be looked up after Create.
  const lookupsLeft = rows.filter((r) => r.pin === undefined).length;
  // Found, shown on the row, but not on the server yet: a route planned now would leave the order out.
  const waitingIds = useSyncExternalStore(watchPinBacklog, ordersWaiting);
  const pinsToSave = rows.some((r) => r.outcome?.kind === 'created' && r.pin && waitingIds.has(r.outcome.id));
  const lookupsFailed = rows.filter((r) => r.lookupFailed && !r.removed).length;
  const noMatch =
    counts.noPin + rows.filter((r) => r.outcome?.kind === 'created' && r.pin === null && !r.lookupFailed).length;
  const createdNos = rows
    .flatMap((r) => (r.outcome?.kind === 'created' ? [r.outcome.orderNo] : []))
    .sort(byOrderNo);
  const unsent = rows.filter((r) => {
    const k = statuses.get(r.key)?.kind;
    return k === 'failed' || k === 'not-sent' || k === 'unknown';
  });

  // Some rows never got their answer, or never left, next to orders that do exist. Only this window holds
  // the keys that make a retry safe: the same file read again would create those orders a second time.
  const unfinished =
    counts.unknown > 0 || (createdNos.length > 0 && unsent.some((r) => statuses.get(r.key)?.kind === 'not-sent'));

  const sourceRowOf = (key: number) => rows.find((r) => r.key === key)?.row.sourceRow;
  const setPin = (key: number, pin: Pin) => {
    const src = sourceRowOf(key);
    if (src !== undefined) manualPins.current.set(src, pin);
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, pin, lookupFailed: false } : r)));
  };
  const setRemoved = (key: number, removed: boolean) => {
    const src = sourceRowOf(key);
    if (src !== undefined) {
      if (removed) removedRows.current.add(src);
      else removedRows.current.delete(src);
    }
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, removed } : r)));
  };
  /** Every failed lookup again, those of orders already created included. */
  const retryLookups = () => {
    const next = rows.map((r) => (r.lookupFailed && !r.removed ? { ...r, pin: undefined, lookupFailed: false } : r));
    setRows(next);
    setLookupTotal(next.filter((r) => r.pin === undefined).length);
    setLookupRun((n) => n + 1);
    kickPinBacklog();
  };

  /* ----------------------------------------------------------------- send */

  const driver = drivers.find((d) => d.id === settings.driverId) ?? null;
  /** Orders an earlier run created and could not give to the driver: every later run tries them again. */
  const leftUnassigned = runNote?.assign?.left ?? [];

  /** Who has each of these orders now, by order id. They are among the newest, so this rarely reads a second page. */
  const driversOf = async (ids: string[]) => {
    const wanted = new Set(ids);
    const found = new Map<string, string | null>();
    for (let page = 1, pages = 1; page <= pages && found.size < wanted.size; page++) {
      const res = await api.listConsignments({ page, pageSize: LIST_PAGE, sort: 'createdAt', order: 'desc' });
      for (const o of res.data as SummaryRow[]) if (wanted.has(o.id)) found.set(o.id, o.driver?.id ?? null);
      pages = res.meta.totalPages;
    }
    return found;
  };

  /**
   * `older`: those of `ids` that an earlier run made. Somebody may have given them out since, and to
   * the server assigning an order that has a driver means taking it away from them.
   */
  const assignAll = async (
    ids: string[],
    older: string[],
    to: DriverDto,
    before: RunNote['assign'],
  ): Promise<RunNote['assign']> => {
    const done = new Set<string>();
    const taken = new Set<string>();
    const problems = new Map<string, number>();
    const withoutDriver = () => ids.filter((id) => !done.has(id) && !taken.has(id));
    const result = (text: (assigned: number, left: number, others: string) => string) => {
      const left = withoutDriver();
      const assigned = (before?.assigned ?? 0) + done.size;
      const elsewhere = (before?.elsewhere ?? 0) + taken.size;
      const others = elsewhere ? `; ${elsewhere} given to another driver meanwhile` : '';
      return { assigned, elsewhere, left, text: text(assigned, left.length, others) };
    };
    try {
      if (older.length) {
        const now = await driversOf(older);
        for (const id of older) {
          const driverId = now.get(id);
          if (driverId) (driverId === to.id ? done : taken).add(id);
        }
      }
      for (const part of chunk(withoutDriver(), ASSIGN_CHUNK)) {
        const res = await api.assignBulk(part, to.id);
        res.assigned.forEach((id) => done.add(id));
        for (const f of res.failed) problems.set(f.message, (problems.get(f.message) ?? 0) + 1);
      }
    } catch (e) {
      const why = messageOf(e).replace(/\.$/, '');
      return result((n, left, others) =>
        n > 0
          ? `Assigned ${n} to ${to.name}, then the rest failed: ${why}. ${left} left unassigned${others}.`
          : `Could not assign to ${to.name}: ${why}. ${left} left unassigned${others}.`,
      );
    }
    const why = [...problems].map(([m, n]) => `${m} (${n})`).join('; ');
    return result(
      (n, left, others) =>
        `Assigned ${n} to ${to.name}${others}${left ? `; ${left} left unassigned${why && `: ${why}`}` : ''}`,
    );
  };

  const send = async () => {
    if (inFlight.current || !sheet || !mapping || !customer || !pickupPinned) return;
    const batchRows = sendableRows(rows, statuses);
    if (!batchRows.length && !leftUnassigned.length) return;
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
      serviceLevelId: settings.serviceLevelId || null,
      serviceLevels,
    };

    const createdIds: string[] = [];
    /** Those of the orders to assign that may have been in the table for a while. */
    const older = [...leftUnassigned];
    let stopped: string | null = null;
    const outcomes = new Map<number, Outcome>();
    const flush = () => {
      const snapshot = new Map(outcomes);
      setRows((rs) => rs.map((r) => (snapshot.has(r.key) ? { ...r, outcome: snapshot.get(r.key)! } : r)));
    };

    try {
      const entries: Array<{ key: number; row: ReviewRow; payload: CreateOrderPayload }> = [];
      for (const r of batchRows) {
        try {
          // A row with a time problem is never sendable, so `instants` is there.
          entries.push({ key: r.key, row: r, payload: buildPayload(r.row, defaults, r.pin ?? null, r.times.instants!) });
        } catch (e) {
          outcomes.set(r.key, { kind: 'failed', code: 'BUILD', message: messageOf(e, 'Could not read this row') });
        }
      }

      // A row that got no answer earlier may already be an order: it stays
      // "unknown" until the server says otherwise, never "not sent".
      const notSent = (left: (typeof entries)[number], message: string) => {
        if (left.row.outcome?.kind !== 'unknown') outcomes.set(left.key, { kind: 'not-sent', message });
      };

      const batches = chunk(entries, SEND_CHUNK);
      setProgress(`0 of ${entries.length} created…`);
      for (let b = 0; b < batches.length; b++) {
        const batch = batches[b]!;
        try {
          const res = await api.importConsignments(
            batch.map((e) => e.payload),
            batch.map((e) => `${importId.current}:${e.row.row.sourceRow}`),
          );
          const withoutPin: PinJob[] = [];
          // `index` is the row's position in THIS request.
          for (const c of res.created) {
            const e = batch[c.index];
            if (!e) continue;
            outcomes.set(e.key, { kind: 'created', id: c.id, orderNo: c.orderNo });
            createdIds.push(c.id);
            const { pin, lookupFailed, outcome, row } = e.row;
            if (outcome?.kind === 'unknown') older.push(c.id);
            // Sent before its address was found. Or sent twice: the server then
            // returns the order the first request saved, without a pin found since.
            if (pin === undefined || lookupFailed || outcome?.kind === 'unknown') {
              withoutPin.push({ id: c.id, query: geocodeQuery(row), ...(pin ? { pin } : {}) });
            }
          }
          queuePins(withoutPin);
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
          // died after the server had already saved this batch. Re-sending is
          // safe either way: the row's key brings back the order it made.
          const refused = e instanceof ApiError && e.status >= 400 && e.status < 500;
          stopped = refused ? `The server refused this batch: ${messageOf(e)}` : CONNECTION_MESSAGE;
          if (refused) {
            const message = messageOf(e);
            for (const left of batches.slice(b).flat()) notSent(left, message);
          } else {
            for (const sent of batch) outcomes.set(sent.key, { kind: 'unknown' });
            for (const left of batches.slice(b + 1).flat()) notSent(left, 'Not sent — connection problem');
          }
          break;
        }
        setProgress(`${createdIds.length} of ${entries.length} created…`);
        flush();
      }
      flush();

      let assign = runNote?.assign ?? null;
      const toAssign = [...leftUnassigned, ...createdIds];
      if (settings.driverId && toAssign.length) {
        if (driver) {
          setProgress(`Assigning ${toAssign.length} to ${driver.name}…`);
          assign = await assignAll(toAssign, older, driver, assign);
        } else {
          const text = `The chosen driver is no longer on shift — ${toAssign.length} left unassigned`;
          assign = { assigned: assign?.assigned ?? 0, elsewhere: assign?.elsewhere ?? 0, left: toAssign, text };
        }
      }
      setRunNote({ stopped, assign });
    } finally {
      if (createdIds.length || leftUnassigned.length) {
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
  /** Escape, a click outside or the ✕: too easy to do by accident while a retry is still needed. */
  const dismiss = () => {
    if (!unfinished) requestClose();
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
    const one = counts.needCity === 1;
    const waiting =
      counts.needCity > 0
        ? `Waiting for ${counts.needCity} ${one ? 'address' : 'addresses'}: the file gives no city for ${one ? 'it' : 'them'}`
        : null;
    const note =
      progress ?? waiting ?? (unfinished ? 'Not finished: press Retry failed, or Done to leave the rest' : null);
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
        {note && (
          <span className="min-w-0 text-xs text-muted-foreground max-lg:order-first max-lg:basis-full">
            {note}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {(!hasSent || toSend.length > 0 || (driver !== null && leftUnassigned.length > 0)) && (
            <Button
              variant="primary"
              size="sm"
              className="max-md:h-9"
              disabled={(toSend.length === 0 && leftUnassigned.length === 0) || waiting !== null || sending}
              onClick={() => void send()}
              leadingIcon={<CheckIcon />}
            >
              {sending
                ? toSend.length > 0
                  ? 'Creating…'
                  : 'Assigning…'
                : hasSent
                  ? toSend.length > 0
                    ? `Retry failed (${toSend.length})`
                    : `Retry assigning (${leftUnassigned.length})`
                  : `Create ${toSend.length} ${toSend.length === 1 ? 'order' : 'orders'}`}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <Modal open onClose={dismiss} width={step === 'review' ? 1200 : 1000} title={title} footer={footer}>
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
          serviceLevelOptions={serviceLevelOptions}
          driverOptions={driverOptions}
        />
      )}

      {step === 'match' && sheet && mapping && (
        <div className="flex flex-col gap-3">
          {timesNote}
          <MatchStep
            fields={IMPORT_FIELDS}
            grid={sheet.grid}
            headerRow={sheet.headerRow}
            mapping={mapping}
            onChange={setColumn}
          />
        </div>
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
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <p className="text-sm text-foreground">
                    {counts.ready} ready · {noMatch} no match · {lookupsFailed} lookup failed · {counts.errors}{' '}
                    {counts.errors === 1 ? 'error' : 'errors'}
                    {lookupsLeft > 0 && (
                      <span className="text-muted-foreground">
                        {' '}
                        · Finding addresses {Math.max(0, lookupTotal - lookupsLeft)} / {lookupTotal}…
                      </span>
                    )}
                    {counts.removed > 0 && <span className="text-muted-foreground"> · {counts.removed} removed</span>}
                  </p>
                  {lookupsFailed > 0 && (
                    <Button variant="utility" size="sm" disabled={sending} onClick={retryLookups}>
                      Retry lookups ({lookupsFailed})
                    </Button>
                  )}
                </div>
                {(lookupsLeft > 0 || pinsToSave) && (
                  <p className="text-[11px] text-muted-foreground">
                    {hasSent
                      ? 'You can close this window: orders already created get their pin as it is found. Wait for them before planning a route.'
                      : 'You can create the orders now: pins found later are added to them.'}
                  </p>
                )}
                {noMatch + lookupsFailed > 0 && (
                  <p className="text-[11px] text-muted-foreground">
                    Orders without a pin are still created — pin them later by editing the order, or use Fix pin now.
                  </p>
                )}
              </div>

              {timesNote}

              {hasSent && (
                <ResultBanner
                  created={createdNos}
                  failed={unsent.map((r) => {
                    const s = statuses.get(r.key);
                    return { sourceRow: r.row.sourceRow, message: s && 'message' in s ? s.message : '' };
                  })}
                  neverSent={rows.flatMap((r) => {
                    const s = statuses.get(r.key);
                    const { sourceRow } = r.row;
                    if (s?.kind === 'error') return [{ sourceRow, message: s.messages.join('. ') }];
                    // Put right or brought back after Create. During a run these are the rows still to come.
                    return !sending && r.outcome === null && s?.kind !== 'removed'
                      ? [{ sourceRow, message: 'Not sent yet. Press Retry failed' }]
                      : [];
                  })}
                  unconfirmed={counts.unknown}
                  note={runNote}
                />
              )}

              <ReviewStep
                rows={rows}
                statuses={statuses}
                levelNameOf={levelNameOf}
                busy={sending}
                onPin={setPin}
                onRemove={setRemoved}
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
  neverSent,
  unconfirmed,
  note,
}: {
  created: string[];
  /** Every row that was sent and not created, `unconfirmed` (may exist) included. */
  failed: Array<{ sourceRow: number; message: string }>;
  /** The other rows that are no order yet: somebody has to do something about these. */
  neverSent: Array<{ sourceRow: number; message: string }>;
  unconfirmed: number;
  note: RunNote | null;
}) {
  const SHOWN = 6;
  const missing = [...neverSent, ...failed];
  return (
    <div
      className={cn(
        'flex flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-sm',
        missing.length || note?.stopped ? 'border-danger/40 bg-danger/5' : 'border-border bg-muted/40',
      )}
    >
      <p className="font-medium text-foreground">
        {created.length} created · {failed.length - unconfirmed} failed
        {unconfirmed > 0 && ` · ${unconfirmed} unconfirmed`}
        {neverSent.length > 0 && ` · ${neverSent.length} not imported`}
      </p>
      {created.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {created.length === 1 ? created[0] : `${created[0]} … ${created[created.length - 1]}`}
        </p>
      )}
      {note?.stopped && <p className="text-xs text-danger">{note.stopped}</p>}
      {note?.assign && (
        <p className={cn('text-xs', note.assign.left.length ? 'text-danger' : 'text-foreground')}>{note.assign.text}</p>
      )}
      {missing.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-xs text-danger">
          {missing.slice(0, SHOWN).map((f) => (
            <li key={f.sourceRow}>
              Row {f.sourceRow}: {f.message}
            </li>
          ))}
          {missing.length > SHOWN && (
            <li className="text-muted-foreground">…and {missing.length - SHOWN} more in the table below</li>
          )}
        </ul>
      )}
    </div>
  );
}
