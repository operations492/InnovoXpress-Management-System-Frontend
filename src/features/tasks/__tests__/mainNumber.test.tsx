import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import { api } from '@/lib/api';
import { TasksProvider } from '@/store/TasksProvider';
import type { TaskFormValues } from '@/domain/schemas';
import type { Task } from '@/domain/types';
import { makeTask } from '@/test/factory';
import { SearchPanel } from '../components/SearchPanel';
import { TaskCardList } from '../components/TaskCardList';
import type { ColumnHandlers } from '../components/taskColumns';
import { useTaskActions } from '../hooks/useTaskActions';

/** Where an order is named outside the table: the phone list, the Search tab and the created toast. */

const OURS = 'DRZ-20261224-0001';
const created = vi.hoisted(() => ({ task: null as unknown }));
vi.mock('@/domain/mappers', async (original) => ({
  ...(await original<typeof import('@/domain/mappers')>()),
  toConsignmentPayload: () => ({}),
  detailToTask: () => created.task,
  summaryToTask: (row: unknown) => row,
}));

afterEach(() => vi.restoreAllMocks());

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <TasksProvider>{children}</TasksProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

function serve(rows: Task[]) {
  vi.spyOn(api, 'reference').mockResolvedValue({ clients: [], drivers: [], serviceLevels: [] } as never);
  vi.spyOn(api, 'listDrivers').mockResolvedValue({ data: [] });
  vi.spyOn(api, 'listConsignments').mockResolvedValue({
    data: rows,
    meta: { total: rows.length, page: 1, pageSize: 100, totalPages: 1 },
  } as never);
}

const withRef = makeTask({ id: 'a', orderNo: OURS, externalId: 'PO-1001' });
const without = makeTask({ id: 'b', orderNo: 'DRZ-20261224-0002', externalId: 'DRZ-20261224-0002' });

describe('the number an order goes by', () => {
  it('on a phone card: the External ID opens it, ours stands under it', async () => {
    const onView = vi.fn();
    render(
      <TaskCardList
        rows={[withRef, without]}
        selected={[]}
        onToggleRow={() => {}}
        handlers={{ onView } as unknown as ColumnHandlers}
      />,
    );
    expect(screen.getByText(OURS)).toBeInTheDocument();
    // Nothing is said twice about an order that has only our number.
    expect(screen.getAllByText('DRZ-20261224-0002')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'PO-1001' }));
    expect(onView).toHaveBeenCalledWith('a');
  });

  it('in the Search tab', async () => {
    serve([withRef, without]);
    const onView = vi.fn();
    render(<SearchPanel onView={onView} />, { wrapper });
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));

    await userEvent.click(await screen.findByRole('button', { name: 'PO-1001' }));
    expect(onView).toHaveBeenCalledWith('a');
    expect(screen.getByText(OURS)).toBeInTheDocument();
    expect(screen.getAllByText('DRZ-20261224-0002')).toHaveLength(1);
  });

  it('in the toast after an order is logged', async () => {
    serve([]);
    created.task = withRef;
    vi.spyOn(api, 'createConsignment').mockResolvedValue({} as never);
    const { result } = renderHook(() => useTaskActions(), { wrapper });

    void result.current.create({} as TaskFormValues, []);

    expect(await screen.findByText('Consignment PO-1001 created')).toBeInTheDocument();
  });
});
