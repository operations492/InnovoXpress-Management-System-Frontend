/**
 * The columns a bulk order import understands, and how a spreadsheet header is recognised as one of
 * them. Pure: no React, no network.
 *
 * Header matching is deliberately forgiving — clients send whatever their own system exports
 * ("Recipients", "Street / suite", "Packages*") — so a header is normalised to lowercase letters and
 * digits only and looked up in each field's synonym list. Synonyms are stored already normalised.
 */

/** The four optional time columns, in the order an order's own fields run. */
export const TIME_FIELDS = ['pickupAfter', 'pickupBefore', 'deliverAfter', 'deliverBefore'] as const;
export type TimeField = (typeof TIME_FIELDS)[number];

export type ImportFieldKey =
  | 'receiverName'
  | 'address'
  | 'city'
  | 'province'
  | 'postcode'
  | 'phone'
  | 'email'
  | 'notes'
  | 'externalId'
  | 'description'
  | 'pieces'
  | 'weightLb'
  | 'itemReference'
  | TimeField
  | 'serviceLevel';

/** The keys are the orders' own unless said: the driver import has its own list. */
export interface ImportField<K extends string = ImportFieldKey> {
  key: K;
  label: string;
  required: boolean;
  synonyms: string[];
  /** Its values are never shown on screen: a password. */
  secret?: boolean;
}

/** External ID names the import learned later — see `LEARNED_LATER`. */
const LATER_EXTERNAL_ID_NAMES = [
  'consignment',
  'consignmentno',
  'consignmentnumber',
  'consignmentid',
  'waybill',
  'waybillno',
  'waybillnumber',
  'awb',
  'awbno',
  'awbnumber',
  'airwaybill',
  'po',
  'pono',
  'ponumber',
  'purchaseorder',
  'purchaseorderno',
  'purchaseordernumber',
];

/**
 * In display order. Only the receiver's name and address are required here: a missing city is filled
 * from the address lookup, and is only an error once that lookup has finished without one.
 */
export const IMPORT_FIELDS: ImportField[] = [
  {
    key: 'receiverName',
    label: 'Receiver name',
    required: true,
    synonyms: [
      'recipient',
      'recipients',
      'recipientname',
      'receiver',
      'receivername',
      'name',
      'consignee',
      'customername',
      'contactname',
      'deliverto',
    ],
  },
  {
    key: 'address',
    label: 'Address',
    required: true,
    synonyms: [
      'address',
      'street',
      'streetsuite',
      'streetaddress',
      'address1',
      'addressline1',
      'line1',
      'destinationaddress',
      'deliveryaddress',
    ],
  },
  {
    key: 'city',
    label: 'City',
    required: false,
    synonyms: ['city', 'town', 'destinationcity'],
  },
  {
    key: 'province',
    label: 'Province',
    required: false,
    synonyms: ['province', 'prov', 'state', 'region'],
  },
  {
    key: 'postcode',
    label: 'Postal code',
    required: false,
    synonyms: ['postalcode', 'postcode', 'zip', 'zipcode', 'postal'],
  },
  {
    key: 'phone',
    label: 'Phone',
    required: false,
    synonyms: [
      'phone',
      'phonenumber',
      'recipientphone',
      'receiverphone',
      'mobile',
      'cell',
      'tel',
      'telephone',
      'contactphone',
    ],
  },
  {
    key: 'email',
    label: 'Email',
    required: false,
    synonyms: ['email', 'recipientemail', 'receiveremail', 'emailaddress'],
  },
  {
    key: 'notes',
    label: 'Delivery notes',
    required: false,
    synonyms: [
      'deliverynotes',
      'notes',
      'note',
      'instructions',
      'destinationnotes',
      'deliveryinstructions',
      'comments',
    ],
  },
  {
    key: 'externalId',
    label: 'External ID',
    required: false,
    synonyms: [
      'externalkey',
      'externalid',
      'orderid',
      'ordernumber',
      'orderno',
      'reference',
      'ref',
      'trackingnumber',
      'tracking',
      'clientreference',
      ...LATER_EXTERNAL_ID_NAMES,
    ],
  },
  {
    key: 'description',
    label: 'Description',
    required: false,
    synonyms: [
      'description',
      'contents',
      'item',
      'items',
      'taskdescription',
      'product',
    ],
  },
  {
    key: 'pieces',
    label: 'Pieces',
    required: false,
    synonyms: ['packages', 'package', 'pieces', 'piece', 'qty', 'quantity', 'parcels', 'boxes'],
  },
  {
    key: 'weightLb',
    label: 'Weight (lb)',
    required: false,
    synonyms: ['weight', 'weightlb', 'weightlbs', 'lbs'],
  },
  {
    key: 'itemReference',
    label: 'Item reference',
    required: false,
    synonyms: ['barcode', 'itemreference', 'sku'],
  },
  /*
   * "Due date", "Delivery date" and the like are left out on purpose: such a column usually sits beside a
   * time column, only one of the two can feed a field, and the date alone would hide the time. So are
   * "Pickup from", "Pickup by" and "Delivery by": as often a warehouse or a person as a time, and a column of
   * those would stop every row. All can still be matched by hand.
   */
  {
    key: 'pickupAfter',
    label: 'Pickup after',
    required: false,
    synonyms: ['pickupafter', 'readytime', 'readyat', 'readyfrom', 'readyby', 'collectafter'],
  },
  {
    key: 'pickupBefore',
    label: 'Pickup before',
    required: false,
    synonyms: ['pickupbefore', 'collectbefore'],
  },
  {
    key: 'deliverAfter',
    label: 'Deliver after',
    required: false,
    synonyms: ['deliverafter', 'deliveryafter'],
  },
  {
    key: 'deliverBefore',
    label: 'Deliver before',
    required: false,
    synonyms: ['deliverbefore', 'deliverybefore', 'deliverby', 'dueby', 'duetime', 'deadline', 'deliverydeadline'],
  },
  {
    key: 'serviceLevel',
    label: 'Service level',
    required: false,
    synonyms: ['servicelevel', 'service', 'servicetype'],
  },
];

/** The way out when a column was matched by its name but holds something else. */
export const SKIP_COLUMN_HINT = "If that column is something else, set it to Don't import";

export const fieldLabel = (key: ImportFieldKey): string => IMPORT_FIELDS.find((f) => f.key === key)?.label ?? key;

/**
 * Header names an earlier version of the import did not know, so it left those columns unmatched and
 * remembered them as "Don't import". That was never the operator's choice — see `readClientPrefs`.
 */
export const LEARNED_LATER: ReadonlySet<string> = new Set([
  ...LATER_EXTERNAL_ID_NAMES,
  ...IMPORT_FIELDS.flatMap((f) =>
    f.key === 'serviceLevel' || (TIME_FIELDS as readonly string[]).includes(f.key) ? f.synonyms : [],
  ),
]);

/** Lowercase, then drop everything that is not a-z or 0-9: "Street / suite" → "streetsuite". */
export function normaliseHeader(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** For one list of fields: the field a spreadsheet header names, or null when it is not one we recognise. */
export function headerMatcher<K extends string>(fields: ImportField<K>[]): (header: string) => K | null {
  const bySynonym: ReadonlyMap<string, K> = new Map(
    fields.flatMap((f) => f.synonyms.map((syn) => [syn, f.key] as const)),
  );
  return (header) => {
    const key = normaliseHeader(header);
    if (!key) return null;
    return bySynonym.get(key) ?? null;
  };
}

export const fieldForHeader = headerMatcher(IMPORT_FIELDS);

/** The downloadable template's header row: every field except Item reference. */
export const TEMPLATE_HEADERS: string[] = IMPORT_FIELDS.filter((f) => f.key !== 'itemReference').map(
  (f) => f.label,
);

/** One worked example under the template's headers, in the same column order. */
export const TEMPLATE_EXAMPLE_ROW: string[] = [
  'Jane Doe',
  '12 Main St, Unit 4',
  'Brampton',
  'ON',
  'L6T 1A1',
  '905-555-0100',
  '',
  'Leave at front desk',
  'PO-1001',
  'Gift box',
  '1',
  '2.5',
  '09:00',
  '12:00',
  '12:00',
  '17:00',
  // Blank: levels are the admin's own list, and a name that is not on it stops the row.
  '',
];
