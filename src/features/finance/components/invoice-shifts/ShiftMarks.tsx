import type { InvoiceShiftLineDto, ShiftCandidateDto } from '@/lib/api';
import { clockUnlessDay } from '@/domain/shifts';
import { Chip } from '../invoice-panel/invoiceUi';

/** `Corrected by Omar: He forgot to end` */
const said = (what: string, by: string | null, reason: string | null) =>
  `${what}${by ? ` by ${by}` : ''}${reason ? `: ${reason}` : ''}`;

/** What an admin should know before billing a shift. The details are in the tooltips. */
export function ShiftMarks({ shift }: { shift: ShiftCandidateDto | InvoiceShiftLineDto }) {
  const { issue, correction } = shift;
  const edit = 'edit' in shift ? shift.edit : null;
  if (!issue && !correction && !edit) return null;

  const tapped = (at: string | null) => (at ? clockUnlessDay(at, shift.startedAt) : 'not pressed');

  return (
    <div className="mt-[5px] flex flex-wrap gap-[5px]">
      {issue && (
        <Chip
          tone={issue.resolvedAt ? 'same' : 'amber'}
          title={[
            issue.text,
            issue.resolvedAt && said('Settled', issue.resolvedBy, issue.resolution),
          ]
            .filter(Boolean)
            .join('\n')}
        >
          {issue.resolvedAt ? 'Problem settled' : 'Problem'}
        </Chip>
      )}
      {correction && (
        <Chip
          title={`${said('Corrected', correction.by, correction.reason)}\nOn the phone: start ${tapped(shift.startTappedAt)}, end ${tapped(shift.endTappedAt)}`}
        >
          Times corrected
        </Chip>
      )}
      {edit && <Chip title={said('Changed', edit.by, edit.reason)}>Billing edited</Chip>}
    </div>
  );
}
