import { useState } from 'react';
import { Button, Input, Modal, Textarea } from '@/ui';
import type { api, InvoiceShiftLineDto } from '@/lib/api';
import { hms, parseHms, shiftDay } from '@/domain/shifts';
import { NUM } from '../invoice-panel/invoiceUi';
import { money, parseRate, shiftCents } from './shiftMoney';

/** The server takes no more than 14 days. */
const MAX_SECONDS = 14 * 24 * 3600;
const FIELD = 'flex flex-col gap-1.5 text-sm font-medium text-foreground';
const WRONG = 'text-xs font-normal text-destructive';

/** What one shift is billed at. Mount it to open it. */
export function EditShiftDialog({
  line,
  busy,
  onClose,
  onSave,
}: {
  line: InvoiceShiftLineDto;
  busy: boolean;
  onClose: () => void;
  onSave: (body: Parameters<typeof api.editInvoiceShift>[2]) => void;
}) {
  const [hours, setHours] = useState(hms(line.billedSeconds));
  const [rate, setRate] = useState(line.hourlyRate?.toFixed(2) ?? '');
  const [why, setWhy] = useState('');

  const seconds = parseHms(hours);
  const hoursOk = seconds !== null && seconds <= MAX_SECONDS;
  const cents = parseRate(rate);
  const oldCents = line.hourlyRate === null ? null : Math.round(line.hourlyRate * 100);
  // A shift that never had a rate may keep waiting for it.
  const rateOk = cents !== null || (oldCents === null && rate.trim() === '');

  const reason = why.trim();
  // Filling in a missing rate explains itself; any other change does not.
  const optional = oldCents === null && seconds === line.billedSeconds;
  const reasonOk = reason.length >= 3 || (optional && reason === '');
  const changed = seconds !== line.billedSeconds || cents !== oldCents;

  const save = () => {
    if (seconds === null) return;
    onSave({
      ...(seconds !== line.billedSeconds ? { billedSeconds: seconds } : {}),
      ...(cents !== null && cents !== oldCents ? { hourlyRate: cents / 100 } : {}),
      ...(reason ? { reason } : {}),
    });
  };

  return (
    <Modal
      open
      title={`${line.driver.name}, ${shiftDay(line.startedAt)}`}
      width={440}
      onClose={onClose}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={busy || !changed || !hoursOk || !rateOk || !reasonOk}
            onClick={save}
          >
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-sm text-body">
          Worked {hms(line.workedSeconds)}, break {hms(line.breakSeconds)}.
        </p>
        <div className="grid grid-cols-2 items-start gap-3">
          <label className={FIELD}>
            Billed hours
            <Input
              autoFocus={oldCents !== null}
              className={NUM}
              placeholder="h:mm:ss"
              value={hours}
              aria-invalid={!hoursOk || undefined}
              onChange={(e) => setHours(e.target.value)}
            />
            {!hoursOk && (
              <span className={WRONG}>
                {seconds === null ? 'Type it like 8:08:05' : 'At most 336 hours'}
              </span>
            )}
          </label>
          <label className={FIELD}>
            Rate per hour
            <Input
              autoFocus={oldCents === null}
              className={NUM}
              inputMode="decimal"
              placeholder="0.00"
              value={rate}
              aria-invalid={!rateOk || undefined}
              onChange={(e) => setRate(e.target.value)}
            />
            {!rateOk && <span className={WRONG}>Type it like 45.00</span>}
          </label>
        </div>
        <label className={FIELD}>
          {optional ? 'Reason (optional)' : 'Reason'}
          <Textarea rows={2} maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} />
        </label>
        <div className="flex items-baseline justify-between gap-3 border-t pt-3 text-sm">
          <span className="text-muted-foreground">Amount before tax</span>
          <span className={NUM}>
            {changed && oldCents !== null && (
              <span className="mr-2 text-muted-foreground line-through">{money(line.amount)}</span>
            )}
            <b className="font-semibold text-foreground">
              {hoursOk && cents !== null ? money(shiftCents(seconds, cents) / 100) : '–'}
            </b>
          </span>
        </div>
      </div>
    </Modal>
  );
}
