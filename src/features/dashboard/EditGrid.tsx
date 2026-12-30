/*
 * The dashboard while it is being arranged. The only file that imports
 * react-grid-layout, and it is loaded when someone presses Edit: looking at the
 * dashboard never pays for it.
 */
import { useCallback, useLayoutEffect, useMemo } from 'react';
import ReactGridLayout, { useContainerWidth } from 'react-grid-layout';
import type { Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import type { DashboardWidget } from '@/lib/api';
import { Icon } from '@/ui';
import { CardBody } from './CardGrid';
import { CARD_BY_ID, COLS, GAP, MAX_H, ROW, rowsOf } from './layout';
import { CARDS } from './registry';

// Kept out of the component: a new object here makes the library redraw every card.
const GRID = { cols: COLS, rowHeight: ROW, margin: [GAP, GAP], containerPadding: [0, 0] } as const;
const DRAG = { cancel: '[data-remove]' };
const RESIZE = { handles: ['se'] } as const;

interface EditGridProps {
  widgets: DashboardWidget[];
  onChange: (widgets: DashboardWidget[]) => void;
  /** Must keep its identity: it is part of every card's element. */
  onRemove: (id: string) => void;
}

export function EditGrid({ widgets, onChange, onRemove }: EditGridProps) {
  const { width, mounted, containerRef, measureWidth } = useContainerWidth({ measureBeforeMount: true });
  // Measured before the browser paints, so the cards never flash at a guessed width.
  useLayoutEffect(measureWidth, [measureWidth]);

  const layout = useMemo(
    () =>
      widgets.map(({ id, x, y, w, h }) => {
        const card = CARD_BY_ID.get(id);
        return { i: id, x, y, w, h, minW: card?.minW, minH: card?.minH, maxH: MAX_H };
      }),
    [widgets],
  );

  const changed = useCallback(
    (next: Layout) => onChange(next.map(({ i, x, y, w, h }) => ({ id: i, x, y, w, h }))),
    [onChange],
  );

  const ids = widgets.map((p) => p.id);
  // In the registry's order, whatever their places: an element that changes its
  // place in the page loses its slide to the new spot.
  const shown = CARDS.filter((c) => ids.includes(c.id));
  const shownKey = shown.map((c) => c.id).join();
  const children = useMemo(
    () =>
      shown.map(({ id, title }) => (
        <div key={id} className="cursor-grab select-none active:cursor-grabbing">
          {/* Inert: links and the map must not answer to a drag. */}
          <div inert className="h-full">
            <CardBody id={id} />
          </div>
          <button
            type="button"
            data-remove
            aria-label={`Remove ${title}`}
            title="Remove"
            onClick={() => onRemove(id)}
            className="absolute -top-2 -right-2 grid size-6 cursor-pointer place-items-center rounded-full border border-border bg-card text-muted-foreground hover:border-destructive hover:text-destructive"
          >
            <Icon name="x" size={13} />
          </button>
        </div>
      )),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` is a new array each time; its key is not
    [shownKey, onRemove],
  );

  return (
    // The height is held until the cards are there, or the page would scroll up.
    <div ref={containerRef} style={{ minHeight: mounted ? undefined : rowsOf(widgets) * (ROW + GAP) - GAP }}>
      {mounted && (
        <ReactGridLayout
          width={width}
          layout={layout}
          gridConfig={GRID}
          dragConfig={DRAG}
          resizeConfig={RESIZE}
          onLayoutChange={changed}
          className="[&_.react-grid-placeholder]:rounded-[13px] [&_.react-grid-placeholder]:bg-primary! [&_.react-resizable-handle]:opacity-100!"
        >
          {children}
        </ReactGridLayout>
      )}
    </div>
  );
}
