import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as XLSX from 'xlsx';

import { api } from '@/lib/api';
import { geocodeAddress } from '@/lib/geocode';
import { ImportDialog } from './ImportDialog';
import type { CreateOrderPayload } from './parseSheet';

/*
 * The whole window: a real spreadsheet goes in, and what is checked is the
 * request that would create the orders.
 */

vi.mock('@/lib/geocode', async (original) => ({
  ...(await original<typeof import('@/lib/geocode')>()),
  geocodeAddress: vi.fn(),
}));

const LEVELS = [
  { id: 'sl-std', name: 'Standard' },
  { id: 'sl-5t', name: '5 Ton Truck' },
  { id: 'sl-night', name: 'Overnight' },
];
const PICKUP = { name: 'BHAS Warehouse', line1: '18 Kensington Road', city: 'Brampton', lat: 43.72, lng: -79.73 };
const ADDRESS = '12 Main St';
const PIN = { line1: ADDRESS, city: 'Brampton', province: 'ON', postcode: 'L6T 1A1', lat: 43.7, lng: -79.7 };

/** A real Excel date or time, as the serial Excel stores. 46380 is 24 December 2026. */
const real = (serial: number, format: string) => ({ t: 'n', v: serial, z: format });

function xlsxFile(table: unknown[][]): File {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(table), 'Orders');
  const data = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  // jsdom's File has no `arrayBuffer`.
  return Object.assign(new File([data], 'manifest.xlsx'), { arrayBuffer: async () => data });
}

/** BHAS was imported for before; `mapping` is what that import remembered about its columns. */
function rememberCustomer(mapping: Record<string, string | null> = {}) {
  window.localStorage.setItem('innovo.import.v1.lastClient', JSON.stringify({ id: 'c1', name: 'BHAS' }));
  window.localStorage.setItem('innovo.import.v1.client.c1', JSON.stringify({ pickup: PICKUP, mapping }));
}

/** Upload the file, pick a service level for it, and go on to Match. */
async function openMatch(file: File, levelId: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ImportDialog onClose={() => {}} />
    </QueryClientProvider>,
  );
  const level = (await screen.findByRole('option', { name: 'Overnight' })).closest('select')!;
  fireEvent.change(level, { target: { value: levelId } });
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });

  const match = screen.getByRole('button', { name: /Match columns/ });
  await waitFor(() => expect(match).toBeEnabled());
  fireEvent.click(match);
  return screen.findByRole('button', { name: /Review/ });
}

async function openReview(file: File, levelId: string) {
  fireEvent.click(await openMatch(file, levelId));
}

const line = async (name: string) => within((await screen.findByText(name)).closest('tr')!);

async function create(name: string) {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(api.importConsignments).toHaveBeenCalledTimes(1));
  return vi.mocked(api.importConsignments).mock.calls[0]![0] as CreateOrderPayload[];
}

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T14:00:00Z')); // 9 AM in Toronto
  vi.mocked(geocodeAddress).mockResolvedValue(PIN as never);
  vi.spyOn(api, 'reference').mockResolvedValue({ serviceLevels: LEVELS } as never);
  vi.spyOn(api, 'listDrivers').mockResolvedValue({ data: [] });
  vi.spyOn(api, 'searchClients').mockResolvedValue([]);
  vi.spyOn(api, 'importConsignments').mockImplementation(async (rows) => ({
    created: rows.map((_, index) => ({ index, id: `id-${index}`, orderNo: `BHAS-20261224-000${index + 1}` })),
    failed: [],
    counts: { requested: rows.length, created: rows.length, failed: 0 },
  }) as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a file with none of the new columns', () => {
  it('creates exactly the orders it did before times came from the file', async () => {
    rememberCustomer();
    await openReview(
      xlsxFile([
        ['Name', 'Address', 'City', 'Order No', 'Pieces', 'Delivery notes', 'Gifts'],
        ['Ana', ADDRESS, 'Brampton', 'A-1', 2, 'Ring bell', 3],
        ['Ben', ADDRESS, '', '', '', '', ''],
      ]),
      'sl-std',
    );
    const shared = {
      clientId: 'c1',
      serviceLevelId: 'sl-std',
      sender: PICKUP,
      // 09:00, 12:00, 12:00 and 21:00 on 24 December in Toronto.
      pickupAfter: '2026-12-24T14:00:00.000Z',
      pickupBefore: '2026-12-24T17:00:00.000Z',
      deliverAfter: '2026-12-24T17:00:00.000Z',
      deliverBefore: '2026-12-25T02:00:00.000Z',
    };
    // Create does not wait for the addresses; here both are found first.
    await screen.findByText(/^2 ready/);
    expect(await create('Create 2 orders')).toStrictEqual([
      {
        ...shared,
        clientReference: 'A-1',
        receiver: { ...PIN, name: 'Ana', notes: 'Ring bell' },
        items: [{ description: 'Package', qty: 2 }],
      },
      { ...shared, receiver: { ...PIN, name: 'Ben' }, items: [{ description: 'Package', qty: 1 }] },
    ]);
  });
});

describe('what a cell really holds', () => {
  const HEADER = ['Name', 'Address', 'City', 'Deliver by', 'Service level', 'Waybill'];
  const error = (v: number, w: string) => ({ t: 'e', v, w });

  it('a failed lookup stops the row; the end of a day, a bare date and noon mean what they say', async () => {
    rememberCustomer();
    await openReview(
      xlsxFile([
        HEADER,
        ['Ana', ADDRESS, 'Brampton', '15:00', error(0x2a, '#N/A'), ''],
        ['Ben', ADDRESS, 'Brampton', error(0x0f, '#VALUE!'), 'Overnight', ''],
        ['Cid', ADDRESS, 'Brampton', real(46382 + 86399 / 86400, 'yyyy-mm-dd hh:mm:ss'), '', ''],
        ['Dov', ADDRESS, 'Brampton', real(46382, 'm/d/yyyy'), '', ''],
        ['Eve', ADDRESS, 'Brampton', '12:00 PM', '', ''],
        // 7023210039414604 as Excel stores it.
        ['Flo', ADDRESS, 'Brampton', '15:00', '', 7023210039414600],
        ['Gus', ADDRESS, 'Brampton', '15:00', '', error(0x2a, '#N/A')],
        ['Hal', ADDRESS, 'Brampton', '15:00', '', error(0x17, '#REF!')],
      ]),
      'sl-std',
    );

    await screen.findByRole('button', { name: 'Create 3 orders' });
    expect((await line('Ana')).getByText(/Service level "#N\/A" doesn't match/)).toBeInTheDocument();
    expect((await line('Ben')).getByText(/Deliver before can't be read \(got "#VALUE!"\)/)).toBeInTheDocument();
    expect((await line('Cid')).getByText('Dec 26, 2026 11:59 PM')).toBeInTheDocument();
    expect((await line('Cid')).queryByText('Standard time')).toBeNull();
    expect((await line('Dov')).getByText('Dec 26, 2026 9:00 PM')).toBeInTheDocument();
    expect((await line('Dov')).getByText('Standard time')).toBeInTheDocument();
    expect((await line('Flo')).getByText(/External ID was cut short by Excel/)).toBeInTheDocument();
    expect((await line('Gus')).getByText(/External ID can't be read \(got "#N\/A"\)/)).toBeInTheDocument();
    expect((await line('Hal')).getByText(/External ID can't be read \(got "#REF!"\)/)).toBeInTheDocument();

    const sent = await create('Create 3 orders');
    expect(sent.map((o) => [o.receiver.name, o.pickupBefore, o.deliverAfter, o.deliverBefore])).toEqual([
      ['Cid', '2026-12-24T17:00:00.000Z', '2026-12-24T17:00:00.000Z', '2026-12-27T04:59:00.000Z'],
      ['Dov', '2026-12-24T17:00:00.000Z', '2026-12-24T17:00:00.000Z', '2026-12-27T02:00:00.000Z'],
      ['Eve', '2026-12-24T17:00:00.000Z', '2026-12-24T14:00:00.000Z', '2026-12-24T17:00:00.000Z'],
    ]);
  });

  it('says in Match and in Review that a date beside its time is not read', async () => {
    rememberCustomer();
    const review = await openMatch(
      xlsxFile([
        ['Name', 'Address', 'City', 'Delivery date', 'Deliver by'],
        ['Ana', ADDRESS, 'Brampton', real(46382, 'm/d/yyyy'), '11:00'],
      ]),
      'sl-std',
    );
    const note = /Not used: “Delivery date”.*Dec 24, 2026/;
    expect(screen.getByText(note)).toBeInTheDocument();
    fireEvent.click(review);
    expect((await line('Ana')).getByText('Dec 24, 2026 11:00 AM')).toBeInTheDocument();
    expect(screen.getByText(note)).toBeInTheDocument();
  });

  it('still imports a table with a two-line header', async () => {
    rememberCustomer();
    const review = await openMatch(
      xlsxFile([
        ['Recipient', 'Address', 'City', 'PICKUP', '', 'DELIVERY', ''],
        ['', '', '', 'Ready time', 'Pickup before', 'Deliver after', 'Deliver by'],
        ['Ana', ADDRESS, 'Brampton', '9:00', '11:00', '11:00', '15:00'],
      ]),
      'sl-std',
    );
    expect(review).toBeEnabled();
    fireEvent.click(review);
    expect((await create('Create 1 order')).map((o) => o.receiver.name)).toEqual(['Ana']);
  });
});

describe.each([
  ['America/Toronto', 300],
  ['Asia/Karachi', -300],
])('times and service level from the file, on a computer set to %s', (tz, offset) => {
  beforeEach(() => {
    vi.stubEnv('TZ', tz);
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(offset);
  });

  it('gives each order its own, the empty ones the standard ones, and stops the bad rows', async () => {
    // Skipped by an import that did not know these columns yet.
    rememberCustomer({ deliverby: null, service: null, waybill: null });
    await openReview(
      xlsxFile([
        ['Name', 'Address', 'City', 'Deliver by', 'Service', 'Waybill'],
        ['Ana', ADDRESS, 'Brampton', real(11 / 24, 'h:mm AM/PM'), ' 5 TON truck', 794612345678],
        ['Ben', ADDRESS, 'Brampton', real(46383 + 15 / 24, 'm/d/yy'), '', 'W-2'],
        ['Cid', ADDRESS, 'Brampton', '2 PM', 'standard', ''],
        ['Dov', ADDRESS, 'Brampton', '', '', ''],
        ['Eve', ADDRESS, 'Brampton', 'soon', '', ''],
        ['Flo', ADDRESS, 'Brampton', '12/11/26', '', ''],
        ['Gus', ADDRESS, 'Brampton', '', 'Rocket', ''],
        ['Hal', ADDRESS, 'Brampton', real(5 / 24, 'h:mm'), '', ''],
      ]),
      'sl-night',
    );

    await screen.findByRole('button', { name: 'Create 4 orders' });
    expect((await line('Ana')).getByText('Dec 24, 2026 11:00 AM')).toBeInTheDocument();
    expect((await line('Ana')).getByText('5 Ton Truck')).toBeInTheDocument();
    expect((await line('Ana')).queryByText('Standard time')).toBeNull();
    expect((await line('Ben')).getByText('Dec 27, 2026 3:00 PM')).toBeInTheDocument();
    expect((await line('Ben')).getByText('Overnight')).toBeInTheDocument();
    expect((await line('Dov')).getByText('Dec 24, 2026 9:00 PM')).toBeInTheDocument();
    expect((await line('Dov')).getByText('Standard time')).toBeInTheDocument();
    expect((await line('Eve')).getByText(/Deliver before can't be read \(got "soon"\)/)).toBeInTheDocument();
    expect((await line('Flo')).getByText(/could mean two dates \(got "12\/11\/26"\)/)).toBeInTheDocument();
    expect((await line('Gus')).getByText(/Service level "Rocket" doesn't match/)).toBeInTheDocument();
    expect((await line('Hal')).getByText(/Deliver before is 5:00 AM, but pickup opens at 9:00 AM/)).toBeInTheDocument();

    const sent = await create('Create 4 orders');
    expect(
      sent.map((o) => [o.receiver.name, o.pickupAfter, o.deliverBefore, o.serviceLevelId, o.clientReference]),
    ).toEqual([
      ['Ana', '2026-12-24T14:00:00.000Z', '2026-12-24T16:00:00.000Z', 'sl-5t', '794612345678'],
      ['Ben', '2026-12-24T14:00:00.000Z', '2026-12-27T20:00:00.000Z', 'sl-night', 'W-2'],
      ['Cid', '2026-12-24T14:00:00.000Z', '2026-12-24T19:00:00.000Z', 'sl-std', undefined],
      ['Dov', '2026-12-24T14:00:00.000Z', '2026-12-25T02:00:00.000Z', 'sl-night', undefined],
    ]);
  });
});
