import { useId, useState } from 'react';
import { Avatar, Icon, Input } from '@/ui';
import { cn } from '@/lib/utils';
import { searchDrivers, type Driver } from '@/domain/driver';
import { useDriversStore } from '@/store/DriversProvider';

/**
 * One driver out of the roster. Who cannot be picked stays in the list, at the end and
 * with the reason, so that nobody has to wonder where a driver went. They are radio
 * buttons underneath: Tab reaches the list and the arrow keys choose.
 */
export function DriverPicker({
  value,
  onChange,
  blocked,
}: {
  value: string | null;
  onChange: (driver: Driver) => void;
  /** Why this driver cannot be picked, or null. */
  blocked: (driver: Driver) => string | null;
}) {
  const { drivers, loading } = useDriversStore();
  const [q, setQ] = useState('');
  const name = useId();
  const rows = searchDrivers(drivers, q)
    .map((driver) => ({ driver, why: blocked(driver) }))
    .sort(
      (a, b) =>
        Number(a.why !== null) - Number(b.why !== null) ||
        a.driver.name.localeCompare(b.driver.name),
    );

  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">
        Driver<span className="text-primary"> *</span>
      </legend>
      <Input
        icon={<Icon name="search" size={16} />}
        placeholder="Name, ID, phone or email"
        aria-label="Search drivers"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        // Enter here searches; it must not send the form.
        onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
      />
      <div className="h-[212px] overflow-y-auto rounded-md border">
        {rows.length === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {loading ? 'Loading…' : 'No drivers found'}
          </p>
        )}
        {rows.map(({ driver: d, why }) => (
          <label
            key={d.id}
            className={cn(
              'relative flex min-h-10 items-center gap-2.5 border-b border-row-line px-3 py-1.5 text-sm last:border-b-0',
              'has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-ring',
              why ? 'text-muted-foreground' : 'cursor-pointer hover:bg-soft',
              value === d.id && 'bg-primary-soft hover:bg-primary-soft',
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={name}
              disabled={why !== null}
              checked={value === d.id}
              onChange={() => onChange(d)}
            />
            <Avatar name={d.name} src={d.photoUrl} size={26} />
            <span className="min-w-0 flex-1 truncate">{d.name}</span>
            {why ? (
              <span className="shrink-0 text-xs">{why}</span>
            ) : (
              value === d.id && <Icon name="check" size={16} className="shrink-0 text-primary" />
            )}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
