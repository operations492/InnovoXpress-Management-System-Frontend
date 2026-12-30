/**
 * Step 1 — the file, and everything entered once for every order in it.
 */
import type { ReactNode } from 'react';
import { Input, Select } from '@/ui';
import type { SelectOption } from '@/ui';
import { CustomerPicker } from '@/features/quotes/components/CustomerPicker';
import type { PickedCustomer } from '@/features/quotes/components/CustomerPicker';
import { AddressField } from '../components/AddressAutocomplete';
import type { AddressValue } from '../components/AddressAutocomplete';
import { FileDropZone } from './FileDropZone';
import type { SheetInfo } from './FileDropZone';

export type { SheetInfo };

export interface FileSettings {
  customer: PickedCustomer | null;
  pickup: AddressValue;
  /** Blank → the customer's name. */
  contactName: string;
  /** Blank → the customer's phone, when known. */
  contactPhone: string;
  /** "YYYY-MM-DD" on the business calendar, for every time in the file that carries no date. */
  date: string;
  /** For rows whose own service level is empty. */
  serviceLevelId: string;
  driverId: string;
}

interface Props {
  sheet: SheetInfo | null;
  parsing: boolean;
  fileError: string | null;
  onFile: (file: File) => void;
  onTemplate: () => void;
  templateError: string | null;
  settings: FileSettings;
  onSettings: (patch: Partial<FileSettings>) => void;
  onCustomer: (c: PickedCustomer) => void;
  serviceLevelOptions: SelectOption[];
  driverOptions: SelectOption[];
}

export function UploadStep({
  sheet,
  parsing,
  fileError,
  onFile,
  onTemplate,
  templateError,
  settings,
  onSettings,
  onCustomer,
  serviceLevelOptions,
  driverOptions,
}: Props) {
  const { customer } = settings;

  return (
    <div className="flex flex-col gap-4">
      {/* ---------------------------------------------------------- the file */}
      <FileDropZone
        sheet={sheet}
        parsing={parsing}
        fileError={fileError}
        onFile={onFile}
        onTemplate={onTemplate}
        templateError={templateError}
        noun={['order', 'orders']}
        hint="One order per row, up to 1,000 per file"
      />

      {/* ------------------------------------------- applies to every order */}
      <div className="grid grid-cols-1 gap-x-6 gap-y-3 md:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3">
          <Field label="Customer" required>
            <CustomerPicker value={customer} onChange={onCustomer} invalid={!!sheet && !customer} />
          </Field>

          <AddressField
            label="Pickup address"
            tone="pickup"
            value={settings.pickup}
            onSave={(pickup) => onSettings({ pickup })}
          />

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Field label="Pickup contact">
              <Input
                value={settings.contactName}
                placeholder={customer?.name ?? 'Customer name'}
                onChange={(e) => onSettings({ contactName: e.target.value })}
              />
            </Field>
            <Field label="Pickup phone">
              <Input
                value={settings.contactPhone}
                inputMode="tel"
                placeholder={customer?.phone ?? 'Optional'}
                onChange={(e) => onSettings({ contactPhone: e.target.value })}
              />
            </Field>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <Field
            label="Date"
            required
            hint="Pickup and delivery times come from the file. Rows without any get pickup from 9:00 AM, deliver before 9:00 PM on this date."
          >
            <Input type="date" value={settings.date} onChange={(e) => onSettings({ date: e.target.value })} />
          </Field>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Field label="Service level" hint="Used where the file gives none">
              <Select
                options={serviceLevelOptions}
                value={settings.serviceLevelId}
                onChange={(e) => onSettings({ serviceLevelId: e.target.value })}
              />
            </Field>
            <Field label="Assign all to driver" hint="On-shift drivers only">
              <Select
                options={driverOptions}
                value={settings.driverId}
                onChange={(e) => onSettings({ driverId: e.target.value })}
              />
            </Field>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function Field({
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
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">
        {label}
        {required && (
          <>
            <span aria-hidden className="ml-0.5 text-danger">
              *
            </span>
            <span className="sr-only"> (required)</span>
          </>
        )}
      </span>
      {children}
      {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
    </div>
  );
}
