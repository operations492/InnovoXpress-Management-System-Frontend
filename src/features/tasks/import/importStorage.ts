/**
 * What the import window remembers between files, in localStorage.
 *
 *  - `innovo.import.v1.lastClient`       → { id, name } of the last customer imported for;
 *  - `innovo.import.v1.client.<clientId>` → { pickup, mapping } for that customer, where
 *    `mapping` is keyed by the NORMALISED header text, so "Receiver  Name" and
 *    "receiver name" in next week's file land on the same field. `columns` says which set of
 *    columns the import knew when that was saved.
 *  - `innovo.import.v1.pins.<random>`    → { at, tried, jobs }: orders of one created block still waiting
 *    for their pin (see pinBacklog.ts). One key per block, so the tab that creates only ever adds
 *    keys and the tab doing the lookups only ever edits them: two tabs cannot undo each other.
 *
 * Every read is defensive: storage can be full, disabled (private windows) or
 * hold a shape an older build wrote. A bad value is treated as "nothing saved".
 */
import { newClientMessageId } from '@/lib/chatCache';
import { IMPORT_FIELDS, LEARNED_LATER } from './importFields';
import type { ImportFieldKey } from './importFields';
import type { FileDefaults, Pin } from './parseSheet';

const LAST_CLIENT_KEY = 'innovo.import.v1.lastClient';
const clientKey = (clientId: string) => `innovo.import.v1.client.${clientId}`;
/** 2: times, service level, and more names for the External ID. */
const COLUMNS = 2;

export type StoredPickup = FileDefaults['pickup'];
export interface StoredClient {
  id: string;
  name: string;
}
export interface ClientPrefs {
  pickup: StoredPickup | null;
  mapping: Record<string, ImportFieldKey | null>;
}

function readJson(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

/** False when the browser would not store it: full, or disabled. */
function writeJson(key: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // for the preferences that is fine: remembering is a convenience, never a failure
  }
}

function forget(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* disabled */
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function readLastClient(): StoredClient | null {
  const v = readJson(LAST_CLIENT_KEY);
  if (!isObj(v) || typeof v.id !== 'string' || typeof v.name !== 'string' || !v.id) return null;
  return { id: v.id, name: v.name };
}

export function readClientPrefs(clientId: string): ClientPrefs {
  const v = readJson(clientKey(clientId));
  const prefs: ClientPrefs = { pickup: null, mapping: {} };
  if (!isObj(v)) return prefs;

  const p = v.pickup;
  if (
    isObj(p) &&
    typeof p.line1 === 'string' &&
    typeof p.city === 'string' &&
    typeof p.lat === 'number' &&
    typeof p.lng === 'number'
  ) {
    prefs.pickup = {
      name: str(p.name),
      line1: p.line1,
      city: p.city,
      province: str(p.province),
      postcode: str(p.postcode),
      phone: str(p.phone),
      lat: p.lat,
      lng: p.lng,
    };
  }

  // Only keys that are still fields: a field renamed or dropped since the
  // mapping was saved must not come back as an unknown select value.
  const known = new Set<string>(IMPORT_FIELDS.map((f) => f.key));
  // "Don't import" saved before the import knew a name was not a choice: forget it, so the column is
  // matched. Saved since, it is one, and stays.
  const learnedSince = v.columns === COLUMNS ? null : LEARNED_LATER;
  if (isObj(v.mapping)) {
    for (const [header, field] of Object.entries(v.mapping)) {
      if (field === null) {
        if (!learnedSince?.has(header)) prefs.mapping[header] = null;
      } else if (typeof field === 'string' && known.has(field)) prefs.mapping[header] = field as ImportFieldKey;
    }
  }
  return prefs;
}

/**
 * Remember this run. The mapping is MERGED into what was saved before, so a
 * customer who sends two different layouts keeps both.
 */
export function saveImportPrefs(
  client: StoredClient,
  pickup: StoredPickup,
  mapping: Record<string, ImportFieldKey | null>,
): void {
  writeJson(LAST_CLIENT_KEY, { id: client.id, name: client.name });
  const before = readClientPrefs(client.id);
  writeJson(clientKey(client.id), { pickup, mapping: { ...before.mapping, ...mapping }, columns: COLUMNS });
}

/* ------------------------------------------------- orders waiting for a pin */

const PIN_BLOCK = 'innovo.import.v1.pins.';
const PIN_BLOCK_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** An order created before its address was found. `pin` = already known, only needs saving. */
export interface PinJob {
  id: string;
  query: string;
  pin?: Pin;
}
export interface PinBlock {
  key: string;
  at: number;
  /** When it was last gone through without getting to the end of it; 0 = never. */
  tried: number;
  jobs: PinJob[];
}

/** Blocks the browser would not store. They live as long as the page does, which is enough while it stays open. */
const unstored = new Map<string, PinBlock>();

const isPinJob = (v: unknown): v is PinJob =>
  isObj(v) &&
  typeof v.id === 'string' &&
  typeof v.query === 'string' &&
  (v.pin === undefined || (isObj(v.pin) && typeof v.pin.lat === 'number' && typeof v.pin.lng === 'number'));

function putPinBlock(block: PinBlock): void {
  const { key, ...rest } = block;
  if (writeJson(key, rest)) unstored.delete(key);
  else unstored.set(key, block);
}

export function addPinBlock(jobs: PinJob[]): void {
  putPinBlock({ key: `${PIN_BLOCK}${newClientMessageId()}`, at: Date.now(), tried: 0, jobs });
}

/** What is left of a block after a try; empty removes it. */
export function setPinBlock(block: PinBlock, jobs: PinJob[]): void {
  if (jobs.length) {
    putPinBlock({ ...block, tried: Date.now(), jobs });
    return;
  }
  unstored.delete(block.key);
  forget(block.key);
}

/**
 * Oldest first, those tried before after all the others: one that never succeeds must not hold up the rest.
 * A block older than a week is dropped: those orders are done or were pinned by hand.
 */
export function readPinBlocks(): PinBlock[] {
  const current = (at: number) => Date.now() - at < PIN_BLOCK_KEEP_MS;
  let keys: string[] = [];
  try {
    keys = Object.keys(window.localStorage).filter((k) => k.startsWith(PIN_BLOCK) && !unstored.has(k));
  } catch {
    /* disabled: only what this page holds itself */
  }
  const out = [...unstored.values()].filter((b) => current(b.at));
  for (const key of keys) {
    const v = readJson(key);
    if (isObj(v) && typeof v.at === 'number' && Array.isArray(v.jobs) && current(v.at)) {
      out.push({ key, at: v.at, tried: typeof v.tried === 'number' ? v.tried : 0, jobs: v.jobs.filter(isPinJob) });
    } else forget(key);
  }
  return out.sort((a, b) => a.tried - b.tried || a.at - b.at);
}
