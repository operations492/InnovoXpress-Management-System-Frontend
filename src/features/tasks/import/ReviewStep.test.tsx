import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

import { resolveRowTimes } from './importTimes';
import type { ImportRow } from './parseSheet';
import { rowStatuses, withAnswer } from './reviewModel';
import type { ReviewRow } from './reviewModel';
import { ReviewStep } from './ReviewStep';

/** Every row draws exactly one status badge, so this counts the rows that were drawn. */
const drawn = vi.hoisted(() => ({ rows: 0 }));
vi.mock('@/ui', async (original) => {
  const ui = await original<typeof import('@/ui')>();
  return {
    ...ui,
    Badge: (props: Parameters<typeof ui.Badge>[0]) => {
      drawn.rows += 1;
      return <ui.Badge {...props} />;
    },
  };
});

const PIN = { line1: '1 King St W', city: 'Toronto', lat: 43.6, lng: -79.4 };

const pending = (key: number, more: ImportRow['values'] = {}): ReviewRow => {
  const row: ImportRow = {
    sourceRow: key + 2,
    values: { receiverName: `Receiver ${key}`, address: `${key} King St W`, city: 'Toronto', ...more },
  };
  return { key, row, times: resolveRowTimes(row.values, '2026-12-18'), pin: undefined, removed: false, outcome: null };
};

const onRemove = vi.fn();
const step = (rows: ReviewRow[], level = 'Standard', busy = false) => (
  <ReviewStep
    rows={rows}
    statuses={rowStatuses(rows)}
    levelNameOf={(row) => row.values.serviceLevel ?? level}
    busy={busy}
    onPin={() => {}}
    onRemove={onRemove}
  />
);
const line = (name: string) => within(screen.getByText(name).closest('tr')!);

afterEach(() => onRemove.mockClear());

it('a pin that lands draws its own row and none of the others', { timeout: 20_000 }, () => {
  const rows = Array.from({ length: 200 }, (_, key) => pending(key));
  const { rerender } = render(step(rows));
  expect(drawn.rows).toBe(200);

  drawn.rows = 0;
  const found = rows.map((r) => (r.key === 150 ? withAnswer(r, PIN) : r));
  rerender(step(found));
  expect(drawn.rows).toBe(1);
  expect(line('Receiver 150').getByText('Ready')).toBeInTheDocument();
  expect(line('Receiver 150').getByText('Pin: 1 King St W, Toronto')).toBeInTheDocument();
});

it('a row is drawn again when anything it shows changes', () => {
  const rows = [pending(0), pending(1, { serviceLevel: '5 Ton Truck' })];
  const { rerender } = render(step(rows));
  expect(line('Receiver 0').getByText('Standard')).toBeInTheDocument();

  // The level picked for the file is not part of the row.
  rerender(step(rows, 'Overnight'));
  expect(line('Receiver 0').getByText('Overnight')).toBeInTheDocument();
  expect(line('Receiver 1').getByText('5 Ton Truck')).toBeInTheDocument();

  // Its status can change because of another row.
  const twins = rows.map((r) => ({ ...r, row: { ...r.row, values: { ...r.row.values, externalId: 'A-1' } } }));
  rerender(step(twins));
  expect(line('Receiver 0').getByText(/appears more than once/)).toBeInTheDocument();
  const alone = [twins[0]!, { ...twins[1]!, removed: true }];
  rerender(step(alone));
  expect(line('Receiver 0').queryByText(/appears more than once/)).toBeNull();

  rerender(step(alone, 'Standard', true));
  expect(line('Receiver 0').getByRole('button', { name: 'Remove' })).toBeDisabled();
});

it('tells "no match" from "lookup failed", for an order already created too', () => {
  const made = (key: number): ReviewRow => ({ ...pending(key), outcome: { kind: 'created', id: `o${key}`, orderNo: `A-${key}` } });
  render(
    step([
      withAnswer(pending(0), null),
      withAnswer(pending(1), 'failed'),
      made(2),
      withAnswer(made(3), null),
      withAnswer(made(4), 'failed'),
      withAnswer(made(5), PIN),
    ]),
  );
  expect(line('Receiver 0').getByText('No match')).toBeInTheDocument();
  expect(line('Receiver 1').getByText('Lookup failed')).toBeInTheDocument();
  expect(line('Receiver 2').getByText('Finding the address…')).toBeInTheDocument();
  expect(line('Receiver 3').getByText('No pin: no match')).toBeInTheDocument();
  expect(line('Receiver 4').getByText('No pin yet: lookup failed')).toBeInTheDocument();
  expect(line('Receiver 5').queryByText(/No pin|Finding/)).toBeNull();
});

it('offers Fix pin for a row the server never answered about only while it has no pin', () => {
  const unanswered = (key: number): ReviewRow => ({ ...pending(key), outcome: { kind: 'unknown' } });
  render(step([withAnswer(unanswered(0), null), withAnswer(unanswered(1), PIN)]));
  expect(line('Receiver 0').getByRole('button', { name: 'Fix pin' })).toBeInTheDocument();
  expect(line('Receiver 1').queryByRole('button', { name: 'Fix pin' })).toBeNull();
  fireEvent.click(line('Receiver 1').getByRole('button', { name: 'Remove' }));
  expect(onRemove).toHaveBeenCalledWith(1, true);
});
