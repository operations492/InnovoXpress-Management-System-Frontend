import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import type { ReactNode } from 'react';
import { ToastProvider } from '@/components/Toast';
import { setLabelsUseExternalId, type OrderNumbers } from '@/domain/format';
import { EMPTY_TASK_FORM, type TaskFormValues } from '@/domain/schemas';
import { api } from '@/lib/api';

/*
 * The two notes under External ID. Both only inform: an External ID a barcode can't
 * hold is still a good External ID, and a wrong one must stay correctable after the
 * labels are printed.
 */

// The address picker mounts a Leaflet map, and jsdom performs no layout.
vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TileLayer: () => null,
  Marker: () => null,
  useMap: () => ({ invalidateSize: () => {}, setView: () => {} }),
  useMapEvents: () => null,
}));
vi.mock('leaflet', () => ({ default: { divIcon: () => ({}), latLngBounds: () => ({}) } }));

const { TaskForm } = await import('../components/TaskForm');

const OURS = 'DRZ-20261224-0001';
const BARCODE =
  "A barcode can hold 28 plain letters, digits and symbols at most, so the label's barcode will use our number.";
const OLD_LABELS = 'Labels printed with the old External ID will not scan. Print them again.';

function Form({ externalId, saved }: { externalId: string; saved?: OrderNumbers | null }) {
  const form = useForm<TaskFormValues>({ defaultValues: { ...EMPTY_TASK_FORM, externalId } });
  return <TaskForm form={form} savedNumbers={saved} />;
}

/** The form with `externalId` in it, then `typed` over it. */
function type(typed: string, { externalId = '', saved }: { externalId?: string; saved?: OrderNumbers | null } = {}) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <Form externalId={externalId} saved={saved} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  fireEvent.change(field(), { target: { value: typed } });
}
const field = () => screen.getByRole('textbox', { name: 'External ID' });
const note = (text: string) => screen.queryByText(text);

beforeEach(() => {
  vi.spyOn(api, 'reference').mockResolvedValue({ clients: [], drivers: [], serviceLevels: [] } as never);
});
afterEach(() => vi.restoreAllMocks());

describe('an External ID a barcode cannot hold (case 6)', () => {
  it('is said while it is typed, and read out with the field', () => {
    type('9'.repeat(29));
    expect(field()).toHaveAccessibleDescription(BARCODE);

    fireEvent.change(field(), { target: { value: '9'.repeat(28) } });
    expect(note(BARCODE)).toBeNull();
    expect(field()).not.toHaveAccessibleDescription();
  });

  it('counts characters that have no bars', () => {
    type('PO–1001'); // a long dash, as Word types it
    expect(note(BARCODE)).toBeInTheDocument();
  });

  it('is not said for an empty field', () => {
    type('', { externalId: 'PO-1' });
    expect(note(BARCODE)).toBeNull();
  });
});

describe('an External ID changed on an existing order (case 7)', () => {
  const saved = { orderNo: OURS, externalId: 'PO-1001' };
  beforeEach(() => setLabelsUseExternalId(true));

  it('warns about the labels that carry the old one, also when it is taken off', () => {
    type('PO-1002', { externalId: 'PO-1001', saved });
    expect(field()).toHaveAccessibleDescription(OLD_LABELS);

    fireEvent.change(field(), { target: { value: '' } });
    expect(note(OLD_LABELS)).toBeInTheDocument();

    fireEvent.change(field(), { target: { value: 'PO-1001' } });
    expect(note(OLD_LABELS)).toBeNull();
  });

  it('says nothing for a change a scanner does not see', () => {
    type(' po - 1001 ', { externalId: 'PO-1001', saved });
    expect(note(OLD_LABELS)).toBeNull();
  });

  it('says nothing when there was none before: those labels carry our number (case 8)', () => {
    type('PO-1001', { externalId: OURS, saved: { orderNo: OURS, externalId: OURS } });
    expect(note(OLD_LABELS)).toBeNull();
  });

  it('says nothing when the old one was too long for a barcode: those labels carry our number too', () => {
    const long = '9'.repeat(29);
    type('PO-1002', { externalId: long, saved: { orderNo: OURS, externalId: long } });
    expect(note(OLD_LABELS)).toBeNull();
  });

  it('says nothing while the server prints our number on every label', () => {
    setLabelsUseExternalId(false);
    type('PO-1002', { externalId: 'PO-1001', saved });
    expect(note(OLD_LABELS)).toBeNull();
    cleanup();
    // A server from before that setting prints our number, and does not send it.
    setLabelsUseExternalId(undefined);
    type('PO-1002', { externalId: 'PO-1001', saved });
    expect(note(OLD_LABELS)).toBeNull();
  });

  it('says nothing on a new order, or on one with nothing left to scan', () => {
    type('PO-1002', { externalId: 'PO-1001', saved: null });
    expect(note(OLD_LABELS)).toBeNull();
  });

  it('can say both', () => {
    type('É1', { externalId: 'PO-1001', saved });
    expect(note(BARCODE)).toBeInTheDocument();
    expect(note(OLD_LABELS)).toBeInTheDocument();
  });
});
