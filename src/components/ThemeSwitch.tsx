import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@/components/ui/dropdown-menu';
import { setTheme, useTheme, type ThemeChoice } from '@/lib/theme';
import { cn } from '@/lib/utils';

const CHOICES = [
  { value: 'system', label: 'System', Icon: MonitorIcon },
  { value: 'light', label: 'Light', Icon: SunIcon },
  { value: 'dark', label: 'Dark', Icon: MoonIcon },
] as const;

/** The three themes inside the user menu. The menu stays open, so they can be compared. */
export function ThemeMenuItems() {
  const { choice } = useTheme();
  return (
    <>
      <DropdownMenuLabel className="text-[11px] uppercase tracking-wide text-muted-foreground">Theme</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={choice} onValueChange={(v) => setTheme(v as ThemeChoice)}>
        {CHOICES.map(({ value, label, Icon }) => (
          <DropdownMenuRadioItem key={value} value={value} onSelect={(e) => e.preventDefault()}>
            <Icon className="size-[15px]" />
            {label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}

/** The same three as small buttons, for the sign-in page. */
export function ThemeButtons({ className }: { className?: string }) {
  const { choice } = useTheme();
  return (
    <div role="group" aria-label="Theme" className={cn('flex gap-0.5 rounded-lg border border-border bg-card p-0.5', className)}>
      {CHOICES.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          title={label}
          aria-label={label}
          aria-pressed={choice === value}
          onClick={() => setTheme(value)}
          className={cn(
            'grid size-7 cursor-pointer place-items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
            choice === value ? 'bg-accent text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          <Icon className="size-[15px]" />
        </button>
      ))}
    </div>
  );
}
