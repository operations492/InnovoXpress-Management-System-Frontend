import { vi } from 'vitest';
import type { DriverLatestDto, ShiftDetailDto, ShiftDto } from '@/lib/api';

/* A small server for the tests of the Shifts page: it answers from `server` and keeps what was sent. */

export const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export const shift = (id: string, driver: string, over: Partial<ShiftDto> = {}): ShiftDto => ({
  id,
  status: 'RUNNING',
  origin: 'DISPATCH',
  client: { id: 'dyn', name: 'Dynacare' },
  driver: {
    id: `d-${id}`,
    name: driver,
    mobile: '+1 416 555 0101',
    userId: `u-${id}`,
    active: true,
    onDuty: true,
  },
  plannedStartAt: null,
  expiresAt: null,
  note: null,
  requestedAt: ago(5),
  requestedBy: 'Sara Ops',
  approvedAt: ago(5),
  approvedBy: 'Sara Ops',
  readyAt: ago(4),
  startedAt: null,
  endedAt: null,
  startTappedAt: null,
  endTappedAt: null,
  startedBy: null,
  startedByName: null,
  endedBy: null,
  endedByName: null,
  startPoint: null,
  endPoint: null,
  breakSeconds: 0,
  workedSeconds: null,
  paidSeconds: null,
  correction: null,
  closedAt: null,
  closedBy: null,
  closeReason: null,
  issue: null,
  remindedAt: null,
  version: 0,
  onInvoice: false,
  ...over,
});

export const waiting = (id: string, driver: string, over: Partial<ShiftDto> = {}) =>
  shift(id, driver, {
    status: 'WAITING',
    origin: 'DRIVER',
    requestedBy: driver,
    approvedAt: null,
    approvedBy: null,
    readyAt: null,
    ...over,
  });

/** 9:02:13 AM to 5:10:18 PM in Toronto, on Jan 5 2026: 8:08:05. */
export const ended = (id: string, driver: string, over: Partial<ShiftDto> = {}) =>
  shift(id, driver, {
    status: 'ENDED',
    startedAt: '2026-01-05T14:02:13.000Z',
    endedAt: '2026-01-05T22:10:18.000Z',
    startTappedAt: '2026-01-05T14:02:13.000Z',
    endTappedAt: '2026-01-05T22:10:18.000Z',
    startedBy: 'DRIVER',
    startedByName: driver,
    endedBy: 'DRIVER',
    endedByName: driver,
    workedSeconds: 29_285,
    paidSeconds: 29_285,
    ...over,
  });

export const server = {
  role: 'operator',
  customers: [{ id: 'dyn', name: 'Dynacare' }],
  live: [] as ShiftDto[],
  toBill: 0,
  /** Past shifts, newest first. */
  past: [] as ShiftDto[],
  pageSize: 50,
  /** What only the details say. */
  details: {} as Record<string, Partial<ShiftDetailDto>>,
  drivers: [] as object[],
  /** The live positions, and the last one of a driver who is silent. */
  positions: [] as DriverLatestDto[],
  lastPosition: null as DriverLatestDto | null,
  /** The next action is refused with this message. */
  refuse: null as string | null,
  /** Every request but the sign-in: `GET /api/customer-shifts/live`, and what was sent. */
  calls: [] as { what: string; body?: Record<string, unknown> }[],
};

const fresh = structuredClone(server);

export const roster = (id: string, name: string, over: object = {}) => ({
  id,
  name,
  code: null,
  mobile: null,
  active: true,
  activeLoad: 0,
  email: null,
  onShift: false,
  shiftStartedAt: null,
  shiftEndedAt: null,
  photoUrl: null,
  loginEmail: `${id}@example.com`,
  inHouse: false,
  defaultPassword: false,
  ...over,
});

const reply = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );

function answer(method: string, url: URL) {
  const path = url.pathname;
  if (path === '/api/auth/me') {
    const me = { id: 'u1', email: 'op@test.local', name: 'Op', role: server.role };
    return reply(200, { user: { ...me, active: true, driver: null }, timeZone: 'America/Toronto' });
  }
  if (path === '/api/drivers') return reply(200, { data: server.drivers });
  if (path === '/api/drivers/locations/latest') return reply(200, { data: server.positions });
  if (path.startsWith('/api/drivers/')) return reply(200, { data: server.lastPosition });
  if (!path.startsWith('/api/customer-shifts')) return reply(200, { data: [], meta: {} });

  if (method === 'POST') {
    if (server.refuse) return reply(409, { error: { code: 'SHIFT_CHANGED', message: server.refuse } });
    return reply(200, { data: shift('x', 'X'), outcome: 'done' });
  }
  if (path.endsWith('/live')) {
    return reply(200, {
      data: { now: new Date().toISOString(), shifts: server.live, updates: [], toBill: server.toBill },
    });
  }
  if (path.endsWith('/customers')) return reply(200, { data: server.customers });
  if (path === '/api/customer-shifts') {
    const isEnded = url.searchParams.get('state') === 'ended';
    const rows = server.past.filter((s) => (s.status === 'ENDED') === isEnded);
    const from = Number(url.searchParams.get('cursor') ?? 0);
    const next = from + server.pageSize;
    return reply(200, {
      data: rows.slice(from, next),
      nextCursor: next < rows.length ? String(next) : null,
    });
  }
  const id = path.split('/').pop()!;
  const found = [...server.live, ...server.past].find((s) => s.id === id);
  return found
    ? reply(200, { data: { ...found, events: [], ...server.details[id] } })
    : reply(404, { error: { code: 'NOT_FOUND', message: 'Shift not found' } });
}

export function startServer() {
  Object.assign(server, structuredClone(fresh));
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://x');
      const method = init?.method ?? 'GET';
      server.calls.push({
        what: `${method} ${url.pathname}${url.search}`,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return answer(method, url);
    }),
  );
}

/** What was sent, apart from the questions. */
export const sent = () => server.calls.filter((c) => c.what.startsWith('POST'));
