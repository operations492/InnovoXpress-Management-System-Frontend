import { useNavigate } from 'react-router-dom';
import { Button, Icon } from '@/ui';
import { api, type ShiftDto, type ShiftUpdateDto } from '@/lib/api';
import { clockUnlessDay, hms, shiftSeconds } from '@/domain/shifts';
import { useShiftActions } from '@/features/shifts/useShiftActions';
import type { AlertsValue } from '@/store/alertsContext';
import { SHIFT_NEWS, type ShiftNeed } from './shiftPops';
import { InfoFrame } from './UpdateCard';

const TEXT = 'line-clamp-5 whitespace-pre-line break-words';

/** A driver waits for approval, or a shift has a problem. It stays until somebody acts. */
export function ShiftNeedCard({
  need: { shift: s, issue },
  ctx,
  onClose,
  onRefuse,
}: {
  need: ShiftNeed;
  ctx: AlertsValue;
  onClose: () => void;
  onRefuse: (shift: ShiftDto) => void;
}) {
  const navigate = useNavigate();
  const { run, busyId } = useShiftActions();
  const shiftName = `${s.client.name} shift`;
  const when = clockUnlessDay(issue?.at ?? s.requestedAt, new Date(ctx.nowMs).toISOString());
  const open = (
    <Button size="sm" onClick={() => navigate(`/shifts?shift=${s.id}`)}>
      Open
    </Button>
  );

  if (issue) {
    return (
      <InfoFrame
        icon="flag"
        title={issue.from === 'DRIVER' ? `${s.driver.name} reported a problem` : `Please check ${s.driver.name}'s times`}
        when={`${shiftName} · ${when}`}
        toast
        asks
        onClose={onClose}
      >
        <p className={TEXT}>{issue.text}</p>
        <div className="flex flex-wrap items-center gap-1.5 pt-2.5">
          {open}
          <Button
            size="sm"
            leadingIcon={<Icon name="message" size={13} />}
            disabled={!s.driver.userId}
            title={s.driver.userId ? undefined : 'This driver has no app login'}
            onClick={() => void ctx.openChat(s)}
          >
            Message driver
          </Button>
        </div>
      </InfoFrame>
    );
  }
  return (
    <InfoFrame
      icon="clock"
      title={`${s.driver.name} asks for ${/^[aeiou]/i.test(shiftName) ? 'an' : 'a'} ${shiftName}`}
      when={when}
      toast
      asks
      onClose={onClose}
    >
      {s.note && <p className={TEXT}>{s.note}</p>}
      <div className="flex flex-wrap items-center gap-1.5 pt-2.5">
        <Button
          size="sm"
          variant="primary"
          leadingIcon={<Icon name="check" size={13} />}
          disabled={busyId !== null}
          onClick={() => void run(s.id, () => api.approveShift(s.id), 'Approved')}
        >
          Approve
        </Button>
        <Button size="sm" disabled={busyId !== null} onClick={() => onRefuse(s)}>
          Refuse
        </Button>
        {open}
      </div>
    </InfoFrame>
  );
}

/** What a driver just did. It fades like the other info cards. */
export function ShiftNewsCard({ update: u, onClose }: { update: ShiftUpdateDto; onClose: () => void }) {
  const news = SHIFT_NEWS[u.kind];
  if (!news) return null;
  // The time that counts: a phone without signal tells of it later.
  const at = (u.kind === 'STARTED' ? u.startedAt : u.kind === 'ENDED' ? u.endedAt : null) ?? u.at;
  return (
    <InfoFrame
      icon={news.icon}
      title={`${u.driver} ${news.did} the ${u.client} shift`}
      when={clockUnlessDay(at, u.at)}
      toast
      onClose={onClose}
    >
      {u.kind === 'ENDED' &&
        `Worked ${hms(shiftSeconds({ ...u, paidSeconds: null }, Date.parse(at)) ?? 0)}`}
      {u.reason && <p className={TEXT}>{u.reason}</p>}
    </InfoFrame>
  );
}
