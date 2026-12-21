/**
 * Step 1 — the file, and everything entered once for every order in it.
 */
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { DownloadIcon, FileSpreadsheetIcon, UploadIcon } from 'lucide-react';
import { Button, Input, Select } from '@/ui';
import type { SelectOption } from '@/ui';
import { cn } from '@/lib/utils';
import { CustomerPicker } from '@/features/quotes/components/CustomerPicker';
import type { PickedCustomer } from '@/features/quotes/components/CustomerPicker';
import { AddressField } from '../components/AddressAutocomplete';
import type { AddressValue } from '../components/AddressAutocomplete';
import { ACCEPTED_FILE_TYPES } from './readWorkbook';
import type { Grid } from './parseSheet';
import type { ImportTimes } from './importTimes';

export interface SheetInfo {
  fileName: string;
  grid: Grid;
  headerRow: number;
  /** Non-blank rows under the header. */
  dataRows: number;
}

export interface FileSettings {
  customer: PickedCustomer | null;
  pickup: AddressValue;
  /** Blank → the customer's name. */
  contactName: string;
  /** Blank → the customer's phone, when known. */
  contactPhone: string;
  times: ImportTimes;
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
  timeErrors: string[];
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
  timeErrors,
  serviceLevelOptions,
  driverOptions,
}: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const { customer, times } = settings;
  const setTimes = (patch: Partial<ImportTimes>) => onSettings({ times: { ...times, ...patch } });

  return (
    <div className="flex flex-col gap-4">
      {/* ---------------------------------------------------------- the file */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f) onFile(f);
        }}
        className={cn(
          'flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors',
          dragging ? 'border-primary bg-primary/5' : fileError ? 'border-danger/50' : 'border-border',
        )}
      >
        <FileSpreadsheetIcon className="size-6 text-muted-foreground" aria-hidden />
        {parsing ? (
          <span className="text-sm text-muted-foreground">Reading the file…</span>
        ) : sheet ? (
          <span className="flex flex-col items-center gap-0.5">
            <span className="text-sm font-medium text-foreground">{sheet.fileName}</span>
            <span className="text-xs text-muted-foreground">
              {sheet.dataRows} {sheet.dataRows === 1 ? 'order' : 'orders'} · column names on row {sheet.headerRow + 1}
            </span>
          </span>
        ) : (
          <span className="flex flex-col items-center gap-0.5">
            <span className="text-sm text-foreground">Drop an Excel or CSV file here</span>
            <span className="text-xs text-muted-foreground">One order per row, up to 200 per file</span>
          </span>
        )}
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button
            variant="utility"
            size="sm"
            className="max-md:h-9"
            leadingIcon={<UploadIcon />}
            disabled={parsing}
            onClick={() => inputRef.current?.click()}
          >
            {sheet ? 'Choose another file' : 'Select file'}
          </Button>
          <button
            type="button"
            onClick={onTemplate}
            className="inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"
          >
            <DownloadIcon className="size-3.5" aria-hidden />
            Download template
          </button>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPTED_FILE_TYPES}
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            // Cleared so choosing the same file again (after fixing it) still fires.
            e.target.value = '';
            if (f) onFile(f);
          }}
        />
      </div>
      {fileError && <p className="text-xs text-danger">{fileError}</p>}
      {templateError && <p className="text-xs text-danger">{templateError}</p>}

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
          <Field label="Date" required>
            <Input type="date" value={times.date} onChange={(e) => setTimes({ date: e.target.value })} />
          </Field>
          <Field label="Pickup window" required>
            <TimeRange
              from={times.pickupFrom}
              to={times.pickupTo}
              onFrom={(pickupFrom) => setTimes({ pickupFrom })}
              onTo={(pickupTo) => setTimes({ pickupTo })}
            />
          </Field>
          <Field label="Delivery window" required>
            <TimeRange
              from={times.deliverFrom}
              to={times.deliverTo}
              onFrom={(deliverFrom) => setTimes({ deliverFrom })}
              onTo={(deliverTo) => setTimes({ deliverTo })}
            />
          </Field>
          {timeErrors.length > 0 && (
            <ul className="flex flex-col gap-0.5 text-xs text-danger">
              {timeErrors.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Field label="Service level">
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

function TimeRange({
  from,
  to,
  onFrom,
  onTo,
}: {
  from: string;
  to: string;
  onFrom: (v: string) => void;
  onTo: (v: string) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Input type="time" value={from} aria-label="From" onChange={(e) => onFrom(e.target.value)} />
      <span className="text-xs text-muted-foreground">to</span>
      <Input type="time" value={to} aria-label="To" onChange={(e) => onTo(e.target.value)} />
    </div>
  );
}
