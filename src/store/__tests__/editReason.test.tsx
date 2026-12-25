import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import { ApiError, api } from '@/lib/api';
import type { TaskFormValues } from '@/domain/schemas';
import { useTaskActions } from '@/features/tasks/hooks/useTaskActions';
import { TasksProvider } from '../TasksProvider';

/** The reason typed when a started order is saved has to reach the server, and only then. */
vi.mock('@/domain/mappers', async (original) => ({
  ...(await original<typeof import('@/domain/mappers')>()),
  toConsignmentPayload: (v: TaskFormValues) => ({
    clientId: 'cl1',
    // Only for the tests about the pin.
    ...(v.dest ? { to: [v.dest, v.destLat, v.destLng, v.destProvince, v.destPostcode] } : {}),
  }),
  detailToTask: () => ({}),
}));

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const { result } = renderHook(() => useTaskActions(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <ToastProvider>
          <TasksProvider>{children}</TasksProvider>
        </ToastProvider>
      </QueryClientProvider>
    ),
  });
  const refreshed = () => invalidate.mock.calls.map(([f]) => JSON.stringify(f?.queryKey));
  return { client, result, refreshed };
}

const values = {} as TaskFormValues;
const NOTES = JSON.stringify(['consignment-notes', 'c1']);

beforeEach(() => {
  vi.spyOn(api, 'listConsignments').mockResolvedValue({ data: [] } as never);
  vi.spyOn(api, 'reference').mockResolvedValue({} as never);
});

afterEach(() => vi.restoreAllMocks());

describe('useTaskActions.assign: a part of the selection refused', () => {
  it('names each refused order by its External ID, else by our number, else by its id', async () => {
    const no = { code: 'CONFLICT', message: 'off shift' };
    vi.spyOn(api, 'assignBulk').mockResolvedValue({
      driverId: 'd1',
      assigned: ['c1'],
      failed: [
        { id: 'c2', orderNo: 'DRZ-2', clientReference: 'PO-1001', ...no },
        { id: 'c3', orderNo: 'DRZ-3', clientReference: 'DRZ-3', ...no },
        { id: 'c4', orderNo: null, clientReference: null, ...no },
      ],
      counts: { requested: 4, assigned: 1, failed: 3 },
    });
    const { result } = setup();

    act(() => result.current.assign(['c1', 'c2', 'c3', 'c4'], 'd1'));

    expect(await screen.findByText(/PO-1001 \(off shift\); DRZ-3 \(off shift\); c4 \(off shift\)/)).toBeInTheDocument();
  });
});

describe('useTaskActions.update: editReason', () => {
  it('sends the reason with the order and refreshes its Ops Log', async () => {
    const put = vi.spyOn(api, 'updateConsignment').mockResolvedValue({} as never);
    const { result, refreshed } = setup();

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.update('c1', values, [], 'Wrong unit number');
    });

    expect(saved).toBe(true);
    expect(put).toHaveBeenCalledWith('c1', { clientId: 'cl1', editReason: 'Wrong unit number' });
    expect(refreshed()).toContain(NOTES);
  });

  it('keeps the unread chat count, which only a read carries', async () => {
    vi.spyOn(api, 'updateConsignment').mockResolvedValue({ id: 'c1' } as never);
    const { client, result } = setup();
    client.setQueryData(['consignment', 'c1'], { id: 'c1', chatUnread: 2 });
    await act(async () => void (await result.current.update('c1', values, [])));
    // Without a count the order window has no Chat tab.
    expect(client.getQueryData(['consignment', 'c1'])).toEqual({ id: 'c1', chatUnread: 2 });
  });

  it('leaves the saved order in place of the copy from before the edit', async () => {
    // A card opened again within the 30 s stale time reads this copy. The old one
    // would show the values from before, and the next save would write them back.
    const after = { id: 'c1', receiver: { phone: 'NEW' } };
    vi.spyOn(api, 'updateConsignment').mockResolvedValue(after as never);
    const { client, result } = setup();
    client.setQueryData(['consignment', 'c1'], { id: 'c1', receiver: { phone: 'OLD' } });

    await act(async () => {
      await result.current.update('c1', values, [], 'Wrong phone');
    });

    expect(client.getQueryData(['consignment', 'c1'])).toEqual(after);
  });

  it('says so when the External ID was emptied, because a field left out is kept', async () => {
    const put = vi.spyOn(api, 'updateConsignment').mockResolvedValue({} as never);
    const { result } = setup();

    await act(async () => {
      await result.current.update('c1', { externalId: '  ' } as TaskFormValues, []);
    });

    expect(put).toHaveBeenCalledWith('c1', { clientId: 'cl1', clientReference: null });
  });

  it('sends no editReason key when there is none', async () => {
    const put = vi.spyOn(api, 'updateConsignment').mockResolvedValue({} as never);
    const { result, refreshed } = setup();

    await act(async () => {
      await result.current.update('c1', values, []);
    });

    expect(put.mock.calls[0]).toEqual(['c1', { clientId: 'cl1' }]);
    expect(refreshed()).not.toContain(NOTES);
  });

  it('resolves false when the server refuses, so the card stays open', async () => {
    vi.spyOn(api, 'updateConsignment').mockRejectedValue(
      new ApiError(409, 'ON_INVOICE', 'This order is on invoice INV-12, so its customer cannot change'),
    );
    const { result } = setup();

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.update('c1', values, [], 'Wrong customer');
    });

    expect(saved).toBe(false);
  });
});

/*
 * A save replaces the whole receiver. The pin of an imported order is looked up after
 * the order exists, so it can land between the moment the form was filled and the save.
 */
describe('useTaskActions.update: a pin found since the form was filled', () => {
  const form = { dest: '4 King St', destCity: 'Toronto', destProvince: '', destPostcode: '', destLat: null, destLng: null };
  const found = { line1: '4 King St', city: 'Toronto', lat: 43.651, lng: -79.38, province: 'ON', postcode: 'M5V 2T6' };
  const save = async (receiver: object, over: object = {}) => {
    const read = vi.spyOn(api, 'getConsignment').mockResolvedValue({ receiver } as never);
    const put = vi.spyOn(api, 'updateConsignment').mockResolvedValue({} as never);
    const { result } = setup();
    await act(async () => void (await result.current.update('c1', { ...form, ...over } as TaskFormValues, [])));
    return { read, sent: (put.mock.calls[0]![1] as { to: unknown[] }).to };
  };

  it('is sent back, with the province and postcode that came with it', async () => {
    expect((await save(found)).sent).toEqual(['4 King St', 43.651, -79.38, 'ON', 'M5V 2T6']);
  });

  it('does not replace a postcode the order already had', async () => {
    expect((await save(found, { destPostcode: 'M5X 1A1' })).sent).toEqual(['4 King St', 43.651, -79.38, 'ON', 'M5X 1A1']);
  });

  it('is not put on another address', async () => {
    expect((await save({ ...found, line1: '9 Bay St' })).sent).toEqual(['4 King St', null, null, '', '']);
  });

  it('is not asked for when the form has a pin', async () => {
    const { read, sent } = await save(found, { destLat: 43.64, destLng: -79.37 });
    expect(sent).toEqual(['4 King St', 43.64, -79.37, '', '']);
    expect(read).not.toHaveBeenCalled();
  });
});
