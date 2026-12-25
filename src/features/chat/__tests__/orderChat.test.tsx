import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/lib/queryClient';
import { emitChatBroadcast } from '@/test/setup';
import { makeTask } from '@/test/factory';
import { TasksPage } from '@/features/tasks/TasksPage';
import { TaskCardList } from '@/features/tasks/components/TaskCardList';
import type { ColumnHandlers } from '@/features/tasks/components/taskColumns';
import { clearChatUnread } from '@/features/tasks/hooks/useTasks';

/*
 * The chat of one order: the badge on its row, the Chat tab of its window, and
 * the read mark every operator shares. What a signal refetches is in
 * store/__tests__/orderChatSignal.test.tsx.
 */

const ME = { id: 'test-user-id', email: 'admin@test.local', name: 'Test Admin', role: 'admin', active: true, driver: null };

const row = (chatUnread?: number) => ({
  id: 'c1',
  orderNo: 'DRZ-20261224-0001',
  clientReference: null,
  client: { id: 'cl1', name: 'Daraz', code: 'DRZ' },
  driver: { id: 'd2', name: 'Bilal' },
  status: 'ASSIGNED',
  statusLabel: 'Assigned',
  priority: 'NORMAL',
  taskType: 'DELIVERY',
  senderName: 'Daraz',
  senderLine1: 'Warehouse 4',
  senderCity: 'Toronto',
  senderProvince: 'ON',
  receiverName: 'Taha',
  receiverLine1: '1 King St W',
  receiverCity: 'Toronto',
  receiverProvince: 'ON',
  createdAt: '2026-12-24T09:00:00.000Z',
  itemCount: 1,
  totalQty: 1,
  chatUnread,
});

const party = { name: 'X', line1: '1 King St W', city: 'Toronto', province: 'ON', postcode: 'M5H 1A1', lat: 43.6, lng: -79.3 };
const detail = (chatUnread?: number) => ({
  ...row(chatUnread),
  driver: { id: 'd2', name: 'Bilal', code: null, mobile: null },
  sender: party,
  receiver: party,
  serviceLevel: null,
  freightItem: null,
  additionalServices: [],
  items: [],
  proofs: [],
  timeline: [],
});

interface Message {
  id: string;
  senderId: string;
  type: 'TEXT' | 'SYSTEM';
  body: string;
  createdAt: string;
}
const at = (time: string) => `2026-12-24T${time}.000Z`;
const message = (m: Partial<Message> & { id: string }): Message => ({
  senderId: 'u-bilal',
  type: 'TEXT',
  body: m.id,
  createdAt: at('10:00:00'),
  ...m,
});

const FROM_ALI = message({ id: 'm1', senderId: 'u-ali', body: 'gate is closed', createdAt: at('10:00:00') });
const SWAP = message({ id: 'm2', senderId: 'u-sara', type: 'SYSTEM', body: 'Driver changed: Ali → Bilal', createdAt: at('10:01:00') });
const FROM_BILAL = message({ id: 'm3', body: 'on my way', createdAt: at('10:02:00') });

/** What the server holds. A test changes it, then signals or waits, as the real one would. */
const server = {
  unread: undefined as number | undefined,
  messages: [] as Message[],
  /** The page before `messages`. */
  older: [] as Message[],
  closed: null as { code: string; message: string } | null,
  openError: null as { status: number; code: string; message: string } | null,
};
let calls: Array<{ method: string; url: string; body: unknown }> = [];

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

const refused = () => json({ error: { code: 'CHAT_CLOSED', message: server.closed!.message } }, 409);

function answer(method: string, url: string, body: unknown) {
  if (url.includes('/api/auth/me')) return json({ user: ME });
  if (url.includes('/api/reference')) return json({ clients: [], drivers: [], statuses: [], serviceLevels: [] });
  if (url.endsWith('/api/consignments/c1/chat') && method === 'POST') {
    if (server.openError) return json({ error: server.openError }, server.openError.status);
    return json({
      id: 'conv-1',
      type: 'ORDER',
      name: 'DRZ-20261224-0001',
      description: null,
      counterpart: null,
      memberCount: 1,
      members: [{ userId: 'u-bilal', role: 'MEMBER', joinedAt: at('10:01:00'), user: { id: 'u-bilal', name: 'Bilal', email: 'b@x', role: 'driver' } }],
      createdById: ME.id,
      lastMessageAt: null,
      createdAt: at('09:00:00'),
      updatedAt: at('09:00:00'),
      order: {
        consignmentId: 'c1',
        number: 'DRZ-20261224-0001',
        driver: { id: 'd2', name: 'Bilal' },
        closed: server.closed,
        people: [
          { id: 'u-ali', name: 'Ali', role: 'driver' },
          { id: 'u-bilal', name: 'Bilal', role: 'driver' },
          { id: 'u-sara', name: 'Sara', role: 'operator' },
        ],
      },
    });
  }
  if (url.includes('/api/chat/conversations/conv-1/read')) {
    server.unread = 0;
    return json({ lastReadAt: at('10:02:00') });
  }
  if (url.endsWith('/api/chat/conversations/conv-1/attachments') && server.closed) return refused();
  if (url.includes('/api/chat/conversations/conv-1/messages')) {
    if (method === 'POST') {
      if (server.closed) return refused();
      const sent = message({ id: 'mine', senderId: ME.id, body: (body as { body: string }).body, createdAt: at('10:30:00') });
      server.messages = [...server.messages, sent];
      return json({ ...sent, conversationId: 'conv-1', clientMessageId: null, attachment: null }, 201);
    }
    const query = new URL(url, 'http://x').searchParams;
    const [after, before] = [query.get('after'), query.get('before')];
    const from = after ? atob(after.replace(/-/g, '+').replace(/_/g, '/')).split('|')[0]! : '';
    const data = (before ? server.older : server.messages)
      .filter((m) => m.createdAt > from)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((m) => ({ ...m, conversationId: 'conv-1', clientMessageId: null, attachment: null }));
    const hasMore = !before && !after && server.older.length > 0;
    return json({ data, meta: { hasMore, nextCursor: hasMore ? 'before-m1' : null } });
  }
  if (/\/api\/consignments\?/.test(url)) {
    return json({ data: [row(server.unread)], meta: { total: 1, page: 1, pageSize: 500, totalPages: 1 } });
  }
  if (url.endsWith('/api/consignments/c1')) return json(detail(server.unread));
  return json({ error: { code: 'NOT_FOUND', message: `unstubbed ${url}` } }, 404);
}

const reads = () => calls.filter((c) => c.url.endsWith('/read'));

/** Whether this browser tab is the one on screen. */
let visibility: DocumentVisibilityState = 'visible';
function setVisibility(v: DocumentVisibilityState) {
  visibility = v;
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

beforeEach(() => {
  queryClient.clear();
  Object.assign(server, { unread: 2, messages: [FROM_ALI, SWAP, FROM_BILAL], older: [], closed: null, openError: null });
  calls = [];
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const url = String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      calls.push({ method, url, body });
      return answer(method, url, body);
    }),
  );
});
afterEach(() => vi.restoreAllMocks());

const signal = (op: 'driver' | 'staff' | 'read') =>
  act(() => emitChatBroadcast('order.chat.changed', { id: 'c1', op }));
const badge = () => screen.queryByRole('button', { name: /unread messages? from the driver/ });
const renderPage = () =>
  render(
    <AppProviders>
      <TasksPage />
    </AppProviders>,
  );

async function openChat() {
  renderPage();
  await userEvent.click(await screen.findByRole('button', { name: '2 unread messages from the driver' }));
  return screen.findByRole('list', { name: 'Messages' });
}

describe('the unread badge on an order', () => {
  it('comes with the list, with no request for any chat', async () => {
    renderPage();
    expect(await screen.findByRole('button', { name: '2 unread messages from the driver' })).toHaveTextContent('2');
    expect(calls.filter((c) => c.url.includes('/chat'))).toEqual([]);
  });

  it('is absent when nothing is unread', async () => {
    server.unread = 0;
    renderPage();
    await screen.findByText('DRZ-20261224-0001');
    expect(badge()).toBeNull();
  });

  it('is on the phone list too, and opens the chat', async () => {
    const onOpenChat = vi.fn();
    const task = makeTask({ id: 'c1', chatUnread: 1 });
    render(
      <TaskCardList rows={[task]} selected={[]} onToggleRow={() => {}} handlers={{ onOpenChat } as unknown as ColumnHandlers} />,
    );
    await userEvent.click(screen.getByRole('button', { name: '1 unread message from the driver' }));
    expect(onOpenChat).toHaveBeenCalledWith(task);
  });

  it('clearing it does not make a stale list count as fresh', async () => {
    queryClient.setQueryData(['consignments'], { tasks: [makeTask({ id: 'c1', chatUnread: 2 })], total: 1, pages: 1 });
    await queryClient.invalidateQueries({ queryKey: ['consignments'], exact: true });
    clearChatUnread(queryClient, 'c1');
    expect(queryClient.getQueryData<{ tasks: Array<{ chatUnread?: number }> }>(['consignments'])!.tasks[0]!.chatUnread).toBe(0);
    expect(queryClient.getQueryState(['consignments'])!.isInvalidated).toBe(true);
  });
});

describe('the Chat tab', () => {
  it('opens from the badge on the messages, with every writer named', async () => {
    const thread = await openChat();
    expect(await within(thread).findByText('on my way')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/c1/chat'))).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'GET' && c.url.includes('/messages'))).toHaveLength(1);
    // Ali is no longer on the order, so he is not a member of its chat.
    expect(within(thread).getByText(/^Ali ·/)).toBeInTheDocument();
    // One centred line, by nobody.
    expect(within(thread).getByText(/^Driver changed: Ali → Bilal ·/)).toBeInTheDocument();
    expect(within(thread).queryByText(/Sara/)).toBeNull();
    // The staff directory is never asked for.
    expect(calls.some((c) => c.url.includes('/directory'))).toBe(false);
  });

  it('says how many are unread, except while it is open', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'DRZ-20261224-0001' }));
    await userEvent.click(await screen.findByRole('tab', { name: 'Chat (2)' }));
    expect(screen.getByRole('tab', { name: 'Chat' })).toBeInTheDocument();
  });

  it('is not there while order chat is switched off', async () => {
    server.unread = undefined;
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'DRZ-20261224-0001' }));
    expect(await screen.findByRole('tab', { name: 'Ops Log' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Chat/ })).toBeNull();
    expect(badge()).toBeNull();
  });

  it('falls back to the first tab when order chat is switched off meanwhile', async () => {
    await openChat();
    server.unread = undefined;
    await act(() => queryClient.invalidateQueries({ queryKey: ['consignment', 'c1'], exact: true }));
    expect(await screen.findByText('Task Details')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Details' })).toHaveAttribute('aria-selected', 'true');
  });

  it('says why nobody can write, and still shows what was written', async () => {
    server.closed = { code: 'NO_DRIVER', message: 'Assign a driver to chat' };
    const thread = await openChat();
    expect(await screen.findByText('Assign a driver to chat')).toBeInTheDocument();
    expect(await within(thread).findByText('on my way')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Attach a file' })).toBeNull();
  });

  it.each(['a message', 'a file'])('takes the message box away when %s is refused because the order was just closed', async (what) => {
    await openChat();
    const box = await screen.findByRole('textbox', { name: 'Message' });
    // The signal of this change has not come (it is best effort).
    server.closed = { code: 'CANCELLED', message: 'This order is Cancelled' };
    if (what === 'a file') {
      await userEvent.upload(screen.getByLabelText('Attach a file', { selector: 'input' }), new File(['x'], 'gate.png', { type: 'image/png' }));
    } else {
      await userEvent.type(box, 'where are you?{Enter}');
    }
    expect(await screen.findByText('This order is Cancelled')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  });

  it('says what went wrong when it cannot be opened, and tries again', async () => {
    server.openError = { status: 409, code: 'ORDER_CHAT_OFF', message: 'Order chat is switched off' };
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: '2 unread messages from the driver' }));
    expect(await screen.findByText('Order chat is switched off')).toBeInTheDocument();
    server.openError = null;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('on my way')).toBeInTheDocument();
  });

  it('shows the first message of a chat that opened empty', async () => {
    server.messages = [];
    const thread = await openChat();
    expect(await screen.findByText(/No messages yet/)).toBeInTheDocument();
    server.messages = [FROM_BILAL];
    signal('driver');
    expect(await within(thread).findByText('on my way')).toBeInTheDocument();
  });

  it('shows a message that was saved late, behind one already on screen', async () => {
    const thread = await openChat();
    await within(thread).findByText('on my way');
    server.messages = [...server.messages, message({ id: 'late', body: 'sent a moment before', createdAt: at('10:01:57') })];
    signal('driver');
    expect(await within(thread).findByText('sent a moment before')).toBeInTheDocument();
  });

  it('checks every 30 seconds, because a signal can be missed', async () => {
    const thread = await openChat();
    await within(thread).findByText('on my way');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // The interval restarts under the fake clock with this refresh.
      await act(() => queryClient.invalidateQueries({ queryKey: ['order-chat', 'c1'] }));
      await act(() => vi.advanceTimersByTimeAsync(200)); // and so has its look for new messages
      server.messages = [...server.messages, message({ id: 'm4', body: 'arrived', createdAt: at('10:20:00') })];
      server.closed = { code: 'CANCELLED', message: 'This order is Cancelled' };
      await act(() => vi.advanceTimersByTimeAsync(29_000));
      expect(within(thread).queryByText('arrived')).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(await within(thread).findByText('arrived')).toBeInTheDocument();
      expect(await screen.findByText('This order is Cancelled')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

/** Long enough for the timer, and with the re-renders that also mark a thread as read. */
async function noRead() {
  await new Promise((r) => setTimeout(r, 1000));
  for (const value of ['a', 'ab']) {
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value } });
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(reads()).toEqual([]);
}

describe('where the thread stands', () => {
  /** jsdom has no layout: a thread `height` high in a window of 300. */
  const setHeight = (scroller: HTMLElement, height: number) =>
    Object.defineProperties(scroller, {
      scrollHeight: { value: height, configurable: true },
      clientHeight: { value: 300, configurable: true },
    });
  const scrollTo = (scroller: HTMLElement, top: number) => {
    scroller.scrollTop = top;
    fireEvent.scroll(scroller);
  };

  it('stays at the newest message when a photo above it gets its height', async () => {
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(run: () => void) {
          resized = run;
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      const thread = await openChat();
      await within(thread).findByText('on my way');
      const scroller = thread.parentElement!;
      setHeight(scroller, 1000);
      scrollTo(scroller, 700);

      // The browser reports the last scroll only after the photo has made the thread longer.
      setHeight(scroller, 1400);
      fireEvent.scroll(scroller);
      act(() => resized());
      expect(scroller.scrollTop).toBe(1400);

      // Somebody reading further up is left alone.
      scrollTo(scroller, 200);
      setHeight(scroller, 1800);
      act(() => resized());
      expect(scroller.scrollTop).toBe(200);
    } finally {
      Reflect.deleteProperty(globalThis, 'ResizeObserver');
    }
  });

  it('counts only messages that are new, not the older ones it loads', async () => {
    server.older = [message({ id: 'm0', senderId: 'u-ali', body: 'long ago', createdAt: at('09:30:00') })];
    const thread = await openChat();
    await within(thread).findByText('on my way');
    const scroller = thread.parentElement!;
    setHeight(scroller, 1000);
    scrollTo(scroller, 700);
    scrollTo(scroller, 0);

    await userEvent.click(screen.getByRole('button', { name: 'Load older messages' }));
    await within(thread).findByText('long ago');
    expect(screen.queryByRole('button', { name: /new message/ })).toBeNull();

    server.messages = [...server.messages, message({ id: 'm4', body: 'arrived', createdAt: at('10:05:00') })];
    signal('driver');
    await within(thread).findByText('arrived');
    expect(await screen.findByRole('button', { name: '1 new message' })).toBeInTheDocument();

    // Opened again, now from the cache: still one.
    await userEvent.click(screen.getByRole('tab', { name: 'Details' }));
    await userEvent.click(screen.getByRole('tab', { name: /^Chat/ }));
    const again = await screen.findByRole('list', { name: 'Messages' });
    setHeight(again.parentElement!, 1000);
    scrollTo(again.parentElement!, 700);
    scrollTo(again.parentElement!, 0);
    server.messages = [...server.messages, message({ id: 'm5', body: 'and again', createdAt: at('10:06:00') })];
    signal('driver');
    await within(again).findByText('and again');
    expect(await screen.findByRole('button', { name: '1 new message' })).toBeInTheDocument();
  });
});

describe('two operators and one chat', () => {
  it('see each other write, and one reading clears the badge for both', async () => {
    // This one is on another browser tab, so what follows is read by the colleague.
    visibility = 'hidden';
    const thread = await openChat();
    await within(thread).findByText('on my way');

    server.messages = [
      ...server.messages,
      message({ id: 'm4', senderId: 'u-sara', body: 'use gate 3', createdAt: at('10:05:00') }),
    ];
    signal('staff');
    expect(await within(thread).findByText('use gate 3')).toBeInTheDocument();
    expect(within(thread).getByText(/^Sara ·/)).toBeInTheDocument();
    expect(reads()).toEqual([]);

    server.unread = 0;
    signal('read');
    await waitFor(() => expect(badge()).toBeNull());

    // The driver answers: both have it as unread again until one of them looks.
    server.messages = [...server.messages, message({ id: 'm5', body: 'thanks', createdAt: at('10:06:00') })];
    server.unread = 1;
    signal('driver');
    expect(await within(thread).findByText('thanks')).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryData<{ tasks: Array<{ chatUnread?: number }> }>(['consignments'])!.tasks[0]!.chatUnread).toBe(1));

    setVisibility('visible');
    await waitFor(() => expect(reads().map((r) => r.body)).toEqual([{ lastMessageId: 'm5' }]));
  });
});

describe('the read mark all operators share', () => {
  it('moves to the last message a driver wrote, and clears the badge', async () => {
    const thread = await openChat();
    await within(thread).findByText('on my way');
    await waitFor(() => expect(reads()).toHaveLength(1));
    expect(reads()[0]!.body).toEqual({ lastMessageId: 'm3' });
    await waitFor(() => expect(badge()).toBeNull());
  });

  it('does not move for a message nobody has seen, and moves once the tab is back', async () => {
    visibility = 'hidden';
    const thread = await openChat();
    await within(thread).findByText('on my way');
    await noRead();

    setVisibility('visible');
    await waitFor(() => expect(reads()).toHaveLength(1));
    expect(badge()).toBeNull();
  });

  it('does not move while the reader is scrolled up, and moves at the bottom', async () => {
    const thread = await openChat();
    await within(thread).findByText('on my way');
    const scroller = thread.parentElement!;
    Object.defineProperties(scroller, {
      scrollHeight: { value: 1000, configurable: true },
      clientHeight: { value: 300, configurable: true },
    });
    scroller.scrollTop = 700;
    fireEvent.scroll(scroller);
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    await noRead();

    scroller.scrollTop = 700;
    fireEvent.scroll(scroller);
    await waitFor(() => expect(reads()).toHaveLength(1));
  });

  it('does not move for our own messages: every move makes all consoles read their list', async () => {
    const thread = await openChat();
    await within(thread).findByText('on my way');
    await waitFor(() => expect(reads()).toHaveLength(1));
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'thanks{Enter}');
    expect(await within(thread).findByText('thanks')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 1000));
    expect(reads()).toHaveLength(1);
    // It is no row of the Chat page either.
    expect(queryClient.getQueryData(['chat', 'conversations'])).toBeUndefined();
  });
});
