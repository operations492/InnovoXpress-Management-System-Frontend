import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import { defaultWindows } from '@/domain/schemas';
import type { TaskStatus } from '@/domain/status';
import type { Task, TaskItem } from '@/domain/types';
import { api } from '@/lib/api';
import { makeTask } from '@/test/factory';
import { VALUE_FIELDS } from '@/features/quotes/quoteDraft';
import { TaskCardModal } from '../components/TaskCardModal';

/**
 * The card used to be read-only once an order had moved. The plan reverses that
 * (Problem 1, "Edit at any status"): every order can be edited, and one that has
 * started asks for a reason before it saves. The window closes only when the
 * server has accepted, so a refusal never costs the operator what they typed.
 */
vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    status = 500;
    code = 'TEST';
  }
  const known: Record<string, unknown> = {
    getOrderQuotes: vi.fn(),
    reference: vi.fn().mockResolvedValue({
      clients: [
        { id: 'client-mini-mart', name: 'Mini Mart', code: 'MMT', address: null },
        { id: 'client-daraz', name: 'Daraz', code: 'DRZ', address: null },
      ],
      drivers: [],
      statuses: [],
      priorities: [],
      taskTypes: [],
      serviceLevels: [
        { id: 'sl-1', name: 'Expedite' },
        { id: 'sl-2', name: 'Next Day' },
      ],
    }),
  };
  // Anything else the form asks for (previewDistance included) never answers.
  const api = new Proxy(known, {
    get: (target, key: string) => (target[key] ??= vi.fn(() => new Promise(() => {}))),
  });
  return { ApiError, api };
});

/** The real picker needs a map. This one always picks the same address, whose postcode nobody knows. */
vi.mock('../components/AddressAutocomplete', () => ({
  AddressField: ({ label, onSave }: { label: string; onSave: (a: unknown) => void }) => (
    <button
      type="button"
      onClick={() =>
        onSave({ line1: '9 Bay St', city: 'Toronto', province: 'ON', postcode: '', lat: 43.64, lng: -79.37 })
      }
    >
      Pick {label}
    </button>
  ),
}));

const quotes = (current: unknown) => ({
  consignmentId: 'c1',
  orderNo: 'DRZ-20260815-0001',
  status: 'ASSIGNED',
  locked: current !== null,
  orderInputsKey: null,
  orderMissing: [],
  current,
  versions: [],
  sourceQuickQuote: null,
  changedSinceQuote: [],
  priceLog: [],
});

/** A saved quote, down to what the card reads from it when it opens. */
const QUOTE = {
  id: 'q1',
  client: { id: 'client-mini-mart', name: 'Mini Mart', code: 'MMT', taxExempt: false },
  serviceLevel: { id: 'sl-1', name: 'Expedite' },
  additionalServiceIds: [],
  pickup: { postcode: 'L4Z 1S1', lat: 43.59, lng: -79.64 },
  drop: { postcode: 'M5V 2T6', lat: 43.65, lng: -79.38 },
  pickupAfter: null,
  deliverBefore: null,
  match: { status: 'MATCHED' },
  values: Object.fromEntries(VALUE_FIELDS.map((f) => [f, { final: 0, changed: false }])),
  services: [],
  changes: [],
  afterHours: { included: false, suggested: false },
  distance: { source: 'MEASURED', km: 27.41 },
  final: { discountPct: 0 },
};

// The windows are read once: a later call could differ and read as an edit.
const WINDOWS = defaultWindows();

function orderOf(status: TaskStatus, over: Partial<Task> = {}): Task {
  return {
    ...makeTask({
      id: 'c1',
      status,
      serviceLevelId: 'sl-1',
      // Both ends pinned, as a real order is — the distance field may ask for a preview.
      dispatchLat: 43.59,
      dispatchLng: -79.64,
      destLat: 43.65,
      destLng: -79.38,
      billableDistanceKm: 27.41,
      pickupAfterFull: WINDOWS.pickupAfter,
      pickupBeforeFull: WINDOWS.pickupBefore,
      deliverAfterFull: WINDOWS.deliverAfter,
      deliverBeforeFull: WINDOWS.deliverBefore,
    }),
    orderNo: 'DRZ-20260815-0001',
    ...over,
  };
}

function renderModal(
  task: Task,
  {
    onSave = vi.fn().mockResolvedValue(true),
    currentQuote = null,
  }: { onSave?: ReturnType<typeof vi.fn>; currentQuote?: unknown } = {},
) {
  vi.mocked(api.getOrderQuotes).mockResolvedValue(quotes(currentQuote) as never);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const onClose = vi.fn();
  const onChangeStatus = vi.fn();
  const ui = (t: Task) => (
    <QueryClientProvider client={client}>
      <ToastProvider>
        <TaskCardModal open task={t} onClose={onClose} onSave={onSave as never} onChangeStatus={onChangeStatus} />
      </ToastProvider>
    </QueryClientProvider>
  );
  const view = render(ui(task));
  return { client, onSave, onClose, onChangeStatus, show: (t: Task) => view.rerender(ui(t)) };
}

/** An answer the test gives when it is ready to. */
function deferred() {
  let answer!: (ok: boolean) => void;
  const promise = new Promise<boolean>((resolve) => { answer = resolve; });
  return { promise, answer };
}

const externalId = () => screen.getByPlaceholderText('Leave blank to use the order number') as HTMLInputElement;
const typeExternalId = (value: string) => fireEvent.change(externalId(), { target: { value } });
// `hidden`: Radix hides the card from the a11y tree while the reason step is open.
const saveAndClose = () => screen.getByRole('button', { name: 'Save & Close', hidden: true });
const reasonStep = () => screen.findByRole('dialog', { name: 'Why is this order being changed?' });
const noReasonStep = () => expect(screen.queryByText('Why is this order being changed?')).toBeNull();

async function giveReason(reason: string) {
  const step = await reasonStep();
  fireEvent.change(within(step).getByLabelText('Reason'), { target: { value: reason } });
  fireEvent.click(within(step).getByRole('button', { name: 'Save changes' }));
}

describe('TaskCardModal: the number of the order', () => {
  const OURS = 'DRZ-20260815-0001';
  const title = () => screen.getByRole('dialog').getAttribute('aria-labelledby')!;
  const titleText = () => document.getElementById(title())?.textContent;
  const oldLabels = () => screen.queryByText(/Labels printed with the old External ID will not scan/);

  it('is titled by the External ID with ours beside it, or by ours alone', () => {
    const { show } = renderModal(orderOf('ASSIGNED', { externalId: 'PO-1001' }));
    expect(titleText()).toBe(`PO-1001${OURS}Assigned`);

    // The server stores our own number there when none was typed.
    show(orderOf('ASSIGNED', { externalId: OURS }));
    expect(titleText()).toBe(`${OURS}Assigned`);
  });

  it('warns about printed labels when the External ID changes, until the order is delivered', () => {
    const { show } = renderModal(orderOf('AT_PICKUP', { externalId: 'PO-1001' }));
    typeExternalId('PO-1002');
    expect(oldLabels()).toBeInTheDocument();

    show(orderOf('DELIVERED', { externalId: 'PO-1001' }));
    typeExternalId('PO-1002');
    expect(oldLabels()).toBeNull();
  });
});

describe('TaskCardModal: an order can be edited at any status', () => {
  it.each<TaskStatus>(['EN_ROUTE_TO_PICKUP', 'PICKED_UP', 'DELIVERED', 'FAILED', 'CANCELLED'])(
    'opens a %s order for editing, without the quote tick',
    (status) => {
      renderModal(orderOf(status));
      expect(externalId()).toBeEnabled();
      expect(saveAndClose()).toBeEnabled();
      // Quotes still lock when the run starts, as before.
      expect(screen.queryByText('Save this quote with the order')).toBeNull();
    },
  );

  it('asks a started order for a reason, and saves with it', async () => {
    const save = deferred();
    const { onSave, onClose } = renderModal(orderOf('AT_DELIVERY'), { onSave: vi.fn(() => save.promise) });

    typeExternalId('PO-778');
    fireEvent.click(saveAndClose());
    const step = await reasonStep();
    expect(step).toHaveTextContent('This order is At Delivery.');
    expect(onSave).not.toHaveBeenCalled();

    // Spaces are not a reason.
    const confirm = within(step).getByRole('button', { name: 'Save changes' });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(step).getByLabelText('Reason'), { target: { value: '  a  ' } });
    expect(confirm).toBeDisabled();

    fireEvent.change(within(step).getByLabelText('Reason'), { target: { value: '  Client sent a new PO  ' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      'c1', expect.objectContaining({ externalId: 'PO-778' }), [], 'Client sent a new PO',
    );

    // Not closed, and not saved twice, until the server has answered.
    expect(within(step).getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
    save.answer(true);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('just closes a started order when nothing was changed', async () => {
    const { onSave, onClose } = renderModal(orderOf('AT_DELIVERY'));
    typeExternalId('PO-778');
    typeExternalId('');
    fireEvent.click(saveAndClose());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    noReasonStep();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('goes Back to the form with nothing saved and nothing lost', async () => {
    const { onSave } = renderModal(orderOf('AT_PICKUP'));
    typeExternalId('PO-1');
    fireEvent.click(saveAndClose());
    fireEvent.click(within(await reasonStep()).getByRole('button', { name: 'Back' }));

    await waitFor(noReasonStep);
    expect(externalId().value).toBe('PO-1');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('keeps the form and the reason when the server refuses, for the next try', async () => {
    const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { client, onClose } = renderModal(orderOf('PICKED_UP'), { onSave });
    const refetch = vi.spyOn(client, 'invalidateQueries');

    typeExternalId('PO-2');
    fireEvent.click(saveAndClose());
    await giveReason('Wrong PO on the label');

    await waitFor(noReasonStep);
    expect(onClose).not.toHaveBeenCalled();
    expect(externalId().value).toBe('PO-2');
    expect(externalId()).toBeEnabled();
    // The refusal may mean the card was out of date.
    expect(refetch).toHaveBeenCalledWith({ queryKey: ['consignment', 'c1'] });

    fireEvent.click(saveAndClose());
    const step = await reasonStep();
    expect(within(step).getByLabelText('Reason')).toHaveValue('Wrong PO on the label');
    fireEvent.click(within(step).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenLastCalledWith(
      'c1', expect.objectContaining({ externalId: 'PO-2' }), [], 'Wrong PO on the label',
    );
  });
});

describe('TaskCardModal: an order that has not started', () => {
  it('saves without a reason, and closes only once it is saved', async () => {
    const save = deferred();
    const { onSave, onClose } = renderModal(orderOf('ASSIGNED'), { onSave: vi.fn(() => save.promise) });
    expect(screen.getByText('Save this quote with the order')).toBeInTheDocument();

    typeExternalId('PO-3');
    fireEvent.click(saveAndClose());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith('c1', expect.objectContaining({ externalId: 'PO-3' }), []);
    noReasonStep();

    // Nothing can be typed that the save under way would not carry.
    expect(externalId()).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
    save.answer(true);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('stays open with what was typed when the server refuses', async () => {
    const { onSave, onClose } = renderModal(orderOf('UNASSIGNED'), { onSave: vi.fn().mockResolvedValue(false) });
    typeExternalId('PO-4');
    fireEvent.click(saveAndClose());

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(externalId()).toBeEnabled());
    expect(externalId().value).toBe('PO-4');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('TaskCardModal: the order changes while the window is open', () => {
  it('keeps what was typed when the driver moves it, and then asks for the reason', async () => {
    const order = orderOf('ASSIGNED');
    const { onSave, show } = renderModal(order);
    typeExternalId('PO-5');

    // The refetch a driver's tap causes: same order, new object, new status.
    show({ ...order, status: 'EN_ROUTE_TO_PICKUP' });
    expect(externalId().value).toBe('PO-5');

    fireEvent.click(saveAndClose());
    await reasonStep();
    expect(onSave).not.toHaveBeenCalled();
  });

  describe('because the pin of an imported order was found', () => {
    const ITEM: TaskItem = { id: 'i1', barcode: '', description: 'Box', qty: 1, weightLb: null, lengthIn: null, widthIn: null, heightIn: null, cubic: null };
    const PIN = { destLat: 43.651, destLng: -79.38, destProvince: 'ON', destPostcode: 'M5V 2T6' };
    const imported = () =>
      orderOf('ASSIGNED', { dest: '4 King St', destCity: 'Toronto', destLat: null, destLng: null, items: [ITEM] });

    it('takes the pin, province and postcode, and keeps what was typed', async () => {
      const order = imported();
      const { onSave, onChangeStatus, show } = renderModal(order);
      typeExternalId('PO-8');
      show({ ...order, ...PIN, items: [{ ...ITEM }] });
      expect(externalId().value).toBe('PO-8');

      // Still counted as typed and not saved.
      fireEvent.click(screen.getByRole('button', { name: 'More' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Change Status' }));
      fireEvent.click(within(await screen.findByRole('dialog', { name: 'Leave without saving?' })).getByRole('button', { name: 'Cancel' }));
      expect(onChangeStatus).not.toHaveBeenCalled();

      fireEvent.click(saveAndClose());
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave).toHaveBeenCalledWith('c1', expect.objectContaining({ externalId: 'PO-8', ...PIN }), [ITEM]);
    });

    it('is not something the operator typed', async () => {
      const order = imported();
      const { onChangeStatus, show } = renderModal(order);
      show({ ...order, ...PIN });
      fireEvent.click(screen.getByRole('button', { name: 'More' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Change Status' }));
      expect(onChangeStatus).toHaveBeenCalledWith('c1');
    });

    it('leaves an address the operator picked meanwhile alone', async () => {
      const order = imported();
      const { onSave, show } = renderModal(order);
      fireEvent.click(screen.getByRole('button', { name: 'Pick Drop address' }));
      show({ ...order, ...PIN });
      fireEvent.click(saveAndClose());
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ dest: '9 Bay St', destLat: 43.64, destLng: -79.37, destPostcode: '' }),
        [ITEM],
      );
    });
  });

  it('shows the new version when someone else edited the order', () => {
    const order = orderOf('ASSIGNED', { externalId: 'OLD' });
    const { show } = renderModal(order);
    show({ ...order, externalId: 'NEW' });
    expect(externalId().value).toBe('NEW');
  });

  it('does not close another order when an old save lands', async () => {
    const save = deferred();
    const { onSave, onClose, show } = renderModal(orderOf('ASSIGNED'), { onSave: vi.fn(() => save.promise) });
    fireEvent.click(saveAndClose());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    show(orderOf('ASSIGNED', { id: 'c2', orderNo: 'DRZ-20260815-0002' }));
    expect(saveAndClose()).toBeEnabled();
    save.answer(true);
    await save.promise;
    await new Promise((r) => setTimeout(r, 0));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('TaskCardModal: a quoted order that has started', () => {
  const WARNING = /the quoted price will no longer apply; the rate card will be used/i;

  async function pickLevel(name: string) {
    fireEvent.click(await screen.findByText('Expedite'));
    fireEvent.click(await screen.findByRole('option', { name }));
  }

  it('warns when the service level changed', async () => {
    renderModal(orderOf('PICKED_UP'), { currentQuote: QUOTE });
    await pickLevel('Next Day');
    fireEvent.click(saveAndClose());
    expect(within(await reasonStep()).getByText(WARNING)).toBeInTheDocument();
  });

  it('says nothing when customer and level are the same', async () => {
    renderModal(orderOf('PICKED_UP'), { currentQuote: QUOTE });
    typeExternalId('PO-6');
    fireEvent.click(saveAndClose());
    expect(within(await reasonStep()).queryByText(WARNING)).toBeNull();
  });

  it('says nothing for an order without a quote', async () => {
    renderModal(orderOf('PICKED_UP'));
    await pickLevel('Next Day');
    fireEvent.click(saveAndClose());
    expect(within(await reasonStep()).queryByText(WARNING)).toBeNull();
  });
});

describe('TaskCardModal: an order on an invoice', () => {
  const customer = () => screen.getByRole('button', { name: /^Customer:/ });

  it('locks only the customer, and says which invoice', () => {
    renderModal(orderOf('DELIVERED', { invoiceNumber: 'INV-12' }));
    expect(customer()).toBeDisabled();
    expect(screen.getByTestId('customer-locked')).toHaveTextContent('On invoice INV-12');
    expect(externalId()).toBeEnabled();
  });

  it('leaves the customer open on an order that is on no invoice', () => {
    renderModal(orderOf('DELIVERED', { invoiceNumber: null }));
    expect(customer()).toBeEnabled();
    expect(screen.queryByTestId('customer-locked')).toBeNull();
  });

  it('puts the customer back when the order was invoiced while the window was open', async () => {
    const order = orderOf('DELIVERED', { invoiceNumber: null });
    const { show } = renderModal(order);
    typeExternalId('PO-7');
    fireEvent.click(customer());
    fireEvent.click(await screen.findByRole('option', { name: /^Daraz/ }));
    expect(screen.getByTestId('picked-customer')).toHaveTextContent('Daraz');

    show({ ...order, invoiceNumber: 'INV-12' });
    expect(screen.getByTestId('picked-customer')).toHaveTextContent('Mini Mart');
    expect(externalId().value).toBe('PO-7');
  });
});

describe('TaskCardModal: restarting from the card', () => {
  it.each<TaskStatus>(['FAILED', 'CANCELLED'])('offers Restart on a %s order', (status) => {
    const { onChangeStatus } = renderModal(orderOf(status));
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(onChangeStatus).toHaveBeenCalledWith('c1');
  });

  it('keeps Change Status in the More menu at every status', async () => {
    const user = userEvent.setup();
    const { onChangeStatus } = renderModal(orderOf('DELIVERED'));
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('button', { name: 'Change Status' }));
    expect(onChangeStatus).toHaveBeenCalledWith('c1');
  });

  describe('with something typed and not saved', () => {
    const question = () => screen.findByRole('dialog', { name: 'Leave without saving?' });

    it('asks before Restart, and keeps everything when the operator stays', async () => {
      const { onChangeStatus } = renderModal(orderOf('FAILED'));
      typeExternalId('FIXED-REF');
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));

      const dialog = await question();
      expect(onChangeStatus).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByText('Leave without saving?')).toBeNull());
      expect(externalId().value).toBe('FIXED-REF');
      expect(onChangeStatus).not.toHaveBeenCalled();
    });

    it('goes on to Change status once the operator agrees to lose it', async () => {
      const { onChangeStatus, onSave } = renderModal(orderOf('CANCELLED'));
      typeExternalId('FIXED-REF');
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
      fireEvent.click(within(await question()).getByRole('button', { name: 'Leave without saving' }));
      expect(onChangeStatus).toHaveBeenCalledWith('c1');
      expect(onSave).not.toHaveBeenCalled();
    });

    it('asks from the More menu too, and for a removed item', async () => {
      const item: TaskItem = {
        id: 'i1', barcode: '', description: 'Box', qty: 1, weightLb: 2,
        lengthIn: null, widthIn: null, heightIn: null, cubic: 0,
      };
      const user = userEvent.setup();
      const { onChangeStatus } = renderModal(orderOf('DELIVERED', { items: [item] }));
      await user.click(screen.getByRole('button', { name: /^(Delete|Remove)/ }));
      await user.click(screen.getByRole('button', { name: 'More' }));
      await user.click(await screen.findByRole('button', { name: 'Change Status' }));
      expect(await question()).toBeInTheDocument();
      expect(onChangeStatus).not.toHaveBeenCalled();
    });

    it('does not ask when the typing was undone', () => {
      const item: TaskItem = {
        id: 'i1', barcode: '', description: 'Box', qty: 1, weightLb: 2,
        lengthIn: 10, widthIn: 10, heightIn: 10, cubic: 0.0164,
      };
      const { onChangeStatus } = renderModal(orderOf('FAILED', { externalId: 'PO-1', items: [item] }));
      typeExternalId('PO-2');
      typeExternalId('PO-1');
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
      expect(onChangeStatus).toHaveBeenCalledWith('c1');
    });
  });

  it('offers it on no other order', () => {
    renderModal(orderOf('DELIVERED'));
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull();
  });
});
