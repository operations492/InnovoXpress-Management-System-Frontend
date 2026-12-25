/**
 * The courier roster on the real API (`/api/drivers`).
 *
 * Writes are admin-only server-side, except adding a driver and setting their
 * app password; reads are operator+, so unlike ClientsProvider this query is not
 * gated on the role — an operator needs the roster to assign work.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { DRIVERS_KEY } from '@/store/TasksProvider';
import type {
  Driver,
  DriverAccount,
  DriverDetail,
  DriverDocKind,
  DriverDocuments,
  DriverInput,
  DriverPasswordInput,
  DriverPatch,
} from '@/domain/driver';

export const driverKey = (id: string) => ['drivers', id] as const;

interface DriversStore {
  /** Every driver, inactive ones included, in name order. */
  drivers: Driver[];
  loading: boolean;
  error: Error | null;
  /** Adds the driver and the app login typed for them. */
  create: (input: DriverInput) => Promise<DriverAccount>;
  /** Sets the app password; with an email, creates the login a driver is missing. */
  setPassword: (id: string, input: DriverPasswordInput) => Promise<DriverAccount>;
  update: (id: string, patch: DriverPatch) => Promise<DriverDetail>;
  remove: (id: string) => Promise<void>;
  uploadDocument: (id: string, kind: DriverDocKind, file: File) => Promise<DriverDocuments>;
  removeDocument: (id: string, kind: DriverDocKind) => Promise<DriverDocuments>;
}

const DriversContext = createContext<DriversStore | null>(null);

export function DriversProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();

  // Shares DRIVERS_KEY with the assign picker's useDrivers(), so creating a
  // driver here makes them assignable there without a second fetch.
  const query = useQuery({
    queryKey: DRIVERS_KEY,
    queryFn: () => api.listDrivers({ includeInactive: 'true' }),
    staleTime: 60_000,
  });

  const invalidate = (id?: string) => {
    void qc.invalidateQueries({ queryKey: DRIVERS_KEY });
    if (id) void qc.invalidateQueries({ queryKey: driverKey(id) });
  };

  // These two carry a typed password. A mutation keeps its input while this
  // provider watches it, which is the whole session, so each is reset as soon as
  // it settles and gcTime 0 then drops it.
  const { mutateAsync: create, reset: forgetCreate } = useMutation({
    mutationFn: (input: DriverInput) => api.createDriver(input),
    gcTime: 0,
    onSuccess: (d) => invalidate(d.driverId),
  });

  const { mutateAsync: setPassword, reset: forgetSetPassword } = useMutation({
    mutationFn: ({ id, input }: { id: string; input: DriverPasswordInput }) =>
      api.setDriverPassword(id, input),
    gcTime: 0,
    // On failure too: a refusal can mean this driver's login changed since the
    // roster was read.
    onSettled: (_d, _e, vars) => invalidate(vars.id),
  });

  const { mutateAsync: update } = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: DriverPatch }) =>
      api.updateDriver(id, patch),
    onSuccess: (d) => invalidate(d.id),
  });

  const { mutateAsync: remove } = useMutation({
    mutationFn: (id: string) => api.deleteDriver(id).then(() => undefined),
    onSuccess: () => invalidate(),
  });

  const { mutateAsync: uploadDocument } = useMutation({
    mutationFn: ({ id, kind, file }: { id: string; kind: DriverDocKind; file: File }) =>
      api.uploadDriverDocument(id, kind, file),
    // The roster carries photoUrl, so a new photo has to refresh the list too.
    onSuccess: (_d, vars) => invalidate(vars.id),
  });

  const { mutateAsync: removeDocument } = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: DriverDocKind }) =>
      api.deleteDriverDocument(id, kind),
    // Same reason as the upload: a removed photo must leave the roster too.
    onSuccess: (_d, vars) => invalidate(vars.id),
  });

  const value = useMemo<DriversStore>(
    () => ({
      drivers: query.data?.data ?? [],
      loading: query.isPending,
      error: (query.error as Error | null) ?? null,
      create: (input) => create(input).finally(forgetCreate),
      setPassword: (id, input) => setPassword({ id, input }).finally(forgetSetPassword),
      update: (id, patch) => update({ id, patch }),
      remove: (id) => remove(id),
      uploadDocument: (id, kind, file) => uploadDocument({ id, kind, file }),
      removeDocument: (id, kind) => removeDocument({ id, kind }),
    }),
    [
      query.data,
      query.isPending,
      query.error,
      create,
      forgetCreate,
      setPassword,
      forgetSetPassword,
      update,
      remove,
      uploadDocument,
      removeDocument,
    ],
  );

  return <DriversContext.Provider value={value}>{children}</DriversContext.Provider>;
}

export function useDriversStore(): DriversStore {
  const ctx = useContext(DriversContext);
  if (!ctx) throw new Error('useDriversStore must be used within <DriversProvider>');
  return ctx;
}
