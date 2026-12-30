import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import { ApiError, api } from '@/lib/api';
import type { DriverDto, EarlierProofDto, OverrideResultDto, OverrideStatusInput, PodLegDto } from '@/lib/api';
import type { Task } from '@/domain/types';
import { makeTask } from '@/test/factory';
import { ChangeStatusModal, type ChangeStatusModalProps } from '../components/ChangeStatusModal';

/** Dispatch corrects one order or many. Plan, Problem 1: "What the operator sees" and "Bulk change status". */

const driver = (id: string, name: string, extra: Partial<DriverDto> = {}): DriverDto => ({
  id,
  name,
  code: null,
  mobile: null,
  active: true,
  activeLoad: 0,
  email: null,
  onShift: true,
  shiftStartedAt: null,
  shiftEndedAt: null,
  photoUrl: null,
  loginEmail: null,
  inHouse: false,
  defaultPassword: false,
  ...extra,
});

const ROSTER = [
  driver('d1', 'Bilal'),
  driver('d2', 'Sara', { code: 'SAR' }),
  driver('d3', 'Omar', { onShift: false }),
  driver('d4', 'Zain', { active: false }),
];

const order = (id: string, extra: Partial<Task> = {}) =>
  makeTask({
    id,
    orderNo: `DRZ-${id}`,
    status: 'AT_DELIVERY',
    driver: 'Bilal',
    driverId: 'd1',
    driverAssigned: true,
    proofLegs: ['PICKUP'],
    invoiceNumber: null,
    ...extra,
  });
const nobodys = { driver: '', driverId: '', driverAssigned: false };

const file = { mime: 'image/png', bytes: 1, url: 'https://files.test/x' };
const currentProof = (leg: PodLegDto['leg']): PodLegDto => ({
  leg,
  capturedAt: '2026-08-14T14:00:00.000Z',
  capturedByDriver: null,
  photo: file,
  signature: file,
  replacedAt: null,
  expiresInSeconds: 600,
});
const earlierProof = (leg: PodLegDto['leg'], extra: Partial<EarlierProofDto> = {}): EarlierProofDto => ({
  id: `${leg}-old`,
  leg,
  // 10:32 in Toronto.
  capturedAt: '2026-08-14T14:32:00.000Z',
  capturedByDriver: null,
  photo: file,
  signature: file,
  expiresInSeconds: 600,
  signedByName: 'Mrs Khan',
  supersededAt: '2026-08-14T16:00:00.000Z',
  supersededReason: 'Wrong house',
  neverCounted: false,
  ...extra,
});

/** The server's answer: `failed` ids refused, `skipped` ids already there, the rest changed. */
const answer = (
  input: OverrideStatusInput,
  { failed = [], skipped = [] }: { failed?: string[]; skipped?: string[] } = {},
): OverrideResultDto => {
  const updated = input.consignmentIds.filter((id) => !failed.includes(id) && !skipped.includes(id));
  return {
    status: input.status,
    updated,
    skipped,
    failed: failed.map((id) => ({ id, orderNo: `DRZ-${id}`, code: 'INTERNAL', message: `Refused ${id}` })),
    counts: {
      requested: input.consignmentIds.length,
      updated: updated.length,
      skipped: skipped.length,
      failed: failed.length,
    },
  };
};

let send: MockInstance<typeof api.overrideStatus>;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, 'listDrivers').mockResolvedValue({ data: ROSTER });
  vi.spyOn(api, 'getPod').mockResolvedValue({ proof: [], earlier: [] });
  send = vi.spyOn(api, 'overrideStatus').mockImplementation(async (input) => answer(input));
});

let client: QueryClient;
function open(tasks: Task[], extra: Partial<ChangeStatusModalProps> = {}) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const onDone = vi.fn();
  const ui = (props: Partial<ChangeStatusModalProps>) => (
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ChangeStatusModal open tasks={tasks} onClose={onClose} onDone={onDone} {...extra} {...props} />
      </ToastProvider>
    </QueryClientProvider>
  );
  const view = render(ui({}));
  return { onClose, onDone, update: (props: Partial<ChangeStatusModalProps>) => view.rerender(ui(props)) };
}

const pick = (name: string) => userEvent.click(screen.getByRole('radio', { name }));
/** Pasted rather than typed: a keystroke re-renders the whole window. */
const why = async (text = 'Checked by phone') => {
  await userEvent.click(screen.getByRole('textbox', { name: 'Reason' }));
  await userEvent.paste(text);
};
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const sent = () => send.mock.calls.map(([input]) => input);
const driverSelect = (name = 'Driver') => screen.findByRole('combobox', { name });

describe('ChangeStatusModal: one order', () => {
  it('offers all ten statuses in lifecycle order and marks the current one', () => {
    open([order('1')]);

    const statuses = within(screen.getByRole('group', { name: 'New status' })).getAllByRole('radio');
    expect(statuses.map((r) => (r as HTMLInputElement).value)).toEqual([
      'UNASSIGNED',
      'ASSIGNED',
      'EN_ROUTE_TO_PICKUP',
      'AT_PICKUP',
      'PICKED_UP',
      'EN_ROUTE_TO_DELIVERY',
      'AT_DELIVERY',
      'DELIVERED',
      'FAILED',
      'CANCELLED',
    ]);
    expect(statuses.every((r) => !(r as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByRole('radio', { name: 'At Delivery' })).toHaveAccessibleDescription(/^Current status\./);
    expect(screen.getAllByText('Current status.')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Change status of DRZ-1' })).toBeInTheDocument();
  });

  it('needs a status and a reason, and says which is missing', async () => {
    open([order('1')]);
    expect(screen.getByRole('button', { name: 'Change status' })).toBeDisabled();
    expect(screen.getByText('Pick a status.')).toBeInTheDocument();

    await pick('Delivered');
    expect(screen.getByRole('button', { name: 'Change to Delivered' })).toBeDisabled();
    expect(screen.getByText('Give a reason, at least 3 characters.')).toBeInTheDocument();

    await why('  a ');
    expect(screen.getByRole('button', { name: 'Change to Delivered' })).toBeDisabled();
    await why('bcd');
    expect(screen.getByRole('button', { name: 'Change to Delivered' })).toBeEnabled();
  });

  it('keeps the current driver unless another is picked, then says what happened and closes', async () => {
    const { onClose, onDone } = open([order('1')]);
    await pick('Delivered');
    expect(await driverSelect()).toHaveValue('d1');
    await why('  Receiver called  ');
    await press('Change to Delivered');

    expect(await screen.findByText('DRZ-1 changed to Delivered')).toBeInTheDocument();
    expect(sent()).toEqual([{ consignmentIds: ['1'], status: 'DELIVERED', reason: 'Receiver called' }]);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('names the order by its External ID when it has one, with ours beside it', async () => {
    open([order('1', { externalId: 'PO-1001' })]);
    expect(screen.getByRole('dialog', { name: /^Change status of PO-1001\s*DRZ-1$/ })).toBeInTheDocument();
    await pick('Delivered');
    await why();
    await press('Change to Delivered');
    expect(await screen.findByText('PO-1001 changed to Delivered')).toBeInTheDocument();
  });

  it('offers only drivers who can take work, plus the order’s own', async () => {
    open([order('1', { driver: 'Omar', driverId: 'd3' })]);
    await pick('Assigned');

    const select = await driverSelect();
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(4));
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Pick a driver',
      'Omar (current driver, off shift)',
      'Bilal',
      'Sara (SAR)',
    ]);
    expect(select).toHaveValue('d3');
  });

  it('restarts with another driver in one step', async () => {
    open([order('1')]);
    await pick('Assigned');
    await screen.findByRole('option', { name: 'Sara (SAR)' });
    await userEvent.selectOptions(await driverSelect(), 'd2');
    await why();
    await press('Change to Assigned');

    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(sent()[0]).toMatchObject({ status: 'ASSIGNED', driverId: 'd2', driverForAll: true });
  });

  it('drops a picked driver who went off shift, instead of sending them again', async () => {
    open([order('1')]);
    await pick('Assigned');
    await screen.findByRole('option', { name: 'Sara (SAR)' });
    await userEvent.selectOptions(await driverSelect(), 'd2');
    await why();
    expect(screen.getByRole('button', { name: 'Change to Assigned' })).toBeEnabled();

    vi.mocked(api.listDrivers).mockResolvedValue({
      data: ROSTER.map((d) => (d.id === 'd2' ? { ...d, onShift: false } : d)),
    });
    await act(() => client.invalidateQueries({ queryKey: ['drivers'] }));
    expect(await screen.findByText('Pick a driver.')).toBeInTheDocument();
    expect(await driverSelect()).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Change to Assigned' })).toBeDisabled();
  });

  it('asks for a driver when the order has none, but not to close it off', async () => {
    open([order('1', { ...nobodys, status: 'UNASSIGNED', proofLegs: [] })]);
    await pick('Delivered');
    await why();
    expect(await driverSelect()).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Change to Delivered' })).toBeDisabled();
    expect(screen.getByText('Pick a driver.')).toBeInTheDocument();

    await pick('Cancelled');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    await press('Change to Cancelled');
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(sent()[0]).toEqual({ consignmentIds: ['1'], status: 'CANCELLED', reason: 'Checked by phone' });
  });

  it('has nothing to do for the same status, unless the driver changes', async () => {
    open([order('1')]);
    await why();
    await pick('At Delivery');
    expect(screen.getByRole('button', { name: 'Change to At Delivery' })).toBeDisabled();
    expect(screen.getByText(/This order is already At Delivery\. Pick another status/)).toBeInTheDocument();

    await screen.findByRole('option', { name: 'Sara (SAR)' });
    await userEvent.selectOptions(await driverSelect(), 'd2');
    await press('Change driver');
    expect(await screen.findByText('Driver changed on DRZ-1')).toBeInTheDocument();
    expect(sent()[0]).toMatchObject({ status: 'AT_DELIVERY', driverId: 'd2', driverForAll: true });
  });

  it('follows a driver swap made elsewhere instead of undoing it', async () => {
    const { update } = open([order('1')]);
    await pick('Delivered');
    await why();
    update({ tasks: [order('1', { driver: 'Sara', driverId: 'd2' })] });

    expect(await driverSelect()).toHaveValue('d2');
    await press('Change to Delivered');
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(sent()[0]).not.toHaveProperty('driverId');
  });

  it('warns about the proofs a step back puts into history, and about the invoice', async () => {
    open([order('1', { status: 'DELIVERED', proofLegs: ['PICKUP', 'DELIVERY'], invoiceNumber: 'INV-12' })]);
    const warnings = () =>
      within(screen.getByRole('list', { name: 'Before you confirm' })).getAllByRole('listitem').map((li) => li.textContent);

    await pick('Assigned');
    expect(warnings()).toEqual([
      'The pickup and delivery proofs will be kept in history.',
      'On invoice INV-12: the invoice will not change.',
    ]);

    await pick('At Delivery');
    expect(warnings()[0]).toBe('The delivery proof will be kept in history.');

    // Closing an order off touches no proof.
    await pick('Failed');
    expect(warnings()).toEqual(['On invoice INV-12: the invoice will not change.']);
  });

  it('warns about nothing when the server did not say what the order has', async () => {
    open([order('1', { status: 'DELIVERED', proofLegs: undefined, invoiceNumber: undefined })]);
    await pick('Assigned');
    expect(screen.queryByRole('list', { name: 'Before you confirm' })).not.toBeInTheDocument();
  });

  it('shows the server’s reason inline when the request is refused, and can try again', async () => {
    send.mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'You need operator access'));
    const { onClose, onDone } = open([order('1')]);
    await pick('Delivered');
    await why();
    await press('Change to Delivered');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You need operator access');
    expect(alert).toHaveFocus();
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    // What was typed is still there.
    await press('Change to Delivered');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('puts a lost connection in plain words', async () => {
    send.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    open([order('1')]);
    await pick('Cancelled');
    await why();
    await press('Change to Cancelled');
    expect(await screen.findByRole('alert')).toHaveTextContent('No answer from the server.');
  });

  it('asks for a driver after the server says the order has none', async () => {
    send.mockResolvedValueOnce({
      ...answer({ consignmentIds: ['1'], status: 'DELIVERED', reason: 'x' }, { failed: ['1'] }),
      failed: [{ id: '1', orderNo: 'DRZ-1', code: 'DRIVER_REQUIRED', message: 'Pick a driver for this order' }],
    });
    open([order('1')]);
    await pick('Delivered');
    await why();
    await press('Change to Delivered');

    expect(await screen.findByRole('alert')).toHaveTextContent('This order was not changed: Pick a driver');
    expect(await driverSelect()).toHaveValue('');
    await userEvent.selectOptions(await driverSelect(), 'd1');
    await press('Change to Delivered');
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(sent()[1]).toMatchObject({ driverId: 'd1', driverForAll: true });
  });

  it('can load the drivers again when that failed', async () => {
    vi.spyOn(api, 'listDrivers').mockRejectedValueOnce(new Error('down')).mockResolvedValue({ data: ROSTER });
    open([order('1')]);
    await pick('Assigned');
    expect(await screen.findByText('The driver list could not be loaded.')).toBeInTheDocument();
    // The order's own driver can be kept all the same.
    expect(await driverSelect()).toHaveValue('d1');

    await press('Try again');
    expect(await screen.findByRole('option', { name: 'Sara (SAR)' })).toBeInTheDocument();
  });

  it('waits for the order to load, and starts empty again the next time', async () => {
    const { update } = open([]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    update({ tasks: [order('1')] });
    await pick('Delivered');
    await why();
    update({ open: false });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    update({ open: true, tasks: [order('2')] });
    expect(screen.getByRole('dialog', { name: 'Change status of DRZ-2' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Reason' })).toHaveValue('');
    expect(screen.queryByRole('radio', { checked: true })).not.toBeInTheDocument();
  });
});

describe('ChangeStatusModal: earlier proofs', () => {
  it('offers the proof taken last with who signed it, and uses it only when ticked', async () => {
    vi.spyOn(api, 'getPod').mockResolvedValue({
      proof: [currentProof('PICKUP')],
      earlier: [
        // An earlier try that reached the server late, and so was archived last.
        earlierProof('DELIVERY', {
          id: 'late',
          signedByName: 'A neighbour',
          capturedAt: '2026-08-14T13:00:00.000Z',
          supersededAt: '2026-08-14T18:00:00.000Z',
          capturedByDriver: { id: 'd1', name: 'Bilal' },
          neverCounted: true,
        }),
        earlierProof('DELIVERY', { id: 'older', signedByName: 'Someone else', supersededAt: '2026-08-14T15:00:00.000Z' }),
        earlierProof('DELIVERY'),
        earlierProof('PICKUP', { id: 'unused', signedByName: 'Depot' }),
      ],
    });
    open([order('1')]);
    await why();
    await pick('Delivered');

    const tick = await screen.findByRole('checkbox', {
      name: 'Use the earlier proof (signed by Mrs Khan, Aug 14, 10:32 AM)',
    });
    expect(tick).not.toBeChecked();
    await userEvent.click(tick);
    await press('Change to Delivered');
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(sent()[0]).toMatchObject({ useEarlierProofs: true });
  });

  it('shows only the time for a proof taken today', async () => {
    const now = new Date();
    vi.spyOn(api, 'getPod').mockResolvedValue({
      proof: [],
      earlier: [earlierProof('PICKUP', { capturedAt: now.toISOString() })],
    });
    open([order('1', { status: 'ASSIGNED', proofLegs: [] })]);
    await pick('Picked Up');
    const time = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Toronto' });
    expect(
      await screen.findByRole('checkbox', { name: `Use the earlier proof (signed by Mrs Khan, ${time})` }),
    ).toBeInTheDocument();
  });

  it('names both stops when both proofs come back', async () => {
    vi.spyOn(api, 'getPod').mockResolvedValue({
      proof: [],
      earlier: [earlierProof('DELIVERY'), earlierProof('PICKUP', { signedByName: null })],
    });
    open([order('1', { status: 'ASSIGNED', proofLegs: [] })]);
    await pick('Delivered');
    expect(
      await screen.findByRole('checkbox', {
        name: 'Use the earlier proofs (pickup taken Aug 14, 10:32 AM; delivery signed by Mrs Khan, Aug 14, 10:32 AM)',
      }),
    ).toBeInTheDocument();
  });

  it('offers nothing before Picked Up, or when every stop has its proof', async () => {
    vi.spyOn(api, 'getPod').mockResolvedValue({
      proof: [currentProof('PICKUP')],
      earlier: [earlierProof('PICKUP'), earlierProof('DELIVERY')],
    });
    open([order('1')]);
    await pick('Assigned');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(api.getPod).not.toHaveBeenCalled();

    await pick('Delivered');
    await userEvent.click(await screen.findByRole('checkbox'));
    // The pickup has a current proof, so the tick made for Delivered must not travel along.
    await pick('Picked Up');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await why();
    await press('Change to Picked Up');
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(sent()[0]).not.toHaveProperty('useEarlierProofs');
  });

  it('offers it only when the run changes something, because the server skips the rest', async () => {
    vi.spyOn(api, 'getPod').mockResolvedValue({ proof: [], earlier: [earlierProof('DELIVERY')] });
    open([order('1', { status: 'DELIVERED', proofLegs: [] })]);
    await why();
    await pick('Delivered');
    await waitFor(() => expect(screen.queryByText('Looking for an earlier proof…')).not.toBeInTheDocument());
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

    // Giving it another driver is a change, and the proof can come back with it.
    await screen.findByRole('option', { name: 'Sara (SAR)' });
    await userEvent.selectOptions(await driverSelect(), 'd2');
    await userEvent.click(await screen.findByRole('checkbox', { name: /^Use the earlier proof/ }));
    await press('Change driver');
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(sent()[0]).toMatchObject({ driverId: 'd2', useEarlierProofs: true });
  });

  it('takes a proof that never counted only from the driver who ends up with the order', async () => {
    vi.spyOn(api, 'getPod').mockResolvedValue({
      proof: [currentProof('PICKUP')],
      earlier: [
        earlierProof('DELIVERY', {
          id: 'late',
          signedByName: 'Mr Ali',
          capturedAt: '2026-08-14T15:00:00.000Z',
          capturedByDriver: { id: 'd2', name: 'Sara' },
          neverCounted: true,
        }),
        // This one did count once, so it does not matter whose it is.
        earlierProof('DELIVERY', { capturedByDriver: { id: 'd3', name: 'Omar' } }),
      ],
    });
    open([order('1')]);
    await pick('Delivered');
    expect(
      await screen.findByRole('checkbox', { name: 'Use the earlier proof (signed by Mrs Khan, Aug 14, 10:32 AM)' }),
    ).toBeInTheDocument();

    await screen.findByRole('option', { name: 'Sara (SAR)' });
    await userEvent.selectOptions(await driverSelect(), 'd2');
    expect(
      screen.getByRole('checkbox', { name: 'Use the earlier proof (signed by Mr Ali, Aug 14, 11:00 AM)' }),
    ).toBeInTheDocument();
  });

  it('unticks when another driver changes which proof is offered', async () => {
    vi.spyOn(api, 'getPod').mockResolvedValue({
      proof: [currentProof('PICKUP')],
      earlier: [
        earlierProof('DELIVERY', {
          id: 'late',
          signedByName: 'Mr Ali',
          capturedAt: '2026-08-14T15:00:00.000Z',
          capturedByDriver: { id: 'd2', name: 'Sara' },
          neverCounted: true,
        }),
        earlierProof('DELIVERY'),
      ],
    });
    open([order('1')]);
    await pick('Delivered');
    await userEvent.click(await screen.findByRole('checkbox', { name: /signed by Mrs Khan/ }));
    expect(screen.getByRole('checkbox', { name: /signed by Mrs Khan/ })).toBeChecked();

    // The tick was for Mrs Khan's signature. Nobody agreed to Mr Ali's.
    await screen.findByRole('option', { name: 'Sara (SAR)' });
    await userEvent.selectOptions(await driverSelect(), 'd2');
    expect(screen.getByRole('checkbox', { name: /signed by Mr Ali/ })).not.toBeChecked();
  });

  it('offers nothing when the only earlier proof never counted and is not of that driver', async () => {
    const late = { capturedByDriver: { id: 'd2', name: 'Sara' }, neverCounted: true };
    vi.spyOn(api, 'getPod').mockResolvedValue({
      proof: [currentProof('PICKUP')],
      // Nor when the server no longer knows who took it.
      earlier: [earlierProof('DELIVERY', late), earlierProof('DELIVERY', { ...late, id: 'nobodys', capturedByDriver: null })],
    });
    open([order('1', nobodys)]);
    await why();
    await pick('Delivered');
    await waitFor(() => expect(screen.queryByText('Looking for an earlier proof…')).not.toBeInTheDocument());
    // No driver yet, so nobody's late proof can be promised.
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

    await screen.findByRole('option', { name: 'Sara (SAR)' });
    await userEvent.selectOptions(await driverSelect(), 'd2');
    await userEvent.click(screen.getByRole('checkbox', { name: /^Use the earlier proof \(/ }));

    // The tick was for Sara's proof: it must not travel along to Bilal.
    await userEvent.selectOptions(await driverSelect(), 'd1');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await press('Change to Delivered');
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(sent()[0]).toMatchObject({ driverId: 'd1' });
    expect(sent()[0]).not.toHaveProperty('useEarlierProofs');
  });

  it('still lets the operator ask for it when the proofs could not be read', async () => {
    vi.spyOn(api, 'getPod').mockRejectedValue(new Error('down'));
    open([order('1')]);
    await pick('Delivered');
    expect(
      await screen.findByRole('checkbox', { name: 'Use the earlier proof, if there is one' }),
    ).toBeInTheDocument();
  });
});

/** The POD report prints "Marked delivered by dispatch, no proof" with this reason, and the customer gets it. */
describe('ChangeStatusModal: Delivered without a proof', () => {
  const PRINTED = "Without a delivery proof, the reason is printed on the customer's POD report.";

  it('says that the customer will read the reason, only for Delivered', async () => {
    open([order('1')]);
    await pick('Picked Up');
    expect(screen.queryByText(PRINTED)).not.toBeInTheDocument();
    await pick('Delivered');
    expect(screen.getByText(PRINTED)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Reason' })).toHaveAccessibleDescription(new RegExp(PRINTED));
  });

  it('says nothing once an earlier delivery proof is brought back', async () => {
    vi.spyOn(api, 'getPod').mockResolvedValue({ proof: [], earlier: [earlierProof('DELIVERY')] });
    open([order('1')]);
    await pick('Delivered');
    expect(screen.getByText(PRINTED)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('checkbox', { name: /^Use the earlier proof/ }));
    expect(screen.queryByText(PRINTED)).not.toBeInTheDocument();
  });

  it('says nothing when there is a proof, or when the server did not say', async () => {
    const { update } = open([order('1', { proofLegs: ['PICKUP', 'DELIVERY'] })]);
    await pick('Delivered');
    expect(screen.queryByText(PRINTED)).not.toBeInTheDocument();

    update({ open: false });
    update({ open: true, tasks: [order('2', { proofLegs: undefined })] });
    await pick('Delivered');
    expect(screen.queryByText(PRINTED)).not.toBeInTheDocument();
  });

  it('says it for many orders when one of those that change has none', async () => {
    const proved = order('1', { proofLegs: ['PICKUP', 'DELIVERY'] });
    const { update } = open([proved, order('2')]);
    await pick('Delivered');
    expect(screen.getByText(PRINTED)).toBeInTheDocument();

    // The one without a proof is Delivered already, so its reason stays the old one.
    update({ open: false });
    update({ open: true, tasks: [proved, order('2', { status: 'DELIVERED' })] });
    await pick('Delivered');
    expect(screen.queryByText(PRINTED)).not.toBeInTheDocument();
  });
});

describe('ChangeStatusModal: many orders', () => {
  it('lets each order keep its own driver and asks only for the ones without', async () => {
    open([order('1'), order('2', { driver: 'Omar', driverId: 'd3' }), order('3', nobodys), order('4', nobodys)]);
    await why();
    await pick('Delivered');

    expect(screen.getByRole('radio', { name: 'Each order keeps its own driver' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Change 4 orders to Delivered' })).toBeDisabled();

    await screen.findByRole('option', { name: 'Sara (SAR)' });
    await userEvent.selectOptions(await driverSelect('2 orders have no driver. Pick one for them'), 'd2');
    await press('Change 4 orders to Delivered');

    expect(await screen.findByText('4 orders changed to Delivered')).toBeInTheDocument();
    expect(sent()).toEqual([
      { consignmentIds: ['1', '2', '3', '4'], status: 'DELIVERED', reason: 'Checked by phone', driverId: 'd2' },
    ]);
  });

  it('asks for no driver when every order has one', async () => {
    open([order('1'), order('2')]);
    await why();
    await pick('Delivered');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    await press('Change 2 orders to Delivered');
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(sent()[0]).not.toHaveProperty('driverId');
  });

  it('gives them all to one driver when asked, and does not reuse a pick made for a few', async () => {
    open([order('1'), order('2', nobodys)]);
    await why();
    await pick('Assigned');
    await screen.findByRole('option', { name: 'Sara (SAR)' });
    await userEvent.selectOptions(await driverSelect('1 order has no driver. Pick one for it'), 'd1');

    await pick('One driver for all 2');
    const select = await driverSelect('Pick the driver for all of them');
    expect(select).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Change 2 orders to Assigned' })).toBeDisabled();
    await userEvent.selectOptions(select, 'd2');
    await press('Change 2 orders to Assigned');
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(sent()[0]).toMatchObject({ driverId: 'd2', driverForAll: true });
  });

  it('counts what will happen before the operator confirms', async () => {
    open([
      order('1', { status: 'DELIVERED', proofLegs: ['PICKUP', 'DELIVERY'], invoiceNumber: 'INV-1' }),
      order('2', { status: 'DELIVERED', proofLegs: ['PICKUP', 'DELIVERY'] }),
      order('3', { status: 'ASSIGNED', proofLegs: [] }),
    ]);
    await why();
    await pick('Assigned');

    const list = screen.getByRole('list', { name: 'Before you confirm' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '1 is already Assigned and will be skipped.',
      '2 have a pickup proof, which will be kept in history.',
      '2 have a delivery proof, which will be kept in history.',
      '1 is on an invoice, which will not change.',
    ]);
    send.mockImplementationOnce(async (input) => answer(input, { skipped: ['3'] }));
    await press('Change 2 orders to Assigned');
    expect(await screen.findByText('2 orders changed to Assigned, 1 already was')).toBeInTheDocument();
  });

  it('will not run when every order is already there', async () => {
    open([order('1', { status: 'DELIVERED' }), order('2', { status: 'DELIVERED' })]);
    await why();
    await pick('Delivered');
    expect(screen.getByRole('button', { name: 'Change 2 orders to Delivered' })).toBeDisabled();
    expect(screen.getByText('All 2 are already Delivered.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('offers earlier proofs with one tick, without asking for any order’s proofs', async () => {
    open([order('1'), order('2')]);
    await why();
    await pick('At Pickup');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await pick('Delivered');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use earlier proofs where there are any' }));
    await press('Change 2 orders to Delivered');
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(sent()[0]).toMatchObject({ useEarlierProofs: true });
    expect(api.getPod).not.toHaveBeenCalled();
  });

  it('stays open with the refused orders, and tries only those again', async () => {
    send.mockImplementationOnce(async (input) => answer(input, { failed: ['2', '3'] }));
    const { onClose, onDone, update } = open([order('1'), order('2'), order('3', { externalId: 'PO-1003' })]);
    await why();
    await pick('Delivered');
    await press('Change 3 orders to Delivered');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('1 order changed to Delivered. Not changed: 2.');
    expect(alert).toHaveFocus();
    const list = within(alert).getByRole('list', { name: 'Orders not changed' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'DRZ-2: Refused 2',
      'PO-1003: Refused 3',
    ]);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0]?.[0].failed).toHaveLength(2);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Change status of 2 orders' })).toBeInTheDocument();

    // The page may have dropped them from its own list by now.
    update({ tasks: [] });
    await press('Change 2 orders to Delivered');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(sent()[1]).toEqual({ consignmentIds: ['2', '3'], status: 'DELIVERED', reason: 'Checked by phone' });
    expect(onDone).toHaveBeenCalledTimes(2);
  });

  it('shows progress over 200 orders and cannot be closed half-way', async () => {
    const answers: Array<() => void> = [];
    send.mockImplementation(
      (input) =>
        new Promise((resolve) => {
          answers.push(() => resolve(answer(input, { failed: input.consignmentIds })));
        }),
    );
    // Four drivers with 50 orders each: four requests.
    const tasks = Array.from({ length: 200 }, (_, i) =>
      order(String(i), { driver: `Driver ${i % 4}`, driverId: `x${i % 4}` }),
    );
    const { onClose } = open(tasks);
    await why();
    await pick('Delivered');
    await press('Change 200 orders to Delivered');

    const bar = screen.getByRole('progressbar', { name: 'Orders changed' });
    expect(bar).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByText('0 of 200 done')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Changing…' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Delivered' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Reason' })).toBeDisabled();

    await act(async () => answers[0]?.());
    expect(screen.getByText('50 of 200 done')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();

    for (const i of [1, 2, 3]) await act(async () => answers[i]?.());
    const list = screen.getByRole('list', { name: 'Orders not changed' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(200);
    // Scrolls inside itself, from the keyboard as well.
    expect(list).toHaveClass('max-h-48', 'overflow-y-auto');
    expect(list).toHaveAttribute('tabindex', '0');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('ChangeStatusModal: shortcuts and what it opens with', () => {
  it('restarts a failed order that was collected from either end', async () => {
    open([order('1', { status: 'FAILED' })]);
    await press('Restart delivery');
    expect(screen.getByRole('radio', { name: 'Picked Up' })).toBeChecked();
    await press('Restart pickup');
    expect(screen.getByRole('radio', { name: 'Assigned' })).toBeChecked();

    // A shortcut only fills in the status: the reason is still asked for.
    expect(screen.getByRole('button', { name: 'Change to Assigned' })).toBeDisabled();
    expect(send).not.toHaveBeenCalled();
  });

  it('counts an order as collected by its pickup time alone, as the server does', async () => {
    // Dispatch marked it Picked Up by hand, so it has no pickup proof.
    const byHand = { status: 'FAILED', proofLegs: [], pickedUpAt: '2026-08-14T14:00:00.000Z' } as const;
    open([order('1', { ...byHand, proofLegs: [] })]);
    expect(screen.queryByText(/pickup proof stays/)).not.toBeInTheDocument();
    await press('Restart delivery');
    expect(screen.getByRole('radio', { name: 'Picked Up' })).toBeChecked();
  });

  it('offers only the pickup when it never was, and neither on an open order', () => {
    const { update } = open([order('1', { status: 'CANCELLED', proofLegs: [] })]);
    expect(screen.getByRole('button', { name: 'Restart pickup' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restart delivery' })).not.toBeInTheDocument();

    update({ open: false });
    update({ open: true, tasks: [order('2')] });
    expect(screen.queryByRole('button', { name: /^Restart/ })).not.toBeInTheDocument();
  });

  it('opens with the status and reason it is given', async () => {
    open([order('1', { status: 'CANCELLED' })], { initial: { status: 'PICKED_UP', reason: 'Customer called back' } });
    expect(screen.getByRole('radio', { name: 'Picked Up' })).toBeChecked();
    await press('Change to Picked Up');
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(sent()[0]).toEqual({ consignmentIds: ['1'], status: 'PICKED_UP', reason: 'Customer called back' });
  });

  it('works from start to finish without a mouse', async () => {
    const { onClose } = open([order('1')]);
    screen.getByRole('radio', { name: 'Unassigned' }).focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('radio', { name: 'Assigned' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Assigned' })).toHaveFocus();

    await userEvent.tab();
    expect(await driverSelect()).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('textbox', { name: 'Reason' })).toHaveFocus();
    await userEvent.keyboard('Wrong address');
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Change to Assigned' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(sent()[0]).toMatchObject({ status: 'ASSIGNED', reason: 'Wrong address' });
  });
});
