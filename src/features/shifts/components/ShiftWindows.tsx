import { useState, type ComponentProps } from 'react';
import { api, type ShiftAnswer, type ShiftDto } from '@/lib/api';
import { useShiftActions } from '../useShiftActions';
import { ReasonDialog } from './ReasonDialog';
import type { ShiftWindow } from './ShiftActions';
import { AddForm, AskForm, CorrectForm, EndForm, StartForm } from './ShiftForms';

export type OpenWindow = { kind: 'ask' | 'add' } | { kind: ShiftWindow; shift: ShiftDto };

/** The one window that is open over the page. */
export function ShiftWindows({
  open,
  offset,
  onClose,
}: {
  open: OpenWindow;
  offset: number;
  onClose: () => void;
}) {
  if (!('shift' in open)) {
    return open.kind === 'ask' ? (
      <AskForm onClose={onClose} />
    ) : (
      <AddForm offset={offset} onClose={onClose} />
    );
  }
  const { kind, shift } = open;
  switch (kind) {
    case 'start':
      return <StartForm shift={shift} onClose={onClose} />;
    case 'end':
      return <EndForm shift={shift} offset={offset} onClose={onClose} />;
    case 'correct':
      return <CorrectForm shift={shift} offset={offset} onClose={onClose} />;
    default:
      return <ReasonWindow {...questionOf(kind, shift)} onClose={onClose} />;
  }
}

interface Question
  extends Pick<
    ComponentProps<typeof ReasonDialog>,
    'title' | 'text' | 'label' | 'confirmLabel' | 'danger' | 'optional'
  > {
  act: (reason: string) => Promise<ShiftAnswer>;
  /** What is said when it worked. */
  said: string;
}

function questionOf(kind: 'refuse' | 'cancel' | 'reopen' | 'settle', s: ShiftDto): Question {
  const { name } = s.driver;
  switch (kind) {
    case 'refuse':
      return {
        title: `Refuse the ${s.client.name} shift`,
        text: `${name} is told why, and cannot start it.`,
        confirmLabel: 'Refuse',
        danger: true,
        act: (reason) => api.refuseShift(s.id, reason),
        said: 'Refused',
      };
    case 'cancel':
      return {
        title: `Cancel the ${s.client.name} shift`,
        text: s.startedAt
          ? `The hours of ${name} will not be billed. They stay in the history.`
          : `${name} is told, and cannot start it any more.`,
        confirmLabel: 'Cancel shift',
        danger: true,
        optional: !s.startedAt,
        act: (reason) => api.cancelShift(s.id, reason),
        said: 'Shift cancelled',
      };
    case 'reopen':
      return {
        title: `Reopen the ${s.client.name} shift`,
        text: `The end time of ${name} is taken away. The shift runs on from its own start until it is ended again.`,
        confirmLabel: 'Reopen',
        act: (reason) => api.reopenShift(s.id, reason),
        said: 'Shift reopened',
      };
    case 'settle':
      return {
        title: 'Settle this problem',
        text: s.issue?.text ?? undefined,
        label: s.issue?.from === 'DRIVER' ? 'Answer to the driver' : 'What was done',
        confirmLabel: 'Settled',
        optional: true,
        act: (reason) =>
          api.resolveShiftIssue(s.id, { resolution: reason || undefined, version: s.version }),
        said: 'Settled',
      };
  }
}

function ReasonWindow({ act, said, onClose, ...question }: Question & { onClose: () => void }) {
  const { attempt } = useShiftActions();
  const [refused, setRefused] = useState<string | null>(null);
  return (
    <ReasonDialog
      {...question}
      error={refused}
      onConfirm={async (reason) => {
        const why = await attempt('form', () => act(reason), said);
        setRefused(why);
        return why === null;
      }}
      onClose={onClose}
    />
  );
}
