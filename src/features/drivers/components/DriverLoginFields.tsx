/** The pieces the add window and the Set password window share. */
import { useState, type ReactNode } from 'react';
import { Button, Input } from '@/ui';

export function Field({
  label,
  required,
  hint,
  children,
}: {
  label: string;
  required?: boolean;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">
        {label}
        {required && <span className="text-primary"> *</span>}
      </span>
      {children}
      {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  );
}

/** Starts shown: dispatch has to pass it on, and nobody can read it back later. */
export function PasswordInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const [shown, setShown] = useState(true);
  return (
    <span className="flex items-center gap-1">
      <Input
        type={shown ? 'text' : 'password'}
        // Without this the browser offers the operator's own console password.
        autoComplete="new-password"
        // As plain text, a phone keyboard would capitalise or "correct" it.
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className="min-w-0 flex-1"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <Button variant="ghost" size="sm" onClick={() => setShown((s) => !s)}>
        {shown ? 'Hide' : 'Show'}
      </Button>
    </span>
  );
}
