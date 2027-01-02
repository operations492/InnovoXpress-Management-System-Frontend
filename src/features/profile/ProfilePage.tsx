/**
 * My profile: your own name, sign-in email and password. Opened from the user menu, for
 * every role of the console. Role and active stay with the admin, on the Users page.
 */
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { CheckIcon, LockIcon, UserIcon } from 'lucide-react';
import { Avatar, Button, Input } from '@/ui';
import { cn } from '@/lib/utils';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/state/AuthProvider';

const CARD = 'rounded-[10px] bg-card';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_PASSWORD = 8;

type Errors = Partial<Record<'name' | 'email' | 'current' | 'next' | 'repeat' | 'form', string>>;

/** What the server refused, next to the field it is about. */
function refusal(e: unknown): Errors {
  if (!(e instanceof ApiError)) return { form: 'Could not save. Check your connection and try again.' };
  if (e.code === 'WRONG_PASSWORD') return { current: e.message };
  if (e.status === 409) return { email: e.message };
  const next = (e.details as { newPassword?: string[] } | undefined)?.newPassword?.[0];
  return next ? { next } : { form: e.message };
}

export function ProfilePage() {
  return (
    <div className="h-full overflow-y-auto p-6 max-[860px]:p-2">
      <div className="mx-auto grid max-w-[1080px] grid-cols-2 gap-3 max-[860px]:grid-cols-1 max-[860px]:gap-2">
        <Cover />
        <DetailsForm />
        <PasswordForm />
      </div>
    </div>
  );
}

/** Stripes like those along the side of a van, in the logo's colours. */
function Cover() {
  const { user } = useAuth();
  const stripe = 'absolute -inset-y-0.5 -skew-x-[26deg] max-sm:-mr-[110px]';
  return (
    <section className={cn(CARD, 'col-span-full overflow-hidden')}>
      <div aria-hidden className="relative h-[136px] overflow-hidden bg-(--livery-navy) max-sm:h-[92px]">
        <i className={cn(stripe, '-right-[60px] w-[300px] bg-(--livery-accent)')} />
        <i className={cn(stripe, 'right-[254px] w-4 bg-(--livery-orange)')} />
        <i className={cn(stripe, 'right-[284px] w-[104px] bg-(--livery-blue)')} />
        <i className={cn(stripe, 'right-[402px] w-[5px] bg-(--livery-orange)')} />
        <i className={cn(stripe, 'right-[421px] w-[34px] bg-(--livery-blue) opacity-55')} />
      </div>
      <div className="flex items-center gap-5 px-7 pb-5 max-sm:flex-col max-sm:items-start max-sm:gap-0 max-sm:px-4 max-sm:pb-4">
        <span aria-hidden className="relative -mt-10 shrink-0 rounded-full bg-card p-[5px]">
          <Avatar name={user.name} size={104} />
        </span>
        <div className="min-w-0 pt-3">
          <h1 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[23px] leading-[1.3] font-bold tracking-[-.01em] text-foreground max-sm:text-xl">
            <span className="min-w-0 wrap-anywhere">{user.name}</span>
            <span className="inline-flex h-[22px] items-center rounded-[4px] bg-primary px-2.5 text-xs font-semibold tracking-normal text-primary-foreground capitalize">
              {user.role}
            </span>
          </h1>
          <p className="text-sm wrap-anywhere text-muted-foreground">{user.email}</p>
        </div>
      </div>
    </section>
  );
}

function DetailsForm() {
  const { user, updateOwn } = useAuth();
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [current, setCurrent] = useState('');
  const save = useSave();

  const newName = name.trim() !== user.name;
  const newEmail = email.trim().toLowerCase() !== user.email.toLowerCase();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!newName && !newEmail) return;
    void save.run(
      {
        name: name.trim() ? undefined : 'Enter your name',
        email: EMAIL.test(email.trim())
          ? undefined
          : email.trim()
            ? 'Enter a valid email, like name@innovoxpress.com'
            : 'Enter your email',
        current: newEmail && !current ? 'Enter your current password' : undefined,
      },
      async () => {
        await updateOwn({
          ...(newName ? { name: name.trim() } : {}),
          ...(newEmail ? { email: email.trim(), currentPassword: current } : {}),
        });
        setName(name.trim());
        setEmail(email.trim().toLowerCase());
        setCurrent('');
      },
    );
  };

  return (
    <Card title="Name and email" icon={<UserIcon />} onSubmit={submit}>
      <Field
        label="Name"
        autoComplete="name"
        maxLength={120}
        value={name}
        onValue={save.on('name', setName)}
        error={save.errors.name}
      />
      <Field
        label="Email"
        type="email"
        autoComplete="email"
        maxLength={160}
        value={email}
        onValue={save.on('email', setEmail)}
        hint="You sign in with this address."
        error={save.errors.email}
      />
      {newEmail && (
        <PasswordField
          label="Current password"
          autoComplete="current-password"
          value={current}
          onValue={save.on('current', setCurrent)}
          hint="Needed to change your email."
          error={save.errors.current}
        />
      )}
      <Foot save={save} ready={newName || newEmail} label="Save changes" said="Saved" />
    </Card>
  );
}

function PasswordForm() {
  const { updateOwn } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const save = useSave();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!current && !next && !repeat) return;
    void save.run(
      {
        current: current ? undefined : 'Enter your current password',
        next: !next
          ? 'Enter a new password'
          : next.length < MIN_PASSWORD
            ? `Use ${MIN_PASSWORD} characters or more`
            : next === current
              ? 'Choose one that is not your current password'
              : undefined,
        repeat: !repeat
          ? 'Repeat the new password'
          : repeat !== next
            ? 'Not the same as the new password'
            : undefined,
      },
      async () => {
        await updateOwn({ newPassword: next, currentPassword: current });
        setCurrent('');
        setNext('');
        setRepeat('');
      },
    );
  };

  return (
    <Card title="Password" icon={<LockIcon />} onSubmit={submit}>
      <PasswordField
        label="Current password"
        autoComplete="current-password"
        value={current}
        onValue={save.on('current', setCurrent)}
        error={save.errors.current}
      />
      <div className="grid grid-cols-2 items-start gap-4 max-sm:grid-cols-1">
        <PasswordField
          label="New password"
          autoComplete="new-password"
          value={next}
          onValue={save.on('next', setNext)}
          error={save.errors.next}
        />
        <PasswordField
          label="Repeat new password"
          autoComplete="new-password"
          value={repeat}
          onValue={save.on('repeat', setRepeat)}
          error={save.errors.repeat}
        />
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 max-sm:flex-col">
        <Rule ok={next.length >= MIN_PASSWORD}>{MIN_PASSWORD} characters or more</Rule>
        <Rule ok={!!next && !!current && next !== current}>Not the current one</Rule>
        <Rule ok={!!next && next === repeat}>Both match</Rule>
      </ul>
      <Foot
        save={save}
        ready={!!(current || next || repeat)}
        label="Change password"
        said="Password changed"
      />
    </Card>
  );
}

/* ---------------------------------------------------------------- what both cards share */

/** One card's save: what is wrong, whether it is busy, and "Saved" for a few seconds. */
function useSave() {
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 3500);
    return () => clearTimeout(t);
  }, [done]);

  return {
    errors,
    busy,
    done,
    /** Typing in a field takes its error away. */
    on: (field: keyof Errors, set: (value: string) => void) => (value: string) => {
      set(value);
      setDone(false);
      setErrors((e) => ({ ...e, [field]: undefined, form: undefined }));
    },
    run: async (found: Errors, send: () => Promise<void>) => {
      if (busy) return;
      setErrors(found);
      if (Object.values(found).some(Boolean)) return;
      setBusy(true);
      try {
        await send();
        setDone(true);
      } catch (e) {
        setErrors(refusal(e));
      } finally {
        setBusy(false);
      }
    },
  };
}

function Card({
  title,
  icon,
  onSubmit,
  children,
}: {
  title: string;
  icon: ReactNode;
  onSubmit: (e: FormEvent) => void;
  children: ReactNode;
}) {
  return (
    <form
      noValidate
      aria-label={title}
      onSubmit={onSubmit}
      className={cn(CARD, 'flex flex-col gap-4 px-7 pt-[22px] pb-6 max-sm:px-4 max-sm:py-[18px]')}
    >
      <h2 className="flex items-center gap-2.5 text-base font-bold text-foreground [&_svg]:size-[18px] [&_svg]:text-primary">
        {icon}
        {title}
      </h2>
      {children}
    </form>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onValue: (value: string) => void;
  autoComplete: string;
  type?: string;
  maxLength?: number;
  hint?: string;
  error?: string;
  /** Drawn inside the box, at its right end. */
  end?: ReactNode;
}

function Field({ label, value, onValue, hint, error, end, ...input }: FieldProps) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-semibold text-foreground">
        {label}
      </label>
      <div className="relative">
        <Input
          id={id}
          className={cn('h-[38px] rounded-[6px] px-3 max-sm:h-[42px]', end && 'pr-[60px]')}
          value={value}
          onChange={(e) => onValue(e.target.value)}
          aria-invalid={!!error}
          aria-describedby={hint || error ? `${id}-note` : undefined}
          {...input}
        />
        {end}
      </div>
      {error ? (
        <p id={`${id}-note`} role="alert" className="text-[12.5px] font-medium text-danger">
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${id}-note`} className="text-[12.5px] text-muted-foreground">
            {hint}
          </p>
        )
      )}
    </div>
  );
}

function PasswordField(props: Omit<FieldProps, 'type' | 'end' | 'maxLength'>) {
  const [shown, setShown] = useState(false);
  return (
    <Field
      {...props}
      type={shown ? 'text' : 'password'}
      end={
        <button
          type="button"
          aria-label={`${shown ? 'Hide' : 'Show'} ${props.label.toLowerCase()}`}
          onClick={() => setShown((s) => !s)}
          className="absolute inset-y-[3px] right-[3px] rounded-[4px] px-2.5 text-[12.5px] font-semibold text-primary outline-none hover:bg-accent-tint focus-visible:ring-2 focus-visible:ring-ring"
        >
          {shown ? 'Hide' : 'Show'}
        </button>
      }
    />
  );
}

function Rule({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li
      className={cn('flex items-center gap-1.5 text-[12.5px]', ok ? 'text-body' : 'text-muted-foreground')}
    >
      <CheckIcon
        aria-hidden
        className={cn('size-3.5 stroke-[2.6]', ok ? 'text-(--success-text)' : 'opacity-35')}
      />
      {children}
      <span className="sr-only">{ok ? '(done)' : '(not yet)'}</span>
    </li>
  );
}

function Foot({
  save,
  ready,
  label,
  said,
}: {
  save: ReturnType<typeof useSave>;
  ready: boolean;
  label: string;
  said: string;
}) {
  return (
    <div className="mt-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-2 pt-1">
      <span role="status" className="contents">
        {save.done && (
          <span className="inline-flex h-[22px] items-center rounded-[4px] bg-[color-mix(in_srgb,var(--status-success)_var(--pill-mix),var(--pill-base))] px-2.5 text-xs font-semibold text-[color-mix(in_srgb,var(--status-success)_var(--pill-text),white)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--status-success)_var(--pill-line),transparent)]">
            {said}
          </span>
        )}
      </span>
      {save.errors.form && (
        <p role="alert" className="text-[12.5px] font-medium text-danger">
          {save.errors.form}
        </p>
      )}
      {/* Quiet until there is something to save. */}
      <Button
        type="submit"
        size="lg"
        variant={ready ? 'primary' : 'utility'}
        aria-disabled={!ready || save.busy}
        className={cn(
          'rounded-[6px] px-4 text-[13.5px] font-semibold max-sm:h-[42px] max-sm:flex-1',
          !ready && 'cursor-default text-muted-foreground hover:text-muted-foreground',
        )}
      >
        {save.busy ? 'Saving…' : label}
      </Button>
    </div>
  );
}
