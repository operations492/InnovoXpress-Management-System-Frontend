/**
 * Add or edit a driver — everything about them in one place: who they are, the
 * login they use on the phone app, and their photo and ID card.
 *
 * Dispatch types the login when adding a driver. The password is never shown
 * again, so editing shows the email only; a new password is set from the Drivers
 * page. The dialog closes once a new driver is saved, and stays open on them only
 * when a document did not upload.
 *
 * A picked photo or ID card is only staged here, with a local preview: nothing
 * reaches Storage until "Save changes" — or, for a new driver, "Add driver",
 * which uploads them straight after the create because an upload needs the
 * driver's id. Closing without saving discards them. Removing a saved one is
 * staged the same way (edit only — a new driver has nothing saved): the
 * picture greys out and is deleted on "Save changes"; Undo or closing keeps it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { Button, Icon, Input, Modal, Switch } from '@/ui';
import { useToast } from '@/components/Toast';
import { useDriversStore } from '@/store/DriversProvider';
import type { Driver, DriverDocKind, DriverPatch } from '@/domain/driver';
import { driverLoginSchema } from '../driverSchema';
import { DriverDocSlot, prepareDriverDoc } from './DriverDocSlot';
import { Field, PasswordInput } from './DriverLoginFields';

interface DriverFormDialogProps {
  open: boolean;
  /** Null to add a new driver. */
  driver: Driver | null;
  onClose: () => void;
}

const DOCS: Array<{ kind: DriverDocKind; label: string; hint: string }> = [
  { kind: 'photo', label: 'Driver photo', hint: 'Shown on the map and the roster.' },
  { kind: 'id-card', label: 'ID card / licence', hint: 'Stored privately; viewable here.' },
];

const t = (v: string) => v.trim();

const labelOf = (kind: DriverDocKind) => DOCS.find((d) => d.kind === kind)?.label ?? 'Document';

function reason(e: unknown): string {
  if (e instanceof ApiError || e instanceof Error) return e.message;
  return 'Something went wrong';
}

export function DriverFormDialog({ open, driver, onClose }: DriverFormDialogProps) {
  const store = useDriversStore();
  const qc = useQueryClient();
  const { flash } = useToast();

  // Becomes the new driver's id once added, which turns this into the edit view.
  const [driverId, setDriverId] = useState<string | null>(driver?.id ?? null);
  const editing = driverId !== null;

  const [name, setName] = useState(driver?.name ?? '');
  const [code, setCode] = useState(driver?.code ?? '');
  const [mobile, setMobile] = useState(driver?.mobile ?? '');
  const [inHouse, setInHouse] = useState(driver?.inHouse ?? false);
  // Typed only when adding; `loginEmail` is the address the server holds.
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginEmail, setLoginEmail] = useState(driver?.loginEmail ?? null);
  // What the server holds, to tell an edit from an untouched form.
  const [saved, setSaved] = useState({
    name: driver?.name ?? '',
    code: driver?.code ?? '',
    mobile: driver?.mobile ?? '',
    inHouse: driver?.inHouse ?? false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Documents picked but not yet saved, with local blob-URL previews.
  const [pending, setPending] = useState<Partial<Record<DriverDocKind, File>>>({});
  const [previews, setPreviews] = useState<Partial<Record<DriverDocKind, string>>>({});
  // Mirrors `previews`, written only by swapPreview, so the unmount cleanup sees
  // the latest blob URLs rather than the ones from the first render.
  const previewsRef = useRef<Partial<Record<DriverDocKind, string>>>({});
  const [uploading, setUploading] = useState<DriverDocKind | null>(null);
  // Saved documents marked for deletion on Save. A kind is never both staged
  // and marked: marking drops the staged file, picking clears the mark.
  const [removals, setRemovals] = useState<Partial<Record<DriverDocKind, true>>>({});
  const [deleting, setDeleting] = useState<DriverDocKind | null>(null);

  // Each blob URL is revoked when its own preview is replaced or dropped (see
  // swapPreview). Whatever is still staged when the dialog unmounts — closed
  // without saving — is discarded, and its URL revoked, here.
  useEffect(
    () => () => {
      for (const url of Object.values(previewsRef.current)) if (url) URL.revokeObjectURL(url);
    },
    [],
  );

  /** Set or clear one kind's preview, revoking only the blob URL it replaces. */
  const swapPreview = (kind: DriverDocKind, url: string | null) => {
    const old = previewsRef.current[kind];
    if (old) URL.revokeObjectURL(old);
    const next = { ...previewsRef.current };
    if (url) next[kind] = url;
    else delete next[kind];
    previewsRef.current = next;
    setPreviews(next);
  };

  const docs = useQuery({
    queryKey: ['drivers', driverId, 'documents'],
    queryFn: () => api.driverDocuments(driverId as string),
    enabled: open && editing,
    // Signed links expire; never serve one from cache on reopen.
    staleTime: 0,
    gcTime: 0,
  });

  // The import adds drivers without a phone, and they can be edited; one that is there cannot be emptied.
  const needsMobile = !editing || saved.mobile !== '';
  const valid =
    t(name) !== '' &&
    (!needsMobile || t(mobile) !== '') &&
    (editing || (t(email) !== '' && password !== ''));
  const dirty =
    t(name) !== saved.name ||
    t(code) !== saved.code ||
    t(mobile) !== saved.mobile ||
    inHouse !== saved.inHouse;
  // A staged document or a marked removal is an unsaved change too.
  const docsDirty = Object.keys(pending).length > 0 || Object.keys(removals).length > 0;

  const copy = (label: string, value: string) => {
    void navigator.clipboard
      .writeText(value)
      .then(() => flash(`${label} copied`))
      .catch(() => flash(`Could not copy the ${label.toLowerCase()}`));
  };

  /** True once stored; false after flashing why it was not. */
  const upload = async (id: string, kind: DriverDocKind, file: File): Promise<boolean> => {
    setUploading(kind);
    try {
      await store.uploadDocument(id, kind, file);
      await qc.invalidateQueries({ queryKey: ['drivers', id, 'documents'] });
      return true;
    } catch (e) {
      flash(`${labelOf(kind)} did not upload: ${reason(e)}`);
      return false;
    } finally {
      setUploading(null);
    }
  };

  /** True once deleted; false after flashing why it was not. */
  const removeDoc = async (id: string, kind: DriverDocKind): Promise<boolean> => {
    setDeleting(kind);
    try {
      await store.removeDocument(id, kind);
      await qc.invalidateQueries({ queryKey: ['drivers', id, 'documents'] });
      return true;
    } catch (e) {
      flash(`${labelOf(kind)} was not removed: ${reason(e)}`);
      return false;
    } finally {
      setDeleting(null);
    }
  };

  // Stage only, in both modes: the upload waits for Save changes / Add driver.
  const pick = async (kind: DriverDocKind, file: File) => {
    const ready = await prepareDriverDoc(file).catch((e: unknown) => reason(e));
    if (typeof ready === 'string') {
      flash(`${labelOf(kind)}: ${ready}`);
      return;
    }
    setPending((p) => ({ ...p, [kind]: ready }));
    swapPreview(kind, URL.createObjectURL(ready));
    // A replacement supersedes a pending removal.
    clearRemoval(kind);
  };

  const unstage = (kind: DriverDocKind) => {
    setPending((p) => {
      const next = { ...p };
      delete next[kind];
      return next;
    });
    swapPreview(kind, null);
  };

  // Staged like a pick: nothing is deleted until Save changes.
  const markRemoval = (kind: DriverDocKind) => {
    unstage(kind);
    setRemovals((r) => ({ ...r, [kind]: true }));
  };

  const clearRemoval = (kind: DriverDocKind) => {
    setRemovals((r) => {
      const next = { ...r };
      delete next[kind];
      return next;
    });
  };

  const add = async () => {
    if (!valid || busy) return;
    const login = driverLoginSchema.safeParse({ email, password });
    if (!login.success) {
      setError(login.error.issues[0]?.message ?? 'Check the email and password');
      return;
    }
    setBusy(true);
    setError(null);
    const values = { name: t(name), code: t(code), mobile: t(mobile), inHouse };
    try {
      const account = await store.create({
        name: values.name,
        mobile: values.mobile,
        ...login.data,
        ...(values.code ? { code: values.code } : {}),
        ...(inHouse ? { inHouse } : {}),
      });
      setSaved(values);
      setLoginEmail(account.email);
      setDriverId(account.driverId);
      flash(`${values.name} added — their app login is ready`);
      // A document that fails stays staged and the dialog stays open, so Save
      // changes can retry it.
      let allDone = true;
      for (const kind of Object.keys(pending) as DriverDocKind[]) {
        const file = pending[kind];
        if (!file) continue;
        if (await upload(account.driverId, kind, file)) unstage(kind);
        else allDone = false;
      }
      if (allDone) onClose();
    } catch (e) {
      setError(reason(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!driverId || !valid || !(dirty || docsDirty) || busy || uploading !== null) return;
    setBusy(true);
    setError(null);
    try {
      if (dirty) {
        const patch: DriverPatch = {};
        if (t(name) !== saved.name) patch.name = t(name);
        // Null clears it: a driver may have no External ID.
        if (t(code) !== saved.code) patch.code = t(code) || null;
        if (t(mobile) !== saved.mobile) patch.mobile = t(mobile);
        if (inHouse !== saved.inHouse) patch.inHouse = inHouse;
        await store.update(driverId, patch);
        // The server holds these now, so a retry after a failed document change
        // resends only the documents.
        setSaved({ name: t(name), code: t(code), mobile: t(mobile), inHouse });
      }
      // Marked removals go first, one at a time; each one that lands is cleared.
      let allDone = true;
      for (const kind of Object.keys(removals) as DriverDocKind[]) {
        if (await removeDoc(driverId, kind)) clearRemoval(kind);
        else allDone = false;
      }
      // Staged documents go up one at a time; each one that lands is unstaged.
      for (const kind of Object.keys(pending) as DriverDocKind[]) {
        const file = pending[kind];
        if (!file) continue;
        if (await upload(driverId, kind, file)) unstage(kind);
        else allDone = false;
      }
      // A failure was already flashed; stay open with it still staged or marked.
      if (!allDone) return;
      flash(`${t(name)} saved`);
      onClose();
    } catch (e) {
      setError(reason(e));
    } finally {
      setBusy(false);
    }
  };

  const title = editing ? `Edit ${saved.name || 'driver'}` : 'New driver';

  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      width={760}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {editing ? 'Close' : 'Cancel'}
          </Button>
          {editing ? (
            <Button
              variant="primary"
              size="sm"
              onClick={save}
              disabled={!valid || !(dirty || docsDirty) || busy || uploading !== null}
            >
              {busy ? 'Saving…' : 'Save changes'}
            </Button>
          ) : (
            <Button variant="primary" size="sm" onClick={add} disabled={!valid || busy}>
              {busy ? 'Adding…' : 'Add driver'}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-6">
        {/* -------- Driver -------- */}
        <Section title="Driver">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Name" required>
              <Input
                placeholder="e.g. Imran Khalid"
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label="External ID (optional)">
              <Input
                placeholder="Can stay empty"
                maxLength={20}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </Field>
            <Field label="Mobile" required={needsMobile}>
              <Input
                placeholder="+1 416 555 0134"
                maxLength={40}
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
              />
            </Field>
          </div>
          <label className="flex cursor-pointer items-center gap-3.5 rounded-lg border px-3.5 py-3">
            <Icon name="truck" size={20} className="shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-foreground">In-house driver</span>
              <span className="block text-xs text-muted-foreground">
                Shows the vehicle inspection form in their phone app.
              </span>
            </span>
            <Switch checked={inHouse} onChange={(e) => setInHouse(e.target.checked)} />
          </label>
          {error && (
            <p role="alert" className="rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          )}
        </Section>

        {/* -------- App login -------- */}
        <Section title="App login" hint="What the driver types into the phone app to sign in.">
          {editing ? (
            <Field
              label="Email"
              hint={
                loginEmail
                  ? 'To change the password, use Set password on the Drivers page.'
                  : undefined
              }
            >
              <LoginEmailBox
                value={loginEmail}
                onCopy={loginEmail ? () => copy('Email', loginEmail) : undefined}
              />
            </Field>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field
                label="Email"
                required
                hint="Used to sign in. It never receives mail, so any valid address works."
              >
                <Input
                  type="email"
                  autoComplete="off"
                  placeholder="imran@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Field>
              <Field
                label="Password"
                required
                hint="At least 8 characters. Give it to the driver: it cannot be shown again."
              >
                <PasswordInput value={password} onChange={setPassword} />
              </Field>
            </div>
          )}
        </Section>

        {/* -------- Documents -------- */}
        <Section
          title="Documents"
          hint="PNG, JPEG (including JFIF) or WebP, up to 10 MB. The type is checked by the file’s bytes, not its name."
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {DOCS.map(({ kind, label, hint }) => (
              <DriverDocSlot
                key={kind}
                kind={kind}
                label={label}
                hint={
                  removals[kind]
                    ? 'Removed when you save.'
                    : pending[kind]
                      ? editing
                        ? 'Not saved yet — uploads when you save.'
                        : 'Uploads when you add the driver.'
                      : hint
                }
                // While marked for removal there is no preview (marking drops it),
                // so this is the saved picture, which the slot greys out.
                src={
                  previews[kind] ??
                  (editing
                    ? kind === 'photo'
                      ? docs.data?.photoUrl
                      : docs.data?.idCardUrl
                    : null)
                }
                loading={editing && docs.isPending && !previews[kind]}
                staged={!!pending[kind]}
                removing={!!removals[kind]}
                onPick={(f) => void pick(kind, f)}
                onRemove={editing ? () => markRemoval(kind) : undefined}
                onUndo={() => {
                  unstage(kind);
                  clearRemoval(kind);
                }}
                disabled={busy || uploading !== null}
                busyLabel={
                  uploading === kind ? 'Uploading…' : deleting === kind ? 'Removing…' : null
                }
              />
            ))}
          </div>
        </Section>
      </div>
    </Modal>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t pt-5 first:border-t-0 first:pt-0">
      <div>
        <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

/** The sign-in address, read-only, with copy. */
function LoginEmailBox({ value, onCopy }: { value: string | null; onCopy?: () => void }) {
  if (!value) {
    return (
      <span className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
        No login yet. Set password on the Drivers page creates one.
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1 rounded-md border bg-muted/40 py-1 pl-3 pr-1">
      <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-foreground">{value}</span>
      {onCopy && (
        <Button variant="ghost" size="sm" onClick={onCopy}>
          Copy
        </Button>
      )}
    </span>
  );
}
