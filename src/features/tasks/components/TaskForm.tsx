/**
 * Shared create/edit form. RHF-controlled — NO document.querySelector.
 *
 * Grouped `Card` sections, laid out by the width of the **form itself**, not
 * the screen. The root is a CSS container (`@container`) and the multi-column
 * rows use container variants (`@4xl:` = the form is at least 56rem wide):
 *
 *  - in the wide New consignment popup: Shipment across the top with its fields
 *    in one row, Sender and Receiver side by side, the four schedule windows in
 *    one row, then Items;
 *  - in a narrower popup (the 700px Edit window): one column, exactly as before;
 *  - on a phone (the form under `@md`, 28rem): names, the longer Shipment
 *    fields and the schedule windows take a row each, so nothing is cramped
 *    into half of a 360px screen. Type and Priority stay paired.
 *
 * Viewport breakpoints (`md:`) are deliberately NOT used: they track the
 * screen, so a `md:grid-cols-4` row would still fire inside a 700px dialog on a
 * wide monitor and cram four controls into half the space they need. Sender and
 * Receiver keep an identical field order, so the two legs mirror each other.
 *
 * **City, province and postal code are deliberately NOT here.** They live only
 * inside the address picker, next to the map. Having them in both places meant
 * an operator could retype the city while the coordinate stayed where the last
 * search left it — a perfectly valid pin pointing at the previous address, which
 * nothing downstream can detect. One editor, with the pin visible in it, is what
 * makes the text and the coordinate physically unable to disagree. The summary
 * line under each address button shows all three read-only.
 *
 * **The Logistics card is gone.** Crew, Driver, Handling, COD and Delivery fee
 * had no backend column between them — they were rendered, never persisted —
 * and they were sitting on top of the four scheduling windows,
 * which are the only fields in that area the database actually stores. The
 * windows now have their own Schedule card and the inert controls are not shown.
 * A driver is assigned through the assign picker, which posts a driver id.
 *
 * **Additional services came back**, because they are real now: they persist to
 * `consignment_services` and are priced from the customer's rate card when the
 * job is invoiced. The list is per-customer for that reason.
 *
 * **The customer is required, and real.** There is no walk-in: every order
 * belongs to an existing customer, picked (or added in place with
 * "+ New customer") through the same CustomerPicker Quick quote uses, and the
 * form holds its id. It is the first thing on the form and the first thing the
 * "Still needed" list asks for.
 *
 * Field *keys* are unchanged from the schema; only labels + arrangement follow
 * the Iris vocabulary. The items grid is injected full-width below via
 * `itemsSlot` (real composition).
 */
import { useId, useState, type ChangeEvent, type ReactNode } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Card, Input, Select, Textarea } from '@/ui';
import { cn } from '@/lib/utils';
import { BARCODE_MAX, externalIdOnLabels, fitsBarcode, scanKey } from '@/domain/format';
import type { OrderNumbers } from '@/domain/format';
import type { TaskFormValues } from '@/domain/schemas';
import type { ClientRefDto } from '@/lib/api';
import { AddressField } from './AddressAutocomplete';
import { ClientServicesField } from './ClientServicesField';
import { ServiceLevelField } from './ServiceLevelField';
import { DateTimeField } from './DateTimeField';
import { DistanceField, type SavedDistance } from './DistanceField';
import { CustomerPicker, type PickedCustomer } from '@/features/quotes/components/CustomerPicker';

/**
 * One option, deliberately.
 *
 * Every consignment here is a collection followed by a drop — the eight-state
 * lifecycle and the two POD legs both say so — and the old Delivery/Pickup split
 * was decorative: nothing in the backend ever branched on it, and a "Pickup" task
 * still demanded a receiver and still ended at DELIVERED.
 *
 * The Select stays rather than becoming a static label so that older orders,
 * which really do carry the retired values, still render their own type when
 * opened for editing.
 */
const TYPE_OPTIONS = [{ value: 'Pickup & Delivery', label: 'Pickup & Delivery' }];
const PRIORITY_OPTIONS = ['Normal', 'High', 'Low'];


/**
 * A Shipment field that needs the whole row on a phone-width form and goes back
 * to one grid cell from `@md` up (the 2- and 5-column layouts are unchanged).
 */
const WIDE_ON_PHONE = 'col-span-2 @md:col-span-1';

function Field({
  label,
  required,
  group,
  className,
  children,
}: {
  label?: string;
  /** Marks the field the backend will reject if left empty. */
  required?: boolean;
  /**
   * A composite control (several buttons and inputs) rather than one input. It
   * must not sit inside a <label>: a click on the label's text would be
   * forwarded to its first button.
   */
  group?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const Root = group ? 'div' : 'label';
  return (
    <Root
      className={cn('flex min-w-0 flex-col gap-1.5', className)}
      {...(group ? { role: 'group', 'aria-label': label } : {})}
    >
      {label && (
        <span className="text-xs font-medium text-muted-foreground">
          {label}
          {required && (
            // aria-hidden + a real word for screen readers: an asterisk alone is
            // announced as "star" or skipped entirely.
            <>
              <span aria-hidden className="ml-0.5 text-danger">
                *
              </span>
              <span className="sr-only"> (required)</span>
            </>
          )}
        </span>
      )}
      {children}
    </Root>
  );
}

/**
 * Card title carrying the pickup/drop hue.
 *
 * The two location cards are deliberately identical in structure, so colour is
 * the only thing telling them apart at a glance — the same cue the map uses.
 */
function LegTitle({ label, drop }: { label: string; drop?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className={drop ? 'size-2 rounded-full bg-cyan' : 'size-2 rounded-full bg-accent-mark'} />
      {label}
    </span>
  );
}

/**
 * The later of two "YYYY-MM-DD h:mm AM/PM" stamps.
 *
 * Compared as DATES, never as strings: "9:00 AM" and "10:00 AM" sort the wrong
 * way round lexically, because "1" precedes "9".
 */
function laterOf(a: string, b: string): string {
  const da = new Date(a).getTime();
  const db = new Date(b).getTime();
  if (Number.isNaN(da)) return b;
  if (Number.isNaN(db)) return a;
  return da >= db ? a : b;
}

/** A pair side by side — stacked on a phone-width form, where a name needs the whole row. */
const Two = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-1 gap-2.5 @md:grid-cols-2">{children}</div>
);

/** Vertical rhythm inside a Card — one place to change the density. */
const Stack = ({ children }: { children: ReactNode }) => <div className="flex flex-col gap-2.5">{children}</div>;

interface TaskFormProps {
  form: UseFormReturn<TaskFormValues>;
  itemsSlot?: ReactNode;
  /**
   * Active customers from the API (/api/reference). Used to show a preselected
   * customer's code; the picker itself lists and searches customers on its own.
   * Picking one never touches the sender.
   */
  clients?: readonly ClientRefDto[];
  /**
   * The invoice this order is on, if any. Its customer cannot change then (the
   * server refuses it), so the customer is shown read-only. The rest stays editable.
   */
  invoiceNumber?: string | null;
  /**
   * Active service levels as {value: id, label: name}. The select renders only
   * when this is given, so a screen that has not adopted it shows nothing new.
   */
  serviceLevelOptions?: readonly { value: string; label: string }[];
  /**
   * An existing order's saved billable distance and the pins it was measured
   * for. While the form's pins still match them the distance is shown without a
   * request; move a pin and it is previewed afresh. Omitted for a new order.
   */
  savedDistance?: SavedDistance | null;
  /**
   * An existing order's saved numbers, to warn when its External ID is changed.
   * Omitted for a new order, and when nothing is left to scan.
   */
  savedNumbers?: OrderNumbers | null;
}

export function TaskForm({
  form,
  itemsSlot,
  clients,
  serviceLevelOptions,
  invoiceNumber = null,
  savedDistance = null,
  savedNumbers = null,
}: TaskFormProps) {
  const { watch, setValue } = form;
  const v = watch();

  const pickedClientId = v.clientId || null;
  const customerLocked = !!invoiceNumber;

  /*
   * What the picker shows. The form holds the id and the name; the code comes
   * from the reference list. The last pick is kept whole so a customer added a
   * moment ago shows its code and phone before the reference list catches up.
   */
  const [lastPicked, setLastPicked] = useState<PickedCustomer | null>(null);
  const ref = clients?.find((c) => c.id === v.clientId);
  const customer: PickedCustomer | null = !v.clientId
    ? null
    : lastPicked?.id === v.clientId
      ? lastPicked
      : { id: v.clientId, name: ref?.name ?? v.merchant, code: ref?.code ?? null };
  /** Red once the operator has started on the order without picking anyone. */
  const customerInvalid = !v.clientId && form.formState.isDirty;
  /**
   * An order whose customer was deactivated after it was logged. It still saves
   * unchanged (the server re-checks only a change of customer), so this informs
   * rather than blocks. Never for a pick just made: that may not be in the list yet.
   */
  const customerInactive =
    !!v.clientId && !!clients?.length && !ref && lastPicked?.id !== v.clientId && !customerLocked;

  /*
   * Said, never enforced. An External ID a barcode can't hold is still a good
   * External ID, and a wrong one must stay correctable after the labels are printed.
   */
  const externalIdNote = useId();
  const barcodeNote = fitsBarcode(v.externalId)
    ? null
    : `A barcode can hold ${BARCODE_MAX} plain letters, digits and symbols at most, so the label's barcode will use our number.`;
  const onLabels = savedNumbers && externalIdOnLabels(savedNumbers);
  const oldLabelsNote =
    onLabels && scanKey(v.externalId) !== scanKey(onLabels)
      ? 'Labels printed with the old External ID will not scan. Print them again.'
      : null;

  const text = (name: keyof TaskFormValues) => ({
    value: String(v[name] ?? ''),
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      setValue(name, e.target.value as never, { shouldDirty: true }),
  });

  /**
   * Picking a customer records who the order is for, and nothing else.
   *
   * It used to copy the client's stored address into the sender. That was taken
   * out on purpose: the pickup is often not the client's own depot, and a
   * prefilled sender was easy to save without noticing it was the wrong place.
   * The sender is now always entered for the order itself.
   */
  const pickCustomer = (c: PickedCustomer) => {
    setLastPicked(c);
    setValue('clientId', c.id, { shouldDirty: true });
    setValue('merchant', c.name, { shouldDirty: true });
  };

  return (
    <div className="@container flex flex-col gap-4">
      {/* -------- Shipment -------- */}
      <Card title="Shipment">
        <Stack>
          {/*
            A whole row of its own: a one-line search-and-dropdown box (plus the inline new-customer form when used),
            which a fifth of the row could not hold. Read-only once the order is
            on an invoice.
          */}
          <Field label="Customer" required group>
            <CustomerPicker
              value={customer}
              onChange={pickCustomer}
              invalid={customerInvalid}
              disabled={customerLocked}
            />
            {customerLocked && (
              <p className="text-xs text-muted-foreground" data-testid="customer-locked">
                On invoice {invoiceNumber}, so the customer cannot change.
              </p>
            )}
            {customerInactive && (
              <p className="text-xs text-muted-foreground" data-testid="customer-inactive">
                No longer an active customer. The order keeps them unless you change it.
              </p>
            )}
          </Field>
          <div className="grid grid-cols-2 gap-2.5 @4xl:grid-cols-4">
            <Field label="Type">
              <Select options={TYPE_OPTIONS} {...text('taskType')} />
            </Field>
            <Field label="Priority">
              <Select options={PRIORITY_OPTIONS} {...text('priority')} />
            </Field>
            {serviceLevelOptions && (
              <Field label="Service level" required className={WIDE_ON_PHONE}>
                <ServiceLevelField
                  clientId={pickedClientId}
                  options={serviceLevelOptions}
                  value={v.serviceLevelId}
                  onChange={(id) => setValue('serviceLevelId', id, { shouldDirty: true })}
                />
              </Field>
            )}
            {/*
              The client's own tracking number (the API's `clientReference`),
              unique within the client. Left blank it is NOT left empty: the server
              fills it with the order number it just allocated, so every order has
              one and nobody has to invent a format by hand.
            */}
            <div className={cn('flex min-w-0 flex-col gap-1.5', WIDE_ON_PHONE)}>
              <Field label="External ID">
                <Input
                  placeholder="Leave blank to use the order number"
                  aria-describedby={barcodeNote || oldLabelsNote ? externalIdNote : undefined}
                  {...text('externalId')}
                />
              </Field>
              {/* Outside the <label>, or the notes would become part of the field's name. */}
              {(barcodeNote || oldLabelsNote) && (
                <div id={externalIdNote} className="flex flex-col gap-1 text-xs text-warning">
                  {barcodeNote && <p>{barcodeNote}</p>}
                  {oldLabelsNote && <p>{oldLabelsNote}</p>}
                </div>
              )}
            </div>
          </div>

          {/*
            Services and operator notes share a row only when the form is wide:
            the service rows carry a name, a price and a badge, and half of a
            700px dialog is not enough for all three, but half of the wide one is.
          */}
          {/* `grid-cols-1` (a 0-min track) rather than the implicit `auto` column,
              so a wide service row cannot push the form past a phone's edge. */}
          <div className="grid grid-cols-1 gap-2.5 @4xl:grid-cols-2 @4xl:items-start">
          <ClientServicesField
            clientId={pickedClientId}
            serviceLevelId={v.serviceLevelId || null}
            value={v.additionalServices}
            onChange={(next) =>
              setValue('additionalServices', next, { shouldDirty: true })
            }
          />
          {/*
            Booking note (was "Operator notes"), saved as `generalNote` — the
            note taken when the order was booked; running notes after that go in
            the Ops Log (order view). The owner's decision is that
            this is for the operations team, and the new driver app will not
            render it.

            Two places still expose it today, and both need closing before it is
            truly internal: the backend's driver job payload still sends it
            (drivers.repository.ts), which the current test driver app renders;
            and the POD report PDF prints it as "Consignment Note" for the
            customer (documents.render.ts).
          */}
          <Field label="Booking note (internal)">
            <Textarea placeholder="Internal notes for the operations team" {...text('description')} />
          </Field>
          </div>
        </Stack>
      </Card>

      {/* Sender and Receiver side by side when the form is wide. */}
      <div className="grid grid-cols-1 gap-4 @4xl:grid-cols-2">
      {/* -------- Sender / pickup -------- */}
      <Card title={<LegTitle label="Sender · pickup" />}>
        <Stack>
          <Two>
            <Field label="Name" required>
              <Input placeholder="Sender name" {...text('requester')} />
            </Field>
            <Field label="Phone">
              <Input placeholder="Phone" {...text('requesterPhone')} />
            </Field>
          </Two>
          <Field label="Email">
            <Input placeholder="Email address" {...text('requesterEmail')} />
          </Field>
          <AddressField
            label="Pickup address"
            tone="pickup"
            value={{
              line1: v.dispatchAddress,
              province: v.dispatchProvince,
              city: v.dispatchCity,
              postcode: v.dispatchPostcode,
              lat: v.dispatchLat,
              lng: v.dispatchLng,
            }}
            onSave={(a) => {
              setValue('dispatchAddress', a.line1, { shouldDirty: true });
              setValue('dispatchProvince', a.province, { shouldDirty: true });
              setValue('dispatchCity', a.city, { shouldDirty: true });
              setValue('dispatchPostcode', a.postcode, { shouldDirty: true });
              setValue('dispatchLat', a.lat, { shouldDirty: true });
              setValue('dispatchLng', a.lng, { shouldDirty: true });
            }}
          />
          {/*
            Saved as `senderInstructions`. Picking a client pre-fills it from the
            client's saved instructions, and the operator can change it for this
            one order without touching the client record. Clearing it clears the
            column: the sender is sent whole, and an empty box sends no value.
          */}
          <Field label="Pickup notes">
            <Textarea
              placeholder="e.g. Use loading dock 4, ring first"
              {...text('dispatchNotes')}
            />
          </Field>
        </Stack>
      </Card>

      {/* -------- Receiver / drop -------- */}
      <Card title={<LegTitle label="Receiver · drop" drop />}>
        <Stack>
          <Two>
            <Field label="Name" required>
              <Input placeholder="Receiver name" {...text('recipient')} />
            </Field>
            <Field label="Phone">
              <Input placeholder="Phone" {...text('recipientPhone')} />
            </Field>
          </Two>
          {/* No "Notify" box: it was never sent to the API, which has no
              notification column and no mailer. */}
          <Field label="Email">
            <Input placeholder="Email address" {...text('recipientEmail')} />
          </Field>
          <AddressField
            label="Drop address"
            tone="drop"
            value={{
              line1: v.dest,
              province: v.destProvince,
              city: v.destCity,
              postcode: v.destPostcode,
              lat: v.destLat,
              lng: v.destLng,
            }}
            onSave={(a) => {
              setValue('dest', a.line1, { shouldDirty: true });
              setValue('destProvince', a.province, { shouldDirty: true });
              setValue('destCity', a.city, { shouldDirty: true });
              setValue('destPostcode', a.postcode, { shouldDirty: true });
              setValue('destLat', a.lat, { shouldDirty: true });
              setValue('destLng', a.lng, { shouldDirty: true });
            }}
          />
          {/*
            Saved as `receiverNotes`, and shown in the optional Destination Notes
            column on the list. Clearing it clears the column, for the same reason
            as the pickup notes above.
          */}
          <Field label="Drop notes">
            <Textarea
              placeholder="e.g. Leave with reception, call on arrival"
              {...text('destNotes')}
            />
          </Field>
        </Stack>
      </Card>
      </div>

      {/* -------- Billable distance (read-only, system-measured) -------- */}
      <DistanceField
        dispatchLat={v.dispatchLat}
        dispatchLng={v.dispatchLng}
        destLat={v.destLat}
        destLng={v.destLng}
        saved={savedDistance}
      />

      {/* -------- Schedule -------- */}
      {/*
        `overflow: visible` is required, not cosmetic. shadcn's Card carries
        `overflow-hidden`, which clipped the date panel to the card's own bottom
        edge — the calendar appeared as a header and a row of weekday initials
        with the days themselves sliced off.
      */}
      <Card title="Schedule" style={{ overflow: 'visible' }}>
        <Stack>
          {/*
            The four windows own a card of their own rather than sharing one with
            unrelated controls. They are the only fields here backed by NOT NULL
            columns, they are ordered against each other by three database CHECK
            constraints, and an operator reads them as one block — pickup opens,
            pickup closes, delivery opens, delivery closes.
          */}
          {/* Two by two in a narrow form; all four in one row when wide. One per
              row on a phone, where half the width cannot show a date and a time. */}
          <div className="grid grid-cols-1 gap-2.5 @md:grid-cols-2 @4xl:grid-cols-4">
            <DateTimeField
              label="Pickup after"
              value={String(v.pickupAfter ?? '')}
              onChange={(next) => setValue('pickupAfter', next, { shouldDirty: true })}
            />
            <DateTimeField
              label="Pickup before"
              notBefore={String(v.pickupAfter ?? '')}
              value={String(v.pickupBefore ?? '')}
              onChange={(next) => setValue('pickupBefore', next, { shouldDirty: true })}
            />
            <DateTimeField
              label="Deliver after"
              value={String(v.deliverAfter ?? '')}
              onChange={(next) => setValue('deliverAfter', next, { shouldDirty: true })}
            />
            <DateTimeField
              label="Deliver before"
              notBefore={laterOf(String(v.deliverAfter ?? ''), String(v.pickupAfter ?? ''))}
              value={String(v.deliverBefore ?? '')}
              onChange={(next) => setValue('deliverBefore', next, { shouldDirty: true })}
            />
          </div>
        </Stack>
      </Card>

      {/* -------- Items (full width) -------- */}
      {itemsSlot}
    </div>
  );
}
