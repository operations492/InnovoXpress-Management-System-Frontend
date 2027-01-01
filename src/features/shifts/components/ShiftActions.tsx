import { useState, type ReactNode } from 'react';
import { PlayIcon, UndoIcon } from 'lucide-react';
import { Button, Icon, Popover } from '@/ui';
import { cn } from '@/lib/utils';
import type { ShiftDto } from '@/lib/api';
import { useAlerts } from '@/store/alertsContext';
import { callHref, MENU_ITEM } from './look';

/** The windows that one shift can open. */
export type ShiftWindow = 'refuse' | 'start' | 'end' | 'correct' | 'reopen' | 'cancel' | 'settle';

export interface ShiftHandlers {
  /** The shift an action is under way for. */
  busyId: string | null;
  approve: (shift: ShiftDto) => void;
  remind: (shift: ShiftDto) => void;
  open: (window: ShiftWindow, shift: ShiftDto) => void;
}

const ON_INVOICE =
  'This shift is on an invoice. An admin can change the billed hours there, or take it off first.';

const LOOK = 'rounded-[6px] border-control bg-card';

/**
 * What can be done with a shift as it is now: one or two buttons, and the rest in a menu.
 * `roomy`, beside the map, puts "Correct times" out of the menu.
 */
export function ShiftActions({
  shift: s,
  on,
  roomy = false,
}: {
  shift: ShiftDto;
  on: ShiftHandlers;
  roomy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const busy = on.busyId === s.id;
  const waiting = s.status === 'ASKED' || s.status === 'WAITING' || s.status === 'READY';
  const running = s.status === 'RUNNING';
  const ended = s.status === 'ENDED';
  if (!waiting && !running && !ended) return null;
  if (s.onInvoice) {
    return (
      <span
        title={ON_INVOICE}
        className="inline-flex h-[22px] w-fit items-center rounded-[4px] bg-primary-soft px-2 text-xs font-semibold text-primary"
      >
        On an invoice
      </span>
    );
  }

  const item = (label: string, icon: ReactNode, act: () => void) => (
    <button
      type="button"
      className={MENU_ITEM}
      onClick={() => {
        setOpen(false);
        act();
      }}
    >
      {icon}
      {label}
    </button>
  );
  const chevron = (
    <Button
      size="sm"
      className={cn(LOOK, 'w-7 px-0 pointer-coarse:w-9')}
      aria-label={`More for ${s.driver.name}`}
      aria-expanded={open}
      disabled={busy}
      onClick={() => setOpen((o) => !o)}
    >
      <Icon name="chevronDown" size={16} />
    </Button>
  );

  return (
    <span className="inline-flex gap-1.5 align-middle">
      {s.status === 'WAITING' && (
        <>
          <Button
            size="sm"
            variant="primary"
            className="rounded-[6px]"
            disabled={busy}
            onClick={() => on.approve(s)}
          >
            Approve
          </Button>
          <Button size="sm" className={LOOK} disabled={busy} onClick={() => on.open('refuse', s)}>
            Refuse
          </Button>
        </>
      )}
      {(s.status === 'ASKED' || s.status === 'READY') && (
        <Button size="sm" className={LOOK} disabled={busy} onClick={() => on.remind(s)}>
          Remind
        </Button>
      )}
      {running && (
        <Button size="sm" className={LOOK} disabled={busy} onClick={() => on.open('end', s)}>
          End now
        </Button>
      )}
      {roomy && !waiting && (
        <Button size="sm" className={LOOK} disabled={busy} onClick={() => on.open('correct', s)}>
          Correct times
        </Button>
      )}
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        align={roomy ? 'left' : 'right'}
        width={176}
        trigger={chevron}
      >
        <div className="py-1">
          {waiting &&
            item('Start by hand', <PlayIcon className="size-4" />, () => on.open('start', s))}
          {!waiting &&
            !roomy &&
            item('Correct times', <Icon name="pencil" size={16} />, () => on.open('correct', s))}
          {ended && item('Reopen', <UndoIcon className="size-4" />, () => on.open('reopen', s))}
          {!ended && <MessageDriver shift={s} onPress={() => setOpen(false)} />}
          {!ended && s.driver.mobile && (
            <a href={callHref(s.driver.mobile)} className={MENU_ITEM} onClick={() => setOpen(false)}>
              <Icon name="phone" size={16} />
              Call
            </a>
          )}
          {item('Cancel shift', <Icon name="ban" size={16} />, () => on.open('cancel', s))}
        </div>
      </Popover>
    </span>
  );
}

/** Apart, and only in an open menu: whatever reads the alerts is drawn again with each of them. */
function MessageDriver({ shift, onPress }: { shift: ShiftDto; onPress: () => void }) {
  const alerts = useAlerts();
  return (
    <button
      type="button"
      className={MENU_ITEM}
      onClick={() => {
        onPress();
        void alerts?.openChat(shift);
      }}
    >
      <Icon name="message" size={16} />
      Message driver
    </button>
  );
}
