import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import type { TaskStatus } from '@/domain/status';
import type { Task } from '@/domain/types';
import { makeTask } from '@/test/factory';
import { ViewTaskModal } from '../components/ViewTaskModal';

/** The order view: Edit Task at any status, and the No proof tag. */
vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    status = 500;
    code = 'TEST';
  }
  // Nothing the window loads is what this file tests, so nothing answers.
  const api = new Proxy({} as Record<string, unknown>, {
    get: (target, key: string) => (target[key] ??= vi.fn(() => new Promise(() => {}))),
  });
  return { ApiError, api };
});
vi.mock('../hooks/useTaskActions', () => ({ useTaskActions: () => ({ unassignMany: vi.fn() }) }));

const onEdit = vi.fn();
beforeEach(() => onEdit.mockClear());

function renderView(over: Partial<Task>) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <ViewTaskModal
          open
          task={makeTask({ id: 'c1', ...over })}
          onClose={() => {}}
          onEdit={onEdit}
          onTrack={() => {}}
        />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('ViewTaskModal', () => {
  it.each<TaskStatus>(['ASSIGNED', 'AT_DELIVERY', 'DELIVERED', 'FAILED', 'CANCELLED'])(
    'offers Edit Task on a %s order',
    (status) => {
      renderView({ status });
      fireEvent.click(screen.getByRole('button', { name: 'Edit Task' }));
      expect(onEdit).toHaveBeenCalledWith('c1');
    },
  );

  it('is titled by the External ID, with our number beside it', () => {
    renderView({ orderNo: 'DRZ-1', externalId: 'PO-1001' });
    expect(screen.getByRole('dialog')).toHaveAccessibleName(/^Consignment PO-1001\s*DRZ-1$/);
  });

  it('is titled by our number alone when that is all there is', () => {
    renderView({ orderNo: 'DRZ-1', externalId: 'DRZ-1' });
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Consignment DRZ-1');
  });

  it('marks a Delivered order without a delivery proof', () => {
    renderView({ status: 'DELIVERED', proofLegs: ['PICKUP'] });
    expect(screen.getByText('No proof')).toBeInTheDocument();
  });

  it.each<[string, Partial<Task>]>([
    ['the delivery was proved', { status: 'DELIVERED', proofLegs: ['PICKUP', 'DELIVERY'] }],
    ['the order is not delivered yet', { status: 'AT_DELIVERY', proofLegs: ['PICKUP'] }],
    ['the server did not say', { status: 'DELIVERED', proofLegs: undefined }],
  ])('shows no tag when %s', (_why, over) => {
    renderView(over);
    expect(screen.queryByText('No proof')).toBeNull();
  });
});
