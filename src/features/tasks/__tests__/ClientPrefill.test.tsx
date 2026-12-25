import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import type { ReactNode } from 'react';

import { EMPTY_TASK_FORM, type TaskFormValues } from '@/domain/schemas';
import { api, type ClientRefDto } from '@/lib/api';
import { ToastProvider } from '@/components/Toast';

/**
 * The customer is picked with CustomerPicker (there is no walk-in), and the
 * form holds its id.
 *
 * Picking a client must NOT touch the sender. It used to copy the client's
 * stored address in; that was removed on purpose, because the pickup is often
 * somewhere else and a prefilled sender was easy to save by mistake. These
 * cases pin that down — including for a client that HAS a full stored address,
 * which is the one that used to prefill.
 */

// The address picker mounts a Leaflet map. jsdom performs no layout, so the map
// is replaced wholesale rather than the measurement gate being weakened.
vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }: { children?: ReactNode }) => <div data-testid="map">{children}</div>,
  TileLayer: () => null,
  Marker: () => null,
  useMap: () => ({ invalidateSize: () => {}, setView: () => {} }),
  useMapEvents: () => null,
}));
vi.mock('leaflet', () => ({ default: { divIcon: () => ({}), latLngBounds: () => ({}) } }));

const { TaskForm } = await import('../components/TaskForm');

const DARAZ: ClientRefDto = {
  id: 'c1',
  name: 'Daraz',
  code: 'DRZ',
  address: {
    contactName: null,
    phone: '416 555 0134',
    line1: '1 Robert Speck Pkwy',
    city: 'Mississauga',
    province: 'ON',
    postcode: 'L4Z 1S1',
    lat: 43.5921,
    lng: -79.6441,
    instructions: null,
  },
};

const NO_ADDRESS: ClientRefDto = { id: 'c2', name: 'Apple Express', code: 'APX', address: null };

function Form({ initial, invoiceNumber }: { initial?: Partial<TaskFormValues>; invoiceNumber?: string }) {
  const form = useForm<TaskFormValues>({ defaultValues: { ...EMPTY_TASK_FORM, ...initial } });
  return (
    <>
      <TaskForm form={form} clients={[DARAZ, NO_ADDRESS]} invoiceNumber={invoiceNumber} />
      <output data-testid="client-id">{form.watch('clientId')}</output>
      <output data-testid="merchant">{form.watch('merchant')}</output>
    </>
  );
}

// TaskForm's services field (ClientServicesField) runs a query once a client is
// picked, so the form needs a QueryClient. A fresh one per render keeps cache
// out of the second case.
function Harness(props: { initial?: Partial<TaskFormValues>; invoiceNumber?: string }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <Form {...props} />
      </ToastProvider>
    </QueryClientProvider>
  );
}

/** The customer field, closed: one line naming who is picked. */
const customerField = () => screen.getByRole('button', { name: /^Customer:/ });

/** Opens the customer dropdown and picks from its first list (the reference customers). */
async function pickCustomer(name: string) {
  fireEvent.click(customerField());
  const list = await screen.findByRole('listbox', { name: 'Customers' });
  fireEvent.click(await within(list).findByRole('option', { name: new RegExp(`^${name}`) }));
}

const senderName = () => screen.getByPlaceholderText('Sender name') as HTMLInputElement;

/** Address summary cards still asking for a map pin. */
const unpinned = () => screen.queryAllByText('No map pin yet — required');

let servicesSpy: { mockRestore: () => void } | undefined;
let referenceSpy: { mockRestore: () => void } | undefined;

beforeEach(() => {
  // The services lookup is not what this file tests; keep it off the network.
  servicesSpy = vi.spyOn(api, 'listClientServices').mockResolvedValue({
    rateCard: null,
    problem: null,
    services: [],
    serviceLevels: [],
  });
  // The picker's first list is the active customers from /api/reference.
  referenceSpy = vi
    .spyOn(api, 'reference')
    .mockResolvedValue({ clients: [DARAZ, NO_ADDRESS], drivers: [], serviceLevels: [] } as never);
});

afterEach(() => {
  cleanup();
  servicesSpy?.mockRestore();
  referenceSpy?.mockRestore();
});

describe('the customer field', () => {
  it('offers no Walk-in, and a pick stores the id and the name', async () => {
    render(<Harness />);
    expect(screen.queryByText(/walk-in/i)).toBeNull();
    expect(screen.getByTestId('client-id').textContent).toBe('');

    await pickCustomer('Daraz');

    expect(screen.getByTestId('client-id').textContent).toBe('c1');
    expect(screen.getByTestId('merchant').textContent).toBe('Daraz');
    expect(screen.getByTestId('picked-customer').textContent).toBe('Daraz (DRZ)');
  });

  it("opens an order's customer by id, with its code from the reference list", () => {
    render(<Harness initial={{ clientId: 'c2', merchant: 'Apple Express' }} />);
    expect(screen.getByTestId('picked-customer').textContent).toBe('Apple Express (APX)');
    expect(customerField()).toBeEnabled();
  });

  // Plan, Problem 1: "The customer can't be changed while the order is on an
  // invoice." It used to lock with the whole form once the order had moved.
  it('is read-only on an order that is on an invoice, and names the invoice', () => {
    render(<Harness initial={{ clientId: 'c2', merchant: 'Apple Express' }} invoiceNumber="INV-12" />);
    expect(screen.getByTestId('customer-locked')).toHaveTextContent('On invoice INV-12');
    expect(screen.getByTestId('picked-customer').textContent).toBe('Apple Express (APX)');
    expect(customerField()).toBeDisabled();
  });

  it("says when an order's customer is no longer active, without clearing or blocking it", () => {
    // c9 is not in the active reference list: deactivated after the order was logged.
    render(<Harness initial={{ clientId: 'c9', merchant: 'Old Customer' }} />);
    expect(screen.getByTestId('picked-customer').textContent).toBe('Old Customer');
    expect(screen.getByTestId('customer-inactive')).toBeTruthy();
    expect(screen.getByTestId('client-id').textContent).toBe('c9');
  });

  it('shows no inactive note for an active customer', () => {
    render(<Harness initial={{ clientId: 'c2', merchant: 'Apple Express' }} />);
    expect(screen.queryByTestId('customer-inactive')).toBeNull();
  });
});

describe('picking a client leaves the sender alone', () => {
  it('copies nothing from a client that has a full stored address', async () => {
    render(<Harness />);
    expect(senderName().value).toBe('');
    // Neither end is pinned yet.
    expect(unpinned().length).toBe(2);

    await pickCustomer('Daraz');

    expect(screen.getByTestId('client-id').textContent).toBe('c1');
    expect(senderName().value).toBe('');
    // Sender and recipient both have a "Phone" box; the sender's comes first.
    const [senderPhone] = screen.getAllByPlaceholderText('Phone') as HTMLInputElement[];
    expect(senderPhone.value).toBe('');
    expect(screen.queryByText('1 Robert Speck Pkwy')).toBeNull();
    // Still nothing pinned: the client's coordinate was not copied either.
    expect(unpinned().length).toBe(2);
  });

  it('leaves a typed sender alone when the client has no stored address', async () => {
    render(<Harness />);
    fireEvent.change(senderName(), { target: { value: 'Bob on the dock' } });

    await pickCustomer('Apple Express');

    expect(senderName().value).toBe('Bob on the dock');
    expect(screen.getByTestId('client-id').textContent).toBe('c2');
  });
});
