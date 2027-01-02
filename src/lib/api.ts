/**
 * Typed transport for the Innovo TMS API.
 *
 * Deliberately contains no React and no TanStack Query imports — Query calls into
 * this module, never the other way round. That keeps it unit-testable and means a
 * future transport change touches one file.
 */

import { supabase } from './supabase';
import type { SignatureField } from '@/features/clients/components/signatureSpots';
import type { AlertDto, AlertEventDto } from '@/domain/alerts';
import type { TaskStatus } from '@/domain/status';

const BASE = (import.meta.env.VITE_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');

export class ApiError extends Error {
  // Declared explicitly rather than as constructor parameter properties: this
  // project builds with `erasableSyntaxOnly`, which forbids that shorthand.
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/* ------------------------------------------------------------------------ auth */

/**
 * Supabase owns the session now.
 *
 * There is no `POST /api/auth/login` to call, no token to cache and no
 * credentials in this bundle — the previous version read `VITE_DEV_PASSWORD`,
 * which Vite inlines into the public JavaScript for anyone to read.
 *
 * `getSession()` returns the cached token and refreshes it if it is close to
 * expiring, de-duplicating concurrent callers itself. That replaces the
 * hand-rolled `inFlightLogin` guard.
 */
async function ensureToken(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) {
    throw new ApiError(401, 'NO_SESSION', 'You are not signed in');
  }
  return data.session.access_token;
}

/* ---------------------------------------------------------------------- fetch */

async function rawRequest(
  path: string,
  init: RequestInit = {},
  retryOn401 = true,
): Promise<Response> {
  const jwt = await ensureToken();

  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      // FormData must set its own Content-Type — the browser has to add the
      // multipart boundary, and overriding it here silently breaks uploads.
      ...(init.body && !(init.body instanceof FormData)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...init.headers,
      Authorization: `Bearer ${jwt}`,
    },
  });

  // A token can expire mid-session. Force one refresh and try again — but only
  // once, and only if the refresh actually produced a new session. Blindly
  // retrying would re-send the same dead token and 401 identically, hiding the
  // real problem behind a wasted round trip.
  if (res.status === 401 && retryOn401) {
    const { data, error } = await supabase.auth.refreshSession();
    if (!error && data.session) return rawRequest(path, init, false);

    // The session is genuinely gone. Sign out so the app falls back to the
    // login screen rather than looping on 401s.
    await supabase.auth.signOut();
    throw new ApiError(401, 'SESSION_EXPIRED', 'Your session has expired — please sign in again');
  }

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(
      res.status,
      body?.error?.code ?? 'REQUEST_FAILED',
      body?.error?.message ?? `Request failed (${res.status})`,
      body?.error?.details,
    );
  }

  return res;
}

/**
 * JSON callers. Everything auth-shaped — the token, the single 401 refresh, the
 * error envelope — stays in `rawRequest`, so a non-JSON response can reuse it
 * rather than grow a second copy of that logic.
 */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await rawRequest(path, init);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** PDFs and other binaries: same auth path, no JSON parse. */
const getBlob = async (path: string): Promise<Blob> => (await rawRequest(path)).blob();

const get = <T,>(path: string) => request<T>(path);
const post = <T,>(path: string, body?: unknown) =>
  request<T>(path, {
    method: 'POST',
    body:
      body === undefined
        ? undefined
        : body instanceof FormData
          ? body
          : JSON.stringify(body),
  });
const put = <T,>(path: string, body: unknown) =>
  request<T>(path, {
    method: 'PUT',
    body: body instanceof FormData ? body : JSON.stringify(body),
  });
const patch = <T,>(path: string, body: unknown) =>
  request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
const del = <T,>(path: string) => request<T>(path, { method: 'DELETE' });

/** Long enough for a server that is still waking up. */
const SAVE_PINS_LIMIT_MS = 60_000;

/* ------------------------------------------------------------------ wire types */

export interface ClientDto {
  id: string;
  name: string;
  code: string;
}

/**
 * A client's billing address — the Bill To block on their invoices. It travels
 * as one value object and comes back null until it is complete: line1, city and
 * both coordinates. The server collapses a partial address to null. It is no
 * longer copied into a consignment's sender.
 */
export interface ClientAddressDto {
  contactName: string | null;
  phone: string | null;
  line1: string;
  city: string;
  province: string | null;
  postcode: string | null;
  lat: number;
  lng: number;
  instructions: string | null;
}

/**
 * A client as /api/reference lists it: the dropdown shape plus the address.
 * The consignment form uses it for the Client dropdown only; the address is
 * not copied into the order.
 */
export interface ClientRefDto extends ClientDto {
  address: ClientAddressDto | null;
}

/**
 * A full row from /api/clients.
 *
 * Deliberately not a widening of `ClientDto`: that one is the narrow
 * {id,name,code} shape embedded in a consignment and returned by /api/reference,
 * and widening it would have every embedded client claim fields the server does
 * not send there.
 */
export interface ClientRecordDto {
  id: string;
  name: string;
  code: string;
  active: boolean;
  /** MAIN email: invoices are sent To this address by default. */
  email: string | null;
  /** Extra invoice recipients, filled into Cc when an invoice is sent. */
  ccEmails: string[];
  /** Pays for a driver's hours: the customer can be picked for a shift. */
  billByHours: boolean;
  shiftHourlyRate: number | null;
  address: ClientAddressDto | null;
  /** Orders referencing it. Zero means Delete is allowed; otherwise deactivate. */
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

/** line1, city, lat and lng are required *inside* the address; the rest may be null. */
export interface ClientAddressInput {
  contactName?: string | null;
  phone?: string | null;
  line1: string;
  city: string;
  province?: string | null;
  postcode?: string | null;
  lat: number;
  lng: number;
  instructions?: string | null;
}

export interface CreateClientPayload {
  name: string;
  code: string;
  email?: string | null;
  ccEmails?: string[];
  billByHours?: boolean;
  shiftHourlyRate?: number | null;
  address?: ClientAddressInput | null;
}

/** At least one key. `address: null` clears it, omitting it leaves it alone. */
export interface UpdateClientPayload {
  name?: string;
  code?: string;
  active?: boolean;
  email?: string | null;
  ccEmails?: string[];
  billByHours?: boolean;
  shiftHourlyRate?: number | null;
  address?: ClientAddressInput | null;
}

export interface DriverDto {
  id: string;
  name: string;
  code: string | null;
  mobile: string | null;
  active: boolean;
  activeLoad: number;
  email: string | null;
  onShift: boolean;
  shiftStartedAt: string | null;
  /** Null exactly while a shift is open; otherwise when the last one closed. */
  shiftEndedAt: string | null;
  /** Short-lived signed link, null until a photo is uploaded. */
  photoUrl: string | null;
  /** The app sign-in address; null only for a driver with no login. */
  loginEmail: string | null;
  /** Sees the vehicle inspection form in the phone app. */
  inHouse: boolean;
  /** Their login still has the default password. */
  defaultPassword: boolean;
}

export interface ItemDto {
  id: string;
  /** The client's line reference. No longer typed in the UI; kept so an item that has one round-trips. */
  barcode: string | null;
  description: string;
  qty: number;
  /** Weight of the whole line in pounds, as typed. Not per unit. */
  weightLb: number | null;
  /** Outer dimensions in inches. */
  lengthIn: number | null;
  widthIn: number | null;
  heightIn: number | null;
  /**
   * Cubic metres, derived server-side from the three dimensions. Read-only:
   * the item schema is strict, so sending it back is a 400.
   */
  cubic: number | null;
}

export interface ItemTotalsDto {
  itemCount: number;
  totalQty: number;
  totalWeightLb: number;
  totalCubic: number;
}

/** A row in service_levels, exactly as /api/service-levels returns it. */
export interface ServiceLevelDto {
  id: string;
  name: string;
  active: boolean;
  sortOrder: number;
  /** Orders referencing it. Zero means Delete is allowed; otherwise retire it. */
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateServiceLevelPayload {
  name: string;
  /** Position in the dropdown; omitted means "after everything else". */
  sortOrder?: number;
}

/** Rename, reorder, or retire/restore in one call. At least one key required. */
export interface UpdateServiceLevelPayload {
  name?: string;
  sortOrder?: number;
  active?: boolean;
}

export interface TimelineDto {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  fromStatusLabel: string | null;
  toStatusLabel: string;
  driver: { id: string; name: string } | null;
  actorEmail: string | null;
  note: string | null;
  recordedAt: string;
  /** Set by dispatch rather than the ordinary flow; `note` is then the reason given. */
  isOverride?: boolean;
}

export interface PartyDto {
  name: string;
  phone: string | null;
  email: string | null;
  line1: string;
  province: string | null;
  city: string;
  postcode: string | null;
  instructions?: string | null;
  notes?: string | null;
  /** Captured from the address autocomplete or a dragged pin. */
  lat?: number | null;
  lng?: number | null;
}

export type UserRole = 'admin' | 'operator' | 'driver';

/** A person who can sign in. Credentials live in Supabase; this is our profile. */
export interface UserDto {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
  /** Present only on driver accounts. */
  driver: { id: string; name: string; code: string | null; active: boolean; onShift: boolean } | null;
}

/** GET /api/auth/me — who the signed-in person is, according to OUR database. */
export interface MeDto {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  active: boolean;
  driver: { id: string; name: string; code: string | null; active: boolean; onShift: boolean } | null;
}

export interface CreateUserPayload {
  email: string;
  password: string;
  name: string;
  /** Staff only: drivers (and their logins) are added on the Drivers page. */
  role: UserRole;
}

export interface UpdateUserPayload {
  email?: string;
  password?: string;
  name?: string;
  role?: UserRole;
  active?: boolean;
}

/** Your own account. A new email or password needs the current password. */
export interface UpdateOwnPayload {
  name?: string;
  email?: string;
  newPassword?: string;
  currentPassword?: string;
}

/** A stored proof file. `url` is a SHORT-LIVED signed link — see expiresInSeconds. */
export interface PodFileDto {
  mime: string;
  bytes: number;
  url: string;
}

/** One captured leg — GET /api/consignments/:id/pod. */
export interface PodLegDto {
  leg: 'PICKUP' | 'DELIVERY';
  capturedAt: string;
  capturedByDriver: { id: string; name: string } | null;
  photo: PodFileDto;
  signature: PodFileDto;
  /** Set when an admin swapped the files after the fact. */
  replacedAt: string | null;
  expiresInSeconds: number;
  /** Who signed, as typed on the phone. Optional: older servers do not send it. */
  signedByName?: string | null;
  /** Pieces counted at this stop. */
  itemCount?: number | null;
  /**
   * Where the driver was when the proof was taken, copied from their live
   * position. `fixAt` is the device's fix time, not the moment of capture, so a
   * stale position cannot pass for a precise one. Null when none was on file.
   */
  gps?: { lat: number; lng: number; accuracyM: number | null; fixAt: string | null } | null;
  /** The parcel code the driver scanned (or typed) at this stop. Null when none. */
  scanCode?: string | null;
  /** How `scanCode` was taken: read by the camera, or typed in by hand. */
  scanMethod?: 'SCANNED' | 'KEYED' | null;
  /** Set when one signature covered several orders (a route's batch pickup). */
  batch?: { id: string; size: number } | null;
}

/**
 * A proof that no longer counts, because the order was moved back or its driver
 * changed. Kept in history with why it was replaced; its files stay readable.
 */
export interface EarlierProofDto extends Omit<PodLegDto, 'replacedAt' | 'batch'> {
  id: string;
  supersededAt: string;
  supersededReason: string | null;
  /** True when it arrived after dispatch had corrected the order, and so went straight into history. */
  neverCounted: boolean;
}

/** The two kinds of paperwork an order can carry. */
export type OrderDocumentKind = 'RELEASE_LETTER' | 'BILL_OF_LADING';

/** URL slug per kind — the API routes on these, not on the enum. */
export const DOC_SLUGS: Record<OrderDocumentKind, string> = {
  RELEASE_LETTER: 'release-letter',
  BILL_OF_LADING: 'bill-of-lading',
};

/** Display name per kind. */
export const DOC_KIND_LABELS: Record<OrderDocumentKind, string> = {
  RELEASE_LETTER: 'Release letter',
  BILL_OF_LADING: 'Bill of Lading',
};

/**
 * Where a client's receiver signs on one kind of document — saved once per
 * client and kind, then stamped onto every future document of that kind.
 * `sampleUrl` is a short-lived signed link to the page the spots were drawn on.
 */
export interface SignatureTemplateDto {
  kind: OrderDocumentKind;
  fields: SignatureField[];
  sampleUrl: string | null;
  sampleMime: string | null;
  updatedAt: string;
}

/** The template summary each order document carries. */
export interface OrderDocSignatureTemplateDto {
  fieldCount: number;
  legs: Array<'PICKUP' | 'DELIVERY'>;
  updatedAt: string;
}

export interface OrderDocSignatureDto {
  leg: 'PICKUP' | 'DELIVERY';
  capturedAt: string;
  /** Short-lived signed links, both null-safe. */
  signatureUrl: string | null;
  /**
   * The document with the signature appended. Null when the original could not
   * be parsed (an encrypted PDF, a WebP scan) — the signature still counts.
   */
  signedUrl: string | null;
  /** Who signed, as typed on the device. Older rows have none. */
  signerName?: string | null;
}

export interface OrderDocumentDto {
  /** Row id — sent as `sampleFromDocumentId` when spots are drawn on this file. */
  id?: string;
  kind: OrderDocumentKind;
  label: string;
  mime: string;
  bytes: number;
  url: string | null;
  showAtPickup: boolean;
  showAtDelivery: boolean;
  signAtPickup: boolean;
  signAtDelivery: boolean;
  createdAt: string;
  signatures: OrderDocSignatureDto[];
  /** This client's saved signature spots for this kind; null (or absent) when none. */
  signatureTemplate?: OrderDocSignatureTemplateDto | null;
}

/** GET/POST/PATCH/DELETE /api/consignments/:id/documents[/:kind]. */
export interface OrderDocumentsDto {
  consignmentId: string;
  leg: 'PICKUP' | 'DELIVERY' | null;
  documents: OrderDocumentDto[];
}

export interface OrderDocFlags {
  showAtPickup?: boolean;
  showAtDelivery?: boolean;
  signAtPickup?: boolean;
  signAtDelivery?: boolean;
}

/**
 * DEPRECATED — the single release letter. Still served, from the same table, so
 * the deployed driver build keeps working. New code uses `orderDocuments`.
 */
export interface ReleaseLetterDto {
  consignmentId: string;
  hasReleaseLetter: boolean;
  /** A SHORT-LIVED signed link, null when nothing is on file. */
  releaseLetterUrl: string | null;
}

/** One driver's newest position — GET /api/drivers/locations/latest. */
export interface DriverLatestDto {
  driverId: string;
  name: string;
  lat: number;
  lng: number;
  accuracyM: number | null;
  speedMps: number | null;
  headingDeg: number | null;
  recordedAt: string;
}

/* ------------------------------------------------------------- dashboard */

/** One customer's day. Overdue + today + later are open orders; `delivered` is today's. */
export interface DashboardCustomer {
  id: string;
  name: string;
  overdue: number;
  today: number;
  later: number;
  delivered: number;
}

/** An order named on a card. `clientReference` is the External ID, for `mainNumber`. */
interface DashboardOrder {
  id: string;
  orderNo: string;
  clientReference: string | null;
  receiverName: string;
  city: string;
}

export interface DashboardFailed extends DashboardOrder {
  line1: string;
  /** When it was last set to Failed. */
  at: string;
}

export interface DashboardDelivery extends DashboardOrder {
  driverId: string;
  driver: string;
  at: string;
}

export interface DashboardUnassignedCustomer {
  id: string;
  name: string;
  orders: number;
  qty: number;
  weightLb: number;
  cubic: number;
}

export interface DashboardUnassignedOrder extends DashboardOrder {
  clientId: string;
  deliverBefore: string;
  senderName: string;
  senderCity: string;
  qty: number;
  weightLb: number;
  cubic: number;
  instructions: string | null;
  /** Additional services by name, comma separated; null when there are none. */
  services: string | null;
}

export interface DashboardPosition extends DriverLatestDto {
  mapColorIndex: number | null;
}

/** Everything the dashboard's cards show, all read at one moment — GET /api/dashboard. */
export interface DashboardDto {
  /** The business day "today" stands for, YYYY-MM-DD. */
  day: string;
  /** Open orders by status; a status nobody is in is left out. */
  byStatus: Record<string, number>;
  /** Logged and not touched since: the New tab. */
  fresh: number;
  /** Customers with an open order or a delivery today, most left to do first. */
  customers: DashboardCustomer[];
  /** Active drivers on shift, or off shift and still holding orders, with their open orders. */
  drivers: { id: string; open: number; onShift: boolean }[];
  /** The last four business days, oldest first. */
  history: { day: string; created: number; completed: number }[];
  /** The latest ten, newest first. */
  failed: DashboardFailed[];
  /** Each active driver's latest delivery, of any day, newest first. */
  lastDeliveries: DashboardDelivery[];
  /** Due today or overdue, without a driver. Totals cover every order, `rows` the most urgent. */
  unassigned: { customers: DashboardUnassignedCustomer[]; rows: DashboardUnassignedOrder[] };
  /** Each active driver's last position, when it is from today. */
  positions: DashboardPosition[];
}

/** One card's place on the 12-column grid. */
export interface DashboardWidget {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** `null`: never changed, so the console's default layout applies. */
export interface DashboardLayoutDto {
  widgets: DashboardWidget[] | null;
}

export interface ConsignmentDto {
  id: string;
  orderNo: string;
  clientReference: string | null;
  /** Every order belongs to a real customer; show `client.name`. */
  client: ClientDto;
  driver: { id: string; name: string; code: string | null; mobile: string | null } | null;
  status: string;
  statusLabel: string;
  priority: string;
  taskType: string;
  sender: PartyDto;
  receiver: PartyDto;
  pickupAfter: string;
  pickupBefore: string;
  deliverAfter: string;
  deliverBefore: string;
  assignedAt: string | null;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  generalNote: string | null;
  /** The chosen level, or null. A retired level still comes back on old orders. */
  serviceLevel: { id: string; name: string } | null;
  /** What is being carried, for pricing. Null until someone classifies it. */
  freightItem: { id: string; name: string } | null;
  /**
   * Accessorials ticked for this job — names only. What each costs is the
   * rate card's business, resolved when the order is invoiced.
   */
  additionalServices: Array<{ id: string; name: string }>;
  items: ItemDto[];
  totals: ItemTotalsDto;
  /** Current proofs only; the ones kept in history come from getPod. */
  proofs: Array<{ leg: string; capturedAt: string }>;
  proofLegs?: Array<PodLegDto['leg']>;
  /** The invoice this order is on, null when none. Operators only. */
  invoiceNumber?: string | null;
  /** Unread driver messages in the order's chat. Absent while order chat is switched off. */
  chatUnread?: number;
  timeline: TimelineDto[];
  /** True when a release letter is on file for this order. */
  hasReleaseLetter?: boolean;
  /**
   * Driving distance pickup pin → delivery pin, avoiding tolls, in km. Measured
   * once when the order is logged (or again when a pin moves); null until
   * measured. Optional so older fixtures still type-check.
   */
  billableDistanceKm?: number | null;
  createdAt: string;
  updatedAt: string;
}

/** POST /api/consignments/distance — a measurement only; nothing is stored. */
export interface DistancePreviewDto {
  distanceKm: number | null;
  distanceM: number | null;
  /** False when the routing engine could not answer; `message` says why. */
  available: boolean;
  message: string | null;
}

export interface PageMeta {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/* ------------------------------------------------------------------ */
/* chat                                                                */
/* ------------------------------------------------------------------ */

/** A person you are allowed to chat with. Never a driver. */
export interface ChatParticipantDto {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

export interface ChatMemberDto {
  userId: string;
  role: 'OWNER' | 'MEMBER';
  joinedAt: string;
  user: ChatParticipantDto;
}

/** GET /api/chat/conversations/:id — the full record, members included. */
export interface ChatConversationDto {
  id: string;
  /** An `ORDER` chat comes from `openOrderChat` only; the conversation list leaves it out. */
  type: 'DIRECT' | 'SPACE' | 'ORDER';
  /** A DIRECT thread has no stored name; the server labels it per viewer. */
  name: string;
  description: string | null;
  counterpart: ChatParticipantDto | null;
  memberCount: number;
  members: ChatMemberDto[];
  createdById: string;
  lastMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** On an `ORDER` chat only. */
  order?: OrderChatBlockDto;
}

/** What an order's chat says on top of an ordinary conversation. */
export interface OrderChatBlockDto {
  consignmentId: string;
  /** The order's main number. */
  number: string;
  /** The driver the order is with now, who can read and write here. */
  driver: { id: string; name: string } | null;
  /** Why nobody can write now, in words for the message box. Null while the chat is open. */
  closed: { code: 'FAILED' | 'CANCELLED' | 'NO_DRIVER' | 'NO_LOGIN' | 'NOT_SENT'; message: string } | null;
  /** Everyone who wrote here. Operators and past drivers are no members, so their names come from this. */
  people: Array<{ id: string; name: string; role: UserRole }>;
}

/** GET /api/chat/conversations — slim rows: no members, no messages. */
export interface ChatConversationListItemDto {
  id: string;
  type: 'DIRECT' | 'SPACE';
  name: string;
  description: string | null;
  counterpart: ChatParticipantDto | null;
  memberCount: number;
  unreadCount: number;
  lastReadAt: string | null;
  lastMessageAt: string | null;
  lastMessage: { id: string; senderId: string; body: string; createdAt: string } | null;
}

export interface ChatConversationsResponse {
  data: ChatConversationListItemDto[];
  meta: { totalUnread: number };
}

/**
 * The shape is identical on the REST response and on the Realtime broadcast
 * payload, deliberately — one parser serves both.
 */
export interface ChatMessageDto {
  id: string;
  conversationId: string;
  senderId: string;
  type: 'TEXT' | 'SYSTEM';
  body: string;
  clientMessageId: string | null;
  createdAt: string;
  /**
   * Metadata only — never a URL. A signed link expires, and this shape must
   * stay identical to the Realtime broadcast payload.
   */
  attachment: {
    name: string;
    mime: string;
    bytes: number;
    isImage: boolean;
  } | null;
}

/** Newest-first. Cursors are opaque; `nextCursor` pages backwards. */
export interface ChatMessagesPage {
  data: ChatMessageDto[];
  meta: { hasMore: boolean; nextCursor: string | null };
}

/** GET /api/chat/conversations/:id/messages/:messageId/attachment */
export interface ChatAttachmentLinksDto {
  messageId: string;
  name: string;
  mime: string;
  bytes: number;
  isImage: boolean;
  downloadUrl: string;
  /** Only ever set for verified images; everything else is download-only. */
  previewUrl: string | null;
  expiresInSeconds: number;
}

/* ------------------------------------------------------------------ */
/* dispatch map                                                        */
/* ------------------------------------------------------------------ */

/**
 * GET /api/map/pins — one row per task, lean enough to plot and rich enough
 * for the click-widget. `lat`/`lng` is the receiver, and is null when the task
 * has no usable coordinate: such rows belong in the sidebar but not on the map.
 */
export interface MapPinDto {
  id: string;
  orderNo: string;
  /** The client's own number for the order. Optional so an older backend still type-checks. */
  clientReference?: string | null;
  status: string;
  taskType: string;
  priority: string;
  lat: number | null;
  lng: number | null;
  senderLat: number | null;
  senderLng: number | null;
  receiverLat: number | null;
  receiverLng: number | null;
  clientName: string;
  senderName: string;
  senderLine1: string;
  senderProvince: string | null;
  senderCity: string;
  receiverName: string;
  receiverLine1: string;
  receiverProvince: string | null;
  receiverCity: string;
  totalQty: number;
  pickupAfter: string;
  pickupBefore: string;
  deliverAfter: string;
  deliverBefore: string;
  driver: { id: string; name: string; colorIndex: number } | null;
  /** The unfinished route the order is on, or null. Optional like `clientReference`. */
  route?: RouteRefDto | null;
}

export interface MapPinsResponse {
  data: MapPinDto[];
  meta: {
    counts: { unassigned: number; assigned: number; completed: number };
    /** Per-status tally — the pin legend reads this. */
    byStatus: Record<string, number>;
    byDriver: Record<string, number>;
    /** Tasks with no usable coordinate; shown in the list, not on the map. */
    unmappable: number;
    total: number;
    returned: number;
    /** True when the server's hard cap was hit — the UI must say so loudly. */
    truncated: boolean;
  };
}

/** GET /api/map/drivers — the DRIVERS tab roster. */
export interface MapDriverDto {
  id: string;
  name: string;
  code: string | null;
  active: boolean;
  onShift: boolean;
  /** Index into the shared 8-colour palette; see domain/serviceZone.ts. */
  colorIndex: number;
  assignedCount: number;
  /** Short-lived signed link, null until a photo is uploaded. */
  photoUrl: string | null;
}

/**
 * GET /api/consignments/:id/nearest-drivers — one row per assignable driver,
 * sorted nearest-first by driving time.
 *
 * Only drivers who are on shift come back: the endpoint deliberately mirrors the
 * assignment rule, so nobody is listed whom the assign call would refuse.
 */
export interface NearestDriverDto {
  driverId: string;
  name: string;
  code: string | null;
  mobile: string | null;
  colorIndex: number | null;
  activeLoad: number;
  lat: number | null;
  lng: number | null;
  recordedAt: string | null;
  accuracyM: number | null;
  /** Age of the position in seconds — so the UI can say "4s ago", not "now". */
  staleSeconds: number | null;
  /** Road seconds. Null in the straight-line fallback, or if unreachable. */
  durationS: number | null;
  /** Road metres from the routing engine, or straight-line metres in the fallback. */
  distanceM: number | null;
  /** False when the driver is assignable but has reported no position. */
  ranked: boolean;
}

export interface NearestDriversResponse {
  data: NearestDriverDto[];
  meta: {
    consignmentId: string;
    orderNo: string;
    pickup: { lat: number; lng: number; line1: string; province: string | null; city: string };
    /** What the numbers mean. `straight-line` = the routing engine was unreachable. */
    source: 'engine' | 'straight-line' | 'none';
    warning: string | null;
    withinMinutes: number;
    rankedCount: number;
    unlocatedCount: number;
    totalCandidates: number;
    /** Always false — durations come from static road profiles, not live traffic. */
    trafficAware: boolean;
  };
}

/**
 * GET /api/consignments/:id/driver-route — the roads one driver would take to
 * reach this pickup.
 *
 * Separate from `nearestDrivers` because OSRM's matrix service returns numbers
 * only: ranking the roster is one call, drawing a line is one call per driver.
 *
 * `available: false` is a normal answer, not a failure — the driver may not be
 * reporting, or the engine may be down. `reason` says which, so the UI can explain
 * a missing line instead of looking broken.
 */
export interface DriverRouteDto {
  available: boolean;
  reason: 'no-position' | 'no-road-route' | 'engine-unavailable' | null;
  warning: string | null;
  driver: { id: string; name: string; onShift: boolean; active: boolean };
  pickup: { lat: number; lng: number; line1: string; province: string | null; city: string };
  orderNo: string;
  /** Where the line starts — the driver's last known position. */
  from: { lat: number; lng: number; recordedAt: string } | null;
  /** `[lat, lng]` pairs, already flipped server-side, ready for a Polyline. */
  points: [number, number][];
  distanceM: number | null;
  durationS: number | null;
  /** Age of the position the line starts from. */
  staleSeconds: number | null;
  /** Always false — static road profiles, not live traffic. */
  trafficAware: boolean;
}

/* ------------------------------------------------------- planned routes */

/** The unfinished route an order is on. An order is on one at most. */
export interface RouteRefDto {
  id: string;
  /** 1, 2, 3… for one driver on one day. Never reused, so a cancelled Route 2 leaves a gap. */
  routeNo: number;
  /** The business day the route was created, YYYY-MM-DD. Null only on one from before routes had numbers. */
  routeDate: string | null;
}

/** One drop on a plan. `issues` is derived server-side on every read. */
export interface RouteStopDto {
  seq: number;
  consignmentId: string;
  orderNo: string;
  /** The client's own number for the order. Optional so an older backend still type-checks. */
  clientReference?: string | null;
  status: string;
  priority: string;
  receiverName: string;
  receiverLine1: string;
  receiverProvince: string | null;
  receiverCity: string;
  pickupAfter: string;
  pickupBefore: string;
  deliverAfter: string;
  deliverBefore: string;
  /** Where the PLAN put this stop — not necessarily where the order says today. */
  lat: number;
  lng: number;
  /** Empty when the stop still matches the plan. */
  issues: Array<'delivered' | 'reassigned' | 'unassigned' | 'address-moved' | 'out-of-order'>;
}

export interface RouteDto {
  id: string;
  driver: { id: string; name: string; code: string | null; mapColorIndex: number | null };
  /** See `RouteRefDto`. */
  routeNo: number;
  routeDate: string | null;
  /** How Google chooses the order: deliver-before times first, or only the least driving. */
  meetDeadlines: boolean;
  /** COMPLETED closes by itself once every stop is delivered; read-only from then on. */
  status: 'ACTIVE' | 'SUPERSEDED' | 'COMPLETED';
  /** Send back with a reorder. A mismatch means someone else edited it first. */
  version: number;
  start: { lat: number; lng: number; label: string | null };
  end: { lat: number; lng: number; label: string | null } | null;
  sequenceSource: 'OPTIMISED' | 'MANUAL';
  optimisedAt: string | null;
  createdAt: string;
  stops: RouteStopDto[];
  /** `[lat, lng]` through the SAVED order. Empty when OSRM is unreachable. */
  points: [number, number][];
  distanceM: number | null;
  durationS: number | null;
  geometryError: string | null;
  /** Any stop changed underneath the plan. A flag for a human, never an action. */
  needsReview: boolean;
  trafficAware: boolean;
  /** Optional so an older backend still type-checks. */
  progress?: { delivered: number; total: number; pickedUp?: number };
  /** `seq` of the next stop still to be visited; null when none is left. */
  nextSeq?: number | null;
  /** When (and at which version) the plan was last sent to the driver. */
  sent?: { at: string; version: number } | null;
  /** The plan was edited after it was last sent. */
  changedSinceSent?: boolean;
  /**
   * False when the line is straight segments and the km/time are from before the
   * last change — recalculate to get road figures again. Optional for older backends.
   */
  accurate?: boolean;
  /** When the road line and figures were last calculated by the engine. */
  calculatedAt?: string | null;
}

/** A stop planned to be reached after its Deliver before. Driving time only. */
export interface LateStopDto {
  consignmentId: string;
  orderNo: string;
  clientReference?: string | null;
  arrivesAt: string;
  dueAt: string;
}

/** A stop Google could not place. It stays on the route, last. */
export interface UnplacedStopDto {
  consignmentId: string;
  orderNo: string;
  clientReference?: string | null;
}

/**
 * What one planning call found. Not stored on the server: only the answer of a
 * request that asked Google carries it, never a plain read. The hook keeps it.
 */
export interface PlanFindings {
  late?: LateStopDto[];
  unplaced?: UnplacedStopDto[];
}

/** The answer of planning, adding to, recalculating or reordering a route. */
export type PlannedRouteDto = RouteDto & PlanFindings;

/** GET /api/routes/driver/:driverId */
export interface DriverRoutesDto {
  /** Every unfinished route, whatever its day, then the ones finished today. */
  routes: RouteDto[];
  /** What the next route will be called. Not countable here: cancelled routes keep their number. */
  nextRouteNo: number;
}

/** POST /api/routes/plan: gives the orders to the driver and plans the route, or saves nothing. */
export interface PlanRouteInput {
  driverId: string;
  /** At least 2 for a new route, 1 when adding. */
  consignmentIds: string[];
  /** Both to add to that route, neither for a new one. */
  routeId?: string;
  version?: number;
  /**
   * The orders the operator was told will leave another driver or another route.
   * One that must move and is not in here is refused, so nothing moves unseen.
   */
  moveIds: string[];
  /** Required for a new route. Refused with `routeId`: a route keeps its own start and end. */
  start?: RoutePlaceInput;
  end?: RoutePlaceInput;
  meetDeadlines: boolean;
  /** One per press of the button. The same key again returns the route already made. */
  clientKey: string;
}

/** `details` of a 409 `ORDERS_CHANGED`: the orders in the way, each with why, in words. */
export interface OrdersChangedDetails {
  orders: { id: string; orderNo: string | null; clientReference?: string | null; reason: string }[];
}

/** DELETE /api/routes/:id. `cancel` also cancels the undelivered orders and needs a reason (3 to 500). */
export interface CancelRouteInput {
  version: number;
  orders: 'unassign' | 'cancel';
  reason?: string;
}

export interface CancelRouteResultDto {
  routeId: string;
  routeNo: number;
  unassigned: number;
  cancelled: number;
  /** Already on the van: these stay with the driver as normal jobs. */
  kept: number;
}

/** What the optimiser WOULD do. Applying it is a separate reorder. */
export interface RouteOptimiseDto extends PlanFindings {
  routeId: string;
  consignmentIds: string[];
  version: number;
  /** The choice this was worked out with. Applying saves it on the route. */
  meetDeadlines: boolean;
  /** The same visiting order as now. The choice may still differ from the route's. */
  unchanged: boolean;
  current: { distanceM: number | null; durationS: number | null };
  /** Null when the engine could not measure the proposed order. */
  proposed: { distanceM: number | null; durationS: number | null };
  /** Negative when it takes longer, which meeting delivery times can. */
  saves: { distanceM: number | null; durationS: number | null };
}

/**
 * Bulk assign never rolls back. Fifty orders are fifty decisions, so the response
 * reports each one and the caller shows what did not make it.
 */
export interface BulkAssignResultDto {
  driverId: string;
  assigned: string[];
  failed: Array<{ id: string; orderNo: string | null; clientReference?: string | null; code: string; message: string }>;
  counts: { requested: number; assigned: number; failed: number };
}

/** Excel import, reported per row (`index` is the row's position in the request) — no rollback. */
export interface ImportConsignmentsResultDto {
  created: Array<{ index: number; id: string; orderNo: string }>;
  failed: Array<{ index: number; code: string; message: string }>;
  counts: { requested: number; created: number; failed: number };
}

/** Bulk unassign, reported per order like bulk assign — no rollback. */
export interface BulkUnassignResultDto {
  unassigned: string[];
  failed: Array<{ id: string; orderNo: string | null; clientReference?: string | null; code: string; message: string }>;
  counts: { requested: number; unassigned: number; failed: number };
}

/** A status set by dispatch, for 1 to 200 orders. The server rejects unknown keys. */
export interface OverrideStatusInput {
  consignmentIds: string[];
  status: TaskStatus;
  reason: string;
  /** For the orders that have no driver; for every order when `driverForAll` is set. */
  driverId?: string;
  driverForAll?: boolean;
  /** Bring back a proof kept in history for each stop the new status counts as done. */
  useEarlierProofs?: boolean;
}

/** Reported per order like bulk assign, no rollback. `skipped` were already as asked. */
export interface OverrideResultDto {
  status: TaskStatus;
  updated: string[];
  skipped: string[];
  failed: Array<{ id: string; orderNo: string | null; clientReference?: string | null; code: string; message: string }>;
  counts: { requested: number; updated: number; skipped: number; failed: number };
}

export interface RoutePlaceInput {
  lat: number;
  lng: number;
  label?: string;
}

/** `?a=1&b=2` from the values that are set; undefined, null, '' and false are left out. */
function queryOf(params: object): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '' || v === false) continue;
    qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

/* --- ops log -------------------------------------------------------------
 * Internal, signed, append-only notes per consignment. Operator+ only: a driver
 * gets 403 on every notes route, and the driver-readable order detail never
 * carries them. A note never changes an order's status; a standing
 * CANCELLATION only makes the server refuse assignment (409
 * CANCELLATION_ON_FILE) until it is withdrawn ("Reinstate").
 */

export type OpsNoteKind = 'NOTE' | 'CUSTOMER' | 'EXCEPTION' | 'CANCELLATION';
export type OpsContactChannel = 'PHONE' | 'EMAIL' | 'PORTAL' | 'IN_PERSON' | 'OTHER';
/** `all` is the default; the console fetches `all` and filters client-side. */
export type OpsNotesFilter = 'all' | 'open' | 'cancellation' | 'exception';

export interface OpsNoteDto {
  id: string;
  kind: OpsNoteKind;
  body: string;
  /** Who the customer contact was. Always both set on a CANCELLATION. */
  contact: { name: string | null; channel: OpsContactChannel | null } | null;
  /** The order's status when the note was written (a ConsignmentStatus). */
  statusAtWrite: string;
  driverAtWrite: { id: string; name: string } | null;
  needsAction: boolean;
  author: { id: string; name: string; role: 'operator' | 'admin' };
  /** ISO. */
  createdAt: string;
  resolved: { at: string; byName: string; resolution: string } | null;
  withdrawn: { at: string; byName: string; reason: string } | null;
  retracted: { at: string; byName: string; reason: string } | null;
  /** What the caller may do to this entry right now — the server decides. */
  can: { resolve: boolean; withdraw: boolean; retract: boolean };
}

/** The cancellation that currently stands (not withdrawn, not retracted). */
export interface OpsCancellationDto {
  id: string;
  /** ISO. */
  at: string;
  byName: string;
  statusAtWrite: string;
  contactName: string;
  contactChannel: OpsContactChannel;
  body: string;
}

/** Computed over every note, whatever the filter; retracted notes never count. */
export interface OpsLogSummaryDto {
  total: number;
  openActions: number;
  cancellation: OpsCancellationDto | null;
}

export interface OpsNotesResponseDto {
  /** Newest first, at most 300, filtered. */
  data: OpsNoteDto[];
  summary: OpsLogSummaryDto;
  /** The order's booking note (`generalNote`), read-only here. */
  bookingNote: string | null;
}

/** The digest every GET /api/consignments row carries. Retracted notes excluded. */
export interface OpsLogRowSummaryDto {
  count: number;
  openActions: number;
  cancellation: { at: string; byName: string } | null;
  lastAt: string | null;
  lastByName: string | null;
}

export interface CreateOpsNoteInput {
  /** Defaults to NOTE on the server. */
  kind?: OpsNoteKind;
  /** 1..2000 characters after trimming. */
  body: string;
  /** 1..120 characters; required (with the channel) for a CANCELLATION. */
  contactName?: string;
  contactChannel?: OpsContactChannel;
  /** Forced on by the server for EXCEPTION, and for CANCELLATION with a driver attached. */
  needsAction?: boolean;
}

/* -------------------------------------------------------------------- endpoints */

export const api = {
  reference: () =>
    get<{
      clients: ClientRefDto[];
      drivers: Array<{ id: string; name: string; code: string | null; mobile: string | null }>;
      /** Active levels only, in dropdown order. */
      serviceLevels: Array<{ id: string; name: string }>;
      statuses: Array<{ value: string; label: string }>;
      priorities: Array<{ value: string; label: string }>;
      taskTypes: Array<{ value: string; label: string }>;
    }>('/api/reference'),

  /* ------------------------------------------------------- service levels */
  // Listing is operator+; create, update and delete are admin-only server-side.
  // Delete answers 204 with no body, and a 409 when any order still uses the level.

  // Clients. Admin-only writes, operator+ reads. The list carries the address and
  // usage count already, so there is no getClient here — nothing needs one.
  listClients: (params: { includeInactive?: boolean } = {}) =>
    get<ClientRecordDto[]>(`/api/clients${params.includeInactive ? '?includeInactive=true' : ''}`),

  createClient: (payload: CreateClientPayload) => post<ClientRecordDto>('/api/clients', payload),

  updateClient: (id: string, payload: UpdateClientPayload) =>
    patch<ClientRecordDto>(`/api/clients/${id}`, payload),

  deleteClient: (id: string) => del<void>(`/api/clients/${id}`),

  /* ------------------------------------------- client signature templates */
  listSignatureTemplates: async (clientId: string) =>
    (await get<{ templates: SignatureTemplateDto[] }>(`/api/clients/${clientId}/signature-templates`))
      .templates,

  /** `sampleFromDocumentId` keeps the order document the spots were drawn on as the sample. */
  saveSignatureTemplate: (
    clientId: string,
    kind: OrderDocumentKind,
    body: { fields: SignatureField[]; sampleFromDocumentId?: string },
  ) =>
    put<SignatureTemplateDto>(`/api/clients/${clientId}/signature-templates/${DOC_SLUGS[kind]}`, body),

  /** Multipart, field `file`. */
  uploadSignatureSample: (clientId: string, kind: OrderDocumentKind, file: File) => {
    const body = new FormData();
    body.append('file', file);
    return put<SignatureTemplateDto>(
      `/api/clients/${clientId}/signature-templates/${DOC_SLUGS[kind]}/sample`,
      body,
    );
  },

  deleteSignatureTemplate: (clientId: string, kind: OrderDocumentKind) =>
    del<void>(`/api/clients/${clientId}/signature-templates/${DOC_SLUGS[kind]}`),

  // --- catalogues a rate card prices ---------------------------------------
  // --- zone lists ----------------------------------------------------------
  listZoneLists: (params: { includeInactive?: boolean } = {}) =>
    get<ZoneListDto[]>(`/api/zone-lists${params.includeInactive ? '?includeInactive=true' : ''}`),
  getZoneList: (id: string, params: { includeInactive?: boolean } = {}) =>
    get<ZoneListDetailDto>(
      `/api/zone-lists/${id}${params.includeInactive ? '?includeInactive=true' : ''}`,
    ),
  createZoneList: (body: { name: string; description?: string }) =>
    post<ZoneListDto>('/api/zone-lists', body),
  updateZoneList: (
    id: string,
    body: { name?: string; description?: string | null; active?: boolean },
  ) => patch<ZoneListDto>(`/api/zone-lists/${id}`, body),
  deleteZoneList: (id: string) => del<void>(`/api/zone-lists/${id}`),

  createZone: (listId: string, body: { name: string; shortName?: string }) =>
    post<ZoneDto>(`/api/zone-lists/${listId}/zones`, body),
  getZone: (listId: string, zoneId: string) =>
    get<ZoneDetailDto>(`/api/zone-lists/${listId}/zones/${zoneId}`),
  updateZone: (
    listId: string,
    zoneId: string,
    body: { name?: string; shortName?: string | null; active?: boolean },
  ) => patch<ZoneDto>(`/api/zone-lists/${listId}/zones/${zoneId}`, body),
  /** Deactivates instead when a rate card prices the zone — `deleted` says which. */
  deleteZone: (listId: string, zoneId: string) =>
    del<{ deleted: boolean; zone?: ZoneDto }>(`/api/zone-lists/${listId}/zones/${zoneId}`),

  // --- the postal codes inside a zone --------------------------------------
  previewZoneCodes: (listId: string, zoneId: string, text: string) =>
    post<ZoneCodePreviewDto>(`/api/zone-lists/${listId}/zones/${zoneId}/codes/preview`, { text }),
  saveZoneCodes: (listId: string, zoneId: string, text: string) =>
    put<ZoneCodeSaveDto>(`/api/zone-lists/${listId}/zones/${zoneId}/codes`, { text }),
  deleteZoneCode: (listId: string, zoneId: string, code: string) =>
    del<void>(`/api/zone-lists/${listId}/zones/${zoneId}/codes/${encodeURIComponent(code)}`),

  // --- the drawn shape ------------------------------------------------------
  previewZoneShape: (listId: string, zoneId: string, geojson: ZoneGeoJson) =>
    post<ZoneShapePreviewDto>(`/api/zone-lists/${listId}/zones/${zoneId}/shape/preview`, {
      geojson,
    }),
  saveZoneShape: (listId: string, zoneId: string, geojson: ZoneGeoJson, codes: string[]) =>
    put<ZoneShapeSaveDto>(`/api/zone-lists/${listId}/zones/${zoneId}/shape`, { geojson, codes }),
  deleteZoneShape: (listId: string, zoneId: string) =>
    del<void>(`/api/zone-lists/${listId}/zones/${zoneId}/shape`),

  // --- rate cards -----------------------------------------------------------
  listRateCards: (params: { clientId?: string; includeInactive?: boolean } = {}) => {
    const q = new URLSearchParams();
    if (params.clientId) q.set('clientId', params.clientId);
    if (params.includeInactive) q.set('includeInactive', 'true');
    const qs = q.toString();
    return get<RateCardDto[]>(`/api/rate-cards${qs ? `?${qs}` : ''}`);
  },
  getRateCard: (id: string) => get<RateCardDetailDto>(`/api/rate-cards/${id}`),

  /**
   * The accessorials this customer can be charged, for the order form.
   * AFTER_HOURS charges are excluded server-side: the system decides those.
   */
  listClientServices: (clientId: string, serviceLevelId?: string | null) =>
    get<ClientServicesDto>(
      `/api/consignments/services/${clientId}` +
        (serviceLevelId ? `?serviceLevelId=${encodeURIComponent(serviceLevelId)}` : ''),
    ),

  /* ----------------------------------------------------------- invoices */

  listInvoices: (
    params: { clientId?: string; status?: InvoiceStatusDto; from?: string; to?: string; q?: string } = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    const s = qs.toString();
    return get<InvoiceDto[]>(`/api/invoices${s ? `?${s}` : ''}`);
  },

  /** Reads only: prices every candidate and stores nothing. */
  previewInvoice: (body: { clientId: string; from: string; to: string }) =>
    post<InvoicePreviewDto>('/api/invoices/preview', body),

  /**
   * The delivered, uninvoiced jobs in a window — listed, NOT priced, so it is
   * instant and costs no routing lookups. Price the ticked ones with
   * `priceInvoiceJobs`.
   */
  invoiceCandidates: (body: { clientId: string; from: string; to: string }) =>
    post<InvoiceCandidatesDto>('/api/invoices/candidates', body),

  /**
   * Price just these jobs (at most 50 per call). With `invoiceId`, at that
   * invoice's own tax rate. Ids no longer invoiceable come back in `unavailable`.
   */
  priceInvoiceJobs: (body: { clientId: string; consignmentIds: string[]; invoiceId?: string }) =>
    post<PriceInvoiceJobsDto>('/api/invoices/price-jobs', body),

  createInvoice: (body: { clientId: string; consignmentIds: string[]; invoiceDate?: string }) =>
    post<InvoiceDetailDto>('/api/invoices', body),

  getInvoice: (id: string) => get<InvoiceDetailDto>(`/api/invoices/${id}`),

  // Every invoice mutation answers with the whole invoice: one edit moves the
  // line, the levy, the tax and five header figures, so anything smaller would
  // only have to be reassembled here.
  updateInvoice: (
    id: string,
    body: {
      status?: 'OPEN' | 'CLOSED';
      /** `YYYY-MM-DD`. The server coerces; it refuses once approved. */
      invoiceDate?: string;
      dueDate?: string;
      notes?: string | null;
      /** This invoice only; null goes back to the customer's saved details. */
      billTo?: BillToOverrideDto | null;
      /** Invoice-level discount % on the total after tax. Admin-only. */
      discountPct?: number;
    },
  ) => patch<InvoiceDetailDto>(`/api/invoices/${id}`, body),

  approveInvoice: (id: string) => post<InvoiceDetailDto>(`/api/invoices/${id}/approve`),
  unapproveInvoice: (id: string) => post<InvoiceDetailDto>(`/api/invoices/${id}/unapprove`),
  deleteInvoice: (id: string) => del<void>(`/api/invoices/${id}`),

  addInvoiceLines: (id: string, consignmentIds: string[]) =>
    post<InvoiceDetailDto>(`/api/invoices/${id}/lines`, { consignmentIds }),
  removeInvoiceLine: (id: string, lineId: string) =>
    del<InvoiceDetailDto>(`/api/invoices/${id}/lines/${lineId}`),
  editInvoiceLine: (id: string, lineId: string, body: EditInvoiceLinePayload) =>
    patch<InvoiceDetailDto>(`/api/invoices/${id}/lines/${lineId}`, body),
  repriceInvoiceLine: (id: string, lineId: string) =>
    post<InvoiceDetailDto>(`/api/invoices/${id}/lines/${lineId}/reprice`),
  /** The additional services that could be charged on this line, each with the price it would take. */
  listInvoiceLineServiceOptions: (invoiceId: string, lineId: string) =>
    get<InvoiceLineServiceOptionsDto>(
      `/api/invoices/${invoiceId}/lines/${lineId}/service-options`,
    ),

  /** Ended driver shifts of a customer that no invoice has yet. Days are YYYY-MM-DD. */
  shiftCandidates: (params: { clientId: string; from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return get<{ billByHours: boolean; hourlyRate: number | null; data: ShiftCandidateDto[] }>(
      `/api/invoices/shift-candidates?${qs.toString()}`,
    );
  },
  addInvoiceShifts: (id: string, shiftIds: string[]) =>
    post<InvoiceDetailDto>(`/api/invoices/${id}/shift-lines`, { shiftIds }),
  /** `reason` may only be left out when a missing rate is filled in. */
  editInvoiceShift: (
    id: string,
    lineId: string,
    body: { billedSeconds?: number; hourlyRate?: number; reason?: string },
  ) => patch<InvoiceDetailDto>(`/api/invoices/${id}/shift-lines/${lineId}`, body),
  removeInvoiceShift: (id: string, lineId: string) =>
    del<InvoiceDetailDto>(`/api/invoices/${id}/shift-lines/${lineId}`),

  invoicePdf: (id: string) => getBlob(`/api/invoices/${id}/invoice.pdf`),

  /**
   * Email the invoice with its PDF attached. Refused (409) unless it is
   * Approved & Locked with at least one consignment; 503 if the server has no
   * email settings; 502 with a readable reason if the mail server says no.
   */
  sendInvoice: (id: string, body: { to: string[]; cc?: string[]; message?: string }) =>
    post<InvoiceDetailDto>(`/api/invoices/${id}/send`, body),

  getFinanceSettings: () => get<FinanceSettingsDto>('/api/invoices/settings'),
  updateFinanceSettings: (body: Partial<FinanceSettingsDto>) =>
    put<FinanceSettingsDto>('/api/invoices/settings', body),
  createRateCard: (body: CreateRateCardPayload) => post<RateCardDto>('/api/rate-cards', body),
  updateRateCard: (id: string, body: UpdateRateCardPayload) =>
    patch<RateCardDto>(`/api/rate-cards/${id}`, body),
  /** 409 for the Generic card: it can only be deactivated. */
  deleteRateCard: (id: string) => del<void>(`/api/rate-cards/${id}`),
  /**
   * Admin. 409 when the customer already has an active card overlapping these
   * dates (the message names it); 400 for the Generic card.
   */
  addRateCardClient: (cardId: string, clientId: string) =>
    post<RateCardDto>(`/api/rate-cards/${cardId}/clients`, { clientId }),
  /** Admin. */
  removeRateCardClient: (cardId: string, clientId: string) =>
    del<RateCardDto>(`/api/rate-cards/${cardId}/clients/${clientId}`),
  /** A dry run. Reads only — nothing is stored, nothing is reserved. */
  quoteRateCard: (id: string, body: QuotePayload) =>
    post<RateCardQuoteDto>(`/api/rate-cards/${id}/quote`, body),

  listRouteRates: (id: string, params: { serviceLevelId?: string } = {}) => {
    const q = new URLSearchParams();
    if (params.serviceLevelId) q.set('serviceLevelId', params.serviceLevelId);
    const qs = q.toString();
    return get<RouteRateDto[]>(`/api/rate-cards/${id}/rates${qs ? `?${qs}` : ''}`);
  },
  /** Writes one cell of the grid whole; the five numbers are read together. */
  putRouteRate: (id: string, body: PutRouteRatePayload) =>
    put<RouteRateDto>(`/api/rate-cards/${id}/rates`, body),
  deleteRouteRate: (id: string, rateId: string) =>
    del<void>(`/api/rate-cards/${id}/rates/${rateId}`),

  /**
   * Additional services, added per service level. `listCardServices` is the catalogue as one
   * level sees it. The PUT replaces that level's whole list of added services
   * (empty removes all) and returns what is now added; removing a level drops
   * its additional services and its route rates.
   */
  listCardServices: (cardId: string, serviceLevelId: string) =>
    get<CardServiceDto[]>(
      `/api/rate-cards/${cardId}/services?serviceLevelId=${encodeURIComponent(serviceLevelId)}`,
    ),
  putCardServices: (cardId: string, payload: PutCardServicesPayload) =>
    put<CardLevelServiceDto[]>(`/api/rate-cards/${cardId}/services`, payload),
  removeCardServiceLevel: (cardId: string, serviceLevelId: string) =>
    del<void>(`/api/rate-cards/${cardId}/service-levels/${serviceLevelId}`),

  listAdditionalServices: (params: { includeInactive?: boolean } = {}) =>
    get<AdditionalServiceDto[]>(`/api/additional-services${params.includeInactive ? '?includeInactive=true' : ''}`),
  createAdditionalService: (body: CreateAdditionalServicePayload) =>
    post<AdditionalServiceDto>('/api/additional-services', body),
  updateAdditionalService: (id: string, body: UpdateAdditionalServicePayload) =>
    patch<AdditionalServiceDto>(`/api/additional-services/${id}`, body),
  deleteAdditionalService: (id: string) => del<void>(`/api/additional-services/${id}`),

  listFreightItems: (params: { includeInactive?: boolean } = {}) =>
    get<FreightItemDto[]>(`/api/freight-items${params.includeInactive ? '?includeInactive=true' : ''}`),
  createFreightItem: (body: CreateFreightItemPayload) =>
    post<FreightItemDto>('/api/freight-items', body),
  updateFreightItem: (id: string, body: UpdateFreightItemPayload) =>
    patch<FreightItemDto>(`/api/freight-items/${id}`, body),
  deleteFreightItem: (id: string) => del<void>(`/api/freight-items/${id}`),

  listServiceLevels: (params: { includeInactive?: boolean } = {}) =>
    get<ServiceLevelDto[]>(`/api/service-levels${params.includeInactive ? '?includeInactive=true' : ''}`),

  createServiceLevel: (payload: CreateServiceLevelPayload) =>
    post<ServiceLevelDto>('/api/service-levels', payload),

  updateServiceLevel: (id: string, payload: UpdateServiceLevelPayload) =>
    patch<ServiceLevelDto>(`/api/service-levels/${id}`, payload),

  deleteServiceLevel: (id: string) => del<void>(`/api/service-levels/${id}`),

  listConsignments: (params: Record<string, string | number | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    const q = qs.toString();
    return get<{ data: unknown[]; meta: PageMeta }>(`/api/consignments${q ? `?${q}` : ''}`);
  },

  getConsignment: (id: string) => get<ConsignmentDto>(`/api/consignments/${id}`),

  createConsignment: (payload: unknown) => post<ConsignmentDto>('/api/consignments', payload),

  /**
   * Bulk create from an Excel sheet; each row is a create payload, partial success.
   * One key per row, the same on every retry: a row already saved comes back as the order it made.
   */
  importConsignments: (rows: unknown[], keys: string[]) =>
    post<ImportConsignmentsResultDto>('/api/consignments/import', { rows, keys }),

  /**
   * Delivery pins found after the orders were created. Fills empty pins only; `skipped` already have one.
   * Nobody waits for it on screen, so a request that never answers would hold the pins behind it
   * unseen. It is given up after a minute, also when it is the session that hangs; sending it again is safe.
   */
  savePins: (
    pins: Array<{ id: string; pin: { lat: number; lng: number }; province?: string; postcode?: string }>,
  ) => {
    const limit = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('No answer from the server'));
        limit.abort();
      }, SAVE_PINS_LIMIT_MS);
    });
    const save = request<{ updated: string[]; skipped: string[] }>('/api/consignments/pins-bulk', {
      method: 'POST',
      body: JSON.stringify({ pins }),
      signal: limit.signal,
    });
    return Promise.race([save, tooLate]).finally(() => clearTimeout(timer));
  },

  /**
   * Works at any status. Once the order has started the payload must carry
   * `editReason` (3 to 500 characters), or the answer is 400 EDIT_REASON_REQUIRED.
   */
  updateConsignment: (id: string, payload: unknown) =>
    put<ConsignmentDto>(`/api/consignments/${id}`, payload),

  /**
   * Billable distance between two pins. Measures, stores nothing; the backend
   * shares a 1-hour cache with the measurement made on save.
   */
  previewDistance: (from: { lat: number; lng: number }, to: { lat: number; lng: number }) =>
    post<DistancePreviewDto>('/api/consignments/distance', { from, to }),

  changeStatus: (id: string, status: string, note?: string) =>
    patch<ConsignmentDto>(`/api/consignments/${id}/status`, { status, ...(note ? { note } : {}) }),

  assignDriver: (id: string, driverId: string) =>
    post<ConsignmentDto>(`/api/consignments/${id}/assign`, { driverId }),

  unassignDriver: (id: string) => del<ConsignmentDto>(`/api/consignments/${id}/assign`),

  /** The road line from one driver to this order's pickup. */
  driverRoute: (id: string, driverId: string) =>
    get<DriverRouteDto>(
      `/api/consignments/${id}/driver-route?${new URLSearchParams({ driverId })}`,
    ),

  /** Assignable drivers ranked by driving time to this order's pickup. */
  nearestDrivers: (
    id: string,
    params: { withinMinutes?: number; includeUnlocated?: 'true' | 'false' } = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
    const q = qs.toString();
    return get<NearestDriversResponse>(
      `/api/consignments/${id}/nearest-drivers${q ? `?${q}` : ''}`,
    );
  },

  getDriver: (id: string) => get<DriverDetailDto>(`/api/drivers/${id}`),

  /** Adds the driver AND their app login, with the email and password typed for them. */
  createDriver: (body: CreateDriverPayload) => post<DriverAccountDto>('/api/users/drivers', body),
  /** Sets a driver's app password. The server refuses a login that belongs to staff. */
  setDriverPassword: (id: string, body: SetDriverPasswordPayload) =>
    post<DriverAccountDto>(`/api/users/drivers/${id}/password`, body),
  /** At most 100 rows a request. Always answers 200: a refused row is in `failed`, by its position. */
  importDrivers: (rows: ImportDriverRow[]) =>
    post<ImportDriversResult>('/api/users/drivers/import', { rows }),

  updateDriver: (id: string, body: UpdateDriverPayload) =>
    patch<DriverDetailDto>(`/api/drivers/${id}`, body),

  driverDocuments: (id: string) => get<DriverDocumentsDto>(`/api/drivers/${id}/documents`),

  /** Multipart. `post` passes FormData straight through instead of JSON-encoding it. */
  uploadDriverDocument: (id: string, kind: DriverDocKind, file: File) => {
    const body = new FormData();
    body.append('file', file);
    return post<DriverDocumentsDto>(`/api/drivers/${id}/documents/${kind}`, body);
  },
  /** Removes a wrong upload; answers with the fresh links, like the upload. */
  deleteDriverDocument: (id: string, kind: DriverDocKind) =>
    del<DriverDocumentsDto>(`/api/drivers/${id}/documents/${kind}`),

  /** Roster rows with no login yet — the picker when creating a driver account. */
  listUnlinkedDrivers: () =>
    get<{ data: UnlinkedDriverDto[] }>('/api/users/unlinked-drivers'),

  listDrivers: (params: { q?: string; includeInactive?: string } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    const q = qs.toString();
    return get<{ data: DriverDto[] }>(`/api/drivers${q ? `?${q}` : ''}`);
  },

  /* ---------------------------------------------------------- routes */

  assignBulk: (consignmentIds: string[], driverId: string) =>
    post<BulkAssignResultDto>('/api/consignments/assign-bulk', { consignmentIds, driverId }),

  unassignBulk: (consignmentIds: string[]) =>
    post<BulkUnassignResultDto>('/api/consignments/unassign-bulk', { consignmentIds }),

  /** Dispatch only: any status, forward or back. Use useOverrideStatus, which splits a long list. */
  overrideStatus: (input: OverrideStatusInput) =>
    post<OverrideResultDto>('/api/consignments/override-status', input),

  /**
   * Assign and route in one step. 409 `ORDERS_CHANGED` names the orders in the way
   * (`refusedOrders` reads it), 409 `ROUTE_CHANGED` a route a colleague edited, 503
   * that Google could not plan it. Nothing is saved in any of those cases.
   */
  planRoute: (input: PlanRouteInput) => post<PlannedRouteDto>('/api/routes/plan', input),

  routesForDriver: (driverId: string) =>
    get<DriverRoutesDto>(`/api/routes/driver/${encodeURIComponent(driverId)}`),

  /**
   * Save a visiting order. `recalculate` asks the engine for a fresh road line and
   * `meetDeadlines` saves the choice; both belong to an applied suggestion only.
   */
  reorderRoute: (
    routeId: string,
    consignmentIds: string[],
    version: number,
    opts: { recalculate?: true; meetDeadlines?: boolean } = {},
  ) =>
    patch<PlannedRouteDto>(`/api/routes/${encodeURIComponent(routeId)}/sequence`, {
      consignmentIds,
      version,
      ...opts,
    }),

  /** Redraw the saved order on the road. Same shape as `reorderRoute`; a stale version is a 409. */
  recalculateRoute: (routeId: string, version: number) =>
    post<PlannedRouteDto>(`/api/routes/${encodeURIComponent(routeId)}/recalculate`, { version }),

  optimiseRoute: (routeId: string, meetDeadlines: boolean) =>
    post<RouteOptimiseDto>(`/api/routes/${encodeURIComponent(routeId)}/optimise`, { meetDeadlines }),

  /** The reason travels in the body, so it stays out of the address and the logs. */
  cancelRoute: (routeId: string, input: CancelRouteInput) =>
    request<CancelRouteResultDto>(`/api/routes/${encodeURIComponent(routeId)}`, {
      method: 'DELETE',
      body: JSON.stringify(input),
    }),

  /** Send one route to its driver, or send it again after a change. */
  sendRoute: (routeId: string) =>
    post<{ route: RouteDto }>(`/api/routes/${encodeURIComponent(routeId)}/send`, {}),

  /** Drop one stop from the plan. Same shape as `reorderRoute`; a stale version is a 409. */
  removeRouteStop: (routeId: string, consignmentId: string, version: number) =>
    del<RouteDto>(
      `/api/routes/${encodeURIComponent(routeId)}/stops/${encodeURIComponent(consignmentId)}?version=${version}`,
    ),

  /** Who am I — role and active flag come from our database, not the token. */
  /**
   * `timeZone` is the business's IANA zone (BUSINESS_TIME_ZONE on the server);
   * `labelsUseExternalId` whether a label's barcode holds the External ID.
   */
  me: () => get<{ user: MeDto; timeZone?: string; labelsUseExternalId?: boolean }>('/api/auth/me'),

  /** The signed-in person's own name, email or password. Use `updateOwn` of useAuth(), which keeps the session. */
  updateOwn: (payload: UpdateOwnPayload) => patch<{ user: UserDto }>('/api/users/me', payload),

  /* ---------------------------------------------------------------- users */
  // Every one of these is admin-only server-side. An operator gets a 403 even
  // if they reach the page. (The driver-login calls above are operator+.)

  listUsers: (params: { role?: string; q?: string; includeInactive?: string } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    const q = qs.toString();
    return get<{ data: UserDto[] }>(`/api/users${q ? `?${q}` : ''}`);
  },

  createUser: (payload: CreateUserPayload) => post<{ user: UserDto }>('/api/users', payload),

  updateUser: (id: string, payload: UpdateUserPayload) =>
    patch<{ user: UserDto }>(`/api/users/${id}`, payload),

  deleteUser: (id: string) => del<{ deleted: boolean; driverKept: boolean }>(`/api/users/${id}`),

  /**
   * Proof of delivery for one order, both legs.
   *
   * Returns `{ proof: [] }` with a 200 when nothing has been captured — an
   * empty result is a normal state here, not a 404. The `url`s are minted
   * fresh on every call and expire in minutes, so they cannot be cached.
   *
   * `earlier` are the proofs kept in history, newest first.
   */
  getPod: (id: string) =>
    get<{ proof: PodLegDto[]; earlier?: EarlierProofDto[] }>(`/api/consignments/${id}/pod`),

  /**
   * The order's release letter. Always 200 — `releaseLetterUrl` is null when
   * nothing has been attached, which is the normal case. The url is signed and
   * expires in minutes, so it cannot be cached.
   */
  /**
   * An order's paperwork and how it is configured. The urls are signed and expire
   * in minutes, so this is never served from cache.
   */
  orderDocuments: (id: string) => get<OrderDocumentsDto>(`/api/consignments/${id}/documents`),

  /** Multipart, field `file`. Replaces the file but keeps the flags and signatures. */
  uploadOrderDocument: (id: string, kind: OrderDocumentKind, file: File) => {
    const body = new FormData();
    body.append('file', file);
    return post<OrderDocumentsDto>(`/api/consignments/${id}/documents/${DOC_SLUGS[kind]}`, body);
  },

  /**
   * One or more flags. Omitted flags keep their stored value, and a sign flag
   * forces the matching show flag on, server-side.
   */
  setOrderDocumentFlags: (id: string, kind: OrderDocumentKind, flags: OrderDocFlags) =>
    patch<OrderDocumentsDto>(`/api/consignments/${id}/documents/${DOC_SLUGS[kind]}`, flags),

  deleteOrderDocument: (id: string, kind: OrderDocumentKind) =>
    del<OrderDocumentsDto>(`/api/consignments/${id}/documents/${DOC_SLUGS[kind]}`),

  /** @deprecated use `orderDocuments` — there are two kinds of document now. */
  releaseLetter: (id: string) => get<ReleaseLetterDto>(`/api/consignments/${id}/release-letter`),

  /** Multipart. Replaces whatever was there; the server sniffs the real bytes. */
  uploadReleaseLetter: (id: string, file: File) => {
    const body = new FormData();
    body.append('file', file);
    return post<ReleaseLetterDto>(`/api/consignments/${id}/release-letter`, body);
  },

  deleteReleaseLetter: (id: string) =>
    del<ReleaseLetterDto>(`/api/consignments/${id}/release-letter`),

  /**
   * The printable paperwork, as two separate PDFs — one set of 4x6 labels, one
   * two-up A4 docket. They print on different machines, so they are never one
   * combined file.
   */
  labelPdf: (id: string) => getBlob(`/api/consignments/${id}/label.pdf`),
  docketPdf: (id: string) => getBlob(`/api/consignments/${id}/docket.pdf`),
  /** Every piece label of a route, in stop order, as one PDF. By route: hundreds of ids do not fit in an address. */
  routeLabelsPdf: (routeId: string) =>
    getBlob('/api/consignments/labels.pdf?' + new URLSearchParams({ routeId })),
  /**
   * The proof report. 409 until the order is delivered, which is why the console
   * only offers it on a delivered order.
   */
  podReportPdf: (id: string) => getBlob(`/api/consignments/${id}/pod-report.pdf`),

  /**
   * Newest position per driver. The backend only looks back 60 minutes, so a
   * driver who stopped reporting simply is not in the response — absence is the
   * "no location yet" signal, not an error.
   */
  driverLatest: () => get<{ data: DriverLatestDto[] }>('/api/drivers/locations/latest'),

  /* ------------------------------------------------------ customer shifts */
  /** Everything open now, for every screen that shows it. Also what drivers did lately. */
  shiftsLive: async () => (await get<{ data: ShiftsLiveDto }>('/api/customer-shifts/live')).data,
  shiftHistory: (params: ShiftHistoryParams = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, String(v));
    const s = qs.toString();
    return get<{ data: ShiftDto[]; nextCursor: string | null }>(
      `/api/customer-shifts${s ? `?${s}` : ''}`,
    );
  },
  getShift: async (id: string) =>
    (await get<{ data: ShiftDetailDto }>(`/api/customer-shifts/${id}`)).data,
  /** Customers billed by the hour. */
  shiftCustomers: async () =>
    (await get<{ data: Array<{ id: string; name: string }> }>('/api/customer-shifts/customers')).data,

  askForShift: (body: {
    clientId: string;
    driverId: string;
    plannedStartAt?: string;
    note?: string;
  }) => post<ShiftAnswer>('/api/customer-shifts/ask', body),
  /** Without `endedAt` the shift is running now. */
  addShiftByHand: (body: {
    clientId: string;
    driverId: string;
    startedAt: string;
    endedAt?: string;
    breakSeconds?: number;
    reason: string;
  }) => post<ShiftAnswer>('/api/customer-shifts/manual', body),
  approveShift: (id: string) => post<ShiftAnswer>(`/api/customer-shifts/${id}/approve`),
  refuseShift: (id: string, reason: string) =>
    post<ShiftAnswer>(`/api/customer-shifts/${id}/refuse`, { reason }),
  /** The reason is required once the shift was started. */
  cancelShift: (id: string, reason?: string) =>
    post<ShiftAnswer>(`/api/customer-shifts/${id}/cancel`, reason ? { reason } : {}),
  remindShift: (id: string) => post<ShiftAnswer>(`/api/customer-shifts/${id}/remind`),
  /** `at` left out means now. */
  startShift: (id: string, body: { at?: string; reason: string }) =>
    post<ShiftAnswer>(`/api/customer-shifts/${id}/start`, body),
  endShift: (
    id: string,
    body: { at?: string; breakSeconds?: number; reason: string; version: number },
  ) =>
    post<ShiftAnswer>(`/api/customer-shifts/${id}/end`, body),
  correctShift: (
    id: string,
    body: {
      startedAt?: string;
      endedAt?: string;
      breakSeconds?: number;
      reason: string;
      version: number;
    },
  ) => post<ShiftAnswer>(`/api/customer-shifts/${id}/correct`, body),
  reopenShift: (id: string, reason: string) =>
    post<ShiftAnswer>(`/api/customer-shifts/${id}/reopen`, { reason }),
  resolveShiftIssue: (id: string, body: { resolution?: string; version: number }) =>
    post<ShiftAnswer>(`/api/customer-shifts/${id}/resolve-issue`, body),

  /** Every card of the dashboard in one answer. */
  dashboard: () => get<DashboardDto>('/api/dashboard'),
  /** The signed-in person's own card layout. */
  dashboardLayout: () => get<DashboardLayoutDto>('/api/dashboard/layout'),
  saveDashboardLayout: (widgets: DashboardWidget[] | null) =>
    put<DashboardLayoutDto>('/api/dashboard/layout', { widgets }),
  /** One driver's last known position, any age (null if they never reported). */
  driverLastPosition: (driverId: string) =>
    get<{ data: DriverLatestDto | null }>(`/api/drivers/${driverId}/last-position`),

  /* --- chat ------------------------------------------------------- */

  chatDirectory: (q?: string) => {
    const qs = new URLSearchParams();
    if (q) qs.set('q', q);
    const s = qs.toString();
    return get<{ data: ChatParticipantDto[] }>(`/api/chat/directory${s ? `?${s}` : ''}`);
  },

  listChatConversations: () => get<ChatConversationsResponse>('/api/chat/conversations'),

  /** Idempotent: 201 when it is minted, 200 when it already existed. */
  openDirectConversation: (userId: string) =>
    post<ChatConversationDto>('/api/chat/conversations/direct', { userId }),

  /** The chat of one order, created on first open. Asking again is safe: that is how an open one refreshes. */
  openOrderChat: (consignmentId: string) =>
    post<ChatConversationDto>(`/api/consignments/${consignmentId}/chat`),

  // Operator alerts. Both lists are read through normalizeAlerts / normalizeUpdates,
  // so an unexpected body (old server, test stub) reads as "nothing".
  getAlerts: () => get<unknown>('/api/alerts'),
  /** Today's completed pickups and deliveries, and order chats with unread driver messages. */
  getAlertUpdates: () => get<unknown>('/api/alerts/updates'),
  claimAlert: (id: string) => post<{ data: AlertDto }>(`/api/alerts/${id}/claim`),
  snoozeAlert: (id: string, minutes: 15 | 30 | 60) =>
    post<{ data: AlertDto }>(`/api/alerts/${id}/snooze`, { minutes }),
  dismissAlert: (id: string, reason: string) =>
    post<{ data: AlertDto }>(`/api/alerts/${id}/dismiss`, { reason }),
  checkAlerts: () => post<{ data: { ran: boolean } }>('/api/alerts/check'),
  getAlertEvents: (consignmentId: string) =>
    get<{ data: AlertEventDto[] }>(`/api/alerts/consignment/${consignmentId}/events`),

  createChatSpace: (payload: { name: string; description?: string; userIds?: string[] }) =>
    post<ChatConversationDto>('/api/chat/conversations/spaces', payload),

  getChatConversation: (id: string) => get<ChatConversationDto>(`/api/chat/conversations/${id}`),

  updateChatSpace: (id: string, payload: { name?: string; description?: string | null }) =>
    patch<ChatConversationDto>(`/api/chat/conversations/${id}`, payload),

  listChatMessages: (id: string, params: { limit?: number; before?: string; after?: string } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    const s = qs.toString();
    return get<ChatMessagesPage>(`/api/chat/conversations/${id}/messages${s ? `?${s}` : ''}`);
  },

  sendChatMessage: (id: string, payload: { body: string; clientMessageId: string }) =>
    post<ChatMessageDto>(`/api/chat/conversations/${id}/messages`, payload),

  sendChatAttachment: (id: string, form: FormData) =>
    post<ChatMessageDto>(`/api/chat/conversations/${id}/attachments`, form),

  getChatAttachment: (id: string, messageId: string) =>
    get<ChatAttachmentLinksDto>(
      `/api/chat/conversations/${id}/messages/${messageId}/attachment`,
    ),

  addChatMembers: (id: string, userIds: string[]) =>
    post<ChatConversationDto>(`/api/chat/conversations/${id}/members`, { userIds }),

  removeChatMember: (id: string, userId: string) =>
    del<ChatConversationDto>(`/api/chat/conversations/${id}/members/${userId}`),

  leaveChatConversation: (id: string) =>
    post<{ left: boolean }>(`/api/chat/conversations/${id}/leave`),

  markChatRead: (id: string, lastMessageId: string) =>
    post<{ lastReadAt: string }>(`/api/chat/conversations/${id}/read`, { lastMessageId }),

  /* --- dispatch map ----------------------------------------------- */

  /**
   * Deliberately does NOT take `tab`. Counts come back for all three tabs, so
   * filtering by tab server-side would return one tab's rows beside every
   * tab's badges. Tab is view state and is applied client-side.
   */
  mapPins: (params: { clientId?: string; completedSince?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    const s = qs.toString();
    return get<MapPinsResponse>(`/api/map/pins${s ? `?${s}` : ''}`);
  },

  mapDrivers: () => get<{ data: MapDriverDto[] }>('/api/map/drivers'),

  /* ------------------------------------------------------------- quotes */
  // Operator+ everywhere. Drivers never see a price.

  /** Prices a draft and stores nothing. */
  calculateQuote: (body: CalculateQuotePayload) => post<QuoteCalcDto>('/api/quotes/calculate', body),
  /** A quick quote (no order). With `ref`, the next version of that quick quote. */
  saveQuickQuote: (body: SaveQuickQuotePayload) => post<QuoteDetailDto>('/api/quotes', body),
  getQuote: (id: string) => get<QuoteDetailDto>(`/api/quotes/${id}`),

  getOrderQuotes: (consignmentId: string) =>
    get<OrderQuotesDto>(`/api/consignments/${consignmentId}/quotes`),
  saveOrderQuote: (consignmentId: string, body: SaveOrderQuotePayload) =>
    post<OrderQuotesDto>(`/api/consignments/${consignmentId}/quotes`, body),

  /* ------------------------------------------------------ quote reports */
  // Business-day ranges (YYYY-MM-DD, inclusive); omitted → the last 30 days.

  listSavedQuotes: (p: SavedQuotesParams = {}) =>
    get<SavedQuotesPageDto>(`/api/quote-reports/saved${queryOf(p)}`),
  quoteReportChanges: (p: ReportRange & { groupBy: QuoteChangesGroupBy }) =>
    get<QuoteChangesDto>(`/api/quote-reports/changes${queryOf(p)}`),
  quoteReportGaps: (p: ReportRange = {}) =>
    get<QuoteGapsDto>(`/api/quote-reports/gaps${queryOf(p)}`),
  quoteReportVsInvoice: (p: ReportRange & { clientId?: string } = {}) =>
    get<QuoteVsInvoiceDto>(`/api/quote-reports/vs-invoice${queryOf(p)}`),

  /* ---------------------------------------------------- customer picker */

  /** Phone (any formatting), name, contact, code prefix or email. At least 2 characters. */
  searchClients: async (q: string) =>
    (await get<{ rows: ClientSearchDto[] }>(`/api/clients/search?q=${encodeURIComponent(q)}`)).rows,
  /** Operator quick-create; the server generates the code. 409 on a duplicate phone or name. */
  quickCreateClient: (body: QuickClientPayload) => post<QuickClientDto>('/api/clients/quick', body),

  /* ------------------------------------------------ invoice price source */

  /** Admin only: charge one row of a quoted job from the rate card or the quote. */
  setInvoiceLinePriceSource: (
    id: string,
    lineId: string,
    body: { key: string; source: 'CARD' | 'QUOTE' },
  ) => post<InvoiceDetailDto>(`/api/invoices/${id}/lines/${lineId}/price-source`, body),
  /**
   * Admin only: price one job from a chosen saved version of its quote, or
   * `null` for the rate card alone. Kept on the line, so Reprice honours it.
   */
  setInvoiceLineQuote: (id: string, lineId: string, quoteId: string | null) =>
    post<InvoiceDetailDto>(`/api/invoices/${id}/lines/${lineId}/quote`, { quoteId }),
  /**
   * Admin only: reprice every job from the rate card as if it had no quote.
   * A job the card cannot price is skipped, left as it was, and listed.
   */
  applyInvoiceCardPrices: (id: string) =>
    post<UseCardPricesDto>(`/api/invoices/${id}/use-card-price`),
  /** The job's price history: quotes saved for it and every switch. */
  invoiceLinePriceLog: async (id: string, lineId: string) =>
    (await get<{ rows: PriceLogDto[] }>(`/api/invoices/${id}/lines/${lineId}/price-log`)).rows,

  /* ------------------------------------------------------------- ops log */
  // Operator+ only; a driver gets 403. No edit or delete: entries are closed
  // out (resolve / withdraw / retract), each with a reason, never rewritten.

  /** The order's notes, newest first, with a summary over all of them. 404 for an unknown order. */
  listOpsNotes: (id: string, filter?: OpsNotesFilter) =>
    get<OpsNotesResponseDto>(
      `/api/consignments/${encodeURIComponent(id)}/notes${queryOf({ filter })}`,
    ),
  /** 409 CANCELLATION_ON_FILE when a cancellation already stands; 409 ORDER_DELIVERED for one on a delivered order. */
  addOpsNote: async (id: string, input: CreateOpsNoteInput) =>
    (await post<{ data: OpsNoteDto }>(`/api/consignments/${encodeURIComponent(id)}/notes`, input))
      .data,
  /** Mark an open action done. 409 if it is not open (the message names who closed it). */
  resolveOpsNote: async (id: string, noteId: string, resolution: string) =>
    (
      await post<{ data: OpsNoteDto }>(
        `/api/consignments/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}/resolve`,
        { resolution },
      )
    ).data,
  /** "Reinstate": withdraw a standing cancellation. 409 if it no longer stands. */
  withdrawOpsNote: async (id: string, noteId: string, reason: string) =>
    (
      await post<{ data: OpsNoteDto }>(
        `/api/consignments/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}/withdraw`,
        { reason },
      )
    ).data,
  /** Admin any time; the author within 15 minutes (else 403). 409 if already retracted. */
  retractOpsNote: async (id: string, noteId: string, reason: string) =>
    (
      await post<{ data: OpsNoteDto }>(
        `/api/consignments/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}/retract`,
        { reason },
      )
    ).data,
};


/* --- catalogues ----------------------------------------------------------
 * Additional services and freight items are flat admin-managed lists, the same
 * shape as service levels. The rate plan is what attaches a price to them, so
 * no rate lives on the entry itself.
 */
/**
 * How a charge reaches a job. `MANUAL` is ticked by an operator; `AFTER_HOURS`
 * is applied by the system from the job's own time and is never offered as a
 * tick box. There is exactly one of the latter.
 */
export type ServiceTriggerDto = 'MANUAL' | 'AFTER_HOURS';

/**
 * The AFTER-HOURS range itself, as "HH:MM" — the times the charge applies, not
 * working hours. A range may cross midnight (22:00–08:00): its start is after
 * hours, its end is not. Each range is both ends or neither. `weekendAllDay`
 * makes all of Saturday and Sunday after hours, and the weekend range is then empty.
 */
export interface AfterHoursDto {
  weekdayFrom: string | null;
  weekdayTo: string | null;
  weekendFrom: string | null;
  weekendTo: string | null;
  weekendAllDay: boolean;
}

export interface AdditionalServiceDto {
  id: string;
  name: string;
  active: boolean;
  sortOrder: number;
  /** What the charge is normally worth. Null means it must be priced per card. */
  defaultRate: number | null;
  trigger: ServiceTriggerDto;
  /** Always present; every field is null/false on a charge an operator ticks. */
  hours: AfterHoursDto;
  createdAt: string;
  updatedAt: string;
}
export interface CreateAdditionalServicePayload {
  name: string;
  sortOrder?: number;
  defaultRate?: number | null;
}
export interface UpdateAdditionalServicePayload {
  name?: string;
  sortOrder?: number;
  active?: boolean;
  defaultRate?: number | null;
  /** Rejected on a MANUAL charge; null clears both ranges. */
  hours?: AfterHoursDto | null;
}

/**
 * One additional service as a rate card sees it: the catalogue price, this
 * card's override if it has one, and what the customer actually pays.
 */
export interface CardServiceDto {
  id: string;
  name: string;
  defaultRate: number | null;
  /** `AFTER_HOURS` charges are applied by the system, never ticked by hand. */
  trigger: ServiceTriggerDto;
  /** Null when this card charges the catalogue price. */
  override: { rate: number | null } | null;
  /** The override where there is one, the catalogue default where there is not. */
  effective: { rate: number | null };
}

/**
 * One additional service added to one service level on a rate card. Only
 * services added here are charged on that level.
 */
export interface CardLevelServiceDto {
  id: string;
  serviceLevelId: string;
  additionalService: {
    id: string;
    name: string;
    trigger: ServiceTriggerDto;
    defaultRate: number | null;
    /** The standard after-hours times. */
    hours: AfterHoursDto;
  };
  rate: number;
  /**
   * This level's own after-hours times — only on the After Hour Charge.
   * Null means the standard times apply.
   */
  hours: AfterHoursDto | null;
}

/**
 * One service level's added services, replaced wholesale: anything not listed
 * is removed, and an empty array removes them all. `hours` is only meaningful
 * on the After Hour Charge; null or omitted means the standard times.
 */
export interface PutCardServicesPayload {
  serviceLevelId: string;
  services: Array<{ additionalServiceId: string; rate: number; hours?: AfterHoursDto | null }>;
}

export interface FreightItemDto {
  id: string;
  name: string;
  active: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}
export interface CreateFreightItemPayload {
  name: string;
  sortOrder?: number;
}
export interface UpdateFreightItemPayload {
  name?: string;
  sortOrder?: number;
  active?: boolean;
}

/* --- rate plans ----------------------------------------------------------
 * A plan is one client's price list. The base-rate fields are the first tab:
 * baseRate covers includedKm, and each further blockKm costs blockRate. The
 * editor pins blockKm to 1, so it is a per-km rate in practice. Blocks
 * are charged whole. One plan per client may be active at a time.
 */
export type ZoneCodeType = 'FSA' | 'FULL';
/** Typed into the box by hand, or produced by drawing a shape on the map. */
export type ZoneCodeSource = 'TYPED' | 'MAP';

export interface ZoneListDto {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  zoneCount: number;
  codeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ZoneDto {
  id: string;
  zoneListId: string;
  name: string;
  shortName: string | null;
  active: boolean;
  codeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ZoneListDetailDto extends ZoneListDto {
  zones: ZoneDto[];
}

export interface ZoneCodeDto {
  id: string;
  code: string;
  codeType: ZoneCodeType;
  source: ZoneCodeSource;
}

/** GeoJSON geometry only — what Leaflet's `toGeoJSON().geometry` gives you. */
export interface ZoneGeoJson {
  type: 'Polygon' | 'MultiPolygon';
  coordinates: unknown[];
}

export interface ZoneShapeDto {
  geojson: ZoneGeoJson;
  updatedAt: string;
}

export interface ZoneDetailDto extends ZoneDto {
  codes: ZoneCodeDto[];
  shape: ZoneShapeDto | null;
}

/** A code another zone of the same list already holds. Saving is blocked on these. */
export interface ZoneCodeConflictDto {
  code: string;
  zoneId: string;
  zoneName: string;
}

export interface ZoneCodePreviewDto {
  valid: Array<{ code: string; codeType: ZoneCodeType }>;
  invalid: string[];
  duplicates: string[];
  conflicts: ZoneCodeConflictDto[];
  savable: number;
}

export interface ZoneCodeSaveDto extends ZoneCodePreviewDto {
  codes: ZoneCodeDto[];
}

/*
 * Drawing a shape returns FSAs, not six-character codes: the free StatCan
 * boundary file describes FSAs only. `partial` is offered unticked because
 * narrowing a clipped FSA needs Canada Post's licensed point data — taking the
 * whole thing would claim streets nobody drew.
 */
export interface ZoneShapePreviewDto {
  /** `part` is which drawn area caught the code, numbered from 1. */
  inside: Array<{ code: string; coveragePct: number; part: number }>;
  partial: Array<{ code: string; coveragePct: number; part: number }>;
  conflicts: ZoneCodeConflictDto[];
}

export interface ZoneShapeSaveDto {
  shape: ZoneShapeDto;
  codes: ZoneCodeDto[];
}

/* --- rate cards ---------------------------------------------------------- */

/* ------------------------------------------------------------------ invoices */

/** What a customer can be charged on top of the freight, priced for them. */
export interface ClientServiceDto {
  id: string;
  name: string;
  /** Their rate-card price when they have one, else the catalogue's. */
  rate: number;
  /** True when this customer has negotiated away from the standard price. */
  override: boolean;
}

export interface ClientServicesDto {
  rateCard: { id: string; name: string } | null;
  /** Why the list is empty. Null when it is not. */
  problem: string | null;
  services: ClientServiceDto[];
  /** Service levels this customer's card prices. No price: that needs the zone and freight. */
  serviceLevels: Array<{ id: string; name: string }>;
}

export type InvoiceStatusDto = 'OPEN' | 'CLOSED' | 'APPROVED';

/**
 * What a price row *is*, as opposed to what it is called. The UI keys off this
 * rather than the label, so a renamed levy still renders as a levy and still
 * refuses to be edited.
 */
export type PriceLineKindDto =
  | 'BASE'
  | 'DISTANCE'
  | 'WAITING'
  | 'SERVICE'
  | 'LEVY'
  | 'TAX'
  | 'MANUAL';

export interface InvoicePriceLineDto {
  id: string;
  kind: PriceLineKindDto;
  key: string;
  label: string;
  detail: string | null;
  amount: number;
  sortOrder: number;
  /**
   * Rows whose amount can be typed over, the After Hours charge included even
   * when the system added it. Levy and tax amounts are computed and never typed
   * over; only their rates are edited.
   */
  editable: boolean;
  /** Quoted jobs only: the row's rate-card price; null when the card had none (or not quoted). */
  cardAmount: number | null;
  /** Quoted jobs only: the row's price from the saved quote. */
  quotedAmount: number | null;
  /** Which side this row is charged from; null for a hand-edited row or a job with no quote. */
  source: 'CARD' | 'QUOTE' | null;
  /** The quote's typed reason for differing from the card, and who gave it. */
  reason: string | null;
  reasonBy: string | null;
}

export interface InvoicedPartyDto {
  name: string;
  line1: string;
  city: string;
  province: string | null;
  postcode: string | null;
}

/** The rate card that priced an invoice line or candidate job. */
export interface InvoiceRateCardRefDto {
  id: string;
  name: string;
  isGeneric: boolean;
}

/** The distance and waiting terms one side (card or quote) of a line was priced on. */
export interface RateTermsDto {
  freeKm: number | null;
  ratePerKm: number | null;
  freeWaitMinutes: number | null;
  waitRatePerMinute: number | null;
}

/**
 * Retyped terms for one side of a line; all four are required. Bounds: freeKm
 * 0–10000, ratePerKm 0–1000, freeWaitMinutes an integer 0–1440,
 * waitRatePerMinute 0–100.
 */
export interface RateTermsInput {
  freeKm: number;
  ratePerKm: number;
  freeWaitMinutes: number;
  waitRatePerMinute: number;
}

/** What an invoice line's additional services could be charged at. */
export interface InvoiceLineServiceOptionsDto {
  rateCard: InvoiceRateCardRefDto | null;
  services: Array<{
    id: string;
    name: string;
    rate: number;
    /** Where the rate comes from: this card, the Generic card, or the standard price. */
    source: 'CARD' | 'GENERIC' | 'STANDARD';
    /** Already ticked on the job. */
    onJob: boolean;
  }>;
}

export interface InvoiceLineDto {
  id: string;
  consignment: {
    id: string;
    orderNo: string;
    clientReference: string | null;
    status: string;
    deliveredAt: string | null;
    pickedUpAt: string | null;
    date: string;
    sender: InvoicedPartyDto;
    receiver: InvoicedPartyDto;
    qty: number;
    weightLb: number;
    items: Array<{ qty: number; description: string; weightLb: number | null }>;
    /** The order's service level, or null when none was chosen. */
    serviceLevel: { id: string; name: string } | null;
  };
  rateCardId: string | null;
  /** The card recorded for this line: the one that priced it (may be Generic), or the customer's card when no card could. */
  rateCard: InvoiceRateCardRefDto | null;
  /** True only when `rateCard` actually priced the job. */
  rateCardPriced: boolean;
  /** Why `rateCard` priced nothing (e.g. "Apple Express has no rate for Car - Generic"), else null. */
  rateCardProblem: string | null;
  /** True when the card that would price this job today differs from the one on the line. */
  cardChanged: boolean;
  /** The distance and waiting terms each side was priced on; `quote` only on quoted jobs. */
  rateTerms: { card: RateTermsDto | null; quote: RateTermsDto | null };
  levyPct: number;
  /** The tax rate this line is charged at: typed for it, else the invoice's. */
  taxPct: number;
  /** True when an admin chose the rate card over every quote for this job. */
  cardOnly: boolean;
  /** The quote version an admin picked to price it; null means the current one. */
  pickedQuoteId: string | null;
  distanceKm: number | null;
  /** Pickup + delivery wait combined, frozen on the line. */
  waitMinutes: number | null;
  /** Each stop's share of `waitMinutes`. */
  pickupWaitMinutes: number | null;
  deliveryWaitMinutes: number | null;
  /** The card's free allowance against the combined wait. */
  freeWaitMinutes: number | null;
  /** What was billed: combined wait minus the free allowance, never below zero. */
  chargedWaitMinutes: number | null;
  baseAmount: number;
  serviceAmount: number;
  levyAmount: number;
  taxAmount: number;
  grandTotal: number;
  ratingNotes: string | null;
  /** True once someone overrode an amount. Reprice clears it. */
  edited: boolean;
  /** CARD for every job not priced from a saved quote. */
  priceSource: 'CARD' | 'QUOTE';
  /** The saved quote this job was priced against, if any. */
  quote: {
    id: string;
    ref: string;
    version: number;
    createdAt: string;
    createdBy: string;
    /** The quote's discount % on its total after tax. Missing → 0. */
    discountPct?: number;
  } | null;
  /** Why the saved quote was not used (another customer or service level). */
  quoteNote: string | null;
  cardLevyPct: number | null;
  quotedLevyPct: number | null;
  cardGrandTotal: number | null;
  quotedGrandTotal: number | null;
  priceLines: InvoicePriceLineDto[];
}

/** A Bill To for one invoice (a cash sale, or "bill head office this time"). */
export interface BillToOverrideDto {
  name: string;
  line1: string | null;
  line2: string | null;
  city: string | null;
  province: string | null;
  postcode: string | null;
  /** Pre-fills To when sending, instead of the customer's main email. */
  email: string | null;
}

export interface InvoiceDto {
  id: string;
  number: string;
  client: ClientDto;
  /** `email` is the customer's saved address; it pre-fills Send invoice. */
  billTo: {
    name: string;
    /** The customer's main email: the default To. */
    email: string | null;
    /** The customer's saved Cc list. */
    ccEmails: string[];
    line1: string | null;
    line2: string | null;
    cityLine: string;
  };
  /** Typed for this invoice only; null when the customer's saved details print. */
  billToOverride: BillToOverrideDto | null;
  invoiceDate: string;
  dueDate: string;
  status: InvoiceStatusDto;
  currency: string;
  taxPct: number;
  baseTotal: number;
  serviceTotal: number;
  levyTotal: number;
  /** Driver shifts billed by the hour, before tax. */
  shiftTotal: number;
  taxTotal: number;
  /** The amount payable: after tax and after the invoice discount. */
  grandTotal: number;
  /** Invoice-level discount % on the total after tax. Missing → 0. */
  discountPct?: number;
  discountAmount?: number;
  /** The total after tax, before the discount. */
  totalBeforeDiscount?: number;
  notes: string | null;
  createdAt: string;
  createdBy: { id: string; email: string } | null;
  approvedBy: { id: string; email: string } | null;
  approvedAt: string | null;
  consignmentCount: number;
  shiftCount: number;
  /** Quoted prices changed from the rate card with a reason (hand edits not counted). */
  priceChangeCount: number;
}

/** One email of an invoice, as the server recorded it after it was accepted. */
export interface InvoiceSendDto {
  id: string;
  to: string[];
  cc: string[];
  sentAt: string;
  /** Email of the operator who sent it. */
  sentBy: string;
}

/** What an admin checks before billing a shift: who allowed it, and was anything wrong. */
interface ShiftBackgroundDto {
  origin: ShiftOriginDto;
  approvedBy: string | null;
  /** What the phone said. Differs from the used times after a correction. */
  startTappedAt: string | null;
  endTappedAt: string | null;
  correction: { at: string; by: string | null; reason: string | null } | null;
  issue: {
    at: string;
    from: 'DRIVER' | 'SYSTEM' | null;
    text: string | null;
    resolvedAt: string | null;
    resolvedBy: string | null;
    resolution: string | null;
  } | null;
}

interface ShiftHoursDto {
  driver: { id: string; name: string };
  startedAt: string;
  endedAt: string;
  startPoint: { lat: number; lng: number } | null;
  endPoint: { lat: number; lng: number } | null;
  workedSeconds: number;
  breakSeconds: number;
  billedSeconds: number;
  amount: number;
}

/** An ended shift that no invoice has yet. */
export interface ShiftCandidateDto extends ShiftBackgroundDto, ShiftHoursDto {
  id: string;
}

export interface InvoiceShiftLineDto extends ShiftBackgroundDto, ShiftHoursDto {
  id: string;
  shiftId: string;
  /** Null until somebody types it; the invoice cannot be approved before. */
  hourlyRate: number | null;
  taxPct: number;
  taxAmount: number;
  grandTotal: number;
  /** The billed hours or the rate were changed by hand. */
  edit: { at: string; by: string | null; reason: string | null } | null;
}

export interface InvoiceDetailDto extends InvoiceDto {
  lines: InvoiceLineDto[];
  shiftLines: InvoiceShiftLineDto[];
  /** Every send, newest first. Empty until the invoice has been emailed. */
  sends: InvoiceSendDto[];
  /** One entry per distinct levy rate, which is how the PDF prints them. */
  levyBreakdown: Array<{ pct: number; amount: number; label: string }>;
  /** How much of this invoice came from saved quotes. */
  quoteSummary: {
    quotedJobs: number;
    changedPrices: number;
    deltaVsCard: number;
    jobsWithoutCardPrice: number;
    mismatchedQuotes: number;
  };
  totalQty: number;
  totalWeightLb: number;
}

/** A candidate job, priced but not committed to anything. */
export interface InvoiceableJobDto {
  consignmentId: string;
  orderNo: string;
  ok: boolean;
  /** Why it cannot be priced. Listed anyway, so nothing vanishes silently. */
  problem: string | null;
  /** Null with `ok: true` means no rate card: it goes on at $0, priced by hand. */
  rateCardId: string | null;
  /** The card that priced this job (may be the Generic card), or null when none did. */
  rateCard: InvoiceRateCardRefDto | null;
  clientReference: string | null;
  deliveredAt: string | null;
  senderName: string;
  receiverName: string;
  receiverCity: string;
  qty: number;
  weightLb: number;
  pickupWaitMinutes: number | null;
  deliveryWaitMinutes: number | null;
  levyPct: number;
  distanceKm: number | null;
  /** Pickup + delivery wait combined. */
  waitMinutes: number | null;
  freeWaitMinutes: number | null;
  chargedWaitMinutes: number | null;
  baseAmount: number;
  serviceAmount: number;
  levyAmount: number;
  taxAmount: number;
  grandTotal: number;
  warnings: string[];
  /** Present only when the job has a current saved quote. */
  priceSource?: 'CARD' | 'QUOTE';
  /** Why the saved quote was not used (another customer or service level). */
  quoteNote?: string | null;
  cardGrandTotal?: number | null;
}

/** A job that could be invoiced, listed without a price. */
export type InvoiceCandidateDto = Pick<
  InvoiceableJobDto,
  | 'consignmentId'
  | 'orderNo'
  | 'clientReference'
  | 'deliveredAt'
  | 'senderName'
  | 'receiverName'
  | 'receiverCity'
  | 'qty'
  | 'weightLb'
  | 'pickupWaitMinutes'
  | 'deliveryWaitMinutes'
>;

export interface InvoiceCandidatesDto {
  client: { id: string; name: string; code: string; taxExempt: boolean };
  jobs: InvoiceCandidateDto[];
  /** More than `limit` matched; the oldest `limit` are listed. */
  truncated: boolean;
  limit: number;
}

export interface PriceInvoiceJobsDto {
  taxPct: number;
  jobs: InvoiceableJobDto[];
  /** Asked-for ids that are no longer invoiceable (billed meanwhile, not delivered…). */
  unavailable: string[];
}

export interface InvoicePreviewDto {
  client: { id: string; name: string; code: string; taxExempt: boolean };
  taxPct: number;
  jobs: InvoiceableJobDto[];
  totals: {
    count: number;
    baseTotal: number;
    serviceTotal: number;
    levyTotal: number;
    taxTotal: number;
    grandTotal: number;
  };
}

export interface FinanceSettingsDto {
  taxPct: number;
  invoicePrefix: string;
  invoiceNextNumber: number;
}

export interface EditInvoiceLinePayload {
  baseAmount?: number;
  distanceAmount?: number;
  waitingAmount?: number;
  /**
   * Corrections to individual service charges, keyed by the price line's key.
   * Charges an operator ticked are accepted, and so is the After Hours charge
   * even when the system added it from the clock; any other row is refused
   * rather than silently ignored.
   */
  serviceAmounts?: Array<{ key: string; amount: number }>;
  /** Replaces every manual line, so removing one is expressible. */
  manualLines?: Array<{ label: string; amount: number }>;
  /** Rates only: the levy and tax amounts are always computed from them. */
  levyPct?: number;
  /** This line's tax rate; Reprice puts the invoice's back. */
  taxPct?: number;
  /**
   * Retyped distance/waiting terms, per side, all four numbers together. The
   * server recomputes that side's Distance and Waiting from them (terms win over
   * `distanceAmount` / `waitingAmount` in the same body); Reprice resets them.
   */
  rateTerms?: { card?: RateTermsInput; quote?: RateTermsInput };
}

export interface UseCardPricesDto {
  invoice: InvoiceDetailDto;
  /** Jobs repriced from the rate card. */
  priced: number;
  /** Jobs the card could not price, left unchanged. */
  skipped: Array<{ lineId: string; orderNo: string; reason: string }>;
}

export interface RateCardDto {
  id: string;
  name: string;
  /** Every customer this card prices. Always empty on the Generic card. */
  clients: Array<{ id: string; name: string; code: string }>;
  /** Null until a zone list is chosen; rates cannot be written before then. */
  zoneList: { id: string; name: string } | null;
  /** The one fallback card. It has no customers and cannot be deleted. */
  isGeneric: boolean;
  revision: number;
  /** ISO dates. Two active cards for one customer may not overlap. */
  validFrom: string;
  validTo: string;
  currency: string;
  active: boolean;
  memo: string | null;
  /** A percentage, 50 meaning 50%. Charged on the base price, never on additional services. */
  levyPct: number;
  rateCount: number;
  createdAt: string;
  updatedAt: string;
}

/** The five numbers for one destination. Where a job starts does not price it. */
export interface RouteRateDto {
  id: string;
  serviceLevel: { id: string; name: string };
  toZone: { id: string; name: string };
  baseRate: number;
  freeKm: number;
  ratePerKm: number;
  freeWaitMinutes: number;
  waitRatePerMinute: number;
  active: boolean;
  updatedAt: string;
}

/** One row of a test quote's receipt, already worked out server-side. */
export interface QuoteLineDto {
  key: string;
  label: string;
  /** The working behind the number, e.g. "412 km, 50 free x 1.85". */
  detail: string | null;
  amount: number;
}

export interface QuoteZoneDto {
  zoneId: string;
  zoneName: string;
  /** The code that actually matched — a full postcode or its FSA. */
  matched: string;
  via: 'FULL' | 'FSA';
  input: string;
}

/**
 * `ok: false` is an answer, not an error: the card simply does not price that
 * journey, and `problem` says why in a sentence meant for a person.
 */
export interface RateCardQuoteDto {
  ok: boolean;
  problem: string | null;
  warnings: string[];
  card: {
    id: string;
    name: string;
    /** Every customer the card prices for; empty for the Generic card. */
    clients: Array<{ id: string; name: string; code: string }>;
    /** Null for a card created without a zone list. */
    zoneList: { id: string; name: string } | null;
    validFrom: string;
    validTo: string;
    active: boolean;
    currency: string;
  };
  serviceLevel: { id: string; name: string };
  from: QuoteZoneDto | null;
  to: QuoteZoneDto | null;
  rate: RouteRateDto | null;
  lines: QuoteLineDto[];
  total: number;
}

export interface QuotePayload {
  /** Optional context. The destination alone decides the price. */
  pickupPostalCode?: string;
  deliveryPostalCode: string;
  serviceLevelId: string;
  distanceKm?: number;
  /** Pickup + delivery waiting combined. */
  waitMinutes?: number;
  additionalServiceIds?: string[];
  /** Which day to judge the card's window against. Defaults to today. */
  on?: string;
}

export interface RateCardDetailDto extends RateCardDto {
  rates: RouteRateDto[];
  /** Every additional service added to a service level on this card. */
  services: CardLevelServiceDto[];
}

export interface CreateRateCardPayload {
  name: string;
  clientIds?: string[];
  zoneListId?: string | null;
  validFrom: string;
  validTo: string;
  memo?: string;
  levyPct?: number;
}

export interface UpdateRateCardPayload {
  name?: string;
  /** Only while the card prices nothing — every stored route points into the old list. */
  zoneListId?: string | null;
  validFrom?: string;
  validTo?: string;
  memo?: string | null;
  active?: boolean;
  levyPct?: number;
}

export interface PutRouteRatePayload {
  serviceLevelId: string;
  toZoneId: string;
  baseRate?: number;
  freeKm?: number;
  ratePerKm?: number;
  freeWaitMinutes?: number;
  waitRatePerMinute?: number;
}


/* --- drivers --------------------------------------------------------------
 * The Drivers tab owns the roster; /api/users owns logins. A driver row can have
 * at most one login, created with the driver, or by Set password if it is missing.
 */
export type DriverDocKind = 'photo' | 'id-card';

export interface DriverDetailDto extends DriverDto {
  /** The linked login, if one was ever created. */
  login: { id: string; email: string } | null;
  idCardUrl: string | null;
  hasPhoto: boolean;
  hasIdCard: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DriverDocumentsDto {
  driverId: string;
  photoUrl: string | null;
  idCardUrl: string | null;
}

/** A new driver and the app login typed for them. */
export interface CreateDriverPayload {
  name: string;
  code?: string | null;
  mobile: string;
  email: string;
  password: string;
  inHouse?: boolean;
}

/** `email` only when the driver has no login yet: it creates one. */
export interface SetDriverPasswordPayload {
  password: string;
  email?: string;
}

/** The driver and their sign-in address. A password is never sent back. */
export interface DriverAccountDto {
  driverId: string;
  email: string;
}

export interface UpdateDriverPayload {
  name?: string;
  code?: string | null;
  mobile?: string | null;
  email?: string | null;
  /** Deactivating also closes an open shift, server-side. */
  active?: boolean;
  inHouse?: boolean;
}

/**
 * One row of a drivers file: a new driver, or changes to one who is there already.
 * A new one without a password gets the default; an existing one's email and
 * password cannot be sent.
 */
export type ImportDriverRow =
  | {
      name: string;
      email: string;
      mobile?: string;
      code?: string;
      password?: string;
      inHouse?: boolean;
    }
  | { updateId: string; name?: string; mobile?: string; code?: string; inHouse?: boolean };

/** Driver import, reported per row (`index` is the row's position in the request). */
export interface ImportDriversResult {
  created: { index: number; id: string }[];
  updated: { index: number; id: string }[];
  failed: { index: number; code: string; message: string }[];
  counts: { requested: number; created: number; updated: number; failed: number };
}

export interface UnlinkedDriverDto {
  id: string;
  name: string;
  code: string | null;
}

/* --- quotes ---------------------------------------------------------------
 * The same names and shapes the backend's quotes.dto.ts, quoteReports.rules.ts
 * and clients.service.ts return. Money and percentages are numbers; dates are
 * ISO strings; `pricedOn` is a YYYY-MM-DD business day. Not to be confused with
 * QuoteLineDto / QuoteZoneDto / QuotePayload above, which belong to the rate
 * card's price tester.
 */

export type QuoteValueField =
  | 'base'
  | 'freeKm'
  | 'ratePerKm'
  | 'freeWaitMinutes'
  | 'waitRatePerMinute'
  | 'levyPct';
export type QuoteMatchReason =
  | 'NO_CARD'
  | 'CARD_NOT_IN_FORCE'
  | 'INVALID_POSTCODE'
  | 'POSTCODE_NOT_IN_ZONE'
  | 'NO_RATE_FOR_LEVEL';
export type DistanceProblem = 'UNAVAILABLE' | 'BUDGET' | 'NO_ROUTE';
/** Where a service line's card price came from. */
export type ServiceCardSource = 'CARD' | 'STANDARD' | 'NONE';

export interface QuoteCalcLineDto {
  key: string;
  kind: 'BASE' | 'DISTANCE' | 'SERVICE' | 'LEVY' | 'TAX';
  label: string;
  detail: string | null;
  amount: number;
}
export interface QuoteTotalsDto {
  lines: QuoteCalcLineDto[];
  subTotal: number;
  taxAmount: number;
  /** After tax and after the discount. */
  total: number;
  /** Discount % on the total after tax. Missing → 0. */
  discountPct?: number;
  discountAmount?: number;
  /** The total after tax, before the discount. */
  totalBeforeDiscount?: number;
}
export interface QuoteValueDto {
  card: number | null;
  final: number | null;
  changed: boolean;
}
export interface QuoteServiceDto {
  additionalServiceId: string | null;
  name: string;
  isAfterHours: boolean;
  cardPrice: number;
  cardSource: ServiceCardSource;
  price: number;
  changed: boolean;
}
export interface QuoteMatchDto {
  status: 'MATCHED' | 'NO_MATCH';
  reasonCode: QuoteMatchReason | null;
  message: string | null;
  /** YYYY-MM-DD business day used to pick the card. */
  pricedOn: string;
  /** The card considered (also for some NO_MATCH reasons). */
  card: { id: string | null; name: string } | null;
  zone: { id: string | null; name: string; matched: string | null; via: 'FULL' | 'FSA' | null } | null;
  zoneListName: string | null;
  routeRateId: string | null;
}
export interface QuoteDistanceDto {
  km: number | null;
  metres: number | null;
  source: 'GOOGLE' | 'TYPED' | null;
  problem: DistanceProblem | null;
  message: string | null;
}
export interface QuoteAfterHoursDto {
  available: boolean;
  serviceId: string | null;
  name: string | null;
  suggested: boolean | null;
  included: boolean;
  lockedOn: boolean;
  inside: boolean | null;
  note: string | null;
  needsTimes: boolean;
}
export interface WaitingTermsDto {
  freeMinutes: number | null;
  ratePerMinute: number | null;
  text: string;
}

export interface QuoteCalcDto {
  inputsKey: string;
  calcHash: string;
  /** Always a real, existing customer: a quote cannot be priced without one. */
  client: { id: string; name: string; code: string; taxExempt: boolean };
  serviceLevel: { id: string; name: string };
  match: QuoteMatchDto;
  distance: QuoteDistanceDto;
  afterHours: QuoteAfterHoursDto;
  values: Record<QuoteValueField, QuoteValueDto>;
  /** The After Hour row (isAfterHours) is last, and only when included. */
  services: QuoteServiceDto[];
  /** NO_MATCH: the automatic reason text. */
  autoReason: string | null;
  /** Changes that need a typed reason. */
  needsReason: { key: string; label: string }[];
  taxPct: number;
  currency: string;
  /** At card values, card prices and the card's After Hour rule; null when NO_MATCH. */
  card: QuoteTotalsDto | null;
  /** At final values (missing NO_MATCH values count as 0). */
  final: QuoteTotalsDto;
  waitingTerms: WaitingTermsDto;
  blockers: string[];
  complete: boolean;
  warnings: string[];
}

export interface QuoteAddressDto {
  line1: string;
  city: string;
  province: string | null;
  postcode: string | null;
  lat: number;
  lng: number;
}
export interface QuoteChangeDto {
  field: string;
  label: string;
  from: string | null;
  to: string;
  reason: string;
  automatic: boolean;
  impact: number | null;
}
export interface StoredQuoteDto {
  id: string;
  ref: string;
  version: number;
  isCurrent: boolean;
  consignmentId: string | null;
  orderNo: string | null;
  fromQuickQuote: boolean;
  sourceQuoteId: string | null;
  /** A snapshot: `id` is null only when the customer has since been deleted. */
  client: { id: string | null; name: string; code: string; taxExempt: boolean };
  serviceLevel: { id: string | null; name: string };
  /** Non-After-Hour services (for re-opening). */
  additionalServiceIds: string[];
  pickup: QuoteAddressDto;
  drop: QuoteAddressDto;
  pickupAfter: string | null;
  deliverBefore: string | null;
  distance: { km: number; metres: number | null; source: 'GOOGLE' | 'TYPED'; note: string | null };
  match: QuoteMatchDto;
  values: Record<QuoteValueField, { card: number | null; final: number; changed: boolean }>;
  afterHours: { suggested: boolean | null; included: boolean; inside: boolean | null; note: string | null };
  services: QuoteServiceDto[];
  changes: QuoteChangeDto[];
  taxPct: number;
  currency: string;
  card: QuoteTotalsDto | null;
  final: QuoteTotalsDto;
  waitingTerms: WaitingTermsDto;
  warnings: string[];
  createdAt: string;
  createdBy: { id: string | null; name: string | null; email: string };
}
export interface QuoteSummaryDto {
  id: string;
  ref: string;
  version: number;
  isCurrent: boolean;
  consignmentId: string | null;
  orderNo: string | null;
  fromQuickQuote: boolean;
  clientName: string;
  serviceLevelName: string;
  dropPostcode: string;
  match: 'MATCHED' | 'NO_MATCH';
  matchMessage: string | null;
  total: number;
  cardTotal: number | null;
  /** Non-automatic changes. */
  changeCount: number;
  createdAt: string;
  /** Name, else email. */
  createdBy: string;
}
export interface PriceLogDto {
  id: string;
  at: string;
  event: 'QUOTE_SAVED' | 'VALUE_CHANGED' | 'LINE_SOURCE_SWITCHED';
  actor: { id: string | null; name: string | null; email: string | null };
  quoteId: string | null;
  quoteRef: string | null;
  quoteVersion: number | null;
  consignmentId: string | null;
  orderNo: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  invoiceLineId: string | null;
  clientName: string | null;
  field: string | null;
  label: string | null;
  from: string | null;
  to: string | null;
  reason: string | null;
  amount: number | null;
  message: string;
}
export interface QuoteDetailDto {
  quote: StoredQuoteDto;
  versions: QuoteSummaryDto[];
  priceLog: PriceLogDto[];
}
export interface OrderQuotesDto {
  consignmentId: string;
  orderNo: string;
  status: string;
  locked: boolean;
  /** inputsKey of the SAVED order; null when it cannot be quoted. */
  orderInputsKey: string | null;
  /** e.g. ['Service level', 'Drop postcode']. */
  orderMissing: string[];
  current: StoredQuoteDto | null;
  /** This order's lineage, newest first (current included). */
  versions: QuoteSummaryDto[];
  sourceQuickQuote: QuoteSummaryDto | null;
  /** [] when there is no current quote or nothing changed. */
  changedSinceQuote: string[];
  /** Newest first, at most 200. */
  priceLog: PriceLogDto[];
}

export interface SavedQuotesPageDto {
  rows: QuoteSummaryDto[];
  total: number;
  page: number;
  pageSize: 50;
}
export type QuoteChangesGroupBy = 'operator' | 'client' | 'level' | 'field';
export interface QuoteChangesRowDto {
  key: string;
  label: string;
  quotes: number;
  changedQuotes: number;
  changes: number;
  delta: number;
}
export interface QuoteChangesDto {
  groupBy: QuoteChangesGroupBy;
  from: string;
  to: string;
  rows: QuoteChangesRowDto[];
  totals: { quotes: number; changedQuotes: number; changes: number; delta: number };
}
export interface QuoteGapItemDto {
  key: string;
  label: string;
  hint: string;
  count: number;
  lastAt: string;
  lastQuoteId: string;
  lastQuoteRef: string;
}
export interface QuoteGapGroupDto {
  reasonCode: QuoteMatchReason;
  label: string;
  count: number;
  items: QuoteGapItemDto[];
}
export interface QuoteGapsDto {
  from: string;
  to: string;
  total: number;
  groups: QuoteGapGroupDto[];
}
export interface QuoteVsInvoiceJobDto {
  lineId: string;
  consignmentId: string;
  orderNo: string;
  clientId: string | null;
  clientName: string;
  quoteId: string;
  quoteRef: string;
  quoteVersion: number;
  invoiceId: string;
  invoiceNumber: string;
  invoiceStatus: 'OPEN' | 'CLOSED' | 'APPROVED';
  invoiceDate: string;
  quoted: number;
  invoiced: number;
  diff: number;
  priceSource: 'CARD' | 'QUOTE';
}
export interface QuoteVsInvoiceClientDto {
  clientId: string | null;
  clientName: string;
  jobs: number;
  quoted: number;
  invoiced: number;
  diff: number;
}
export interface QuoteVsInvoiceDto {
  from: string;
  to: string;
  clients: QuoteVsInvoiceClientDto[];
  jobs: QuoteVsInvoiceJobDto[];
}

export interface ClientSearchDto {
  id: string;
  name: string;
  code: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  matchedBy: 'PHONE' | 'NAME' | 'CODE' | 'EMAIL';
}
export interface QuickClientDto {
  id: string;
  name: string;
  code: string;
  contactName: string | null;
  phone: string;
  email: string | null;
}

/* Request bodies (every one is .strict() server-side: an unknown key is a 400). */

export interface QuoteAddressPayload {
  line1: string;
  city: string;
  province: string | null;
  postcode: string | null;
  lat: number;
  lng: number;
}
export interface CalculateQuotePayload {
  /** The customer being quoted. Required: an existing, active client. */
  clientId: string;
  serviceLevelId: string;
  additionalServiceIds: string[];
  pickup: QuoteAddressPayload;
  drop: QuoteAddressPayload & { postcode: string };
  pickupAfter: string | null;
  deliverBefore: string | null;
  /** null = use the suggestion. */
  afterHours: boolean | null;
  typedKm: number | null;
  overrides: Partial<Record<QuoteValueField, number>>;
  serviceOverrides: { additionalServiceId: string; price: number }[];
  /** Discount % on the total after tax; a non-zero value needs `reasons.discount`. */
  discountPct?: number;
}
export interface SaveQuickQuotePayload extends CalculateQuotePayload {
  reasons: Record<string, string>;
  calcHash: string;
  /** Re-save → the next version of this quick quote. */
  ref?: string;
}
export interface SaveOrderQuotePayload {
  afterHours: boolean;
  typedKm: number | null;
  overrides: Partial<Record<QuoteValueField, number>>;
  serviceOverrides: { additionalServiceId: string; price: number }[];
  /** Discount % on the total after tax; a non-zero value needs `reasons.discount`. */
  discountPct?: number;
  reasons: Record<string, string>;
  calcHash: string;
  fromQuickQuote: boolean;
  sourceQuoteId: string | null;
}
export interface QuickClientPayload {
  name: string;
  phone: string;
  email?: string | null;
  company?: string | null;
}
/** YYYY-MM-DD business days, inclusive. Omitted → the server's default range. */
export interface ReportRange {
  from?: string;
  to?: string;
}
export interface SavedQuotesParams extends ReportRange {
  q?: string;
  kind?: 'ALL' | 'QUICK' | 'ORDER';
  match?: 'MATCHED' | 'NO_MATCH';
  allVersions?: boolean;
  page?: number;
}

/* ---------------------------------------------------------- customer shifts
   A driver works a whole shift at a customer who pays for the hours. Times are exact to
   the second. Nothing here carries a rate or an amount: operators read these. */

export type ShiftOriginDto = 'DISPATCH' | 'DRIVER' | 'MANUAL';

export type ShiftStatusDto =
  | 'ASKED'
  | 'WAITING'
  | 'READY'
  | 'RUNNING'
  | 'ENDED'
  | 'DECLINED'
  | 'REFUSED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface ShiftPointDto {
  lat: number;
  lng: number;
  accuracyM: number | null;
  /** When the phone measured it. */
  fixAt: string | null;
}

export interface ShiftDto {
  id: string;
  status: ShiftStatusDto;
  origin: ShiftOriginDto;
  client: { id: string; name: string };
  driver: {
    id: string;
    name: string;
    mobile: string | null;
    /** The app login, which a chat is opened with. Null: no login. */
    userId: string | null;
    active: boolean;
    /** Signed in on the phone ("On shift" on the Drivers page). Not this shift. */
    onDuty: boolean;
  };
  plannedStartAt: string | null;
  expiresAt: string | null;
  note: string | null;
  requestedAt: string;
  requestedBy: string;
  approvedAt: string | null;
  approvedBy: string | null;
  readyAt: string | null;
  /** The times that are billed. */
  startedAt: string | null;
  endedAt: string | null;
  /** What the phone said; a correction never changes it. */
  startTappedAt: string | null;
  endTappedAt: string | null;
  startedBy: 'DRIVER' | 'DISPATCH' | null;
  startedByName: string | null;
  endedBy: 'DRIVER' | 'DISPATCH' | null;
  endedByName: string | null;
  startPoint: ShiftPointDto | null;
  endPoint: ShiftPointDto | null;
  breakSeconds: number;
  workedSeconds: number | null;
  /** Worked less the break. */
  paidSeconds: number | null;
  correction: { at: string; by: string | null; reason: string | null } | null;
  closedAt: string | null;
  closedBy: string | null;
  closeReason: string | null;
  /** Only while it is open. */
  issue: { at: string; from: 'DRIVER' | 'SYSTEM' | null; text: string | null } | null;
  remindedAt: string | null;
  /** Sent back with what was typed while looking at this state: somebody may have changed it since. */
  version: number;
  onInvoice: boolean;
  /** Orders the driver still has to do. Only on the live list. */
  openOrders?: number;
}

export type ShiftEventKindDto =
  | 'ASKED'
  | 'REQUESTED'
  | 'ADDED'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'APPROVED'
  | 'REFUSED'
  | 'WITHDRAWN'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'REMINDED'
  | 'STARTED'
  | 'ENDED'
  | 'CORRECTED'
  | 'REOPENED'
  | 'LATE_TAP'
  | 'REPORTED'
  | 'RESOLVED'
  | 'BILLED'
  | 'BILL_CHANGED'
  | 'UNBILLED';

export interface ShiftEventDto {
  id: string;
  at: string;
  kind: ShiftEventKindDto;
  by: string;
  role: string;
  reason: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

export interface ShiftDetailDto extends ShiftDto {
  events: ShiftEventDto[];
  /** Admins only. */
  invoice?: { id: string; number: string } | null;
}

/** Something a driver did in the last minutes. */
export interface ShiftUpdateDto {
  id: string;
  shiftId: string;
  at: string;
  kind: ShiftEventKindDto;
  reason: string | null;
  client: string;
  driver: string;
  startedAt: string | null;
  endedAt: string | null;
  breakSeconds: number;
}

export interface ShiftsLiveDto {
  /** The server's clock, so a running time does not depend on this computer's. */
  now: string;
  shifts: ShiftDto[];
  updates: ShiftUpdateDto[];
  /** Ended shifts that are on no invoice yet. */
  toBill: number;
}

export interface ShiftAnswer {
  data: ShiftDto;
  /** `alreadyDone`: somebody pressed twice; nothing was changed. */
  outcome: 'done' | 'alreadyDone' | 'keptAsHistory';
}

export interface ShiftHistoryParams {
  /** `closed`: declined, refused, cancelled or expired. */
  state?: 'ended' | 'closed';
  billed?: 'yes' | 'no';
  clientId?: string;
  driverId?: string;
  /** Business days, YYYY-MM-DD. */
  from?: string;
  to?: string;
  q?: string;
  cursor?: string;
  limit?: number;
}
