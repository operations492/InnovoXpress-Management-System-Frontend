import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { api } from '@/lib/api';
import type { DashboardDto, DashboardWidget } from '@/lib/api';
import { DashboardPage } from '../DashboardPage';
import { DEFAULT_LAYOUT } from '../layout';
import type { CardDef } from '../registry';

/*
 * The cards have tests of their own; here each is one line with its name. The
 * drag-and-drop grid needs real sizes, which jsdom has not: a stand-in lists
 * the draft and moves a card when told to.
 */
const broken = vi.hoisted(() => ({ id: '' }));

vi.mock('@/state/AuthProvider', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));

vi.mock('../registry', async (original) => {
  const real = await original<{ CARDS: CardDef[] }>();
  return {
    CARDS: real.CARDS.map((card) => ({
      ...card,
      Component: () => {
        if (card.id === broken.id) throw new Error('broken card');
        return <section aria-label={card.title}>{card.title}</section>;
      },
    })),
  };
});

vi.mock('../EditGrid', () => ({
  EditGrid: (p: { widgets: DashboardWidget[]; onChange: (w: DashboardWidget[]) => void; onRemove: (id: string) => void }) => (
    <div data-testid="edit-grid">
      {p.widgets.map((w) => (
        <button key={w.id} type="button" aria-label={`Remove ${w.id}`} onClick={() => p.onRemove(w.id)} />
      ))}
      <button
        type="button"
        onClick={() => p.onChange(p.widgets.map((w) => (w.id === 'overview' ? { ...w, w: 3 } : w)))}
      >
        Make the first card smaller
      </button>
    </div>
  ),
}));

const EMPTY: DashboardDto = {
  day: '2026-01-15',
  byStatus: {},
  fresh: 0,
  customers: [],
  drivers: [],
  history: [],
  failed: [],
  lastDeliveries: [],
  unassigned: { customers: [], rows: [] },
  positions: [],
};
const TWO: DashboardWidget[] = [
  { id: 'overview', x: 0, y: 0, w: 4, h: 3 },
  { id: 'team', x: 4, y: 0, w: 4, h: 5 },
];
const COPY = 'dashboard-layout:u1';

const dashboard = vi.spyOn(api, 'dashboard');
const layout = vi.spyOn(api, 'dashboardLayout');
const saveLayout = vi.spyOn(api, 'saveDashboardLayout');

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  broken.id = '';
  dashboard.mockReset().mockResolvedValue(EMPTY);
  layout.mockReset().mockResolvedValue({ widgets: null });
  saveLayout.mockReset().mockImplementation(async (widgets) => ({ widgets }));
});

function open() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ToastProvider>
          <DashboardPage />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const cards = () => screen.getAllByRole('region').map((c) => c.getAttribute('aria-label'));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const edit = async () => {
  await screen.findAllByRole('region');
  press('Edit');
  return screen.findByTestId('edit-grid');
};

describe('the layout', () => {
  it('is the default when nothing was saved, and says when it was updated', async () => {
    open();
    await screen.findByRole('region', { name: 'Task Overview' });
    expect(cards()).toHaveLength(DEFAULT_LAYOUT.length);
    expect(await screen.findByText(/Last updated: just now/)).toBeInTheDocument();
  });

  it('is the default when the request fails, without a word about it', async () => {
    layout.mockRejectedValue(new Error('down'));
    open();
    await screen.findByRole('region', { name: 'Task Overview' });
    expect(cards()).toHaveLength(DEFAULT_LAYOUT.length);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the copy at once and replaces it by the answer', async () => {
    localStorage.setItem(COPY, JSON.stringify(TWO));
    let answer!: (v: { widgets: DashboardWidget[] | null }) => void;
    layout.mockReturnValue(new Promise((r) => (answer = r)));
    open();
    expect(cards()).toEqual(['Task Overview', 'Active Team Members']);

    await act(async () => answer({ widgets: TWO.slice(0, 1) }));
    await waitFor(() => expect(cards()).toEqual(['Task Overview']));
    expect(JSON.parse(localStorage.getItem(COPY)!)).toEqual(TWO.slice(0, 1));
  });

  it('keeps the copy when the request fails', async () => {
    localStorage.setItem(COPY, JSON.stringify(TWO));
    layout.mockRejectedValue(new Error('down'));
    open();
    await waitFor(() => expect(layout).toHaveBeenCalled());
    await screen.findByText(/Last updated/);
    expect(cards()).toEqual(['Task Overview', 'Active Team Members']);
  });

  it('waits for the answer when there is no copy, or one that cannot be read', async () => {
    localStorage.setItem(COPY, '{not json');
    layout.mockReturnValue(new Promise(() => {}));
    open();
    await screen.findByText(/Last updated/);
    expect(screen.queryAllByRole('region')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
  });

  it('drops a saved card that no longer exists', async () => {
    layout.mockResolvedValue({ widgets: [{ id: 'gone', x: 0, y: 0, w: 4, h: 3 }, ...TWO] });
    open();
    await screen.findByRole('region', { name: 'Task Overview' });
    expect(cards()).toEqual(['Task Overview', 'Active Team Members']);
  });
});

describe('the numbers', () => {
  it('says so when nothing ever loaded, and tries again', async () => {
    dashboard.mockRejectedValueOnce(new Error('No connection'));
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the dashboard: No connection');
    press('Try again');
    expect(await screen.findByText(/Last updated/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the old ones when a refresh fails', async () => {
    open();
    await screen.findByText(/Last updated/);
    dashboard.mockRejectedValueOnce(new Error('down'));
    press('Refresh');
    expect(await screen.findByText('Could not refresh')).toBeInTheDocument();
    expect(screen.getByText(/Last updated/)).toBeInTheDocument();
  });

  it('are asked for once, however many cards there are', async () => {
    open();
    await screen.findByText(/Last updated/);
    expect(dashboard).toHaveBeenCalledTimes(1);
  });
});

it('leaves the other cards alone when one breaks', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  broken.id = 'team';
  open();
  expect(await screen.findByText('This card could not be shown.')).toBeInTheDocument();
  expect(cards()).toHaveLength(DEFAULT_LAYOUT.length);

  broken.id = '';
  press('Try again');
  expect(screen.queryByText('This card could not be shown.')).not.toBeInTheDocument();
  quiet.mockRestore();
});

describe('editing', () => {
  it('Cancel puts everything back', async () => {
    layout.mockResolvedValue({ widgets: TWO });
    open();
    await edit();
    press('Remove team');
    expect(screen.queryByRole('button', { name: 'Remove team' })).not.toBeInTheDocument();
    press('Cancel');
    expect(cards()).toEqual(['Task Overview', 'Active Team Members']);
    expect(saveLayout).not.toHaveBeenCalled();
  });

  it('Save sends the draft, goes back to looking, and is what the next edit starts from', async () => {
    layout.mockResolvedValue({ widgets: TWO });
    open();
    await edit();
    press('Make the first card smaller');
    press('Remove team');
    press('Save');
    expect(await screen.findByText('Settings saved successfully!')).toBeInTheDocument();
    const saved = [{ id: 'overview', x: 0, y: 0, w: 3, h: 3 }];
    expect(saveLayout).toHaveBeenCalledExactlyOnceWith(saved);
    expect(JSON.parse(localStorage.getItem(COPY)!)).toEqual(saved);
    expect(screen.queryByTestId('edit-grid')).not.toBeInTheDocument();
    expect(cards()).toEqual(['Task Overview']);

    await edit();
    press('Cancel');
    expect(cards()).toEqual(['Task Overview']);
  });

  it('says why a save failed, and keeps the draft', async () => {
    layout.mockResolvedValue({ widgets: TWO });
    saveLayout.mockRejectedValue(new Error('No connection'));
    open();
    await edit();
    press('Remove team');
    press('Save');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save: No connection');
    expect(screen.getByTestId('edit-grid')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove team' })).not.toBeInTheDocument();

    press('Cancel');
    expect(cards()).toEqual(['Task Overview', 'Active Team Members']);
  });

  it('Reset asks first, changes only the draft, and is saved as nothing saved', async () => {
    layout.mockResolvedValue({ widgets: TWO });
    open();
    await edit();
    press('Reset');
    const ask = await screen.findByRole('dialog');
    expect(ask).toHaveTextContent('Are you sure you want to restore the default dashboard layout?');
    fireEvent.click(within(ask).getByRole('button', { name: 'Reset' }));
    expect(await screen.findByRole('button', { name: 'Remove by-customer' })).toBeInTheDocument();
    expect(saveLayout).not.toHaveBeenCalled();

    press('Save');
    await waitFor(() => expect(saveLayout).toHaveBeenCalledExactlyOnceWith(null));
  });

  it('Add switches cards of the draft on and off, and saves nothing', async () => {
    layout.mockResolvedValue({ widgets: TWO });
    open();
    await edit();
    press('Add');
    const dialog = await screen.findByRole('dialog', { name: 'Add Reports to Dashboard' });
    expect(within(dialog).getAllByRole('switch')).toHaveLength(DEFAULT_LAYOUT.length);
    expect(within(dialog).getByRole('switch', { name: 'Active Team Members' })).toBeChecked();
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Active Team Members' }));
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Recent Failed Tasks' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));

    expect(await screen.findByRole('button', { name: 'Remove failed' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove team' })).not.toBeInTheDocument();
    expect(saveLayout).not.toHaveBeenCalled();

    press('Save');
    await waitFor(() =>
      expect(saveLayout).toHaveBeenCalledExactlyOnceWith([TWO[0], { id: 'failed', x: 4, y: 0, w: 4, h: 3 }]),
    );
  });

  it('leaves the draft alone when new numbers arrive', async () => {
    layout.mockResolvedValue({ widgets: TWO });
    open();
    await edit();
    press('Remove team');
    // Coming back to the tab asks again.
    dashboard.mockResolvedValue({ ...EMPTY, fresh: 5 });
    await act(async () => void window.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(dashboard).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'Remove team' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove overview' })).toBeInTheDocument();
  });
});
