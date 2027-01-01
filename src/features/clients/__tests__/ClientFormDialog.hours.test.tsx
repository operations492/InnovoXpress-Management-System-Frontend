import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import type { Client } from '@/domain/client';
import { ClientFormDialog } from '../components/ClientFormDialog';

/* Customers who pay for a driver's hours: the switch, the rate, and what is sent. */

const client = (over: Partial<Client> = {}): Client => ({
  id: 'c-1',
  name: 'Dynacare',
  code: 'DYN',
  active: true,
  email: 'accounts@dynacare.example',
  ccEmails: [],
  billByHours: false,
  shiftHourlyRate: null,
  address: null,
  usageCount: 0,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
  ...over,
});

const onCreate = vi.fn(async () => true);
const onUpdate = vi.fn(async () => true);
const onClose = vi.fn();
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function open(of: Client | null) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <ClientFormDialog
          open
          mode={of ? 'edit' : 'create'}
          client={of}
          onClose={onClose}
          onCreate={onCreate}
          onUpdate={onUpdate}
        />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const toggle = () => screen.getByRole('switch', { name: /Bill by driver hours/ });
const rate = () => screen.getByLabelText(/Hourly rate/);
const save = () => screen.getByRole('button', { name: /Save changes|Create client/ });

describe('billing by driver hours', () => {
  it('asks for the rate once it is switched on, and sends only the two', async () => {
    const user = open(client());
    expect(screen.queryByLabelText(/Hourly rate/)).toBeNull();
    await user.click(toggle());
    await user.type(rate(), '45.50');
    await user.click(save());
    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledWith('c-1', { billByHours: true, shiftHourlyRate: 45.5 }),
    );
  });

  it('may stay without a rate, and says what that means', async () => {
    const user = open(client());
    await user.click(toggle());
    expect(screen.getByText(/cannot be approved without a rate/)).toBeInTheDocument();
    await user.click(save());
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith('c-1', { billByHours: true }));
  });

  it.each(['45.505', '0', '-5', '45,50', 'abc', '12345'])('refuses "%s"', async (typed) => {
    const user = open(client({ billByHours: true }));
    await user.type(rate(), typed);
    await user.click(save());
    expect(await screen.findByText('Type an amount like 45 or 45.50')).toBeInTheDocument();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('changes or clears the rate, and leaves it alone when it is switched off', async () => {
    const user = open(client({ billByHours: true, shiftHourlyRate: 45.5 }));
    expect(rate()).toHaveValue('45.50');
    await user.clear(rate());
    await user.click(save());
    await waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith('c-1', { shiftHourlyRate: null }));

    // A half-typed amount must not stop the save from behind a closed switch.
    await user.type(rate(), 'abc');
    await user.click(toggle());
    await user.click(save());
    await waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith('c-1', { billByHours: false }));
  });

  it('is not sent for a customer who does not pay by the hour', async () => {
    const user = open(client({ shiftHourlyRate: 45.5 }));
    await user.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onUpdate).not.toHaveBeenCalled();
    cleanup();

    open(null);
    await user.type(screen.getByLabelText(/^Name/), 'Acme');
    await user.type(screen.getByLabelText(/^Code/), 'ACM');
    await user.type(screen.getByLabelText(/^Main email/), 'a@acme.example');
    await user.click(save());
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith({ name: 'Acme', code: 'ACM', email: 'a@acme.example', ccEmails: [] }),
    );
  });
});
