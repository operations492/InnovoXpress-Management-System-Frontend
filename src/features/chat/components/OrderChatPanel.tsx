import { Button } from '@/ui';
import { ApiError } from '@/lib/api';
import type { ChatParticipantDto } from '@/lib/api';
import { useOrderChat } from '../hooks/useChatQueries';
import { MessageThread } from './MessageThread';

/** The names come with the chat (`order.people`), so the staff directory is never asked for. */
const NO_DIRECTORY: ChatParticipantDto[] = [];
const noSettings = () => {};

/**
 * The Chat tab of the order window: every operator, and the driver the order is
 * with now. Mounted only while its tab is open, so the order list and the other
 * tabs ask for no chat.
 */
export function OrderChatPanel({ consignmentId }: { consignmentId: string }) {
  const chat = useOrderChat(consignmentId);

  if (!chat.data) {
    if (!chat.error) return <p className="text-sm text-muted-foreground">Loading messages…</p>;
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-destructive">
          {chat.error instanceof ApiError ? chat.error.message : 'Could not open the chat.'}
        </p>
        <Button size="sm" variant="utility" onClick={() => void chat.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  return (
    // A height of its own: the thread scrolls inside itself, and the window's body has none to give it.
    <div className="flex h-[56vh] max-h-[520px] min-h-[280px] overflow-hidden rounded-lg border">
      <MessageThread
        key={chat.data.id}
        conversationId={chat.data.id}
        conversation={chat.data}
        conversationError={null}
        directory={NO_DIRECTORY}
        onOpenSettings={noSettings}
        checkedAt={chat.dataUpdatedAt}
      />
    </div>
  );
}
