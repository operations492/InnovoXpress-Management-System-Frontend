import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Avatar, Button, Icon, IconButton, Textarea } from '@/ui';
import { useAuth } from '@/state/AuthProvider';
import { useChatStore } from '@/store/ChatProvider';
import { ApiError } from '@/lib/api';
import type { ChatConversationDto, ChatParticipantDto } from '@/lib/api';
import { businessTimeZone } from '@/domain/businessTime';
import { useChatActions } from '../hooks/useChatActions';
import { useMarkRead, useMessages, useReconcileMessages } from '../hooks/useChatQueries';
import { AttachmentBubble } from './AttachmentBubble';

interface Props {
  conversationId: string;
  conversation: ChatConversationDto | undefined;
  conversationError: unknown;
  directory: ChatParticipantDto[];
  onOpenSettings: () => void;
  /**
   * Order chats only: when `conversation` was last read. Operators are sent no
   * broadcast of an order's messages, so each new value looks for them.
   */
  checkedAt?: number;
}

/** Broadcast is best-effort, so the thread also polls slowly while visible. */
const POLL_MS = 60_000;
const READ_DEBOUNCE_MS = 700;

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: businessTimeZone(),
  });

export function MessageThread({
  conversationId,
  conversation,
  conversationError,
  directory,
  onOpenSettings,
  checkedAt,
}: Props) {
  const { user } = useAuth();
  const { connectionEpoch } = useChatStore();
  const { sendMessage, sending, sendFile, uploading } = useChatActions();
  const markRead = useMarkRead();
  /** Set on an order's chat, whose read mark and badge are one for all operators, and which can be closed. */
  const order = conversation?.order;
  const orderId = order?.consignmentId;
  const reconcile = useReconcileMessages(conversationId, Boolean(orderId));

  const { data, isPending, error, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useMessages(conversationId);

  const [draft, setDraft] = useState('');
  const [unseen, setUnseen] = useState(0);

  const scroller = useRef<HTMLDivElement | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const atBottom = useRef(true);
  const lastTop = useRef(0);
  const restoreHeight = useRef<number | null>(null);
  const lastReadSent = useRef<string | null>(null);
  const readTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Newest-first from the server; rendered oldest-first. */
  const messages = useMemo(() => {
    const flat = data?.pages.flatMap((p) => p.data) ?? [];
    return flat.slice().reverse();
  }, [data]);

  const newest = messages[messages.length - 1] ?? null;

  /**
   * How far a reader has got. On an order's chat only a driver's message counts as
   * unread, and every move of the mark makes all consoles read their order list
   * again, so our own messages do not move it.
   */
  const toRead = useMemo(() => {
    if (!order) return newest;
    const staff = new Set(order.people.filter((p) => p.role !== 'driver').map((p) => p.id));
    return messages.findLast((m) => m.type === 'TEXT' && m.senderId !== user.id && !staff.has(m.senderId)) ?? null;
  }, [order, messages, newest, user.id]);

  /** Who said it — resolved from the directory, never from the payload. */
  const nameFor = useCallback(
    (senderId: string) => {
      if (senderId === user.id) return 'You';
      const member = conversation?.members.find((m) => m.userId === senderId);
      if (member) return member.user.name;
      const wrote = conversation?.order?.people.find((p) => p.id === senderId);
      if (wrote) return wrote.name;
      return directory.find((p) => p.id === senderId)?.name ?? 'Unknown';
    },
    [conversation, directory, user.id],
  );

  /* ---- scrolling ------------------------------------------------- */

  const scrollToBottom = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
    atBottom.current = true;
    setUnseen(0);
  }, []);

  /** A photo gets its height only once it has loaded: a reader at the newest message stays there. */
  const watchHeight = useCallback(
    (list: HTMLUListElement) => {
      if (typeof ResizeObserver === 'undefined') return;
      const grown = new ResizeObserver(() => {
        if (atBottom.current) scrollToBottom();
      });
      grown.observe(list);
      return () => grown.disconnect();
    },
    [scrollToBottom],
  );

  /** The latest `flushRead`, for the timer below. */
  const flushRef = useRef(() => {});
  /** An order's chat is marked only once it is seen, so coming into view has to mark it. */
  const readSoon = useCallback(() => {
    if (!orderId || !atBottom.current) return;
    if (readTimer.current) clearTimeout(readTimer.current);
    readTimer.current = setTimeout(() => flushRef.current(), READ_DEBOUNCE_MS);
  }, [orderId]);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    // Further from the end without having moved up: the thread grew, the reader did not leave.
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) atBottom.current = true;
    else if (el.scrollTop < lastTop.current) atBottom.current = false;
    lastTop.current = el.scrollTop;
    if (atBottom.current) setUnseen(0);
    readSoon();
  }, [readSoon]);

  // Older pages prepend at the top; without this the viewport jumps.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || restoreHeight.current === null) return;
    el.scrollTop = el.scrollHeight - restoreHeight.current;
    restoreHeight.current = null;
  }, [messages.length]);

  const loadOlder = useCallback(() => {
    const el = scroller.current;
    restoreHeight.current = el ? el.scrollHeight - el.scrollTop : null;
    void fetchNextPage();
  }, [fetchNextPage]);

  // Stick to the bottom only if the reader was already there; otherwise offer
  // a pill rather than yanking them away from what they were reading.
  // Older pages come in above the oldest message known so far, and are not new.
  const known = useRef<{ oldest?: string; count: number }>({ count: 0 });
  useEffect(() => {
    known.current = { count: 0 };
    atBottom.current = true;
    setUnseen(0);
    setDraft('');
    lastReadSent.current = null;
  }, [conversationId]);
  useEffect(() => {
    const above = Math.max(0, messages.findIndex((m) => m.id === known.current.oldest));
    const grew = messages.length - above - known.current.count;
    known.current = { oldest: messages[0]?.id, count: messages.length };
    if (grew <= 0) return;

    if (atBottom.current) scrollToBottom();
    else setUnseen((n) => n + grew);
  }, [messages, scrollToBottom]);

  /* ---- read marker ----------------------------------------------- */

  const flushRead = useCallback(() => {
    if (readTimer.current) {
      clearTimeout(readTimer.current);
      readTimer.current = null;
    }
    const id = toRead?.id;
    if (!id || lastReadSent.current === id) return;
    // This also runs on a plain re-render and when the thread closes. The mark of an
    // order's chat is everyone's: never clear a message that nobody has seen.
    if (orderId && (document.visibilityState !== 'visible' || !atBottom.current)) return;
    lastReadSent.current = id;
    markRead.mutate({ id: conversationId, lastMessageId: id, consignmentId: orderId });
  }, [conversationId, markRead, toRead?.id, orderId]);
  flushRef.current = flushRead;

  useEffect(() => {
    if (!toRead) return;
    if (document.visibilityState !== 'visible') return;
    if (!atBottom.current) return;

    readTimer.current = setTimeout(flushRead, READ_DEBOUNCE_MS);
    return () => {
      if (readTimer.current) clearTimeout(readTimer.current);
    };
  }, [toRead, flushRead]);

  // Flush rather than cancel on unmount — cancelling would silently lose the
  // read for the last message the user actually saw.
  useEffect(() => () => flushRead(), [flushRead]);

  /* ---- reconciliation -------------------------------------------- */

  // Every arrival at SUBSCRIBED is a reconnect: after a sleep or a dropped
  // socket the client rejoins silently, and this is the only signal.
  useEffect(() => {
    void reconcile();
  }, [reconcile, connectionEpoch, checkedAt]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void reconcile();
      readSoon();
    };
    document.addEventListener('visibilitychange', onVisible);

    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void reconcile();
    }, POLL_MS);

    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, [reconcile, readSoon]);

  /* ---- send ------------------------------------------------------- */

  /** The draft doubles as the caption, so typing then attaching sends both. */
  const attach = async (file: File) => {
    if (uploading) return;
    const sent = await sendFile(conversationId, file, draft);
    if (sent) {
      setDraft('');
      scrollToBottom();
      void reconcile();
    }
  };

  const submit = async () => {
    const body = draft.trim();
    if (!body || sending) return;

    // The text stays put until the server confirms — clearing optimistically
    // makes people retype on a slow link.
    const sent = await sendMessage(conversationId, body);
    if (sent) {
      setDraft('');
      scrollToBottom();
      void reconcile();
    }
  };

  /* ---- render ----------------------------------------------------- */

  // 403 is returned for "not a member" AND "does not exist", and 4xx never
  // retries — so this is terminal, and must not spin forever.
  if (conversationError instanceof ApiError && conversationError.status === 403) {
    return (
      <section className="flex flex-1 items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">This conversation is no longer available.</p>
      </section>
    );
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
      <header className="flex h-12 flex-none items-center gap-3 border-b px-3 md:px-4 max-md:[&>button]:min-h-9 max-md:[&>button]:min-w-9">
        <span className="min-w-0 truncate text-sm font-semibold text-foreground">
          {order ? (order.driver?.name ?? 'No driver') : (conversation?.name ?? '…')}
        </span>
        {conversation?.type === 'SPACE' && (
          <>
            <span className="flex-none whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
              {conversation.memberCount} members
            </span>
            <span className="flex-1" />
            <IconButton
              size="sm"
              title="Space settings"
              aria-label="Space settings"
              onClick={onOpenSettings}
            >
              <Icon name="settings" size={16} />
            </IconButton>
          </>
        )}
      </header>

      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-3 py-3 md:px-4">
        {hasNextPage && (
          <div className="mb-3 text-center">
            <Button size="sm" variant="ghost" onClick={loadOlder} disabled={isFetchingNextPage}>
              {isFetchingNextPage ? 'Loading…' : 'Load older messages'}
            </Button>
          </div>
        )}

        {isPending && <p className="text-sm text-muted-foreground">Loading messages…</p>}
        {error && !isPending && (
          <p className="text-sm text-destructive">Could not load messages.</p>
        )}
        {!isPending && messages.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {order?.closed ? 'No messages yet.' : 'No messages yet — say something.'}
          </p>
        )}

        <ul ref={watchHeight} aria-label="Messages" className="flex flex-col gap-2">
          {messages.map((m) => {
            if (m.type === 'SYSTEM')
              return (
                <li key={m.id} className="self-center px-2 text-center text-xs text-muted-foreground">
                  {m.body} · {timeOf(m.createdAt)}
                </li>
              );
            const mine = m.senderId === user.id;
            return (
              <li
                key={m.id}
                className={`flex min-w-0 max-w-[85%] flex-col gap-0.5 md:max-w-[75%] ${mine ? 'items-end self-end' : 'items-start self-start'}`}
              >
                <span className="flex min-w-0 max-w-full items-center gap-2 px-1">
                  {!mine && <Avatar name={nameFor(m.senderId)} size={20} />}
                  <span className="min-w-0 truncate font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                    {nameFor(m.senderId)} · {timeOf(m.createdAt)}
                  </span>
                </span>
                {m.attachment && (
                  <AttachmentBubble
                    conversationId={conversationId}
                    messageId={m.id}
                    attachment={m.attachment}
                  />
                )}
                {m.body && (
                  <span
                    className={`max-w-full whitespace-pre-wrap [overflow-wrap:anywhere] rounded-xl px-3 py-2 text-sm ${
                      mine ? 'bg-bubble-mine text-bubble-mine-text' : 'bg-muted text-foreground'
                    }`}
                  >
                    {m.body}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {unseen > 0 && (
        <div className="flex justify-center pb-1">
          <Button size="sm" variant="utility" onClick={scrollToBottom}>
            {unseen} new message{unseen > 1 ? 's' : ''}
          </Button>
        </div>
      )}

      {order?.closed ? (
        <p className="flex-none border-t p-3 text-sm text-muted-foreground">{order.closed.message}</p>
      ) : (
        <div className="flex flex-none items-end gap-2 border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] max-md:[&>button]:min-h-9 max-md:[&>button]:min-w-9 max-md:[&_textarea]:min-h-9 max-md:[&_textarea]:text-base [&_textarea]:min-w-0">
          {/* Any file type, 5 MB — the server decides what may be previewed. */}
          <input
            ref={fileInput}
            type="file"
            className="hidden"
            aria-label="Attach a file"
            onChange={(e) => {
              const chosen = e.target.files?.[0];
              // Reset first, so picking the same file twice still fires.
              e.target.value = '';
              if (chosen) void attach(chosen);
            }}
          />
          <IconButton
            title="Attach a file"
            aria-label="Attach a file"
            disabled={uploading}
            onClick={() => fileInput.current?.click()}
          >
            <Icon name="upload" size={18} />
          </IconButton>
          <Textarea
            rows={1}
            value={draft}
            placeholder="Write a message"
            aria-label="Message"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
            style={{ resize: 'none', maxHeight: 120 }}
          />
          <Button
            variant="primary"
            onClick={() => void submit()}
            disabled={sending || draft.trim().length === 0}
            aria-label="Send"
            leadingIcon={<Icon name="send" size={15} />}
          >
            {sending ? 'Sending…' : 'Send'}
          </Button>
        </div>
      )}
    </section>
  );
}
