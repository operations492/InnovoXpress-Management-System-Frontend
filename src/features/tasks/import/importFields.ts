/**
 * The columns a bulk order import understands, and how a spreadsheet header is recognised as one of
 * them. Pure: no React, no network.
 *
 * Header matching is deliberately forgiving — clients send whatever their own system exports
 * ("Recipients", "Street / suite", "Packages*") — so a header is normalised to lowercase letters and
 * digits only and looked up in each field's synonym list. Synonyms are stored already normalised.
 */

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
  | 'itemReference';

export interface ImportField {
  key: ImportFieldKey;
  label: string;
  required: boolean;
  synonyms: string[];
}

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
];

/** Lowercase, then drop everything that is not a-z or 0-9: "Street / suite" → "streetsuite". */
export function normaliseHeader(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const FIELD_BY_SYNONYM: ReadonlyMap<string, ImportFieldKey> = new Map(
  IMPORT_FIELDS.flatMap((f) => f.synonyms.map((syn) => [syn, f.key] as const)),
);

/** The field a spreadsheet header names, or null when it is not one we recognise. */
export function fieldForHeader(header: string): ImportFieldKey | null {
  const key = normaliseHeader(header);
  if (!key) return null;
  return FIELD_BY_SYNONYM.get(key) ?? null;
}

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
];
