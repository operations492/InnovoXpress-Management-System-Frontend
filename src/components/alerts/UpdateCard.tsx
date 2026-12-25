import { useState, type ReactNode } from 'react';
import { Button, Icon } from '@/ui';
import type { IconName } from '@/ui';
import { businessClock } from '@/domain/businessTime';
import { mainNumber, secondNumber } from '@/domain/format';
import {
  messageTitle,
  UPDATE_TITLE,
  updateSentence,
  type OrderMessageDto,
  type UpdateDto,
} from '@/domain/alerts';
import { cn } from '@/lib/utils';
import type { AlertsValue } from '@/store/alertsContext';
import { OrdersFact } from './AlertCard';

/*
 * Info: something went right, or a driver wrote. There is nothing to claim,
 * snooze or dismiss, so these are not alerts, and never carry role="alert".
 */

/** Pickups or deliveries completed together: a pop-up, or a row of the Updates tab. */
export function UpdateCard({
  update: u,
  ctx,
  toast = false,
  onClose,
  onHold,
}: {
  update: UpdateDto;
  ctx: AlertsValue;
  toast?: boolean;
  onClose?: () => void;
  /** Someone opened its list of orders, so the pop-up must not fade. */
  onHold?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <InfoFrame
      icon={u.kind === 'PICKUP_COMPLETED' ? 'package' : 'check'}
      title={UPDATE_TITLE[u.kind]}
      at={u.at}
      toast={toast}
      onClose={onClose}
    >
      {updateSentence(u)}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-1 text-[12.5px]">
        <OrdersFact
          orders={u.orders}
          ctx={ctx}
          open={open}
          onOpen={(next) => {
            setOpen(next);
            if (next) onHold?.();
          }}
        />
      </dl>
    </InfoFrame>
  );
}

/** A driver wrote in an order's chat. Only ever a pop-up: the order's own badge keeps the count. */
export function MessageCard({
  message: m,
  ctx,
  onClose,
}: {
  message: OrderMessageDto;
  ctx: AlertsValue;
  onClose: () => void;
}) {
  const ours = secondNumber(m);
  return (
    <InfoFrame icon="message" title={messageTitle(m)} at={m.lastMessageAt} toast onClose={onClose}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="font-mono text-[12.5px] font-medium text-foreground">{mainNumber(m)}</span>
        {ours && <span className="font-mono text-[11px] text-muted-foreground">{ours}</span>}
        <Button
          size="sm"
          leadingIcon={<Icon name="message" size={13} />}
          onClick={() => {
            onClose();
            ctx.openOrder(m.consignmentId, { tab: 'chat' });
          }}
        >
          Open chat
        </Button>
      </div>
    </InfoFrame>
  );
}

function InfoFrame({
  icon,
  title,
  at,
  toast,
  onClose,
  children,
}: {
  icon: IconName;
  title: string;
  at: string;
  toast: boolean;
  onClose?: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'pl-1',
        toast &&
          'overflow-hidden rounded-[13px] border border-l-4 border-[#E6E6F0] border-l-primary bg-card pl-0 shadow-[0_12px_32px_rgba(26,26,46,.16),0_2px_6px_rgba(26,26,46,.06)]',
      )}
    >
      <div className="flex items-start gap-2.5 px-3 pt-3">
        <span className="grid size-[30px] flex-none place-items-center rounded-lg bg-primary/10 text-primary">
          <Icon name={icon} size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-bold leading-tight text-foreground">{title}</div>
          <div className="mt-0.5 text-[11.5px] text-muted-foreground">{businessClock(at)}</div>
        </div>
        {onClose && (
          <button
            type="button"
            aria-label="Hide this pop-up"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Icon name="x" size={14} />
          </button>
        )}
      </div>
      <div className="px-3 pb-3 pl-[52px] pt-1.5 text-[13px] leading-snug text-foreground/85">{children}</div>
    </div>
  );
}
