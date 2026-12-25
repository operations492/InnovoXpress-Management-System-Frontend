import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AlertDto, OrderMessageDto, UpdateDto } from '@/domain/alerts';
import type { AlertsValue } from '@/store/alertsContext';
import { AlertCard } from '../AlertCard';
import { DismissAlertModal } from '../DismissAlertModal';
import { MessageCard, UpdateCard } from '../UpdateCard';

/*
 * What a card shows and which window each of its buttons asks for. When a card
 * is on screen at all is AlertsProvider.test.tsx.
 */

const NOW = Date.parse('2026-12-12T15:00:00.000Z');
const iso = (min: number) => new Date(NOW + min * 60_000).toISOString();

const order = (id: string, status = 'AT_PICKUP') => ({
  id,
  orderNo: `DRZ-${id}`,
  status,
  clientName: 'Daraz',
  pickupAfter: iso(-60),
  pickupBefore: iso(60),
  deliverBefore: iso(240),
});

function alert(p: Partial<AlertDto>): AlertDto {
  return {
    id: 'a1',
    rule: 'DRIVER_SIGNED_OUT',
    severity: 'CRITICAL',
    status: 'OPEN',
    openedAt: iso(-1),
    notifiedAt: iso(-1),
    snoozedUntil: null,
    claimedBy: null,
    claimedAt: null,
    resolvedAt: null,
    resolution: null,
    resolutionNote: null,
    resolvedBy: null,
    lateMinutes: null,
    order: order('gone'),
    orders: [order('o1'), order('o2', 'ASSIGNED')],
    driver: { id: 'd1', name: 'Ali', userId: 'u1', mobile: '+1 (416) 555-0101' },
    facts: { silenceSince: null, lastPositionAt: null, signedOutAt: iso(-5), waitingSince: null, stop: null },
    ...p,
  };
}

const ctx = {
  nowMs: NOW,
  meId: 'me',
  busyId: null,
  openOrder: vi.fn(),
  openAssign: vi.fn(),
  openChangeDriver: vi.fn(),
  openLiveLocation: vi.fn(),
  openChat: vi.fn(),
} as unknown as AlertsValue;
beforeEach(() => vi.clearAllMocks());

const orderLinks = () => screen.getAllByTitle('Open the order').map((el) => el.textContent);

describe('the orders on a card', () => {
  it.each(['DRIVER_SILENT', 'DRIVER_SIGNED_OUT', 'LONG_WAIT'])('are all reachable on %s', async (rule) => {
    const user = userEvent.setup();
    const onHold = vi.fn();
    const orders = Array.from({ length: 30 }, (_, i) => order(`o${i + 1}`));
    render(<AlertCard alert={alert({ rule, orders })} ctx={ctx} variant="toast" onHold={onHold} />);
    expect(orderLinks()).toEqual(['DRZ-o1', 'DRZ-o2', 'DRZ-o3']);

    await user.click(screen.getByRole('button', { name: '+27 more' }));
    expect(onHold).toHaveBeenCalledTimes(1);
    expect(orderLinks()).toHaveLength(30);
    await user.click(screen.getByText('DRZ-o30'));
    expect(ctx.openOrder).toHaveBeenCalledWith('o30');

    await user.click(screen.getByRole('button', { name: 'Show less' }));
    expect(orderLinks()).toHaveLength(3);
  });

  it('are the live ones, not the one the alert opened with', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<AlertCard alert={alert({ rule: 'LONG_WAIT' })} ctx={ctx} variant="row" />);
    expect(screen.queryByText('DRZ-gone')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Live location' }));
    expect(ctx.openLiveLocation).toHaveBeenCalledWith('o1');

    // An alert about one order has no list.
    rerender(<AlertCard alert={alert({ rule: 'LATE_PICKUP', order: order('c1'), orders: [] })} ctx={ctx} variant="row" />);
    expect(orderLinks()).toEqual(['DRZ-c1']);
    expect(screen.queryByRole('button', { name: /more/ })).toBeNull();
  });

  it('are not what a dismissal names when the alert is about a driver', () => {
    const props = { busy: false, onCancel: vi.fn(), onConfirm: vi.fn() };
    const { rerender } = render(<DismissAlertModal alert={alert({})} {...props} />);
    expect(screen.getByText(/· Ali$/)).toBeInTheDocument();
    expect(screen.queryByText(/DRZ-gone/)).toBeNull();
    rerender(<DismissAlertModal alert={alert({ rule: 'LATE_PICKUP', order: order('c1'), orders: [] })} {...props} />);
    expect(screen.getByText(/· DRZ-c1$/)).toBeInTheDocument();
  });
});

describe('Driver signed out', () => {
  it('reassigns order by order: Assign before the start, Change status after it', async () => {
    const user = userEvent.setup();
    const onHold = vi.fn();
    const orders = [
      order('o1', 'PICKED_UP'),
      order('o2', 'ASSIGNED'),
      order('o3', 'UNASSIGNED'),
      order('o4', 'AT_PICKUP'),
      // Settled since the last check: there is nothing left to reassign.
      order('o5', 'DELIVERED'),
      order('o6', 'CANCELLED'),
    ];
    render(<AlertCard alert={alert({ orders })} ctx={ctx} variant="toast" onHold={onHold} />);
    expect(screen.queryByRole('button', { name: /^Assign|^Change status/ })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Reassign' }));
    expect(onHold).toHaveBeenCalled();
    expect(orderLinks()).toHaveLength(6);
    expect(screen.getAllByRole('button', { name: /^Assign|^Change status/ }).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Change status of DRZ-o1',
      'Assign DRZ-o2',
      'Assign DRZ-o3',
      'Change status of DRZ-o4',
    ]);

    await user.click(screen.getByRole('button', { name: 'Assign DRZ-o2' }));
    expect(ctx.openAssign).toHaveBeenCalledWith('o2');
    await user.click(screen.getByRole('button', { name: 'Change status of DRZ-o4' }));
    expect(ctx.openChangeDriver).toHaveBeenCalledWith('o4');

    // "+N more" only lists; Reassign adds the buttons, and takes them away again.
    await user.click(screen.getByRole('button', { name: 'Reassign' }));
    expect(orderLinks()).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: '+3 more' }));
    expect(orderLinks()).toHaveLength(6);
    expect(screen.queryByRole('button', { name: /^Assign|^Change status/ })).toBeNull();
  });

  it('offers the same on a single order', async () => {
    const user = userEvent.setup();
    render(<AlertCard alert={alert({ orders: [order('o1')] })} ctx={ctx} variant="row" />);
    await user.click(screen.getByRole('button', { name: 'Reassign' }));
    expect(screen.getByRole('button', { name: 'Change status of DRZ-o1' })).toBeInTheDocument();
  });

  it('calls the driver, and shows the number for a desk without a phone app', () => {
    const { rerender } = render(<AlertCard alert={alert({})} ctx={ctx} variant="toast" />);
    expect(screen.getByRole('link', { name: 'Call' })).toHaveAttribute('href', 'tel:+14165550101');
    expect(screen.getByText('Ali · +1 (416) 555-0101')).toBeInTheDocument();

    const driver = { id: 'd1', name: 'Ali', userId: null, mobile: null };
    rerender(<AlertCard alert={alert({ driver })} ctx={ctx} variant="toast" />);
    expect(screen.queryByRole('link', { name: 'Call' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Call' })).toBeDisabled();
  });

  it('has no buttons once it is over', () => {
    render(<AlertCard alert={alert({ status: 'RESOLVED', resolution: 'AUTO' })} ctx={ctx} variant="resolved" />);
    expect(screen.queryByRole('button', { name: 'Reassign' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Call' })).toBeNull();
    expect(orderLinks()).toHaveLength(2);
  });
});

describe('Long wait at stop', () => {
  it('has the buttons of a late job, and chats with the driver directly', async () => {
    const user = userEvent.setup();
    const a = alert({
      rule: 'LONG_WAIT',
      severity: 'WARNING',
      facts: { silenceSince: null, lastPositionAt: null, signedOutAt: null, waitingSince: iso(-35), stop: 'PICKUP' },
    });
    render(<AlertCard alert={a} ctx={ctx} variant="toast" />);
    const buttons = screen.getAllByRole('button').map((b) => b.textContent);
    expect(buttons.slice(-4)).toEqual(['Chat', "I'm on it", 'Snooze', 'Live location']);
    expect(screen.getByText('Arrived').nextSibling).toHaveTextContent(/9:25/);
    await user.click(screen.getByRole('button', { name: 'Chat' }));
    expect(ctx.openChat).toHaveBeenCalledWith(a);
  });
});

describe('info cards', () => {
  const update: UpdateDto = {
    id: 'b1',
    kind: 'DELIVERY_COMPLETED',
    at: iso(-1),
    driver: { id: 'd1', name: 'Ali' },
    orders: Array.from({ length: 5 }, (_, i) => ({
      id: `o${i + 1}`,
      orderNo: `DRZ-o${i + 1}`,
      clientName: 'Daraz',
      proofId: `p${i + 1}`,
    })),
  };

  it('list every order of a completion', async () => {
    const user = userEvent.setup();
    const onHold = vi.fn();
    render(<UpdateCard update={update} ctx={ctx} toast onClose={vi.fn()} onHold={onHold} />);
    expect(screen.getByText('5 orders delivered by Ali')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '+2 more' }));
    expect(onHold).toHaveBeenCalled();
    await user.click(screen.getByText('DRZ-o5'));
    expect(ctx.openOrder).toHaveBeenCalledWith('o5');
  });

  it('open the order’s own chat from a message, and go by the number the operators use', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const message: OrderMessageDto = {
      consignmentId: 'c1',
      orderNo: 'DRZ-1',
      clientReference: 'PO-1001',
      driverName: 'Ali',
      unread: 1,
      lastMessageAt: iso(-1),
    };
    const { container, rerender } = render(<MessageCard message={message} ctx={ctx} onClose={onClose} />);
    expect(container).toHaveTextContent('PO-1001');
    expect(container).toHaveTextContent('DRZ-1');
    await user.click(screen.getByRole('button', { name: 'Open chat' }));
    expect(ctx.openOrder).toHaveBeenCalledWith('c1', { tab: 'chat' });
    expect(onClose).toHaveBeenCalled();

    rerender(<MessageCard message={{ ...message, clientReference: null }} ctx={ctx} onClose={onClose} />);
    expect(within(container).getAllByText('DRZ-1')).toHaveLength(1);
  });
});
