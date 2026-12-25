import { useState } from 'react';
import { Button, Modal, Textarea } from '@/ui';
import { alertTitle, type AlertDto } from '@/domain/alerts';

/**
 * Dismiss with a reason: closes the alert without the problem being fixed.
 * The reason is kept in the order's Task History, and the same situation stays
 * quiet unless it gets worse (Warning → Critical) or changes (new driver or times).
 */
export function DismissAlertModal({
  alert,
  busy,
  onCancel,
  onConfirm,
}: {
  alert: AlertDto | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  const ok = reason.trim().length >= 3;
  if (!alert) return null;
  const about = alert.orders.length ? alert.driver?.name : alert.order?.orderNo;

  return (
    <Modal
      open
      width={460}
      title="Dismiss alert"
      onClose={onCancel}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="danger" disabled={!ok || busy} onClick={() => onConfirm(reason.trim())}>
            Dismiss
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>
          <strong>{alertTitle(alert.rule)}</strong>
          {/* An alert about several orders is known by its driver. */}
          {about ? <> · {about}</> : null}
        </p>
        <p className="text-muted-foreground">
          This closes the alert without the problem being fixed. Your reason is saved in the order's Task
          History. It only comes back if things get worse or the order changes.
        </p>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold">Reason</span>
          <Textarea
            autoFocus
            rows={3}
            maxLength={500}
            value={reason}
            placeholder="e.g. Customer confirmed a later pickup"
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
      </div>
    </Modal>
  );
}
