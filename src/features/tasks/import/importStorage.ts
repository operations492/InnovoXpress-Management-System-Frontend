/**
 * What the import window remembers between files, in localStorage.
 *
 *  - `innovo.import.v1.lastClient`       → { id, name } of the last customer imported for;
 *  - `innovo.import.v1.client.<clientId>` → { pickup, mapping } for that customer, where
 *    `mapping` is keyed by the NORMALISED header text, so "Receiver  Name" and
 *    "receiver name" in next week's file land on the same field.
 *
 * Every read is defensive: storage can be full, disabled (private windows) or
 * hold a shape an older build wrote. A bad value is treated as "nothing saved".
 */
import { IMPORT_FIELDS } from './importFields';
import type { ImportFieldKey } from './importFields';
import type { FileDefaults } from './parseSheet';

const LAST_CLIENT_KEY = 'innovo.import.v1.lastClient';
const clientKey = (clientId: string) => `innovo.import.v1.client.${clientId}`;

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

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* full or disabled — remembering is a convenience, never a failure */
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
  if (isObj(v.mapping)) {
    for (const [header, field] of Object.entries(v.mapping)) {
      if (field === null) prefs.mapping[header] = null;
      else if (typeof field === 'string' && known.has(field)) prefs.mapping[header] = field as ImportFieldKey;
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
  writeJson(clientKey(client.id), { pickup, mapping: { ...before.mapping, ...mapping } });
}
