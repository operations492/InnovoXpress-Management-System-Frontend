import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';

import type { Client } from '@/domain/client';
import { canEditCode } from '@/domain/client';
import { DOC_KIND_LABELS } from '@/lib/api';
import type {
  CreateClientPayload,
  OrderDocumentKind,
  SignatureTemplateDto,
  UpdateClientPayload,
} from '@/lib/api';
import { Button, ConfirmDialog, Icon, Input, Modal, Switch, Textarea } from '@/ui';
import { AddressField } from '@/features/tasks/components/AddressAutocomplete';

import { addressFromForm, formFromClient, sameAddress } from '../clientAddress';
import { useSignatureTemplates } from '../hooks/useSignatureTemplates';
import { SignatureSpotsEditor } from './SignatureSpotsEditor';
import { summarizeFields, type SignatureField } from './signatureSpots';
import {
  clientFormSchema,
  EMPTY_CLIENT_FORM,
  hasAddress,
  parseEmails,
  type ClientFormValues,
} from '../clientSchema';

/**
 * Create or edit a client.
 *
 * The address is edited through the same picker the consignment form uses, so a
 * client's billing address is pinned exactly the way an order's is — and for the
 * same reason: the coordinate is what routing runs on. The picker owns line 1,
 * city, province and postcode; the four fields it has no notion of (contact,
 * phone, email, instructions) sit beside it and travel in the same value object.
 */

interface ClientFormDialogProps {
  open: boolean;
  mode: 'create' | 'edit';
  client: Client | null;
  onClose: () => void;
  onCreate: (payload: CreateClientPayload) => Promise<unknown>;
  onUpdate: (id: string, patch: UpdateClientPayload) => Promise<unknown>;
}

export function ClientFormDialog({
  open,
  mode,
  client,
  onClose,
  onCreate,
  onUpdate,
}: ClientFormDialogProps) {
  const form = useForm<ClientFormValues>({
    resolver: zodResolver(clientFormSchema),
    defaultValues: EMPTY_CLIENT_FORM,
  });
  const { watch, setValue, handleSubmit, reset, formState } = form;
  const { errors, isSubmitting } = formState;
  const v = watch();

  // Re-seed whenever the dialog opens on a different client.
  useEffect(() => {
    if (open) reset(formFromClient(client));
  }, [open, client, reset]);

  const text = (name: keyof ClientFormValues) => ({
    value: String(v[name] ?? ''),
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setValue(name, e.target.value as never, { shouldDirty: true }),
  });

  /** The server upper-cases it anyway; doing it here means what you see is what gets stamped. */
  const codeField = {
    value: v.code,
    onChange: (e: ChangeEvent<HTMLInputElement>) =>
      setValue('code', e.target.value.toUpperCase(), { shouldDirty: true }),
  };

  const codeLocked = mode === 'edit' && client !== null && !canEditCode(client);

  const clearAddress = () => {
    for (const k of [
      'contactName',
      'phone',
      'line1',
      'city',
      'province',
      'postcode',
      'instructions',
    ] as const) {
      setValue(k, '', { shouldDirty: true });
    }
    setValue('lat', null, { shouldDirty: true });
    setValue('lng', null, { shouldDirty: true });
  };

  const submit = handleSubmit(async (values) => {
    const address = addressFromForm(values);
    const hourlyRate = values.shiftHourlyRate === '' ? null : Number(values.shiftHourlyRate);

    if (mode === 'create') {
      const created = await onCreate({
        name: values.name,
        code: values.code,
        email: values.email || null,
        ccEmails: parseEmails(values.ccEmails),
        ...(values.billByHours ? { billByHours: true, shiftHourlyRate: hourlyRate } : {}),
        ...(address ? { address } : {}),
      });
      if (created) onClose();
      return;
    }

    if (!client) return;

    // Send only what changed — the API refuses an empty patch, and the address
    // is replaced wholesale, so it goes as a whole object or as an explicit null.
    const patch: UpdateClientPayload = {};
    if (values.name !== client.name) patch.name = values.name;
    if (values.code !== client.code) patch.code = values.code;
    if ((values.email || null) !== (client.email ?? null)) patch.email = values.email || null;
    const cc = parseEmails(values.ccEmails);
    if (cc.join(',') !== (client.ccEmails ?? []).join(',')) patch.ccEmails = cc;
    if (values.billByHours !== (client.billByHours ?? false)) patch.billByHours = values.billByHours;
    // Switched off, its rate stays as it was, for when it is switched on again.
    if (values.billByHours && hourlyRate !== client.shiftHourlyRate) patch.shiftHourlyRate = hourlyRate;
    if (!sameAddress(address, client.address)) patch.address = address;

    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }

    const saved = await onUpdate(client.id, patch);
    if (saved) onClose();
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={620}
      title={mode === 'create' ? 'New client' : `Edit ${client?.name ?? 'client'}`}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="utility" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={isSubmitting}>
            {mode === 'create' ? 'Create client' : 'Save changes'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        <Section title="Identity">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_160px]">
            <Field label="Name" required error={errors.name?.message}>
              <Input placeholder="Client name" {...text('name')} />
            </Field>
            <Field
              label="Code"
              required
              error={errors.code?.message}
              hint={
                codeLocked
                  ? 'Stamped into existing order numbers'
                  : '2-6 letters or digits'
              }
            >
              <Input
                placeholder="DRZ"
                inputStyle={{ fontFamily: 'var(--font-mono)', textTransform: 'uppercase' }}
                disabled={codeLocked}
                {...codeField}
              />
            </Field>
          </div>
        </Section>

        <Section title="Invoice emails">
          <Field
            label="Main email"
            required
            error={errors.email?.message}
            hint="Invoices are sent to this address — picked automatically when you send one."
          >
            <Input placeholder="accounts@customer.com" {...text('email')} />
          </Field>
          <Field
            label="Cc emails"
            error={errors.ccEmails?.message}
            hint="Optional, up to 50. Everyone here gets a copy of every invoice. Separate with commas."
          >
            <Textarea
              rows={2}
              placeholder="manager@customer.com, finance@customer.com"
              {...text('ccEmails')}
            />
          </Field>
        </Section>

        <Section title="Driver shifts">
          <label className="flex cursor-pointer items-center gap-3.5 rounded-lg border px-3.5 py-3">
            <Icon name="clock" size={20} className="shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-foreground">Bill by driver hours</span>
              <span className="block text-xs text-muted-foreground">
                Drivers can work whole shifts for this customer, who pays for the hours.
              </span>
            </span>
            <Switch
              checked={v.billByHours}
              onChange={(e) => setValue('billByHours', e.target.checked, { shouldDirty: true })}
            />
          </label>
          {v.billByHours && (
            <Field
              label="Hourly rate ($)"
              error={errors.shiftHourlyRate?.message}
              hint="Can stay empty, but an invoice with driver hours cannot be approved without a rate."
            >
              <Input inputMode="decimal" placeholder="45.50" {...text('shiftHourlyRate')} />
            </Field>
          )}
        </Section>

        <Section
          title="Billing address"
          action={
            hasAddress(v) ? (
              <button
                type="button"
                onClick={clearAddress}
                className="-my-2.5 py-2.5 text-[11px] text-muted-foreground underline-offset-2 hover:text-danger hover:underline sm:my-0 sm:py-0"
              >
                Remove address
              </button>
            ) : null
          }
        >
          <p className="text-[11px] text-muted-foreground">
            Optional. Printed as the Bill To address on this client&apos;s invoices.
          </p>

          <AddressField
            label="Billing address"
            tone="pickup"
            value={{
              line1: v.line1,
              province: v.province,
              city: v.city,
              postcode: v.postcode,
              lat: v.lat,
              lng: v.lng,
            }}
            onSave={(a) => {
              setValue('line1', a.line1, { shouldDirty: true });
              setValue('province', a.province, { shouldDirty: true });
              setValue('city', a.city, { shouldDirty: true });
              setValue('postcode', a.postcode, { shouldDirty: true });
              setValue('lat', a.lat, { shouldDirty: true });
              setValue('lng', a.lng, { shouldDirty: true });
            }}
          />
          {errors.line1?.message && (
            <span role="alert" className="text-[11px] text-danger">
              {errors.line1.message}
            </span>
          )}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Field label="Contact name" error={errors.contactName?.message}>
              <Input placeholder="Who to ask for" {...text('contactName')} />
            </Field>
            <Field label="Phone" error={errors.phone?.message}>
              <Input placeholder="416 555 0134" {...text('phone')} />
            </Field>
          </div>

          <Field label="Pickup instructions" error={errors.instructions?.message}>
            <Textarea
              rows={2}
              placeholder="Loading bay at the rear, buzz 04"
              {...text('instructions')}
            />
          </Field>
        </Section>

        {mode === 'edit' && client && (
          <SignatureSpotsSection clientId={client.id} clientName={client.name} />
        )}
      </div>
    </Modal>
  );
}

const SAMPLE_ACCEPT = 'application/pdf,image/png,image/jpeg';
const SPOT_KINDS: OrderDocumentKind[] = ['RELEASE_LETTER', 'BILL_OF_LADING'];

/**
 * Where this client's receivers sign, per document kind. Saved straight to the
 * server — independent of the dialog's Save button.
 */
function SignatureSpotsSection({ clientId, clientName }: { clientId: string; clientName: string }) {
  const spots = useSignatureTemplates(clientId, clientName);
  const inputs = useRef<Partial<Record<OrderDocumentKind, HTMLInputElement | null>>>({});
  const [editing, setEditing] = useState<SignatureTemplateDto | null>(null);
  const [confirm, setConfirm] = useState<OrderDocumentKind | null>(null);
  const busy = spots.uploading || spots.saving || spots.removing;

  const pick = async (kind: OrderDocumentKind, file: File | undefined) => {
    const el = inputs.current[kind];
    if (el) el.value = '';
    if (!file) return;
    const tpl = await spots.uploadSample(kind, file);
    if (tpl) setEditing(tpl);
  };

  const save = async (fields: SignatureField[]) => {
    if (!editing) return;
    if (await spots.save(editing.kind, fields)) setEditing(null);
  };

  const remove = async () => {
    if (!confirm) return;
    if (await spots.remove(confirm)) {
      setConfirm(null);
      setEditing(null);
    }
  };

  return (
    <Section title="Signature spots">
      <p className="text-[11px] text-muted-foreground">
        Where the receiver signs on this client&apos;s paperwork. Used on every future document of
        that type.
      </p>
      {SPOT_KINDS.map((kind) => {
        const tpl = spots.templates.find((t) => t.kind === kind);
        const summary = tpl ? summarizeFields(tpl.fields) : '';
        return (
          <div
            key={kind}
            className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border bg-muted/40 px-3 py-2"
          >
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{DOC_KIND_LABELS[kind]}</div>
              <div className="text-[11px] text-muted-foreground">
                {spots.isLoading
                  ? 'Loading…'
                  : summary || 'Not set — a signature page is added at the end'}
              </div>
            </div>
            <input
              ref={(el) => {
                inputs.current[kind] = el;
              }}
              type="file"
              accept={SAMPLE_ACCEPT}
              className="hidden"
              aria-label={`${DOC_KIND_LABELS[kind]} sample`}
              onChange={(e) => void pick(kind, e.target.files?.[0])}
            />
            <div className="flex flex-wrap gap-1.5">
              <Button
                variant="utility"
                size="sm"
                disabled={busy}
                onClick={() => inputs.current[kind]?.click()}
              >
                Upload sample
              </Button>
              {tpl?.sampleUrl && (
                <Button variant="utility" size="sm" disabled={busy} onClick={() => setEditing(tpl)}>
                  Edit
                </Button>
              )}
              {tpl && (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirm(kind)}>
                  Remove
                </Button>
              )}
            </div>
          </div>
        );
      })}

      <SignatureSpotsEditor
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={`Signature spots · ${editing ? DOC_KIND_LABELS[editing.kind] : ''}`}
        fileUrl={editing?.sampleUrl ?? null}
        fileMime={editing?.sampleMime ?? null}
        initialFields={editing?.fields ?? []}
        saving={spots.saving}
        onSave={(fields) => void save(fields)}
        onRemoveAll={editing ? () => setConfirm(editing.kind) : undefined}
      />

      <ConfirmDialog
        open={confirm !== null}
        title="Remove signature spots?"
        confirmLabel="Remove"
        busy={spots.removing}
        body={
          <>
            Future {confirm ? DOC_KIND_LABELS[confirm] : ''} documents from {clientName} get a
            signature page added at the end instead. Documents already signed are unaffected.
          </>
        }
        onCancel={() => setConfirm(null)}
        onConfirm={() => void remove()}
      />
    </Section>
  );
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="min-w-0 truncate font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Field({
  label,
  required,
  error,
  hint,
  children,
}: {
  label: string;
  required?: boolean;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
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
      {hint && !error && <span className="text-[11px] text-muted-foreground">{hint}</span>}
      {error && (
        <span role="alert" className="text-[11px] text-danger">
          {error}
        </span>
      )}
    </label>
  );
}
