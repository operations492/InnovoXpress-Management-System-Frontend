import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { ApiError, api } from '@/lib/api';
import { GeocodeHttpError, geocodeAddress } from '@/lib/geocode';
import type { AddressValue } from '../components/AddressAutocomplete';
import { ImportDialog } from './ImportDialog';
import type { CreateOrderPayload } from './parseSheet';
import { startPinBacklog } from './pinBacklog';

/*
 * The whole window with a big file, against a pretend server that behaves as the
 * contract says: a key it knows gives back the first order, and a pin is only
 * filled in where there is none. TomTom is pretend too. Time is fake, and one
 * clock runs for the whole file, because the pace of the lookups belongs to the page.
 */

vi.mock('@/lib/geocode', async (original) => ({
  ...(await original<typeof import('@/lib/geocode')>()),
  geocodeAddress: vi.fn(),
}));

const BY_HAND = { line1: 'Dock 4', city: 'Toronto', province: 'ON', postcode: 'M1M 1M1', lat: 50, lng: 50 };
vi.mock('../components/AddressAutocomplete', () => ({
  AddressField: ({ label, onSave }: { label: string; onSave: (v: AddressValue) => void }) => (
    <button type="button" onClick={() => onSave(BY_HAND)}>
      {label}
    </button>
  ),
}));

interface Order {
  id: string;
  driver?: { id: string; name: string };
  name: string;
  pin: { lat: number; lng: number } | null;
  postcode?: string;
}
let server: {
  orders: Map<string, Order>;
  requests: Array<{ keys: string[]; rows: CreateOrderPayload[] }>;
  pins: Array<Array<{ id: string }>>;
  /** Numbers of the requests that are saved but whose answer is lost. */
  lose: number[];
  /** Numbers of the requests refused as a whole. */
  refuse: number[];
  /** Requests that bring pins get no answer. */
  pinsLost: boolean;
};
let asked: string[];
let tomtom: (q: string) => 'ok' | 'none' | number;
let stopBacklog: () => void;

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
const names = () => [...server.orders.values()].map((o) => o.name);
/** As the server does it: assigning an order that has a driver takes it from them. */
const give = (ids: string[], id: string) => {
  for (const o of server.orders.values()) if (ids.includes(o.id)) o.driver = { id, name: id === 'd1' ? 'Dan' : 'Eve' };
};
const held = (id: string) => [...server.orders.values()].filter((o) => o.driver?.id === id).length;
const unpinned = () => [...server.orders.values()].filter((o) => !o.pin).length;

/** Taken before the clock is replaced. */
const realTimeout = window.setTimeout.bind(window);
/** Lets `ms` pass on the page's clock, and the real promises (loading SheetJS) along with it. */
const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await new Promise((r) => realTimeout(r, 0));
  });
};
async function until<T>(look: () => T): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return look();
    } catch (e) {
      if (i > 100) throw e;
      await pass(100);
    }
  }
}
/** On the whole page at once: `getByText` visits every element, slow on a big table. */
const says = (text: string) => {
  if (!document.body.textContent!.includes(text)) throw new Error(`not on the page: ${text}`);
};
/** By its text: `getByRole` works out a name for every element, seconds on a big table. */
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].filter((b) => b.textContent!.trim().startsWith(name));
  expect(found).toHaveLength(1);
  return found[0]!;
};
const press = async (name: string) => {
  const b = await until(() => {
    const found = button(name);
    expect(found).toBeEnabled();
    return found;
  });
  fireEvent.click(b);
  await pass(0);
};
const line = (name: string) => within(screen.getByText(name).closest('tr')!);

/** One order per row: "R0, 0 <street>, Toronto, …". `change` edits single rows. */
function sheet(street: string, count: number, change: (i: number, row: string[]) => string[] = (_, r) => r): File {
  const rows = Array.from({ length: count }, (_, i) => change(i, [`R${i}`, `${i} ${street}`, 'Toronto', '1']));
  const text = [['Name', 'Address', 'City', 'Weight'], ...rows].map((r) => r.join(',')).join('\n');
  const data = new TextEncoder().encode(text).buffer;
  // jsdom's File has no `arrayBuffer`.
  return Object.assign(new File([data], 'manifest.csv'), { arrayBuffer: async () => data });
}

const onClose = vi.fn();
async function choose(file: File) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ImportDialog onClose={onClose} />
    </QueryClientProvider>,
  );
  await pass(20);
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
}
async function review(file: File, driver?: string) {
  await choose(file);
  if (driver) {
    const option = await until(() => screen.getByRole('option', { name: driver }));
    fireEvent.change(option.closest('select')!, { target: { value: (option as HTMLOptionElement).value } });
  }
  await press('Match columns');
  await press('Review');
}

vi.setConfig({ testTimeout: 30_000 });
// `until` misses often, and by default every miss prints the whole table into its error.
configure({ getElementError: (message) => new Error(message ?? 'not found') });

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
});
afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('innovo.import.v1.lastClient', JSON.stringify({ id: 'c1', name: 'BHAS' }));
  const pickup = { name: 'BHAS Warehouse', line1: '18 Kensington Road', city: 'Brampton', lat: 43.72, lng: -79.73 };
  window.localStorage.setItem('innovo.import.v1.client.c1', JSON.stringify({ pickup, mapping: {} }));

  server = { orders: new Map(), requests: [], pins: [], lose: [], refuse: [], pinsLost: false };
  asked = [];
  tomtom = () => 'ok';
  vi.mocked(geocodeAddress).mockImplementation(async (q) => {
    asked.push(q);
    await sleep(300);
    const does = tomtom(q);
    if (typeof does === 'number') throw new GeocodeHttpError(does);
    return does === 'none' ? null : ({ ...BY_HAND, line1: q, postcode: 'M5H 1A1', lat: 43, lng: -79 } as never);
  });
  vi.spyOn(api, 'reference').mockResolvedValue({ serviceLevels: [] } as never);
  vi.spyOn(api, 'searchClients').mockResolvedValue([]);
  vi.spyOn(api, 'listDrivers').mockResolvedValue({
    data: [{ id: 'd1', name: 'Dan', code: 'DAN', active: true, onShift: true }],
  } as never);
  vi.spyOn(api, 'assignBulk').mockImplementation(async (ids, driverId) => {
    give(ids, driverId);
    return { assigned: ids, failed: [] } as never;
  });
  // Newest first, as the table reads it.
  vi.spyOn(api, 'listConsignments').mockImplementation(async (q = {}) => {
    const all = [...server.orders.values()].reverse().map((o) => ({ ...o, driver: o.driver ?? null }));
    const [page, size] = [Number(q.page), Number(q.pageSize)];
    const data = all.slice((page - 1) * size, page * size);
    return { data, meta: { total: all.length, page, pageSize: size, totalPages: Math.ceil(all.length / size) } };
  });
  vi.spyOn(api, 'importConsignments').mockImplementation(async (sent, keys) => {
    const rows = sent as CreateOrderPayload[];
    server.requests.push({ keys, rows });
    const n = server.requests.length;
    expect([keys.length, new Set(keys).size]).toEqual([rows.length, rows.length]);
    await sleep(500);
    if (server.refuse.includes(n)) throw new ApiError(400, 'BAD_REQUEST', 'not today');
    const created: Array<{ index: number; id: string; orderNo: string }> = [];
    const failed: Array<{ index: number; code: string; message: string }> = [];
    rows.forEach((row, index) => {
      if (row.receiver.notes === 'refuse') return failed.push({ index, code: 'CONFLICT', message: 'already used' });
      let o = server.orders.get(keys[index]!);
      if (!o) {
        const { name, lat, lng, postcode } = row.receiver;
        o = { id: `o${server.orders.size + 1}`, name, postcode, pin: lat === undefined ? null : { lat, lng: lng! } };
        server.orders.set(keys[index]!, o);
      }
      return created.push({ index, id: o.id, orderNo: `BHAS-20261224-${o.id.slice(1).padStart(4, '0')}` });
    });
    if (server.lose.includes(n)) throw new TypeError('Failed to fetch');
    return { created, failed, counts: { requested: rows.length, created: created.length, failed: failed.length } };
  });
  vi.spyOn(api, 'savePins').mockImplementation(async (pins) => {
    if (server.pinsLost) throw new TypeError('Failed to fetch');
    server.pins.push(pins);
    const updated: string[] = [];
    for (const { id, pin, postcode } of pins) {
      const o = [...server.orders.values()].find((x) => x.id === id)!;
      if (o.pin) continue;
      Object.assign(o, { pin, postcode: o.postcode ?? postcode });
      updated.push(id);
    }
    return { updated, skipped: pins.map((p) => p.id).filter((id) => !updated.includes(id)) };
  });
  stopBacklog = startPinBacklog();
});

afterEach(async () => {
  cleanup();
  stopBacklog();
  await pass(1000);
  onClose.mockClear();
  vi.restoreAllMocks();
});

describe('a big file', () => {
  it('takes 1,000 rows and says what to do with 1,001', async () => {
    await choose(sheet('Limit St', 1001));
    await until(() => says('This file has 1,001 rows. Max 1,000 orders per file — split the file'));
    expect(button('Match columns')).toBeDisabled();

    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [sheet('Limit St', 1000)] } });
    await until(() => says('1000 orders'));
    expect(button('Match columns')).toBeEnabled();
  });

  it('does not count a TOTAL line, which Review leaves out, as an order', async () => {
    const total = (i: number, r: string[]) => (i === 1000 ? ['', '', 'TOTAL', '1000'] : r);
    await choose(sheet('Total St', 1001, total));
    await until(() => says('1000 orders'));
    expect(button('Match columns')).toBeEnabled();
  });

  it('creates 100 at a time without waiting for the addresses, with the real count, and assigns them all', async () => {
    await review(sheet('Progress St', 520), 'Dan (DAN)');
    expect(asked.length).toBeLessThan(5);
    await press('Create 520 orders');

    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      seen.push(/\d+ of 520 created…/.exec(document.body.textContent!)?.[0] ?? 'nothing');
      // The rows still to come are not missing.
      expect(document.body.textContent).not.toContain('not imported');
      await pass(500);
    }
    expect(seen).toEqual([0, 100, 200, 300, 400, 500].map((n) => `${n} of 520 created…`));
    expect(server.requests.map((r) => r.rows.length)).toEqual([100, 100, 100, 100, 100, 20]);
    await until(() => says('520 created · 0 failed'));
    expect(vi.mocked(api.assignBulk).mock.calls.map(([ids]) => ids.length)).toEqual([500, 20]);
    expect(screen.getByText('Assigned 520 to Dan')).toBeInTheDocument();
  });

  it('the window closed early: the orders still get their pins, 50 at a time', async () => {
    await review(sheet('Early St', 130));
    await press('Create 130 orders');
    await until(() => says('130 created · 0 failed'));
    expect(unpinned()).toBeGreaterThan(100);
    expect(screen.getByText(/You can close this window: orders already created get their pin/)).toBeInTheDocument();
    await press('Done');
    expect(onClose).toHaveBeenCalled();
    cleanup();

    await pass(60_000);
    expect(unpinned()).toBe(0);
    expect([...server.orders.values()].every((o) => o.postcode === 'M5H 1A1')).toBe(true);
    // Two blocks per request of 100, and the 30 of the last one. Nothing is asked twice.
    expect(server.pins.map((p) => p.length)).toEqual([50, 50, 30]);
    expect(asked).toHaveLength(130);
  });
});

describe('assigning the file to a driver', () => {
  const asks = () => vi.mocked(api.assignBulk).mock.calls.map(([ids]) => ids.length);

  it('a retry also assigns the orders that were created before', async () => {
    server.lose = [2];
    vi.mocked(api.assignBulk).mockRejectedValueOnce(new TypeError('Failed to fetch.'));
    await review(sheet('Assign St', 230), 'Dan (DAN)');
    await press('Create 230 orders');
    await until(() => says('Could not assign to Dan: Failed to fetch. 100 left unassigned.'));
    // 100 of the others may exist and 30 were never sent.
    await press('Retry failed (130)');
    await until(() => says('Assigned 230 to Dan'));
    expect(asks()).toEqual([100, 230]);
    expect(screen.queryByText(/unassigned/)).toBeNull();
    expect(screen.queryByText(/^Retry/, { selector: 'button' })).toBeNull();
  });

  it('when only that failed it can be tried again, for the orders still without the driver', async () => {
    vi.mocked(api.assignBulk).mockImplementationOnce(async (ids) => ({
      assigned: ids.slice(3),
      failed: ids.slice(0, 3).map((id) => ({ id, message: 'busy' })),
    }) as never);
    await review(sheet('Again St', 20), 'Dan (DAN)');
    await press('Create 20 orders');
    await until(() => says('Assigned 17 to Dan; 3 left unassigned: busy (3)'));
    await press('Retry assigning (3)');
    await until(() => says('Assigned 20 to Dan'));
    expect(asks()).toEqual([20, 3]);
    expect(server.requests).toHaveLength(1);
    expect(screen.queryByText(/^Retry/, { selector: 'button' })).toBeNull();
  });

  it('a retry never takes an order from the driver somebody else gave it to meanwhile', async () => {
    vi.mocked(api.assignBulk).mockImplementationOnce(async (ids) => ({
      assigned: [],
      failed: ids.map((id) => ({ id, message: 'off shift' })),
    }) as never);
    await review(sheet('Given St', 20), 'Dan (DAN)');
    await press('Create 20 orders');
    await until(() => says('Assigned 0 to Dan; 20 left unassigned: off shift (20)'));
    give(['o1', 'o2', 'o3', 'o4'], 'd2');
    await press('Retry assigning (20)');
    await until(() => says('Assigned 16 to Dan; 4 given to another driver meanwhile'));
    expect([held('d1'), held('d2'), asks()]).toEqual([16, 4, [20, 16]]);
    // They have a driver, so nothing is left to try again.
    expect(screen.queryByText(/unassigned/)).toBeNull();
    expect(screen.queryByText(/^Retry/, { selector: 'button' })).toBeNull();
  });

  it('nor one that was saved without an answer, and given out before the retry', async () => {
    server.lose = [1];
    await review(sheet('Silent St', 20), 'Dan (DAN)');
    await press('Create 20 orders');
    await until(() => says('0 created · 0 failed · 20 unconfirmed'));
    give(['o1', 'o2'], 'd2');
    await press('Retry failed (20)');
    await until(() => says('Assigned 18 to Dan; 2 given to another driver meanwhile'));
    expect([held('d1'), held('d2')]).toEqual([18, 2]);
  });

  it('counts what the server had assigned when only its answer was lost', async () => {
    const assign = vi.mocked(api.assignBulk).getMockImplementation()!;
    vi.mocked(api.assignBulk).mockImplementationOnce(async (ids, driverId) => {
      await assign(ids, driverId);
      throw new TypeError('Failed to fetch');
    });
    await review(sheet('Lost answer St', 6), 'Dan (DAN)');
    await press('Create 6 orders');
    await until(() => says('Could not assign to Dan: Failed to fetch. 6 left unassigned.'));
    await press('Retry assigning (6)');
    await until(() => says('Assigned 6 to Dan'));
    expect(asks()).toEqual([6]);
    expect(screen.queryByText(/^Retry/, { selector: 'button' })).toBeNull();
  });

  it('assigns none of them while it cannot see who has them', async () => {
    vi.mocked(api.assignBulk).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await review(sheet('Blind St', 6), 'Dan (DAN)');
    await press('Create 6 orders');
    await until(() => says('6 left unassigned.'));
    vi.mocked(api.listConsignments).mockRejectedValueOnce(new TypeError('Still offline'));
    await press('Retry assigning (6)');
    await until(() => says('Could not assign to Dan: Still offline. 6 left unassigned.'));
    expect(asks()).toEqual([6]);
    expect(button('Retry assigning (6)')).toBeEnabled();
  });
});

describe('rows with an error', () => {
  const heavy = (i: number, r: string[]) => (i === 3 || i === 9 ? [r[0]!, r[1]!, r[2]!, 'heavy'] : r);

  it('are said to be missing once the others are created', async () => {
    await review(sheet('Heavy St', 12, heavy));
    await press('Create 10 orders');
    await until(() => says('10 created · 0 failed · 2 not imported'));
    // Row 1 holds the column names.
    expect(screen.getByText(/^Row 5: .*Weight must be a number/)).toBeInTheDocument();
    expect(screen.getByText(/^Row 11: .*Weight must be a number/)).toBeInTheDocument();
  });

  it('stay missing when they are put right after Create, until they are sent', async () => {
    // Row 4 has no city and an address nobody knows.
    tomtom = (q) => (q.startsWith('2 ') ? 'none' : 'ok');
    await review(sheet('Right St', 5, (i, r) => (i === 2 ? [r[0]!, r[1]!, '', r[3]!] : r)));
    await press('Create 4 orders');
    await until(() => says('4 created · 0 failed · 1 not imported'));

    fireEvent.click(line('R2').getByRole('button', { name: 'Fix pin' }));
    await pass(0);
    expect(line('R2').getByText('Ready')).toBeInTheDocument();
    says('4 created · 0 failed · 1 not imported');
    expect(screen.getByText('Row 4: Not sent yet. Press Retry failed')).toBeInTheDocument();

    await press('Retry failed (1)');
    await until(() => says('5 created · 0 failed'));
    expect(screen.queryByText(/not imported/)).toBeNull();
  });

  it('can be shown alone', async () => {
    await review(sheet('Alone St', 12, heavy));
    await press('Show errors only');
    expect(screen.getAllByText(/Weight must be a number/)).toHaveLength(2);
    expect(screen.queryByText('R0')).toBeNull();
    await press('Show all rows');
    expect(screen.getByText('R0')).toBeInTheDocument();

    // Once the last one is dealt with the others are back.
    await press('Show errors only');
    for (const name of ['R3', 'R9']) fireEvent.click(line(name).getByRole('button', { name: 'Remove' }));
    await pass(0);
    expect(screen.getByText('R0')).toBeInTheDocument();
    expect(screen.queryByText('Show errors only')).toBeNull();
  });

  it('are shown together with a row the server refused', async () => {
    const send = vi.mocked(api.importConsignments).getMockImplementation()!;
    vi.mocked(api.importConsignments).mockImplementation((rows, keys) => {
      (rows as CreateOrderPayload[]).find((r) => r.receiver.name === 'R7')!.receiver.notes = 'refuse';
      return send(rows, keys);
    });
    await review(sheet('Both St', 12, heavy));
    await press('Create 10 orders');
    await until(() => says('9 created · 1 failed · 2 not imported'));
    await press('Show errors only');
    expect(screen.getAllByText(/^R\d+$/).map((e) => e.textContent)).toEqual(['R3', 'R7', 'R9']);
  });
});

describe('an answer that is lost', () => {
  it('while pins are saved: the window says to wait until the server has them', async () => {
    server.pinsLost = true;
    await review(sheet('Saved St', 30));
    await press('Create 30 orders');
    await until(() => says('30 created · 0 failed'));
    await pass(2 * 60_000);
    // Every address has been found, and none has reached the server.
    expect(line('R29').getByText(/^Pin: 29 Saved St/)).toBeInTheDocument();
    expect(unpinned()).toBe(30);
    expect(screen.getByText(/Wait for them before planning a route/)).toBeInTheDocument();

    server.pinsLost = false;
    await pass(10 * 60_000);
    expect(unpinned()).toBe(0);
    expect(screen.queryByText(/Wait for them before planning a route/)).toBeNull();
  });

  it('Escape does not close the window while the file would make orders twice; Done does', async () => {
    server.lose = [2];
    const escape = async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await pass(0);
    };
    await review(sheet('Escape St', 230));
    await press('Create 230 orders');
    await until(() => says('100 created · 30 failed · 100 unconfirmed'));
    await escape();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText('Not finished: press Retry failed, or Done to leave the rest')).toBeInTheDocument();
    expect(button('Done')).toBeEnabled();

    await press('Retry failed (130)');
    await until(() => says('230 created · 0 failed'));
    expect(screen.queryByText(/^Not finished/)).toBeNull();
    expect(server.orders.size).toBe(230);
    await escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a file refused before anything was created may be closed with Escape', async () => {
    server.refuse = [1];
    await review(sheet('Nothing St', 3));
    await press('Create 3 orders');
    await until(() => says('The server refused this batch: not today'));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await pass(0);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('in the middle of the file: Retry gives every order once, and rows that are wrong hold nobody back', async () => {
    server.lose = [2];
    await review(
      sheet('Lost St', 232, (i, r) => (i === 3 ? ['R3', '3 Lost St', 'Toronto', 'heavy'] : r)),
    );
    // Row R3 has a weight nobody can read; the server refuses R7.
    const send = vi.mocked(api.importConsignments).getMockImplementation()!;
    vi.mocked(api.importConsignments).mockImplementation((rows, keys) => {
      const seven = (rows as CreateOrderPayload[]).find((r) => r.receiver.name === 'R7');
      if (seven) seven.receiver.notes = 'refuse';
      return send(rows, keys);
    });
    await press('Create 231 orders');
    await until(() => says('99 created · 32 failed · 100 unconfirmed'));
    expect(server.requests).toHaveLength(2);
    expect(server.orders.size).toBe(199);
    expect(screen.getByText(/Press Retry failed: no order is created twice/)).toBeInTheDocument();
    expect(line('R150').getByText(/Retry is safe/)).toBeInTheDocument();
    expect(line('R230').getByText('Not sent — connection problem')).toBeInTheDocument();
    expect(line('R3').getByText(/Weight must be a number/)).toBeInTheDocument();

    await press('Retry failed (132)');
    await until(() => says('230 created · 1 failed'));
    expect(server.orders.size).toBe(230);
    expect(new Set(names()).size).toBe(230);
    expect(line('R7').getByText('already used')).toBeInTheDocument();
    // The same row carries the same key both times.
    const keyOf = (n: number, name: string) =>
      server.requests[n]!.keys[server.requests[n]!.rows.findIndex((r) => r.receiver.name === name)];
    expect(keyOf(1, 'R150')).toMatch(/^[0-9a-f-]{36}:152$/);
    expect(keyOf(2, 'R150')).toBe(keyOf(1, 'R150'));
  });

  it('an order sent twice gets the pin that was found in between', async () => {
    server.lose = [1];
    await review(sheet('Twice St', 3));
    await press('Create 3 orders');
    await until(() => says('0 created · 0 failed · 3 unconfirmed'));
    expect(unpinned()).toBe(3);
    // The addresses arrive in the window. The orders exist, but this window does not know their ids yet.
    await until(() => expect(line('R2').getByText(/^Pin: 2 Twice St/)).toBeInTheDocument());
    expect(server.pins).toEqual([]);

    await press('Retry failed (3)');
    await until(() => says('3 created · 0 failed'));
    // The server gave back the first orders and ignored the pins in the second request.
    await pass(1000);
    expect(server.orders.size).toBe(3);
    expect(server.pins.map((p) => p.length)).toEqual([3]);
    expect(unpinned()).toBe(0);
    expect(asked).toHaveLength(3);
  });

  it('a retry that is refused does not turn such a row into "not sent"', async () => {
    server.lose = [1];
    server.refuse = [2];
    await review(sheet('Refused St', 2));
    await press('Create 2 orders');
    await until(() => says('0 created · 0 failed · 2 unconfirmed'));
    await press('Retry failed (2)');
    await until(() => says('The server refused this batch: not today'));
    expect(screen.getByText('0 created · 0 failed · 2 unconfirmed')).toBeInTheDocument();
    await pass(2000);
    await press('Retry failed (2)');
    await until(() => says('2 created · 0 failed'));
    await pass(1000);
    expect([server.orders.size, unpinned()]).toEqual([2, 0]);
  });

  it('the same sheet read again next week makes new orders', async () => {
    for (const made of [4, 8]) {
      await review(sheet('Weekly St', 4));
      await press('Create 4 orders');
      await until(() => says('4 created · 0 failed'));
      expect(server.orders.size).toBe(made);
      cleanup();
    }
    expect(new Set(server.requests.flatMap((r) => r.keys)).size).toBe(8);
    // The addresses are remembered, so the second file asks for none.
    await pass(5000);
    expect(asked).toHaveLength(4);
  });
});

describe('addresses', () => {
  it('Create waits for the rows without a city, which are looked up first, and says why', async () => {
    await review(sheet('Nocity St', 40, (i, r) => (i === 30 || i === 35 ? [r[0]!, r[1]!, '', r[3]!] : r)));
    expect(asked[0]).toBe('30 Nocity St');
    expect(screen.getByText('Waiting for 2 addresses: the file gives no city for them')).toBeInTheDocument();
    expect(button('Create 38 orders')).toBeDisabled();
    await until(() => says('Waiting for 1 address: the file gives no city for it'));

    await press('Create 40 orders');
    expect(screen.queryByText(/^Waiting for/)).toBeNull();
    // Most of the others are still being looked up.
    expect(asked.length).toBeLessThan(10);
    await until(() => says('40 created · 0 failed'));
    expect(server.requests[0]!.rows[30]!.receiver.city).toBe('Toronto');
  });

  it('"no match" and "lookup failed" are told apart, and Retry lookups finds the failed ones', async () => {
    let down = true;
    tomtom = (q) => (q.startsWith('1 ') ? 'none' : down && /^[23] /.test(q) ? 500 : 'ok');
    await review(sheet('Down St', 4, (i, r) => (i === 3 ? [r[0]!, r[1]!, '', r[3]!] : r)));
    await until(() => screen.getByText(/1 ready · 1 no match · 2 lookup failed · 1 error$/));
    expect(line('R1').getByText('No match')).toBeInTheDocument();
    expect(line('R2').getByText('Lookup failed')).toBeInTheDocument();
    expect(line('R3').getByText('City is missing and the address lookup failed. Press Retry lookups')).toBeInTheDocument();

    // The row that needs its city is left out; it does not stop the other three.
    await press('Create 3 orders');
    await until(() => says('3 created · 0 failed'));
    expect(line('R1').getByText('No pin: no match')).toBeInTheDocument();
    expect(unpinned()).toBe(2);

    down = false;
    await press('Retry lookups (2)');
    await press('Retry failed (1)');
    await until(() => says('4 created · 0 failed'));
    await pass(2000);
    // R1 has no address to find; R2 got its pin after it was created.
    expect(unpinned()).toBe(1);
    expect(button('Done')).toBeEnabled();
  });

  it('a pin chosen by a person is never replaced by a lookup', async () => {
    await review(sheet('Hand St', 12));
    // R11 is the last in line: its lookup has not even started.
    fireEvent.click(line('R11').getByRole('button', { name: 'Fix pin' }));
    await pass(0);
    await pass(10_000);
    expect(asked).toContain('11 Hand St, Toronto');
    expect(line('R11').getByText('Pin: Dock 4, Toronto')).toBeInTheDocument();

    await press('Create 12 orders');
    await until(() => says('12 created · 0 failed'));
    await pass(5000);
    const sent = server.requests[0]!.rows[11]!.receiver;
    expect([sent.line1, sent.lat, sent.postcode]).toEqual(['11 Hand St', 50, 'M1M 1M1']);
    expect([...server.orders.values()].find((o) => o.name === 'R11')!.pin).toEqual({ lat: 50, lng: 50 });
    expect(server.pins).toEqual([]);
  });
});
