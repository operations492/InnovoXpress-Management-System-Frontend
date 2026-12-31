/**
 * Finance → Additional Services — the extra-charge catalog config page.
 * Master-detail: a lean services list on the left (Service · Customer Rate · Rate %
 * · Active) and a tabbed pricing/options panel on the right that edits the selected
 * service inline. New services are created name-only (a small prompt) then configured
 * on the panel; delete + inline active toggle live alongside. In-memory store, no
 * backend. This list is the source of truth for the create-consignment dropdown.
 */
import { useRef, useState } from 'react';
import { Button, Icon, Input, Modal, Tabs } from '@/ui';
import { cn } from '@/lib/utils';
import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { useToast } from '@/components/Toast';
import type { AdditionalService, AdditionalServicePatch } from '@/domain/services';
import type { AfterHoursDto } from '@/lib/api';
import { useAdditionalServicesStore } from '@/store/AdditionalServicesProvider';
import { ServiceDetailPanel } from './components/ServiceDetailPanel';
import { ServiceHoursModal, describeHours } from './components/ServiceHoursModal';

const GRID = 'grid grid-cols-[1fr_72px] gap-2 sm:grid-cols-[1fr_92px]';
/**
 * The system tab carries a third column for the after-hours times and their settings button.
 * Below sm that column drops to a second line (see HOURS_CELL) so the name keeps its width.
 */
const SYSTEM_GRID = 'grid grid-cols-[1fr_72px] gap-2 sm:grid-cols-[1fr_auto_92px]';
const HOURS_CELL = 'col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto';

/** ApiError carries a server message; anything else is unknown. */
function reason(e: unknown): string {
  return e instanceof Error ? e.message : 'Unknown error';
}

export function AdditionalServicesPage() {
  const store = useAdditionalServicesStore();
  const { flash } = useToast();

  const [selectedId, setSelectedId] = useState<string | null>(store.services[0]?.id ?? null);
  const [namingNew, setNamingNew] = useState(false);
  const [newName, setNewName] = useState('');
  const [tab, setTab] = useState('manual');
  const [hoursFor, setHoursFor] = useState<AdditionalService | null>(null);
  const [savingHours, setSavingHours] = useState(false);
  const isPhone = useMediaQuery(PHONE_QUERY);
  const panelRef = useRef<HTMLElement>(null);

  /*
   * Two catalogues, not one list with a flag. An operator ticks the manual
   * charges on an order; the system-added ones are applied by pricing itself
   * from the job's own time, so showing them together would invite someone to
   * tick a charge that is not theirs to tick.
   */
  const manual = store.services.filter((s) => s.trigger === 'MANUAL');
  const system = store.services.filter((s) => s.trigger !== 'MANUAL');
  const onSystemTab = tab === 'system';
  const visible = onSystemTab ? system : manual;

  const selected = visible.find((s) => s.id === selectedId) ?? null;
  const mode = selected ? 'edit' : 'empty';
  const activeCount = store.services.filter((s) => s.active).length;

  // On a phone the panel sits below the whole list, so bring it into view.
  const selectRow = (id: string) => {
    setSelectedId(id);
    if (isPhone) panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // A row selected on one tab is not on the other, so the panel follows the tab.
  const switchTab = (next: string) => {
    setTab(next);
    setSelectedId((next === 'system' ? system : manual)[0]?.id ?? null);
  };

  const saveHours = async (hours: AfterHoursDto) => {
    if (!hoursFor) return;
    setSavingHours(true);
    try {
      const saved = await store.update(hoursFor.id, { hours });
      setHoursFor(null);
      flash(`${saved.name} after-hours times saved`);
    } catch (e) {
      flash(`Could not save after-hours times: ${reason(e)}`);
    } finally {
      setSavingHours(false);
    }
  };

  const openNew = () => {
    setNewName('');
    setNamingNew(true);
  };
  const createService = async () => {
    const name = newName.trim();
    if (!name) return;
    try {
      const created = await store.create({ name });
      setSelectedId(created.id);
      setNamingNew(false);
      flash(`${created.name} created`);
    } catch (e) {
      flash(`Could not create service: ${reason(e)}`);
    }
  };

  const submit = async (patch: AdditionalServicePatch) => {
    if (!selectedId) return;
    try {
      const saved = await store.update(selectedId, patch);
      const verb = patch.active === false ? 'hidden' : patch.active === true ? 'shown' : 'saved';
      flash(`${saved.name} ${verb}`);
    } catch (e) {
      flash(`Could not save service: ${reason(e)}`);
    }
  };
  const remove = async () => {
    if (!selectedId) return;
    try {
      await store.remove(selectedId);
      setSelectedId(null);
      flash('Service deleted');
    } catch (e) {
      flash(`Could not delete service: ${reason(e)}`);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Page head */}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 pt-3 pb-2 sm:px-4 sm:pt-4">
        <h1 className="font-display text-[22px] font-bold tracking-tight text-foreground">Additional Services</h1>
        <span className="font-mono text-[11px] text-muted-foreground">
          <b className="font-semibold text-foreground">{store.services.length}</b> charges · {activeCount} active · billed on invoices
        </span>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-3 pt-1 sm:gap-3 sm:px-4">
        <Tabs
          value={tab}
          onChange={switchTab}
          items={[
            { value: 'manual', label: 'Operator picks', count: manual.length },
            { value: 'system', label: 'System added', count: system.length },
          ]}
        />
        {onSystemTab ? (
          /* No New button here on purpose: nobody invents an automatic charge. */
          <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
            Applied automatically
          </span>
        ) : (
          <Button variant="primary" size="sm" leadingIcon={<Icon name="plus" size={15} />} onClick={openNew}>
            New service
          </Button>
        )}
      </div>

      {/* Master-detail */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3 sm:gap-4 sm:p-4 lg:flex-row">
        {/* Master list */}
        <div className="min-w-0 flex-1">
          <div className="overflow-hidden rounded-xl border bg-card">
            <div className={cn(onSystemTab ? SYSTEM_GRID : GRID, 'border-b bg-table-strip px-4 py-2.5 font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground')}>
              <span>Service</span>
              {onSystemTab && <span className={HOURS_CELL}>After hours</span>}
              <span className="text-right">Status</span>
            </div>

            {visible.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                {onSystemTab
                  ? 'No system-added charge exists yet.'
                  : 'No additional services yet.'}
              </p>
            ) : (
              visible.map((s) => {
                const isSel = s.id === selectedId;
                return (
                  <div
                    key={s.id}
                    className={cn(
                      onSystemTab ? SYSTEM_GRID : GRID,
                      'relative items-center border-b border-l-2 border-border/60 px-4 py-2.5 transition-colors last:border-b-0',
                      isSel ? 'border-l-primary bg-accent' : 'border-l-transparent hover:bg-muted',
                    )}
                  >
                    {/* Full-row click target (kept a sibling so the switch stays clickable). */}
                    <button
                      type="button"
                      aria-label={`View pricing for ${s.name}`}
                      onClick={() => selectRow(s.id)}
                      className="absolute inset-0 z-0 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    />
                    <span
                      className={cn(
                        'pointer-events-none z-10 truncate text-sm',
                        s.active ? 'font-medium text-foreground' : 'text-muted-foreground line-through',
                        isSel && 'text-primary',
                      )}
                    >
                      {s.name}
                    </span>
                    {onSystemTab && (
                      /* Sits above the row's click target so the button stays clickable. */
                      <span className={cn(HOURS_CELL, 'relative z-10 flex items-center gap-2')}>
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {describeHours(s.hours)}
                        </span>
                        <Button
                          variant="utility"
                          size="sm"
                          aria-label={`Edit after-hours times for ${s.name}`}
                          leadingIcon={<Icon name="sliders" size={13} />}
                          onClick={() => setHoursFor(s)}
                        >
                          Times
                        </Button>
                      </span>
                    )}
                    <span
                      className={cn(
                        'pointer-events-none z-10 text-right font-mono text-[10px] uppercase tracking-wide',
                        s.active ? 'text-primary' : 'text-muted-foreground',
                      )}
                    >
                      {s.active ? 'Active' : 'Hidden'}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Detail panel */}
        <aside ref={panelRef} className="w-full shrink-0 scroll-mt-3 lg:w-[384px]">
          <div className="flex min-h-[280px] flex-col overflow-hidden rounded-xl border bg-card shadow-[var(--elevation-1)] lg:sticky lg:top-0 lg:h-[calc(100dvh-180px)] lg:min-h-[440px]">
            <ServiceDetailPanel key={selectedId ?? 'empty'} service={selected} mode={mode} onSubmit={submit} onDelete={remove} />
          </div>
        </aside>
      </div>

      {/* New service — name only; configured on the panel afterward */}
      <Modal
        open={namingNew}
        onClose={() => setNamingNew(false)}
        title="New service"
        width={400}
        footer={
          <>
            <Button variant="utility" size="sm" onClick={() => setNamingNew(false)}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={createService} disabled={!newName.trim()}>
              Create
            </Button>
          </>
        }
      >
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            Service name<span className="text-primary"> *</span>
          </span>
          <Input
            autoFocus
            placeholder="e.g. Lift Gate"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && newName.trim()) createService();
            }}
          />
        </label>
        <p className="mt-2 text-xs text-muted-foreground">You'll set pricing and options after it's created.</p>
      </Modal>

      {/* Mounted only while open, so each visit starts from the saved times. */}
      {hoursFor && (
        <ServiceHoursModal
          key={hoursFor.id}
          service={hoursFor}
          busy={savingHours}
          onClose={() => setHoursFor(null)}
          onSave={saveHours}
        />
      )}
    </div>
  );
}
