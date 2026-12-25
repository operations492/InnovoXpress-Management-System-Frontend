import { describe, it, expect } from 'vitest';
import {
  IMPORT_FIELDS,
  TEMPLATE_EXAMPLE_ROW,
  TEMPLATE_HEADERS,
  fieldForHeader,
  normaliseHeader,
} from './importFields';
import {
  autoMatch,
  buildPayload,
  duplicateExternalIds,
  extractRows,
  findHeaderRow,
  geocodeQuery,
  matchServiceLevel,
  provinceCode,
  unreadTimeColumns,
  validateRow,
  type FileDefaults,
  type Grid,
  type ImportRow,
  type Mapping,
  type Pin,
} from './parseSheet';
import { resolveRowTimes, type ImportInstants } from './importTimes';

// A client manifest as it really arrives: title rows, a spacer, the header, data, a spacer, a total.
const BHAS: Grid = [
  ['BHAS – Innovo Delivery Manifest'],
  ['Pickup: 18 Kensington Road, Suite 101, Brampton, ON'],
  ['Delivery date: Friday, December 18'],
  ['Packaging: 7.5 x 6 x 2 in'],
  [''],
  [
    'Stop',
    'Area',
    'Recipients',
    'Street / suite',
    'City',
    'Province',
    'Postal code',
    'Gifts',
    'Packages*',
    'Delivery notes',
  ],
  ['1', 'East', 'Amira Khan', 'Unit 4 - 12 Main St', 'Brampton', 'ON', 'L6T 1A1', '2', '2', 'Ring bell'],
  ['2', 'Core', 'Ben Ortiz', '45 King St W, Suite 1200', 'Toronto', 'ON', 'M5H 1J8', '1', '1', ''],
  ['3', 'West', 'Chen Wei', '300 Lakeshore Rd E', 'Mississauga', 'Ontario', 'L5G 1H3', '1', '2', ''],
  ['', '', '', '', '', '', '', '', '', ''],
  ['', 'TOTAL', '', '', '', '', '', '', '5', ''],
];

const DEFAULTS: FileDefaults = {
  clientId: 'client-1',
  customerName: 'BHAS',
  pickup: {
    line1: '18 Kensington Road, Suite 101',
    city: 'Brampton',
    province: 'ON',
    postcode: 'L6S 6J4',
    lat: 43.72,
    lng: -79.73,
  },
  serviceLevelId: 'sl-1',
  serviceLevels: [
    { id: 'sl-1', name: 'Standard' },
    { id: 'sl-2', name: '5 Ton Truck' },
  ],
};

const TIMES: ImportInstants = {
  pickupAfter: '2026-12-18T13:00:00.000Z',
  pickupBefore: '2026-12-18T15:00:00.000Z',
  deliverAfter: '2026-12-18T15:00:00.000Z',
  deliverBefore: '2026-12-18T23:00:00.000Z',
};

const row = (values: ImportRow['values'], sourceRow = 2): ImportRow => ({ sourceRow, values });

/** Every string anywhere in an object tree — to prove no "" ever reaches the strict create body. */
function strings(x: unknown): string[] {
  if (typeof x === 'string') return [x];
  if (Array.isArray(x)) return x.flatMap(strings);
  if (x && typeof x === 'object') return Object.values(x).flatMap(strings);
  return [];
}

describe('importFields', () => {
  it('every label normalises to one of its own synonyms', () => {
    for (const f of IMPORT_FIELDS) {
      expect(f.synonyms).toContain(normaliseHeader(f.label));
      expect(fieldForHeader(f.label)).toBe(f.key);
    }
  });

  it('no synonym belongs to two fields, and every synonym is already normalised', () => {
    const all = IMPORT_FIELDS.flatMap((f) => f.synonyms);
    expect(new Set(all).size).toBe(all.length);
    for (const s of all) expect(normaliseHeader(s)).toBe(s);
  });

  it('normalises punctuation and case away', () => {
    expect(normaliseHeader('Street / suite')).toBe('streetsuite');
    expect(normaliseHeader('Packages*')).toBe('packages');
    expect(fieldForHeader('  ')).toBeNull();
    expect(fieldForHeader('Stop')).toBeNull();
  });

  it('knows the usual names for the company number, the times and the service level', () => {
    for (const h of [
      'Consignment No',
      'Consignment Number',
      'Waybill',
      'Waybill #',
      'Air Waybill',
      'AWB',
      'AWB No.',
      'PO Number',
      'P.O. #',
      'Purchase Order',
    ]) {
      expect(fieldForHeader(h)).toBe('externalId');
    }
    for (const h of ['Deliver by', 'Due by']) expect(fieldForHeader(h)).toBe('deliverBefore');
    expect(fieldForHeader('Ready time')).toBe('pickupAfter');
    for (const h of ['Service', 'Service type']) expect(fieldForHeader(h)).toBe('serviceLevel');
    // "Deliver to" is a person, and a date column is never matched by itself.
    expect(fieldForHeader('Deliver to')).toBe('receiverName');
    expect(fieldForHeader('Due date')).toBeNull();
  });

  it('leaves alone a name that is as often a place or a person as a time', () => {
    for (const h of [
      'Pickup from',
      'Pickup to',
      'Collect from',
      'Deliver from',
      'Delivery from',
      'Pickup by',
      'Collect by',
      'Delivery by',
    ]) {
      expect(fieldForHeader(h)).toBeNull();
    }
  });

  it('only receiver name and address are required', () => {
    expect(IMPORT_FIELDS.filter((f) => f.required).map((f) => f.key)).toEqual([
      'receiverName',
      'address',
    ]);
  });

  it('the template headers auto-match one field each', () => {
    expect(TEMPLATE_HEADERS).toHaveLength(17);
    expect(TEMPLATE_EXAMPLE_ROW).toHaveLength(17);
    expect(TEMPLATE_HEADERS).not.toContain('Item reference');
    const m = autoMatch(TEMPLATE_HEADERS);
    expect(m).not.toContain(null);
    expect(new Set(m).size).toBe(17);
  });
});

describe('a BHAS-shaped manifest', () => {
  const headerRow = findHeaderRow(BHAS);
  const mapping = autoMatch(BHAS[headerRow] ?? []);
  const rows = extractRows(BHAS, headerRow, mapping);

  it('finds the header under the title rows', () => {
    expect(headerRow).toBe(5);
  });

  it('leaves Stop and Area unmatched and maps the rest', () => {
    expect(mapping).toEqual([
      null,
      null,
      'receiverName',
      'address',
      'city',
      'province',
      'postcode',
      null, // "Gifts" is a count of gifts, not a description
      'pieces',
      'notes',
    ]);
  });

  it('extracts the three orders with spreadsheet row numbers, dropping blank and TOTAL rows', () => {
    expect(rows.map((r) => r.sourceRow)).toEqual([7, 8, 9]);
    expect(rows.map((r) => r.values.receiverName)).toEqual(['Amira Khan', 'Ben Ortiz', 'Chen Wei']);
    // A blank cell leaves its key absent rather than "".
    expect(rows[1]?.values.notes).toBeUndefined();
  });

  it('strips the unit or suite from the lookup query only', () => {
    expect(geocodeQuery(rows[0]!)).toBe('12 Main St, Brampton, ON, L6T 1A1');
    expect(geocodeQuery(rows[1]!)).toBe('45 King St W, Toronto, ON, M5H 1J8');
    expect(geocodeQuery(rows[2]!)).toBe('300 Lakeshore Rd E, Mississauga, Ontario, L5G 1H3');
    expect(rows[0]?.values.address).toBe('Unit 4 - 12 Main St');
  });

  it('builds the strict create body with no empty strings', () => {
    const pin: Pin = { line1: '300 Lakeshore Rd E', city: 'Mississauga', province: 'ON', postcode: 'L5G 1H3', lat: 43.55, lng: -79.58 };
    const p = buildPayload(rows[2]!, DEFAULTS, pin, TIMES);

    expect(Object.keys(p).sort()).toEqual(
      [
        'clientId',
        'serviceLevelId',
        'sender',
        'receiver',
        'pickupAfter',
        'pickupBefore',
        'deliverAfter',
        'deliverBefore',
        'items',
      ].sort(),
    );
    expect(p.clientId).toBe('client-1');
    expect(p.serviceLevelId).toBe('sl-1');
    expect(p.pickupAfter).toBe(TIMES.pickupAfter);
    expect(p.deliverBefore).toBe(TIMES.deliverBefore);

    expect(p.sender).toEqual({
      name: 'BHAS',
      line1: '18 Kensington Road, Suite 101',
      city: 'Brampton',
      province: 'ON',
      postcode: 'L6S 6J4',
      lat: 43.72,
      lng: -79.73,
    });
    expect(p.receiver).toEqual({
      name: 'Chen Wei',
      line1: '300 Lakeshore Rd E',
      city: 'Mississauga',
      province: 'ON',
      postcode: 'L5G 1H3',
      lat: 43.55,
      lng: -79.58,
    });
    expect(p.items).toEqual([{ description: 'Package', qty: 2 }]);
    expect(strings(p)).not.toContain('');
  });

  it('keeps the sheet’s address text over the pin’s', () => {
    const pin: Pin = { line1: '12 Main Street', city: 'Brampton', lat: 43.7, lng: -79.7 };
    const p = buildPayload(rows[0]!, DEFAULTS, pin, TIMES);
    expect(p.receiver.line1).toBe('Unit 4 - 12 Main St');
    expect(p.receiver.notes).toBe('Ring bell');
    expect(p.items[0]).toEqual({ description: 'Package', qty: 2 });
  });
});

describe('a Wodely export', () => {
  it('matches the columns we can use and ignores the rest', () => {
    expect(
      autoMatch([
        'TaskType',
        'RecipientName',
        'RecipientPhone',
        'RecipientEmail',
        'DestinationAddress',
        'DestinationBuilding',
        'DestinationNotes',
        'TaskDescription',
        'DriverUsername',
        'ExternalKey',
      ]),
    ).toEqual([
      null,
      'receiverName',
      'phone',
      'email',
      'address',
      null,
      'notes',
      'description',
      null,
      'externalId',
    ]);
  });
});

describe('autoMatch', () => {
  it('uses each field once; the first column wins', () => {
    expect(autoMatch(['Name', 'Recipient', 'Address'])).toEqual(['receiverName', null, 'address']);
  });

  it('a name learned later never takes a field from one that matched before', () => {
    expect(autoMatch(['Name', 'PO Number', 'Order No'])).toEqual(['receiverName', null, 'externalId']);
    expect(autoMatch(['Name', 'PO Number', 'Address'])).toEqual(['receiverName', 'externalId', 'address']);
  });
});

describe('findHeaderRow', () => {
  it('needs two known fields, and gives up after maxScan rows', () => {
    expect(findHeaderRow([['Notes'], ['Name', 'Address']])).toBe(1);
    expect(findHeaderRow([['x'], ['y']])).toBe(-1);
    const deep: Grid = [...Array.from({ length: 20 }, () => ['']), ['Name', 'Address']];
    expect(findHeaderRow(deep)).toBe(-1);
    expect(findHeaderRow(deep, 25)).toBe(20);
  });

  it('prefers a row that names the receiver or the address to one that names more, but neither', () => {
    const twoLines: Grid = [
      ['Recipient', 'Address', 'City', 'PICKUP', '', 'DELIVERY', ''],
      ['', '', '', 'Ready time', 'Pickup before', 'Deliver after', 'Deliver by'],
      ['Ann', '1 Main St', 'Toronto', '9:00', '11:00', '11:00', '15:00'],
    ];
    expect(findHeaderRow(twoLines)).toBe(0);
    const summaryBelow: Grid = [
      ['Recipient', 'Street', 'City'],
      ['Ann', '1 Main St', 'Toronto'],
      [''],
      ['Item', 'Qty', 'Weight', 'Reference'],
      ['Box', '3', '10', 'R1'],
    ];
    expect(findHeaderRow(summaryBelow)).toBe(0);
    // Between two that both name one, the fuller row; and the order of the rows does not matter.
    expect(findHeaderRow([['Contact name:', 'Bob', 'Phone:', '905'], ['Name', 'Address', 'City']])).toBe(1);
    expect(findHeaderRow([['Service:', 'Express', 'PO:', '1', 'Weight:', '2', 'Qty:', '3'], ['Name', 'Address']])).toBe(1);
  });

  it('is not taken in by a details line above the table', () => {
    expect(findHeaderRow([['Service:', 'Express', 'PO Number:', '4512'], [''], ['Name', 'Address', 'City']])).toBe(2);
  });
});

describe('buildPayload', () => {
  it('fills the gaps from the pin and the defaults, and omits what is empty', () => {
    const p = buildPayload(
      row({ receiverName: 'Jane Doe', address: '12 Main St', externalId: 'PO-1', weightLb: '2.5 lb', itemReference: 'SKU-9' }),
      { ...DEFAULTS, serviceLevelId: null, pickup: { ...DEFAULTS.pickup, name: 'BHAS Warehouse' } },
      { line1: '12 Main St', city: 'Brampton', province: 'ON', postcode: '', lat: 1, lng: 2 },
      TIMES,
    );
    expect(p.clientReference).toBe('PO-1');
    expect('serviceLevelId' in p).toBe(false);
    expect(p.sender.name).toBe('BHAS Warehouse');
    expect(p.receiver).toEqual({ name: 'Jane Doe', line1: '12 Main St', city: 'Brampton', province: 'ON', lat: 1, lng: 2 });
    expect(p.items).toEqual([{ description: 'Package', qty: 1, weightLb: 2.5, barcode: 'SKU-9' }]);
    expect(strings(p)).not.toContain('');
  });

  it('sends no coordinate without a pin', () => {
    const p = buildPayload(row({ receiverName: 'A', address: '1 Road', city: 'Toronto' }), DEFAULTS, null, TIMES);
    expect(p.receiver).toEqual({ name: 'A', line1: '1 Road', city: 'Toronto' });
  });

  it('takes the service level from the row, else the one picked for the file', () => {
    const base = { receiverName: 'A', address: '1 Road', city: 'Toronto' };
    expect(buildPayload(row({ ...base, serviceLevel: '5 ton  TRUCK' }), DEFAULTS, null, TIMES).serviceLevelId).toBe('sl-2');
    expect(buildPayload(row(base), DEFAULTS, null, TIMES).serviceLevelId).toBe('sl-1');
    expect(() => buildPayload(row({ ...base, serviceLevel: 'Rocket' }), DEFAULTS, null, TIMES)).toThrow('Rocket');
  });
});

describe('validateRow', () => {
  it('flags a missing name and address', () => {
    expect(validateRow(row({ address: '1 Road' }))).toEqual(['Receiver name is missing']);
    expect(validateRow(row({ receiverName: 'A' }))).toEqual(['Address is missing']);
  });

  it('wants whole pieces, a numeric weight and a plausible email', () => {
    const base = { receiverName: 'A', address: '1 Road', city: 'Toronto' };
    expect(validateRow(row({ ...base, pieces: '2.5' }))).toHaveLength(1);
    expect(validateRow(row({ ...base, pieces: '0' }))).toHaveLength(1);
    expect(validateRow(row({ ...base, pieces: '3' }))).toEqual([]);
    expect(validateRow(row({ ...base, weightLb: 'abc' }))).toHaveLength(1);
    expect(validateRow(row({ ...base, weightLb: '-1' }))).toHaveLength(1);
    for (const w of ['2.5', '2.5 lb', '2.5lbs', '0']) expect(validateRow(row({ ...base, weightLb: w }))).toEqual([]);
    expect(validateRow(row({ ...base, email: 'nope' }))).toHaveLength(1);
    expect(validateRow(row({ ...base, email: 'jane@example.com' }))).toEqual([]);
  });

  it('stops an External ID that Excel has cut short', () => {
    const base = { receiverName: 'A', address: '1 Road', city: 'Toronto' };
    for (const externalId of ['7.02321E+15', '7E+15', '7.94612e+11']) {
      expect(validateRow(row({ ...base, externalId }))).toEqual([
        `External ID was cut short by Excel (got "${externalId}"). Format that column as Text in Excel and enter the numbers again`,
      ]);
    }
    for (const externalId of ['702321003941460', 'E+15', 'PO-7E15', '7E15']) {
      expect(validateRow(row({ ...base, externalId }))).toEqual([]);
    }
  });

  it('only calls a city missing once the lookup has answered', () => {
    const r = row({ receiverName: 'A', address: '1 Road' });
    expect(validateRow(r)).toEqual([]);
    expect(validateRow(r, null)).toEqual(['City is missing']);
    expect(validateRow(r, { lat: 1, lng: 2 })).toEqual(['City is missing']);
    expect(validateRow(r, { city: 'Toronto', lat: 1, lng: 2 })).toEqual([]);
  });
});

describe('service levels', () => {
  const levels = [
    { id: 'a', name: '5 Ton Truck' },
    { id: 'b', name: 'Expedite' },
    { id: 'c', name: 'EXPEDITE' },
  ];

  it('ignores capitals and spaces, and never guesses between two alike', () => {
    expect(matchServiceLevel(' 5ton truck ', levels)?.id).toBe('a');
    expect(matchServiceLevel('EXPEDITE', levels)?.id).toBe('c');
    expect(matchServiceLevel('expedite', levels)).toBeNull();
  });

  it('an unknown one stops the row', () => {
    const r = row({ receiverName: 'A', address: '1 Road', city: 'Toronto', serviceLevel: '6 Ton' });
    expect(validateRow(r, undefined, levels)).toEqual([
      "Service level \"6 Ton\" doesn't match one in the system. If that column is something else, set it to Don't import",
    ]);
  });
});

describe('exact cells', () => {
  it('an error stops the row in the level and time columns, and is nothing anywhere else', () => {
    const grid: Grid = [['Name', 'Address', 'City', 'Phone', 'Service', 'Deliver by'], ['A', '1 Road', 'Toronto', '', '', '']];
    const exact: Grid = [[], ['', '', '', '#N/A', '#N/A', '#VALUE!']];
    const [r] = extractRows(grid, 0, autoMatch(grid[0]!), exact);
    expect(r!.values).toEqual({
      receiverName: 'A',
      address: '1 Road',
      city: 'Toronto',
      serviceLevel: '#N/A',
      deliverBefore: '#VALUE!',
    });
    expect(validateRow(r!, undefined, DEFAULTS.serviceLevels)).toHaveLength(1);
    expect(resolveRowTimes(r!.values, '2026-12-18').problems).toHaveLength(1);
  });

  it('an error in the External ID stops the row, and two of them are not one ID used twice', () => {
    const grid: Grid = [
      ['Name', 'Address', 'City', 'Waybill'],
      ['A', '1 Road', 'Toronto', ''],
      ['B', '2 Road', 'Toronto', ''],
      ['C', '3 Road', 'Toronto', '#1042'],
      ['D', '4 Road', 'Toronto', '12/11/26'],
      ['E', '5 Road', 'Toronto', '#REF!'],
    ];
    const exact: Grid = [[], ['', '', '', '#N/A'], ['', '', '', '#N/A'], [], ['', '', '', '2026-12-11 00:00'], []];
    const rows = extractRows(grid, 0, autoMatch(grid[0]!), exact);
    // Only the error is taken: a number is what the cell shows, whatever Excel keeps behind it.
    expect(rows.map((r) => r.values.externalId)).toEqual(['#N/A', '#N/A', '#1042', '12/11/26', '#REF!']);
    expect(rows.map((r) => validateRow(r).length)).toEqual([1, 1, 0, 0, 1]);
    expect(validateRow(rows[0]!)).toEqual([
      'External ID can\'t be read (got "#N/A"). Correct that cell in Excel, or leave it empty',
    ]);
    expect(duplicateExternalIds(rows).size).toBe(0);
  });

  it('feed the time columns only', () => {
    const grid: Grid = [['Name', 'Deliver by', 'Notes'], ['A', '12/11/26', '12/11/26'], ['B', '11:00', '']];
    const exact: Grid = [['', '', ''], ['', '2026-12-11 00:00', '2026-12-11 00:00'], ['', '', '']];
    const rows = extractRows(grid, 0, autoMatch(grid[0]!), exact);
    expect(rows.map((r) => r.values)).toEqual([
      { receiverName: 'A', deliverBefore: '2026-12-11 00:00', notes: '12/11/26' },
      { receiverName: 'B', deliverBefore: '11:00' },
    ]);
  });
});

describe('unreadTimeColumns', () => {
  /** `times` are the row's cells under the columns after City. */
  const unread = (headers: string[], times: string[], change: (m: Mapping) => Mapping = (m) => m) => {
    const grid: Grid = [['Name', 'Address', 'City', ...headers], ['A', '1 Road', 'Toronto', ...times]];
    return unreadTimeColumns({ grid, exact: [] }, 0, change(autoMatch(grid[0]!)));
  };

  it('names the half of a deadline that no column reads', () => {
    expect(unread(['Due by', 'Due time'], ['2026-12-26', '11:00'])).toEqual(['Due time']);
    expect(unread(['Delivery Date', 'Deliver by'], ['2026-12-26', '11:00'])).toEqual(['Delivery Date']);
    expect(unread(['DUE_DATE (m/d/y)', 'Ready time'], ['2026-12-26', '11:00'])).toEqual(['DUE_DATE (m/d/y)']);
  });

  it('says nothing when nothing is lost', () => {
    // Every time carries its own date.
    expect(unread(['Order date', 'Deliver by'], ['2026-12-20', '2026-12-26 11:00'])).toEqual([]);
    // No times are read at all, as before the import knew any.
    expect(unread(['Delivery date'], ['2026-12-26'])).toEqual([]);
    expect(unread(['Updated by', 'Validated', 'Deliver by'], ['Bob', 'yes', '11:00'])).toEqual([]);
    // The date column was matched by hand.
    const byHand = (m: Mapping): Mapping => m.map((f, i) => (i === 3 ? 'deliverBefore' : i === 4 ? null : f));
    expect(unread(['Delivery date', 'Colour'], ['2026-12-26 11:00', 'red'], byHand)).toEqual([]);
  });
});

describe('duplicateExternalIds', () => {
  it('marks every row sharing an id, ignoring case, spaces and blanks', () => {
    const rows = [
      row({ externalId: 'PO-1' }),
      row({ externalId: 'po-1 ' }),
      row({ externalId: 'PO-2' }),
      row({}),
      row({}),
    ];
    expect([...duplicateExternalIds(rows)].sort()).toEqual([0, 1]);
  });
});

describe('geocodeQuery', () => {
  it('strips the usual unit shapes and never touches a street that merely starts like one', () => {
    const q = (address: string) => geocodeQuery(row({ address }));
    expect(q('Suite 101, 18 Kensington Road')).toBe('18 Kensington Road');
    expect(q('Apt 3 12 Main St')).toBe('12 Main St');
    expect(q('#12 100 Queen St')).toBe('100 Queen St');
    expect(q('12 Main St, Unit 4')).toBe('12 Main St');
    expect(q('12 Main St Apt 3')).toBe('12 Main St');
    expect(q('100 Queen St #12')).toBe('100 Queen St');
    expect(q('Steeles Ave W')).toBe('Steeles Ave W');
    expect(q('Ste Catherine St')).toBe('Ste Catherine St');
  });
});

describe('provinceCode', () => {
  it('maps names to codes and leaves anything else tidy', () => {
    expect(provinceCode('Ontario')).toBe('ON');
    expect(provinceCode(' québec ')).toBe('QC');
    expect(provinceCode('Newfoundland and Labrador')).toBe('NL');
    expect(provinceCode('PRINCE EDWARD ISLAND')).toBe('PE');
    expect(provinceCode('on')).toBe('ON');
    expect(provinceCode(' Somewhere ')).toBe('Somewhere');
  });
});
