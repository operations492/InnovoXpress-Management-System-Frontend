/**
 * Task detail (two-column), plus a Proof of Delivery tab.
 * Read-only apart from the release letter, which operators attach here.
 * Edit → opens the Task Card.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Card, Icon, Modal, StatusChip, Tabs } from '@/ui';
import { dash, mainNumber } from '@/domain/format';
import type { HistoryEvent, Task } from '@/domain/types';
import { ItemsEditor } from './ItemsEditor';
import { PodPanel } from './PodPanel';
import { OrderDocumentsCard } from './OrderDocumentsCard';
import { NoProofChip } from './NoProofChip';
import { OrderTitle } from './OrderTitle';
import { PriorityChip } from './taskColumns';
import { api } from '@/lib/api';
import { openPdfInTab } from '@/lib/print';
import { OrderQuoteReadonly } from '@/features/quotes/components/OrderQuoteReadonly';
import { mergeHistory, opsLogHistoryEvents } from '@/features/quotes/historyMerge';
import { alertHistoryEvents } from '@/domain/alerts';
import { OpsLogPanel } from '@/features/opsLog/OpsLogPanel';
import { OpsLogBanner } from '@/features/opsLog/OpsLogBanner';
import { useOpsLog } from '@/features/opsLog/useOpsLog';
import { OrderChatPanel } from '@/features/chat/components/OrderChatPanel';
import { useTaskActions } from '../hooks/useTaskActions';

export type ViewTaskTab = 'details' | 'pod' | 'quote' | 'opsLog' | 'chat';

const DEFAULT_TAB: ViewTaskTab = 'details';

interface ViewTaskModalProps {
  open: boolean;
  task: Task | null;
  onClose: () => void;
  onEdit: (id: string) => void;
  /** Opens the live map. Only offered once a driver is assigned. */
  onTrack: (id: string) => void;
  /** The tab to land on whenever the window opens or the order changes. Defaults to Details. */
  initialTab?: ViewTaskTab;
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 py-1.5 text-sm">
      <span className="w-[108px] shrink-0 text-muted-foreground sm:w-[140px]">{label}</span>
      <span className="min-w-0 text-body">{children}</span>
    </div>
  );
}

/**
 * The Ops Log tab carries its live note count (retracted notes excluded), as the server totals it; the
 * Chat tab, the driver's unread messages. No count at all means order chat is switched off: no tab.
 */
function tabsFor(opsTotal: number, chatUnread: number | undefined): Array<{ value: ViewTaskTab; label: string }> {
  return [
    { value: 'details', label: 'Details' },
    { value: 'pod', label: 'Proof of Delivery' },
    { value: 'quote', label: 'Quoted price' },
    { value: 'opsLog', label: opsTotal > 0 ? `Ops Log (${opsTotal})` : 'Ops Log' },
    ...(chatUnread === undefined
      ? []
      : [{ value: 'chat' as const, label: chatUnread > 0 ? `Chat (${chatUnread})` : 'Chat' }]),
  ];
}

/** Task History rows shown before "Show all". */
const HISTORY_ROWS = 6;
const NO_HISTORY: HistoryEvent[] = [];

export function ViewTaskModal({ open, task, onClose, onEdit, onTrack, initialTab }: ViewTaskModalProps) {
  const [tab, setTab] = useState<ViewTaskTab>(initialTab ?? DEFAULT_TAB);
  const actions = useTaskActions();

  const [printing, setPrinting] = useState<'label' | 'docket' | 'pod' | null>(null);
  const [printError, setPrintError] = useState('');
  const [showAllHistory, setShowAllHistory] = useState(false);

  /*
    The price log rides along with the order's quotes. A failed load is not
    this card's problem — Task History simply falls back to the tracking
    events, and the Quoted price tab reports the error itself.
  */
  const orderQuotes = useQuery({
    queryKey: ['consignment-quotes', task?.id ?? ''],
    queryFn: () => api.getOrderQuotes(task!.id),
    enabled: open && !!task,
  });
  const priceLog = orderQuotes.data?.priceLog;
  // Operator alerts on this order (opened, taken on, dismissed with a reason…).
  // A failure just leaves them out, like the price log.
  const alertEvents = useQuery({
    queryKey: ['alert-events', task?.id ?? ''],
    queryFn: () => api.getAlertEvents(task!.id),
    enabled: open && !!task,
    retry: false,
  });
  const alertRows = alertEvents.data?.data;
  /*
    The Ops Log — one query shared with the tab, the banner and Task History
    (same key, so no second fetch). Like the other timelines, a failure just
    leaves the notes out of history; the tab reports the error itself.
  */
  const opsLog = useOpsLog(open && task ? task.id : null);
  const opsNotes = opsLog.data?.data;
  const opsTotal = opsLog.data?.summary.total ?? 0;
  const chatUnread = task?.chatUnread;
  // Opened on a chat that is switched off: the first tab, rather than none.
  const shown = tab === 'chat' && chatUnread === undefined ? DEFAULT_TAB : tab;
  // No number on the thread being read, or it would flicker with every message.
  const tabCount = shown === 'chat' ? 0 : chatUnread;
  const tabs = useMemo(() => tabsFor(opsTotal, tabCount), [opsTotal, tabCount]);
  const history = useMemo(() => {
    if (!task) return NO_HISTORY;
    const extra = [
      ...(alertRows?.length ? alertHistoryEvents(alertRows) : []),
      ...(opsNotes?.length ? opsLogHistoryEvents(opsNotes) : []),
    ];
    return mergeHistory(extra.length ? [...task.history, ...extra] : task.history, priceLog ?? []);
  }, [task, priceLog, alertRows, opsNotes]);

  // Reopening a different order should not land on the previous one's POD tab.
  useEffect(() => {
    if (open) {
      setTab(initialTab ?? DEFAULT_TAB);
      setShowAllHistory(false);
    }
  }, [open, task?.id, initialTab]);

  if (!task) return null;

  const id = task.id;
  // The cancellation banner's [Unassign driver]: bulk unassign answers with a
  // partial-success shape, so a refusal arrives in failed[] rather than as a throw.
  const unassignForCancellation = async () => {
    const r = await actions.unassignMany([id]);
    if (r.counts.failed > 0) {
      throw new Error(r.failed[0]?.message ?? 'Could not unassign the driver');
    }
    return r;
  };
  const print = async (kind: 'label' | 'docket' | 'pod') => {
    setPrinting(kind);
    setPrintError('');
    try {
      await openPdfInTab(() => {
        if (kind === 'label') return api.labelPdf(id);
        if (kind === 'docket') return api.docketPdf(id);
        return api.podReportPdf(id);
      });
    } catch (e) {
      setPrintError(e instanceof Error ? e.message : 'Could not generate the document');
    } finally {
      setPrinting(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={1000}
      title={<OrderTitle order={task}>Consignment {mainNumber(task) || task.id}</OrderTitle>}
      /*
        Every action sits on the tab row, not in the footer. With the tabs at the
        top and the buttons at the bottom, an operator on the Proof of Delivery
        tab had to look in two places for what to do with this order — and on a
        tall order the buttons were a scroll away. The footer is left with Close
        alone, the one thing that is not about the order.
      */
      tabs={
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <Tabs wrap value={shown} onChange={(v) => setTab(v as ViewTaskTab)} items={tabs} />
          <div className="flex flex-wrap items-center justify-end gap-2 py-1.5">
            {printError && (
              <span className="text-[11px] text-destructive">{printError}</span>
            )}
            <Button
              variant="utility"
              size="sm"
              disabled={printing !== null}
              onClick={() => void print('label')}
            >
              {printing === 'label' ? 'Opening…' : 'Print Labels'}
            </Button>
            <Button
              variant="utility"
              size="sm"
              disabled={printing !== null}
              onClick={() => void print('docket')}
            >
              {printing === 'docket' ? 'Opening…' : 'Print Docket'}
            </Button>
            {/*
              Offered only once the job is proved. The endpoint is a 409 before
              that, so hiding the button keeps the operator from meeting an error
              that really just means "not yet" — the same reasoning as the driver
              live-location button below.
            */}
            {task.status === 'DELIVERED' && (
              <Button
                variant="utility"
                size="sm"
                disabled={printing !== null}
                onClick={() => void print('pod')}
              >
                {printing === 'pod' ? 'Opening…' : 'POD Report'}
              </Button>
            )}
            {task.driverAssigned && (
              <Button variant="utility" size="sm" onClick={() => onTrack(task.id)}>
                Driver live location
              </Button>
            )}
            <Button variant="primary" size="sm" onClick={() => onEdit(task.id)}>
              Edit Task
            </Button>
          </div>
        </div>
      }
      footer={
        <div className="flex justify-end">
          <Button variant="utility" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      {/* A standing customer cancellation must be impossible to miss, so it sits above every tab. */}
      <OpsLogBanner
        consignmentId={task.id}
        status={task.status}
        driverName={task.driverAssigned ? task.driver || null : null}
        onUnassign={unassignForCancellation}
      />
      {shown === 'pod' ? (
        <PodPanel consignmentId={task.id} orderNo={task.orderNo || task.id} />
      ) : shown === 'quote' ? (
        <OrderQuoteReadonly key={task.id} consignmentId={task.id} />
      ) : shown === 'opsLog' ? (
        <OpsLogPanel
          key={task.id}
          consignmentId={task.id}
          status={task.status}
          autoFocus={initialTab === 'opsLog'}
        />
      ) : shown === 'chat' ? (
        <OrderChatPanel key={task.id} consignmentId={task.id} />
      ) : (
      <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        {/* Left */}
        <div className="flex flex-col gap-4">
          <Card title="Task Details">
            <DetailRow label="Consignment No">{dash(task.orderNo)}</DetailRow>
            <DetailRow label="External ID">{dash(task.externalId)}</DetailRow>
            <DetailRow label="Task Type">{task.type}</DetailRow>
            <DetailRow label="Task Status">
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <StatusChip status={task.status} />
                <NoProofChip task={task} />
              </span>
            </DetailRow>
            <DetailRow label="Assigned To">
              {task.driverAssigned ? (
                <span className="inline-flex items-center gap-1.5">
                  <Icon name="truck" size={14} /> {task.driver}
                </span>
              ) : (
                dash('')
              )}
            </DetailRow>
            <DetailRow label="Priority">
              <PriorityChip priority={task.priority} />
            </DetailRow>
            <DetailRow label="Merchant">{dash(task.merchant)}</DetailRow>
            <DetailRow label="Requester">
              {dash(task.requester)}
              <div className="text-xs text-muted-foreground">
                {[task.requesterEmail, task.requesterPhone].filter(Boolean).join(' · ')}
              </div>
            </DetailRow>
            <DetailRow label="Dispatch Location">{dash(task.dispatchAddress)}</DetailRow>
            <DetailRow label="Recipient">
              {dash(task.recipient)}
              <div className="text-xs text-muted-foreground">
                {[task.recipientEmail, task.recipientPhone].filter(Boolean).join(' · ')}
              </div>
            </DetailRow>
            <DetailRow label="Destination Location">{dash(task.dest)}</DetailRow>
            <DetailRow label="Billable distance">
              {task.billableDistanceKm != null ? (
                `${task.billableDistanceKm.toFixed(2)} km`
              ) : (
                <span className="text-muted-foreground">Not measured yet</span>
              )}
            </DetailRow>
            <DetailRow label="Booking note (internal)">{dash(task.description)}</DetailRow>
          </Card>

          <Card title="Items">
            <ItemsEditor items={task.items} readOnly />
          </Card>
        </div>

        {/* Right */}
        <div className="flex flex-col gap-4">
          <Card title="Time Window">
            <DetailRow label="Task Created">{dash(task.createdTime)}</DetailRow>
            <DetailRow label="Pickup after">{dash(task.pickupAfter)}</DetailRow>
            <DetailRow label="Deliver before">{dash(task.deliverBefore)}</DetailRow>
          </Card>

          <OrderDocumentsCard
            consignmentId={task.id}
            status={task.status}
            clientId={task.clientId}
            clientName={task.merchant}
          />

          <Card title="Task History">
            <div className="flex flex-col gap-2.5">
              {(showAllHistory ? history : history.slice(0, HISTORY_ROWS)).map((h, i) => (
                <div key={i} className="text-sm">
                  <div className="text-primary">{h.text}</div>
                  <div className="text-xs text-muted-foreground">
                    {h.time} · {h.who}
                  </div>
                </div>
              ))}
              {history.length > HISTORY_ROWS && (
                <div>
                  <Button variant="ghost" size="sm" onClick={() => setShowAllHistory((v) => !v)}>
                    {showAllHistory ? 'Show fewer' : `Show all (${history.length})`}
                  </Button>
                </div>
              )}
            </div>
          </Card>
        </div>
      </div>
      )}
    </Modal>
  );
}
