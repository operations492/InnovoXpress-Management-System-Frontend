import { memo } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import type { DashboardWidget } from '@/lib/api';
import { Button } from '@/ui';
import { CardFrame } from './CardFrame';
import { CARD_BY_ID, COLS, GAP, ROW } from './layout';

/**
 * One card, on its own: when it breaks the others stay. Memoised, so moving
 * cards or opening a window never redraws what is inside them.
 */
export const CardBody = memo(function CardBody({ id }: { id: string }) {
  const card = CARD_BY_ID.get(id);
  if (!card) return null;
  const { title, Component } = card;
  return (
    // `isolate`: the map's own layers would otherwise lie on top of dialogs.
    <div className="isolate h-full">
      <ErrorBoundary
        fallbackRender={({ resetErrorBoundary }) => (
          <CardFrame title={title}>
            <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 text-center text-muted-foreground">
              This card could not be shown.
              <Button size="sm" onClick={resetErrorBoundary}>
                Try again
              </Button>
            </div>
          </CardFrame>
        )}
      >
        <Component />
      </ErrorBoundary>
    </div>
  );
});

interface CardGridProps {
  /** In reading order, as `tidy` gives them. */
  widgets: DashboardWidget[];
  /** One column, in the same order. */
  phone: boolean;
}

/** The dashboard as people look at it: plain CSS grid, no library. */
export const CardGrid = memo(function CardGrid({ widgets, phone }: CardGridProps) {
  return (
    <div
      className="grid"
      style={{
        gridTemplateColumns: phone ? 'minmax(0, 1fr)' : `repeat(${COLS}, minmax(0, 1fr))`,
        gridAutoRows: ROW,
        gap: GAP,
      }}
    >
      {widgets.map(({ id, x, y, w, h }) => (
        <div
          key={id}
          className="min-w-0"
          style={
            phone
              ? { gridRow: `span ${Math.max(h, 3)}` }
              : { gridColumn: `${x + 1} / span ${w}`, gridRow: `${y + 1} / span ${h}` }
          }
        >
          <CardBody id={id} />
        </div>
      ))}
    </div>
  );
});
