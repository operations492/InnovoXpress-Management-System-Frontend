import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { api } from '@/lib/api';
import type { DriverDto } from '@/lib/api';
import { useDrivers } from '../useDrivers';

afterEach(() => vi.restoreAllMocks());

it('keeps a driver who left, so their old orders can still be found, and says so', async () => {
  const driver = (id: string, name: string, active: boolean) =>
    ({ id, name, code: null, mobile: null, active, activeLoad: 0 }) as DriverDto;
  vi.spyOn(api, 'listDrivers').mockResolvedValue({
    data: [driver('a', 'Active Ali', true), driver('f', 'Former Faisal', false)],
  });
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useDrivers(), { wrapper });
  await waitFor(() =>
    expect(result.current.map((d) => [d.name, d.active])).toEqual([
      ['Active Ali', true],
      ['Former Faisal', false],
    ]),
  );
});
