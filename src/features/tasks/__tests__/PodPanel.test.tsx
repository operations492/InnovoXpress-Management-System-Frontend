import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PodPanel } from '../components/PodPanel';
import { setBusinessTimeZone } from '@/domain/businessTime';

/**
 * Covers the two things that would be silently wrong otherwise: the empty state
 * (an order with no proof returns 200 + an empty array, not a 404), and the
 * blob download — `<a download>` is ignored cross-origin, and these are signed
 * supabase.co links, so a naive implementation navigates instead of saving.
 */

const LEG = (leg: 'PICKUP' | 'DELIVERY') => ({
  leg,
  capturedAt: '2026-08-15T12:01:05.449Z',
  capturedByDriver: { id: 'd1', name: 'Ahsan Iqbal' },
  photo: { mime: 'image/jpeg', bytes: 302_144, url: `https://x.supabase.co/${leg}/photo.jpg?token=a` },
  signature: { mime: 'image/png', bytes: 5_120, url: `https://x.supabase.co/${leg}/sig.png?token=b` },
  replacedAt: null,
  expiresInSeconds: 300,
});

/** A proof kept as history after dispatch changed the order. No `replacedAt`, no `batch`. */
const EARLIER = (id: string, leg: 'PICKUP' | 'DELIVERY', over: Record<string, unknown> = {}) => ({
  id,
  leg,
  capturedAt: '2026-08-15T12:01:05.449Z',
  signedByName: 'Bilal Khan',
  itemCount: 2,
  capturedByDriver: { id: 'd2', name: 'Omar Sheikh' },
  photo: { mime: 'image/jpeg', bytes: 2_048, url: `https://x.supabase.co/${id}/photo.jpg?token=a` },
  signature: { mime: 'image/png', bytes: 1_024, url: `https://x.supabase.co/${id}/sig.png?token=b` },
  gps: null,
  scanCode: null,
  scanMethod: null,
  supersededAt: '2026-08-15T15:30:00.000Z',
  supersededReason: 'Delivered to the wrong door',
  expiresInSeconds: 300,
  ...over,
});

/** `earlier` is left out unless given, as an older server (or a driver's answer) leaves it out. */
function mount(proof: unknown[], earlier?: unknown[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      // api.ts logs itself in before any call — miss this and every request
      // downstream gets the wrong stub.
      if (url.includes('/api/auth/login')) {
        return Promise.resolve(
          new Response(JSON.stringify({ token: 'test-token', user: { email: 'op@x.com' } })),
        );
      }
      if (url.includes('/pod')) {
        return Promise.resolve(new Response(JSON.stringify(earlier ? { proof, earlier } : { proof })));
      }
      // The blob fetch behind a download.
      return Promise.resolve(new Response(new Blob(['binary'], { type: 'image/jpeg' })));
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PodPanel consignmentId="c1" orderNo="TCS-20260815-0003" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  // Patch the two statics only. Replacing the global URL with a spread of the
  // class wipes the constructor — which jsdom, fetch and Response all need.
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:fake'),
    writable: true,
    configurable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: vi.fn(),
    writable: true,
    configurable: true,
  });
});

afterEach(cleanup);

describe('PodPanel', () => {
  it('says so plainly when nothing has been captured', async () => {
    mount([]);
    expect(await screen.findByText(/No proof captured yet/i)).toBeTruthy();
    // and explains when it will appear
    expect(screen.getByText(/photo and a signature at pickup/i)).toBeTruthy();
  });

  it('renders both legs with who captured them and when', async () => {
    mount([LEG('PICKUP'), LEG('DELIVERY')]);
    expect(await screen.findByText('Pickup')).toBeTruthy();
    expect(screen.getByText('Delivery')).toBeTruthy();
    expect(screen.getAllByText('Ahsan Iqbal')).toHaveLength(2);
    // photo + signature per leg
    expect(screen.getAllByText('Photo')).toHaveLength(2);
    expect(screen.getAllByText('Signature')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /Download/i })).toHaveLength(4);
  });

  it('shows file sizes so an operator can spot a broken upload', async () => {
    mount([LEG('PICKUP')]);
    expect(await screen.findByText('295 KB')).toBeTruthy(); // 302144 bytes
    expect(screen.getByText('5 KB')).toBeTruthy();
  });

  it('shows who signed, the piece count, the scanned code and a batch pickup', async () => {
    mount([
      {
        ...LEG('PICKUP'),
        signedByName: 'Bilal Khan',
        itemCount: 3,
        scanCode: 'TCS-20260815-0003-001',
        scanMethod: 'SCANNED',
        batch: { id: 'b1', size: 25 },
      },
      {
        ...LEG('DELIVERY'),
        signedByName: 'Sara Malik',
        itemCount: 1,
        scanCode: 'EXT-998',
        scanMethod: 'KEYED',
        batch: null,
      },
    ]);
    expect(await screen.findByText('Signed by Bilal Khan')).toBeTruthy();
    expect(screen.getByText('3 pieces')).toBeTruthy();
    expect(screen.getByText('Scanned TCS-20260815-0003-001')).toBeTruthy();
    expect(screen.getByText('Batch pickup · one signature for 25 orders')).toBeTruthy();

    expect(screen.getByText('Signed by Sara Malik')).toBeTruthy();
    expect(screen.getByText('1 piece')).toBeTruthy();
    expect(screen.getByText('Typed in: EXT-998')).toBeTruthy();
    // Only the batched leg says so.
    expect(screen.getAllByText(/Batch pickup/)).toHaveLength(1);
  });

  it('says "Not scanned" and shows no batch line when nothing was recorded', async () => {
    mount([
      LEG('PICKUP'),
      { ...LEG('DELIVERY'), scanCode: null, scanMethod: null, batch: { id: 'b2', size: 1 } },
    ]);
    await screen.findByText('Pickup');
    expect(screen.getAllByText('Not scanned')).toHaveLength(2);
    expect(screen.queryByText(/Batch pickup/)).toBeNull();
    expect(screen.queryByText(/Signed by/)).toBeNull();
    expect(screen.queryByText(/piece/)).toBeNull();
  });

  it('offers no way to delete or replace a proof', async () => {
    mount([LEG('PICKUP'), LEG('DELIVERY')]);
    await screen.findByText('Pickup');
    expect(screen.queryByRole('button', { name: /delete|remove|replace/i })).toBeNull();
    expect(screen.getByText(/cannot be edited or removed/i)).toBeTruthy();
  });

  it('downloads via a blob, not a bare cross-origin link', async () => {
    const user = userEvent.setup();
    mount([LEG('PICKUP')]);
    await screen.findByText('Pickup');

    const clicked: string[] = [];
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function patched(this: HTMLAnchorElement) {
      clicked.push(this.download);
    };

    await user.click(screen.getAllByRole('button', { name: /Download/i })[0]);

    await waitFor(() => {
      expect(URL.createObjectURL).toHaveBeenCalled();
      // Named from the order, leg and file — not "photo.jpg" for everything.
      expect(clicked[0]).toBe('TCS-20260815-0003-pickup-photo.jpg');
    });

    HTMLAnchorElement.prototype.click = realClick;
  });
});

describe('PodPanel — Earlier proofs', () => {
  const section = () => screen.findByRole('region', { name: /^Earlier proofs/ });

  it('shows no such section when there is no history', async () => {
    mount([LEG('PICKUP')], []);
    await screen.findByText('Pickup');
    expect(screen.queryByText(/Earlier proofs/)).toBeNull();
    cleanup();

    mount([LEG('PICKUP')]);
    await screen.findByText('Pickup');
    expect(screen.queryByText(/Earlier proofs/)).toBeNull();
  });

  it('keeps the plain empty state when there is neither a current nor an earlier proof', async () => {
    mount([], []);
    expect(await screen.findByText('No proof captured yet')).toBeTruthy();
    // Dispatch can mark an order Delivered, so the text must not promise a proof behind it.
    expect(screen.getByText(/marked Picked.up or Delivered by\s+hand has none/)).toBeTruthy();
    expect(screen.queryByText(/Earlier proofs/)).toBeNull();
  });

  it('shows the driver, the time, the files and the reason, apart from the current proof', async () => {
    mount([LEG('PICKUP')], [EARLIER('e1', 'DELIVERY')]);
    const earlier = await section();

    expect(within(earlier).getByText('Earlier proofs (1)')).toBeTruthy();
    expect(within(earlier).getByText('Delivery')).toBeTruthy();
    expect(within(earlier).getByText('Omar Sheikh')).toBeTruthy();
    expect(within(earlier).getByText('Signed by Bilal Khan')).toBeTruthy();
    expect(within(earlier).getByText('2 pieces')).toBeTruthy();
    expect(within(earlier).getByText('Delivered to the wrong door')).toBeTruthy();
    expect(within(earlier).getByText(/^In history since /)).toBeTruthy();
    expect(within(earlier).getByRole('img', { name: 'Photo' }).getAttribute('src')).toContain('/e1/photo.jpg');
    expect(within(earlier).getByRole('img', { name: 'Signature' }).getAttribute('src')).toContain('/e1/sig.png');

    // The current proof stays outside the section, and carries no history line.
    expect(within(earlier).queryByText('Pickup')).toBeNull();
    expect(within(earlier).queryByText('Ahsan Iqbal')).toBeNull();
    expect(screen.getByText('Ahsan Iqbal')).toBeTruthy();
    expect(screen.getAllByText(/In history since/)).toHaveLength(1);
    expect(screen.queryByText('No current proof')).toBeNull();
  });

  it('still shows them when the order has no current proof', async () => {
    mount([], [EARLIER('e1', 'DELIVERY')]);
    const earlier = await section();
    expect(within(earlier).getByText('Delivered to the wrong door')).toBeTruthy();
    expect(screen.getByText('No current proof')).toBeTruthy();
    expect(screen.queryByText('No proof captured yet')).toBeNull();
    expect(screen.getByText(/cannot be edited or removed/i)).toBeTruthy();
  });

  it('lists several earlier proofs of the same stop, in the order the server sent them', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    mount(
      [LEG('DELIVERY')],
      [
        EARLIER('e2', 'DELIVERY', { supersededReason: 'Second attempt refused' }),
        EARLIER('e1', 'DELIVERY', { supersededReason: 'First attempt, wrong door' }),
      ],
    );
    const earlier = await section();
    const reasons = within(earlier).getAllByText(/attempt/).map((n) => n.textContent);
    expect(reasons).toEqual(['Second attempt refused', 'First attempt, wrong door']);
    expect(within(earlier).getAllByRole('button', { name: /Download/i })).toHaveLength(4);
    // One stop twice must not collide on the React key.
    expect(warn.mock.calls.some((c) => String(c[0]).includes('same key'))).toBe(false);
    warn.mockRestore();
  });

  it('says so when no reason was recorded, or the driver is gone', async () => {
    mount([], [EARLIER('e1', 'PICKUP', { supersededReason: null, capturedByDriver: null, signedByName: null })]);
    const earlier = await section();
    expect(within(earlier).getByText('no reason recorded')).toBeTruthy();
    expect(within(earlier).queryByText(/Signed by/)).toBeNull();
  });

  it('offers no way to delete, restore or replace one', async () => {
    mount([], [EARLIER('e1', 'DELIVERY')]);
    const earlier = await section();
    const names = within(earlier).getAllByRole('button').map((b) => b.textContent);
    expect(names).toEqual(['Download', 'Download']);
  });

  it('names its downloads apart from the current proof of the same stop', async () => {
    const user = userEvent.setup();
    setBusinessTimeZone('America/Toronto');
    mount([LEG('DELIVERY')], [EARLIER('e1', 'DELIVERY')]);
    const earlier = await section();

    const clicked: string[] = [];
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function patched(this: HTMLAnchorElement) {
      clicked.push(this.download);
    };
    try {
      await user.click(screen.getAllByRole('button', { name: /Download/i })[0]);
      await waitFor(() => expect(clicked).toHaveLength(1));
      await user.click(within(earlier).getAllByRole('button', { name: /Download/i })[0]);
      await waitFor(() => expect(clicked).toHaveLength(2));
    } finally {
      HTMLAnchorElement.prototype.click = realClick;
    }
    expect(clicked).toEqual([
      'TCS-20260815-0003-delivery-photo.jpg',
      'TCS-20260815-0003-delivery-earlier-2026-08-15-801AM-photo.jpg',
    ]);
  });
});
