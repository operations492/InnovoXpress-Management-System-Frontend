import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, ConfirmDialog, Icon } from '@/ui';
import { cn } from '@/lib/utils';
import { api, type InvoiceDetailDto } from '@/lib/api';
import {
  SHIFT_ORIGIN,
  clockSeconds,
  clockUnlessDay,
  hms,
  placeText,
  shiftDay,
} from '@/domain/shifts';
import { SHIFTS_KEY } from '@/features/shifts/live';
import { CARD, CountChip } from '../invoice-panel/invoiceUi';
import { PIN, RIGHT, TD, TF, TH } from '../invoiceTable';
import { AddShiftsDialog } from './AddShiftsDialog';
import { EditShiftDialog } from './EditShiftDialog';
import { ShiftMarks } from './ShiftMarks';
import { money } from './shiftMoney';

const NUMBER_HEAD = cn(TH, 'text-right');

/**
 * The driver shifts on an invoice, billed by the hour. Times are exact to the second. Shifts
 * join and leave while it is open; hours and rates can change until it is approved.
 */
export function InvoiceShifts({
  inv,
  waiting,
  landed,
  failed,
}: {
  inv: InvoiceDetailDto;
  /** Ended shifts of this customer that no invoice has yet; unknown until they were read. */
  waiting: number | undefined;
  landed: (next: InvoiceDetailDto, note: string) => void;
  failed: (e: Error) => void;
}) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<{ kind: 'add' | 'edit' | 'remove'; lineId?: string }>();
  const close = () => setDialog(undefined);

  const lines = inv.shiftLines;
  const open = inv.status === 'OPEN';
  const editable = inv.status !== 'APPROVED';
  // Looked up again each time: a line that is gone closes its dialog, and so does a status
  // that no longer allows it.
  const line = lines.find((l) => l.id === dialog?.lineId);

  const done = (next: InvoiceDetailDto, note: string) => {
    close();
    landed(next, note);
    void qc.invalidateQueries({ queryKey: SHIFTS_KEY });
  };
  // A refusal means that this page was old: a shift was billed elsewhere, or the invoice approved.
  const refused = (e: Error) => {
    failed(e);
    void qc.invalidateQueries({ queryKey: SHIFTS_KEY });
    void qc.invalidateQueries({ queryKey: ['invoice', inv.id] });
  };

  const add = useMutation({
    mutationFn: (shiftIds: string[]) => api.addInvoiceShifts(inv.id, shiftIds),
    onSuccess: (r) => done(r, 'Driver shifts added'),
    onError: refused,
  });
  const edit = useMutation({
    mutationFn: (v: { lineId: string; body: Parameters<typeof api.editInvoiceShift>[2] }) =>
      api.editInvoiceShift(inv.id, v.lineId, v.body),
    onSuccess: (r) => done(r, 'Shift updated'),
    onError: refused,
  });
  const remove = useMutation({
    mutationFn: (lineId: string) => api.removeInvoiceShift(inv.id, lineId),
    onSuccess: (r) => done(r, 'Shift removed. It can go on another invoice'),
    onError: refused,
  });

  const total = (of: 'workedSeconds' | 'breakSeconds' | 'billedSeconds') =>
    hms(lines.reduce((sum, l) => sum + l[of], 0));

  return (
    <section className={cn(CARD, 'mt-4 min-w-0 overflow-hidden')} aria-label="Driver shifts">
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border px-4 py-3">
        <h2 className="flex items-center gap-2 text-[15px] font-bold text-foreground">
          Driver shifts <CountChip>{lines.length}</CountChip>
        </h2>
        {open && (
          <Button
            variant="utility"
            size="sm"
            leadingIcon={<Icon name="plus" size={14} />}
            onClick={() => setDialog({ kind: 'add' })}
          >
            Add shifts
          </Button>
        )}
      </div>

      {lines.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0">
            <thead>
              <tr>
                <th className={cn(TH, 'pl-4')}>Day</th>
                <th className={TH}>Driver</th>
                <th className={TH}>Approved by</th>
                <th className={TH}>Start</th>
                <th className={TH}>End</th>
                <th className={NUMBER_HEAD}>Worked</th>
                <th className={NUMBER_HEAD}>Break</th>
                <th className={NUMBER_HEAD}>Billed</th>
                <th className={NUMBER_HEAD}>Rate per hour</th>
                <th className={cn(NUMBER_HEAD, PIN, !editable && 'pr-4')}>Amount</th>
                {editable && <th className={cn(TH, 'pr-4')} aria-label="Actions" />}
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id}>
                  <td className={cn(TD, 'pl-4')}>{shiftDay(l.startedAt)}</td>
                  <td className={TD}>
                    <div className="max-w-[200px] truncate font-semibold" title={l.driver.name}>
                      {l.driver.name}
                    </div>
                    <ShiftMarks shift={l} />
                  </td>
                  <td className={TD}>
                    {l.approvedBy
                      ? `${l.approvedBy} (${SHIFT_ORIGIN[l.origin]})`
                      : SHIFT_ORIGIN[l.origin]}
                  </td>
                  <td className={TD}>
                    <TimeAndPlace time={clockSeconds(l.startedAt)} place={l.startPoint} />
                  </td>
                  <td className={TD}>
                    <TimeAndPlace
                      time={clockUnlessDay(l.endedAt, l.startedAt)}
                      place={l.endPoint}
                    />
                  </td>
                  <td className={cn(TD, RIGHT)}>{hms(l.workedSeconds)}</td>
                  <td className={cn(TD, RIGHT)}>{hms(l.breakSeconds)}</td>
                  <td className={cn(TD, RIGHT, 'font-bold')}>{hms(l.billedSeconds)}</td>
                  <td className={cn(TD, RIGHT)}>
                    {l.hourlyRate === null ? (
                      <span className="font-sans text-hint-warning-strong">No rate yet</span>
                    ) : (
                      money(l.hourlyRate)
                    )}
                  </td>
                  <td className={cn(TD, RIGHT, PIN, 'bg-card font-bold', !editable && 'pr-4')}>
                    {money(l.amount)}
                  </td>
                  {editable && (
                    <td className={cn(TD, 'py-2 pr-4 text-right')}>
                      <span className="inline-flex gap-1.5">
                        <Button
                          size="sm"
                          aria-label={`${l.hourlyRate === null ? 'Set rate' : 'Edit'}: ${l.driver.name}, ${shiftDay(l.startedAt)}`}
                          onClick={() => setDialog({ kind: 'edit', lineId: l.id })}
                        >
                          {l.hourlyRate === null ? 'Set rate' : 'Edit'}
                        </Button>
                        {open && (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Remove: ${l.driver.name}, ${shiftDay(l.startedAt)}`}
                            onClick={() => setDialog({ kind: 'remove', lineId: l.id })}
                          >
                            Remove
                          </Button>
                        )}
                      </span>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={5} className={cn(TF, 'pl-4')}>
                  Total before tax
                </td>
                <td className={cn(TF, RIGHT)}>{total('workedSeconds')}</td>
                <td className={cn(TF, RIGHT)}>{total('breakSeconds')}</td>
                <td className={cn(TF, RIGHT)}>{total('billedSeconds')}</td>
                <td className={TF} />
                <td className={cn(TF, RIGHT, PIN, !editable && 'pr-4')}>
                  {money(inv.shiftTotal)}
                </td>
                {editable && <td className={TF} />}
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <p className="px-4 py-6 text-[12.5px] text-muted-foreground">
          No driver shifts on this invoice.{waiting ? ' Press Add shifts.' : ''}
        </p>
      )}

      {open && waiting !== undefined && (
        <p className="flex items-center gap-2 px-4 py-3.5 text-[12.5px] text-muted-foreground">
          <Icon name="note" size={15} className="shrink-0" />
          <span>
            {waiting === 0
              ? `No ended shifts of ${inv.client.name} are waiting for an invoice.`
              : `${waiting} ended shift${waiting === 1 ? '' : 's'} of ${inv.client.name} ${waiting === 1 ? 'is' : 'are'} not on an invoice yet.`}
          </span>
        </p>
      )}

      {open && dialog?.kind === 'add' && (
        <AddShiftsDialog
          client={inv.client}
          busy={add.isPending}
          onClose={close}
          onAdd={(ids) => add.mutate(ids)}
        />
      )}
      {editable && dialog?.kind === 'edit' && line && (
        <EditShiftDialog
          line={line}
          busy={edit.isPending}
          onClose={close}
          onSave={(body) => edit.mutate({ lineId: line.id, body })}
        />
      )}
      {open && dialog?.kind === 'remove' && line && (
        <ConfirmDialog
          open
          title="Remove this shift?"
          confirmLabel="Remove shift"
          busy={remove.isPending}
          onCancel={close}
          onConfirm={() => remove.mutate(line.id)}
          body={
            <p>
              {line.driver.name}, {shiftDay(line.startedAt)}, {hms(line.billedSeconds)}. The shift
              itself is kept and can go on another invoice.
              {line.edit && ' The change made to its billing here is lost.'}
            </p>
          }
        />
      )}
    </section>
  );
}

function TimeAndPlace({
  time,
  place,
}: {
  time: string;
  place: { lat: number; lng: number } | null;
}) {
  return (
    <>
      <div className="tabular-nums">{time}</div>
      <div className="mt-0.5 text-[12px] tabular-nums text-muted-foreground">
        {place ? placeText(place) : 'Location not recorded'}
      </div>
    </>
  );
}
