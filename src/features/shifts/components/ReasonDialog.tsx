import { useState } from 'react';
import { Button, Modal, Textarea } from '@/ui';

/** As the server asks: three letters say at least something. */
export const MIN_REASON = 3;

interface ReasonDialogProps {
  title: string;
  /** What will happen, in one sentence. */
  text?: string;
  label?: string;
  placeholder?: string;
  confirmLabel: string;
  danger?: boolean;
  /** The reason may stay empty. */
  optional?: boolean;
  /** Why it was refused, when no toast says so. */
  error?: string | null;
  /** Resolves true when it worked; the dialog then closes. */
  onConfirm: (reason: string) => Promise<boolean>;
  onClose: () => void;
}

/** One question and a reason, which is kept with the shift. Mount it to open it. */
export function ReasonDialog({
  title,
  text,
  label = 'Reason',
  placeholder,
  confirmLabel,
  danger,
  optional,
  error,
  onConfirm,
  onClose,
}: ReasonDialogProps) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const length = reason.trim().length;
  const ready = length >= MIN_REASON || (optional === true && length === 0);

  const confirm = async () => {
    setBusy(true);
    const worked = await onConfirm(reason.trim());
    setBusy(false);
    if (worked) onClose();
  };

  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      width={440}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Back
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            size="sm"
            disabled={!ready || busy}
            onClick={() => void confirm()}
          >
            {busy ? 'Saving…' : confirmLabel}
          </Button>
        </div>
      }
    >
      {text && <p className="mb-3 text-sm text-body">{text}</p>}
      <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground">
        {optional ? `${label} (optional)` : label}
        <Textarea
          autoFocus
          rows={3}
          maxLength={500}
          placeholder={placeholder}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      {error && (
        <p role="alert" className="mt-3 rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </Modal>
  );
}
