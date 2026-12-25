/**
 * Set a driver's app password. A driver with no login yet gets one here, so the
 * window then asks for the email too.
 *
 * The roster cannot say whether a login belongs to someone since moved to staff;
 * the server refuses those, and its reason is shown here.
 */
import { useState } from 'react';
import { Button, Input, Modal } from '@/ui';
import { useToast } from '@/components/Toast';
import { useDriversStore } from '@/store/DriversProvider';
import type { Driver } from '@/domain/driver';
import { driverLoginSchema, driverPasswordSchema } from '../driverSchema';
import { Field, PasswordInput } from './DriverLoginFields';

interface SetPasswordDialogProps {
  driver: Driver;
  onClose: () => void;
}

export function SetPasswordDialog({ driver, onClose }: SetPasswordDialogProps) {
  const store = useDriversStore();
  const { flash } = useToast();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasLogin = Boolean(driver.loginEmail);
  const filled = password !== '' && (hasLogin || email.trim() !== '');

  const submit = async () => {
    if (!filled || busy) return;
    const input = hasLogin
      ? driverPasswordSchema.safeParse({ password })
      : driverLoginSchema.safeParse({ email, password });
    if (!input.success) {
      setError(input.error.issues[0]?.message ?? 'Check the email and password');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const account = await store.setPassword(driver.id, input.data);
      // A server older than this window ignores what was typed, sets a password of
      // its own and says so only by leaving out `driverId`.
      if (!account.driverId) {
        throw new Error(
          'The server is still being updated and set a different password. Set it again in a few minutes.',
        );
      }
      flash(
        hasLogin ? `New password set for ${driver.name}` : `App login created for ${driver.name}`,
      );
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={`Set password: ${driver.name}`}
      onClose={onClose}
      width={440}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={submit} disabled={!filled || busy}>
            {busy ? 'Saving…' : 'Set password'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {hasLogin ? (
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Email</span>
            <span className="break-all font-mono text-[13px] text-foreground">
              {driver.loginEmail}
            </span>
          </div>
        ) : (
          <Field
            label="Email"
            required
            hint="This driver has no app login yet, so this creates one. It never receives mail, so any valid address works."
          >
            <Input
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
        )}

        <Field
          label="New password"
          required
          hint="At least 8 characters. Give it to the driver: it cannot be shown again."
        >
          <PasswordInput value={password} onChange={setPassword} />
        </Field>

        {hasLogin && (
          <p className="rounded-md bg-warning/5 px-3 py-2 text-xs text-warning">
            This signs the driver out of the app. They sign in again with the new password.
          </p>
        )}

        {error && (
          <p role="alert" className="rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
