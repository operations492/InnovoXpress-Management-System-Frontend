import { Suspense, lazy, useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ErrorBoundary } from 'react-error-boundary';
import { useToast } from '@/components/Toast';
import type { DashboardWidget } from '@/lib/api';
import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { ALERTS_KEY } from '@/store/AlertsProvider';
import { ALERT_UPDATES_KEY } from '@/store/alertsContext';
import { DASHBOARD_KEY, DRIVERS_KEY } from '@/store/TasksProvider';
import { Button, ConfirmDialog, Icon } from '@/ui';
import { CardGrid } from './CardGrid';
import { DEFAULT_LAYOUT, firstFree, sameLayout, tidy } from './layout';
import { agoText, useNow } from './parts';
import type { CardDef } from './registry';
import { useDashboardFeed } from './useDashboard';
import { useLayout } from './useLayout';

// Only someone who presses Edit downloads these, drag-and-drop library included.
const EditGrid = lazy(async () => ({ default: (await import('./EditGrid')).EditGrid }));
const AddCardsModal = lazy(async () => ({ default: (await import('./AddCardsModal')).AddCardsModal }));

/**
 * The first page: how the day stands. It holds the arrangement of the cards and
 * the draft of a new one; the cards read their numbers themselves.
 */
export function DashboardPage() {
  const { flash } = useToast();
  const phone = useMediaQuery(PHONE_QUERY);
  const { widgets, known, failed, save } = useLayout();

  /** The arrangement being edited, a copy: Cancel only has to drop it. Null = looking. */
  const [draft, setDraft] = useState<DashboardWidget[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [askReset, setAskReset] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const change = useCallback(
    // The grid also reports when nothing moved.
    (next: DashboardWidget[]) => setDraft((d) => (d && !sameLayout(d, next) ? next : d)),
    [],
  );
  const add = useCallback(
    ({ id, w, h }: CardDef) => setDraft((d) => d && tidy([...d, { id, w, h, ...firstFree(d, w, h) }])),
    [],
  );
  const remove = useCallback((id: string) => setDraft((d) => d && tidy(d.filter((p) => p.id !== id))), []);

  const stopEditing = () => {
    setDraft(null);
    setAdding(false);
    setSaveError('');
  };

  const saveDraft = async (next: DashboardWidget[]) => {
    setSaving(true);
    setSaveError('');
    try {
      await save(next);
      flash('Settings saved successfully!');
      stopEditing();
    } catch (e) {
      setSaveError(`Could not save: ${e instanceof Error ? e.message : 'Unknown error'}`);
    } finally {
      setSaving(false);
    }
  };

  // Cards cannot be arranged on a phone; a window made that narrow only shows them.
  const editing = phone ? null : draft;

  const looking = widgets && (
    widgets.length === 0 ? (
      <p className="py-20 text-center text-sm text-muted-foreground">
        There are no reports on your dashboard.{!phone && ' Press Edit, then Add, to choose some.'}
      </p>
    ) : (
      <CardGrid widgets={widgets} phone={phone} />
    )
  );

  return (
    // `relative` here and on the cards: text for screen readers only is placed absolutely, and
    // would otherwise make the document itself taller than the window.
    <div className="relative flex flex-col gap-3 p-3 sm:gap-4 sm:p-4">
      <h1 className="sr-only">Dashboard</h1>

      <TopBar
        edit={
          !phone && (
            <Button
              size="sm"
              disabled={!known}
              title={failed && !known ? 'Your saved layout could not be read. Reload the page to edit it.' : undefined}
              leadingIcon={<Icon name="pencil" size={14} />}
              onClick={() => setDraft(widgets)}
            >
              Edit
            </Button>
          )
        }
        editBar={
          editing && (
            <>
              {saveError ? (
                <p role="alert" className="min-w-0 flex-1 text-sm text-destructive">
                  {saveError}
                </p>
              ) : (
                <p className="min-w-0 flex-1 text-sm text-muted-foreground">
                  Add or remove reports, resize reports, or drag-and-drop to reorder them.
                </p>
              )}
              <div className="flex items-center gap-2">
                <Button size="sm" leadingIcon={<Icon name="plus" size={14} />} onClick={() => setAdding(true)}>
                  Add
                </Button>
                <Button size="sm" onClick={() => setAskReset(true)}>
                  Reset
                </Button>
                <Button variant="primary" size="sm" disabled={saving} onClick={() => void saveDraft(editing)}>
                  {saving ? 'Saving…' : 'Save'}
                </Button>
                <Button size="sm" disabled={saving} onClick={stopEditing}>
                  Cancel
                </Button>
              </div>
            </>
          )
        }
      />

      {editing ? (
        <ErrorBoundary
          fallback={
            <p role="alert" className="py-20 text-center text-sm text-muted-foreground">
              Could not open the editor. Reload the page and try again.
            </p>
          }
        >
          {/* The cards stay on screen while the editor is downloaded. */}
          <Suspense fallback={looking}>
            <EditGrid widgets={editing} onChange={change} onRemove={remove} />
            <AddCardsModal
              open={adding}
              onClose={() => setAdding(false)}
              widgets={editing}
              onAdd={add}
              onRemove={remove}
              onReset={() => setAskReset(true)}
            />
          </Suspense>
          <ConfirmDialog
            open={askReset}
            title="Reset dashboard"
            body="Are you sure you want to restore the default dashboard layout?"
            confirmLabel="Reset"
            onCancel={() => setAskReset(false)}
            onConfirm={() => {
              setDraft(DEFAULT_LAYOUT);
              setAskReset(false);
            }}
          />
        </ErrorBoundary>
      ) : (
        looking
      )}
    </div>
  );
}

/**
 * The bar, and the page's one subscription to the numbers. It lives here and not
 * in the page, so a refresh that brings nothing new redraws this line only. It
 * stays mounted while editing: the cards keep getting their live data.
 */
function TopBar({ edit, editBar }: { edit: ReactNode; editBar: ReactNode }) {
  const qc = useQueryClient();
  const { dataUpdatedAt, isFetching, isLoadingError, isRefetchError, error } = useDashboardFeed();

  /** Everything a card shows: two of them read the driver list and the alerts instead. */
  const refresh = () => {
    for (const queryKey of [DASHBOARD_KEY, DRIVERS_KEY, ALERTS_KEY, ALERT_UPDATES_KEY]) {
      void qc.invalidateQueries({ queryKey });
    }
  };

  return (
    <>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        {editBar || (
          <>
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">
              {dataUpdatedAt > 0 && <LastUpdated at={dataUpdatedAt} />}
              {isRefetchError && <span className="ml-2 text-destructive">Could not refresh</span>}
            </p>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                title="The reports refresh by themselves when something changes"
                disabled={isFetching}
                leadingIcon={<Icon name="refresh" size={14} className={isFetching ? 'animate-spin' : undefined} />}
                onClick={refresh}
              >
                Refresh
              </Button>
              {edit}
            </div>
          </>
        )}
      </div>

      {isLoadingError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-center gap-3 rounded-[13px] border-[1.5px] border-border bg-card p-4 text-sm text-foreground"
        >
          Could not load the dashboard: {error.message}
          <Button size="sm" onClick={refresh}>
            Try again
          </Button>
        </div>
      )}
    </>
  );
}

function LastUpdated({ at }: { at: number }) {
  return <>Last updated: {agoText(at, useNow())}</>;
}
