/**
 * Task Card — the editable record modal: the order form with its Items card, and
 * a `Quoted price` tab that works out (and optionally saves a new version of)
 * the order's quote from that same form. Attachments and History live in
 * ViewTaskModal. Footer: Close · Save this quote with the order · More
 * (label/docket/POD report/change status) · Save & Close.
 *
 * An order can be edited at any status. Once it has started (not UNASSIGNED or
 * ASSIGNED), Save & Close first asks why: the reason and what changed go into
 * the order's Ops Log. The window closes only when the server has accepted.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, Checkbox, ConfirmDialog, Icon, Modal, Popover, StatusChip, Tabs, Textarea } from '@/ui';
import { customerMissing, taskFormSchema } from '@/domain/schemas';
import type { TaskFormValues } from '@/domain/schemas';
import { defaultWindows, EMPTY_TASK_FORM } from '@/domain/schemas';
import { taskToFormValues } from '@/domain/mutations';
import { mainNumber, secondNumber } from '@/domain/format';
import type { Task, TaskItem } from '@/domain/types';
import { isClosedOff, needsEditReason, statusLabel } from '@/domain/status';
import type { TaskStatus } from '@/domain/status';
import { useToast } from '@/components/Toast';
import { useItemsEditor } from '../hooks/useItemsEditor';
import { TaskForm } from './TaskForm';
import { ItemsEditor } from './ItemsEditor';
import { ApiError, api } from '@/lib/api';
import { printDocument } from '@/lib/print';
import { ItemModal } from './ItemModal';
import { useClients, useServiceLevels } from '@/store/TasksProvider';
import { useQuoteDraft } from '@/features/quotes/useQuoteDraft';
import {
  EMPTY_INPUTS,
  draftFromStoredQuote,
  quoteInputsFromForm,
  toSaveOrderPayload,
} from '@/features/quotes/quoteDraft';
import { OrderQuoteTab } from '@/features/quotes/components/OrderQuoteTab';
import { QuoteNote } from '@/features/quotes/components/QuoteEditor';
import { useAlerts } from '@/store/alertsContext';
import { useOpsLog } from '@/features/opsLog/useOpsLog';
import { OPS_REASON_MAX, OPS_REASON_MIN } from '@/features/opsLog/opsLogFormat';

interface TaskCardModalProps {
  open: boolean;
  task: Task | null;
  onClose: () => void;
  /**
   * Resolves true once saved, and the window closes. False when the order did not
   * save (the action has already said why), and the window stays open.
   * `editReason` is given only for an order that has started.
   */
  onSave: (id: string, values: TaskFormValues, items: TaskItem[], editReason?: string) => Promise<boolean>;
  onChangeStatus: (id: string) => void;
}

const TAB_ITEMS = [
  { value: 'order', label: 'Order' },
  { value: 'quote', label: 'Quoted price' },
];

/** What arrives by itself when the address of an imported order is found, some time after the import. */
const NO_PIN = { destLat: null, destLng: null, destProvince: '', destPostcode: '' };
const PIN_FIELDS = Object.keys(NO_PIN) as Array<keyof typeof NO_PIN>;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function TaskCardModal({ open, task, onClose, onSave, onChangeStatus }: TaskCardModalProps) {
  const { flash } = useToast();
  const qc = useQueryClient();
  const clients = useClients();
  // Passed so the edit window shows the Service level box too. It always loaded
  // and saved the level; it simply never drew the control to change it.
  const serviceLevelOptions = useServiceLevels().map((s) => ({ value: s.id, label: s.name }));
  const form = useForm<TaskFormValues>({ resolver: zodResolver(taskFormSchema), defaultValues: { ...EMPTY_TASK_FORM, ...defaultWindows() } });
  const items = useItemsEditor(task?.items ?? []);
  const [moreOpen, setMoreOpen] = useState(false);

  /*
   * Ops Log. The order view that shows it is hosted by AlertsProvider (ops users
   * only); with no host there is nowhere to open it, so the item and its count
   * are left out and nothing is fetched.
   */
  const alerts = useAlerts();
  const openOrder = alerts?.openOrder;
  const opsLog = useOpsLog(open && openOrder ? task?.id : null);
  const opsLogTotal = opsLog.data?.summary.total ?? 0;

  /*
   * Quote state. Every hook sits above the `if (!task) return null` below
   * (rules of hooks) and is written to cope with no task.
   */
  const [tab, setTab] = useState<string>('order');
  /** The quote is only worked out once someone opens its tab. */
  const [quoteTouched, setQuoteTouched] = useState(false);
  const [saveQuote, setSaveQuote] = useState(false);
  const [saving, setSaving] = useState(false);
  const [quoteSaveError, setQuoteSaveError] = useState<string | null>(null);
  const inFlight = useRef(false);
  /** Goes up each time the window opens, closes or shows another order. */
  const session = useRef(0);
  /** A started order's checked form and items, held while the reason is asked for. */
  const [pending, setPending] = useState<{ values: TaskFormValues; list: TaskItem[] } | null>(null);
  const [editReason, setEditReason] = useState('');
  /** Asked to change the status with something typed and not saved. */
  const [leaving, setLeaving] = useState(false);

  const orderQuotesQuery = useQuery({
    queryKey: ['consignment-quotes', task?.id ?? ''],
    queryFn: () => api.getOrderQuotes(task!.id),
    enabled: open && !!task,
  });
  const orderQuotes = orderQuotesQuery.data ?? null;
  const locked = orderQuotes?.locked ?? false;
  /** Loaded and not locked: a new version may be worked out and saved. */
  const quoteAvailable = orderQuotesQuery.isSuccess && !locked;

  const values = form.watch();
  const valuesKey = JSON.stringify(values);
  const inputs = useMemo(
    () => (task ? quoteInputsFromForm(values, clients) : EMPTY_INPUTS),
    // `values` is a fresh object every render; its JSON is the real identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [task, valuesKey, clients],
  );
  const quote = useQuoteDraft({
    inputs,
    enabled: open && !!task && quoteTouched && quoteAvailable,
  });
  const { reset: resetQuote, recalculate } = quote;

  // Keyed on what the form shows, not on the object: a started order is refetched
  // whenever its driver taps a step, and that must not wipe what was typed.
  const seedKey = useMemo(
    () => (task ? JSON.stringify([task.id, taskToFormValues(task), task.items]) : null),
    [task],
  );
  /** What the form was last filled with, without the delivery pin. */
  const filledWith = useRef<string | null>(null);
  useEffect(() => {
    if (!open || !task) {
      filledWith.current = null;
      return;
    }
    const next = taskToFormValues(task);
    const rest = JSON.stringify([task.id, { ...next, ...NO_PIN }, task.items]);
    const onlyThePin = rest === filledWith.current;
    filledWith.current = rest;
    if (!onlyThePin) {
      form.reset(next);
      items.reset(task.items);
      return;
    }
    // An address picked here meanwhile has a pin of its own.
    if (PIN_FIELDS.some((f) => form.getFieldState(f).isDirty)) return;
    form.reset(next, { keepDirtyValues: true, keepErrors: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, seedKey]);

  // Invoiced while the window was open: the customer box locks, so another
  // customer picked before that must not stay stuck in it.
  const invoiceNumber = task?.invoiceNumber ?? null;
  useEffect(() => {
    if (!open || !task || !invoiceNumber) return;
    form.setValue('clientId', task.clientId);
    form.setValue('merchant', task.merchant);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, invoiceNumber]);

  // A different order (or a reopen) starts on the Order tab with nothing ticked.
  // Keyed on the id, not the object, so a refetch of the same order never
  // throws the operator off the tab they are on.
  const taskId = task?.id ?? null;
  useEffect(() => {
    session.current += 1;
    if (!open) return;
    inFlight.current = false;
    setSaving(false);
    setPending(null);
    setEditReason('');
    setLeaving(false);
    setTab('order');
    setQuoteTouched(false);
    setSaveQuote(false);
    setQuoteSaveError(null);
  }, [open, taskId]);

  // Seed the editor once per order, when its quotes first load: the current
  // version's draft, against the inputs the form reset produces — so the form
  // filling in never reads as a customer/level change that wipes the draft.
  const seededFor = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      seededFor.current = null;
      return;
    }
    if (!task || !orderQuotesQuery.isSuccess || seededFor.current === task.id) return;
    seededFor.current = task.id;
    const current = orderQuotesQuery.data.current;
    resetQuote(
      current ? draftFromStoredQuote(current).draft : null,
      quoteInputsFromForm(taskToFormValues(task), clients),
    );
  }, [open, task, orderQuotesQuery.isSuccess, orderQuotesQuery.data, clients, resetQuote]);

  if (!task) return null;

  const changeTab = (key: string) => {
    setTab(key);
    if (key === 'quote') setQuoteTouched(true);
  };

  /**
   * The edit window's own required check. It does not run missingRequired (an
   * older order saved without a level must still be editable), but an order can
   * never be saved without a customer: there is no walk-in to fall back on.
   */
  const orderBlockers = customerMissing(values);
  /** The run has begun: a save needs a reason, and quotes are locked. */
  const started = needsEditReason(task.status);
  const canTick = quoteAvailable && quote.calc !== null;
  /** Only while it can still be saved: a quote that became locked is not attempted. */
  const savingQuote = saveQuote && quoteAvailable && !started;
  const quoteBlocked = savingQuote && quote.blockers.length > 0;
  const checkboxLabel = orderQuotesQuery.isError
    ? 'Quote unavailable'
    : locked
      ? 'Quote locked'
      : 'Save this quote with the order';

  /**
   * Saving the order can move it away from its saved quote (an address, the
   * level, the customer), and the quotes payload is where `changedSinceQuote`,
   * the lock and the price log come from. Without this a reopen inside the
   * 30 s staleTime would show the pre-edit copy and no "changed since quote".
   */
  const refreshQuotes = () =>
    void qc.invalidateQueries({ queryKey: ['consignment-quotes', task.id] });

  const save = async (formValues: TaskFormValues, list: TaskItem[], reason?: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    // The window may be closed, or show another order, before the answer lands.
    const mine = session.current;
    const stillHere = () => session.current === mine;
    setSaving(true);
    setQuoteSaveError(null);
    try {
      const ok = await (reason === undefined
        ? onSave(task.id, formValues, list)
        : onSave(task.id, formValues, list, reason));
      if (!ok) {
        // The order did not save: stay open; the action already flashed why. The
        // refusal may mean this copy is old (it has started, or it was invoiced).
        void qc.invalidateQueries({ queryKey: ['consignment', task.id] });
        refreshQuotes();
        return;
      }
      // Unticked: only the order was saved, so drop its cached quotes.
      if (!savingQuote) {
        refreshQuotes();
        if (stillHere()) onClose();
        return;
      }
      const calc = quote.calc;
      if (!calc) {
        refreshQuotes();
        return;
      }
      try {
        const dto = await api.saveOrderQuote(
          task.id,
          toSaveOrderPayload(quote.draft, calc, { fromQuickQuote: false, sourceQuoteId: null }),
        );
        qc.setQueryData(['consignment-quotes', task.id], dto);
        void qc.invalidateQueries({ queryKey: ['saved-quotes'] });
        void qc.invalidateQueries({ queryKey: ['quote-report'] });
        if (dto.current) flash(`Quote ${dto.current.ref} v${dto.current.version} saved.`);
        if (stillHere()) onClose();
      } catch (e) {
        // The order saved even though its quote did not.
        refreshQuotes();
        if (!stillHere()) return;
        setQuoteSaveError(messageOf(e));
        setTab('quote');
        // The price moved since it was worked out (a card, a rate or the order).
        if (e instanceof ApiError && e.status === 409) await recalculate();
      }
    } finally {
      if (stillHere()) {
        inFlight.current = false;
        setSaving(false);
        // Back to the form; a refused save keeps the reason for the next try.
        setPending(null);
      }
    }
  };

  const unsaved =
    form.formState.isDirty || savingQuote || JSON.stringify(items.items) !== JSON.stringify(task.items);

  const submit = form.handleSubmit((formValues) => {
    if (orderBlockers.length > 0 || quoteBlocked || inFlight.current) return;
    if (started) {
      // Nothing was changed, so there is nothing to give a reason for.
      if (!unsaved) {
        onClose();
        return;
      }
      setPending({ values: formValues, list: items.items });
      return;
    }
    return save(formValues, items.items);
    // A field error is on the Order tab; show it rather than fail silently.
  }, () => setTab('order'));

  /*
   * Change status closes this window. An address corrected here and then lost on
   * the way to Restart would send the driver to the old one, so it asks first.
   */
  const changeStatus = () => {
    if (unsaved) setLeaving(true);
    else onChangeStatus(task.id);
  };

  /** An invoice ignores a quote made for another customer or service level. */
  const quoteDropped =
    pending !== null &&
    !!orderQuotes?.current &&
    (pending.values.clientId !== task.clientId || pending.values.serviceLevelId !== task.serviceLevelId);

  return (
    <Modal
      open={open}
      onClose={onClose}
      // As wide as the New consignment window, so editing an order shows the same
      // column layout it was created in; a small screen still shrinks it to fit.
      width={1180}
      title={
        // Wraps so a long client ref pushes the status chip to a second line on a
        // phone instead of past the close button; a ref with no spaces may break.
        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 [overflow-wrap:anywhere]">
          {/* Never the database id: that is noise to an operator, and nobody quotes
              it on the phone. */}
          {mainNumber(task) || 'New task'}
          {secondNumber(task) && (
            <span className="text-xs font-normal text-muted-foreground">{secondNumber(task)}</span>
          )}
          <StatusChip status={task.status} />
        </span>
      }
      tabs={<Tabs value={tab} onChange={changeTab} items={TAB_ITEMS} />}
      footer={
        <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
          <Button variant="utility" size="sm" className="max-md:h-9" onClick={onClose}>
            Close
          </Button>
          {!started && (
            <Checkbox
              checked={savingQuote}
              disabled={!canTick}
              onChange={(e) => setSaveQuote(e.target.checked)}
              label={checkboxLabel}
            />
          )}
          {(orderBlockers.length > 0 || quoteBlocked) && (
            <span className="min-w-0 text-xs text-muted-foreground max-lg:order-first max-lg:basis-full">
              Still needed: {[...orderBlockers, ...(quoteBlocked ? quote.blockers : [])].join(', ')}
            </span>
          )}
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            <Popover
              open={moreOpen}
              onClose={() => setMoreOpen(false)}
              align="right"
              width={200}
              trigger={
                <Button variant="utility" size="sm" className="max-md:h-9" onClick={() => setMoreOpen((o) => !o)}>
                  More
                </Button>
              }
            >
              <div className="py-1">
                <button className="ix-reset-btn ix-menu-item" onClick={() => { setMoreOpen(false); printDocument(() => api.labelPdf(task.id), flash); }}>
                  <Icon name="receipt" size={15} /> Shipping Label
                </button>
                <button className="ix-reset-btn ix-menu-item" onClick={() => { setMoreOpen(false); printDocument(() => api.docketPdf(task.id), flash); }}>
                  <Icon name="note" size={15} /> Delivery Docket
                </button>
                {/* Only once delivered — the endpoint is a 409 until then. */}
                {task.status === 'DELIVERED' && (
                  <button className="ix-reset-btn ix-menu-item" onClick={() => { setMoreOpen(false); printDocument(() => api.podReportPdf(task.id), flash); }}>
                    <Icon name="camera" size={15} /> POD Report
                  </button>
                )}
                <div className="my-1 border-t" />
                {openOrder && (
                  <button className="ix-reset-btn ix-menu-item" onClick={() => { setMoreOpen(false); openOrder(task.id, { tab: 'opsLog' }); }}>
                    <Icon name="message" size={15} /> Ops Log{opsLogTotal > 0 ? ` (${opsLogTotal})` : ''}
                  </button>
                )}
                <button className="ix-reset-btn ix-menu-item" onClick={() => { setMoreOpen(false); changeStatus(); }}>
                  <Icon name="refresh" size={15} /> Change Status
                </button>
              </div>
            </Popover>
            <Button
              variant="primary"
              size="sm"
              className="max-md:h-9"
              disabled={orderBlockers.length > 0 || quoteBlocked || saving}
              onClick={submit}
            >
              {saving ? 'Saving…' : 'Save & Close'}
            </Button>
          </div>
        </div>
      }
    >
      {/* The form stays mounted on the quote tab: it is the quote's input. */}
      <div className={tab === 'quote' ? 'hidden' : undefined}>
        {/* Editing a closed order does not reopen it, so say what does. */}
        {isClosedOff(task.status) && (
          <div role="status" className="mb-3">
            <QuoteNote tone="info" icon={<Icon name="note" size={15} />}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{statusLabel(task.status)}: no driver is working on this order.</span>
                <Button variant="utility" size="sm" onClick={changeStatus}>
                  Restart
                </Button>
              </div>
            </QuoteNote>
          </div>
        )}
        {/* A disabled fieldset disables every native control beneath it — inputs,
            selects, the address picker's button, the item buttons — so nothing
            typed while a save is on its way can be lost when the window closes.
            `contents` keeps it out of the layout. */}
        <fieldset disabled={saving} className="contents min-w-0 border-0 p-0 m-0">
          <TaskForm
            form={form}
            clients={clients}
            serviceLevelOptions={serviceLevelOptions}
            invoiceNumber={invoiceNumber}
            // Nobody scans the labels of a delivered order any more.
            savedNumbers={task.status === 'DELIVERED' ? null : task}
            savedDistance={{
              km: task.billableDistanceKm ?? null,
              dispatchLat: task.dispatchLat,
              dispatchLng: task.dispatchLng,
              destLat: task.destLat,
              destLng: task.destLng,
            }}
            itemsSlot={
              <Card title="Items">
                <ItemsEditor
                  items={items.items}
                  onAdd={items.openAdd}
                  onEdit={items.openEdit}
                  onDelete={items.remove}
                />
              </Card>
            }
          />
        </fieldset>
      </div>

      {tab === 'quote' && (
        <div className="flex flex-col gap-3">
          {quoteSaveError && (
            <QuoteNote tone="danger">The order was saved, but its quote was not: {quoteSaveError}</QuoteNote>
          )}
          <OrderQuoteTab
            key={task.id}
            mode="edit"
            consignmentId={task.id}
            quote={quote}
            orderQuotes={orderQuotes}
            orderQuotesStatus={orderQuotesQuery.isPending ? 'pending' : orderQuotesQuery.isError ? 'error' : 'success'}
            orderQuotesError={orderQuotesQuery.isError ? messageOf(orderQuotesQuery.error) : null}
          />
        </div>
      )}

      <ItemModal
        open={items.open}
        editing={items.editIndex != null}
        initial={items.initial}
        onClose={items.close}
        onSaveClose={(v) => items.commit(v, false)}
        onSaveAnother={(v) => items.commit(v, true)}
      />

      <ConfirmDialog
        open={leaving}
        title="Leave without saving?"
        body="What you changed on this order is not saved yet. To keep it, press Cancel and save it before you change the status."
        confirmLabel="Leave without saving"
        onCancel={() => setLeaving(false)}
        onConfirm={() => {
          setLeaving(false);
          onChangeStatus(task.id);
        }}
      />

      <EditReasonStep
        open={pending !== null}
        status={task.status}
        reason={editReason}
        onReason={setEditReason}
        quoteDropped={quoteDropped}
        saving={saving}
        onBack={() => setPending(null)}
        onSave={(reason) => {
          if (pending) void save(pending.values, pending.list, reason);
        }}
      />
    </Modal>
  );
}

/** The last step of saving an order that has started: why it is being changed. */
function EditReasonStep({
  open,
  status,
  reason,
  onReason,
  quoteDropped,
  saving,
  onBack,
  onSave,
}: {
  open: boolean;
  status: TaskStatus;
  reason: string;
  onReason: (reason: string) => void;
  /** The edit takes the order away from the quote it has. */
  quoteDropped: boolean;
  saving: boolean;
  /** Back to the form, with everything typed still in it. */
  onBack: () => void;
  onSave: (reason: string) => void;
}) {
  const uid = useId();
  const trimmed = reason.trim();
  const valid = trimmed.length >= OPS_REASON_MIN && trimmed.length <= OPS_REASON_MAX;
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!saving) onBack();
      }}
      width={480}
      title="Why is this order being changed?"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="utility" size="sm" className="max-md:h-9" disabled={saving} onClick={onBack}>
            Back
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="max-md:h-9"
            disabled={!valid || saving}
            onClick={() => onSave(trimmed)}
          >
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${uid}-reason`} className="text-xs font-medium text-muted-foreground">
            Reason
          </label>
          <Textarea
            id={`${uid}-reason`}
            rows={2}
            autoFocus
            value={reason}
            maxLength={OPS_REASON_MAX}
            placeholder="e.g. Receiver moved to another address"
            aria-describedby={`${uid}-hint`}
            disabled={saving}
            onChange={(e) => onReason(e.target.value)}
          />
          <p id={`${uid}-hint`} className="text-xs text-muted-foreground">
            This order is {statusLabel(status)}. The reason and what changed are kept in its Ops Log. At least{' '}
            {OPS_REASON_MIN} characters.
          </p>
        </div>
        {quoteDropped && (
          <QuoteNote tone="warning">
            The quoted price will no longer apply; the rate card will be used.
          </QuoteNote>
        )}
      </div>
    </Modal>
  );
}
