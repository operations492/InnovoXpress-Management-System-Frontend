/**
 * Marks where the receiver signs, prints their name and dates a client's
 * document. Boxes are stored as page fractions (see signatureSpots.ts), so the
 * render width here does not matter to anything downstream.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentLoadingTask, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { cn } from '@/lib/utils';
import { Button, ConfirmDialog, Modal } from '@/ui';
import {
  FIELD_KINDS,
  FIELD_LABEL,
  LEGS,
  LEG_LABEL,
  defaultBox,
  moveBox,
  resizeBox,
  roundFields,
  type SignatureField,
  type SignatureFieldKind,
  type SignatureLeg,
} from './signatureSpots';

export type { SignatureField, SignatureFieldKind, SignatureLeg } from './signatureSpots';

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  fileUrl: string | null;
  fileMime: string | null;
  initialFields: SignatureField[];
  saving?: boolean;
  onSave: (fields: SignatureField[]) => void;
  onRemoveAll?: () => void;
}

type EditorField = SignatureField & { id: number };

const LEG_STYLE: Record<SignatureLeg, string> = {
  PICKUP: 'border-info bg-info/15 text-info',
  DELIVERY: 'border-success bg-success/15 text-success',
};

const HELP = 'Drag the boxes onto the spots where the receiver signs. Saved for every future document of this type from this client.';

let nextId = 1;
const withIds = (fields: SignatureField[]): EditorField[] => fields.map((f) => ({ ...f, id: nextId++ }));

function isPdf(mime: string | null, url: string | null) {
  if (mime) return mime.toLowerCase().includes('pdf');
  return !!url && /\.pdf(\?|#|$)/i.test(url);
}

/* ------------------------------------------------------------ PDF loading */

type DocState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'pdf'; pages: PDFPageProxy[] }
  | { status: 'image' };

function useDocument(open: boolean, fileUrl: string | null, fileMime: string | null): [DocState, () => void] {
  const [state, setState] = useState<DocState>({ status: 'loading' });
  const pdf = isPdf(fileMime, fileUrl);

  useEffect(() => {
    if (!open) return;
    if (!fileUrl) {
      setState({ status: 'error' });
      return;
    }
    if (!pdf) {
      setState({ status: 'image' });
      return;
    }
    setState({ status: 'loading' });
    let cancelled = false;
    // pdfjs 6: the loading task, not the document, owns destroy().
    let task: PDFDocumentLoadingTask | null = null;
    (async () => {
      try {
        // Loaded on demand: most of the console never needs pdf.js.
        const pdfjs = await import('pdfjs-dist');
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        task = pdfjs.getDocument({ url: fileUrl });
        const loaded = await task.promise;
        if (cancelled) return;
        const pages = await Promise.all(Array.from({ length: loaded.numPages }, (_, i) => loaded.getPage(i + 1)));
        if (!cancelled) setState({ status: 'pdf', pages });
      } catch {
        if (!cancelled) setState({ status: 'error' });
      }
    })();
    return () => {
      cancelled = true;
      if (task) void task.destroy();
    };
  }, [open, fileUrl, pdf]);

  const fail = useCallback(() => setState({ status: 'error' }), []);
  return [state, fail];
}

function PdfPageCanvas({ page, width }: { page: PDFPageProxy; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const base = page.getViewport({ scale: 1 });

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || width <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale: (width / base.width) * dpr });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    let task: RenderTask | null = null;
    try {
      task = page.render({ canvas, viewport });
      task.promise.catch(() => {
        /* cancelled or failed — the canvas just stays blank */
      });
    } catch {
      /* no 2D context (jsdom) */
    }
    return () => task?.cancel();
  }, [page, width, base.width]);

  return (
    <canvas
      ref={ref}
      className="block h-auto w-full"
      style={{ aspectRatio: `${base.width} / ${base.height}` }}
    />
  );
}

/* ------------------------------------------------------------ boxes */

interface Drag {
  id: number;
  mode: 'move' | 'resize';
  startX: number;
  startY: number;
  pageW: number;
  pageH: number;
  start: EditorField;
}

function SpotBox({
  field,
  selected,
  onPointerDown,
  onDelete,
}: {
  field: EditorField;
  selected: boolean;
  onPointerDown: (e: ReactPointerEvent, field: EditorField, mode: Drag['mode']) => void;
  onDelete: (id: number) => void;
}) {
  const label = `${LEG_LABEL[field.leg]} · ${FIELD_LABEL[field.field]}`;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={selected}
      onPointerDown={(e) => onPointerDown(e, field, 'move')}
      className={cn(
        'absolute cursor-move touch-none rounded-sm border-2 select-none',
        LEG_STYLE[field.leg],
        selected ? 'z-20 ring-2 ring-primary ring-offset-1' : 'z-10',
      )}
      style={{
        left: `${field.x * 100}%`,
        top: `${field.y * 100}%`,
        width: `${field.w * 100}%`,
        height: `${field.h * 100}%`,
      }}
    >
      <span className="pointer-events-none absolute top-0 left-0.5 max-w-full truncate text-[10px] leading-tight font-medium whitespace-nowrap">
        {label}
      </span>
      {selected && (
        <button
          type="button"
          aria-label={`Remove ${label}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDelete(field.id);
          }}
          className="absolute -top-3 -right-3 flex size-6 items-center justify-center rounded-full bg-danger text-sm leading-none text-on-accent shadow pointer-coarse:size-8"
        >
          ×
        </button>
      )}
      <span
        aria-hidden
        onPointerDown={(e) => {
          e.stopPropagation();
          onPointerDown(e, field, 'resize');
        }}
        className="absolute -right-1.5 -bottom-1.5 size-3 cursor-nwse-resize rounded-sm border border-white bg-current pointer-coarse:size-5"
      />
    </div>
  );
}

/* ------------------------------------------------------------ editor */

export function SignatureSpotsEditor({
  open,
  onClose,
  title,
  fileUrl,
  fileMime,
  initialFields,
  saving = false,
  onSave,
  onRemoveAll,
}: Props) {
  const [fields, setFields] = useState<EditorField[]>(() => withIds(initialFields));
  const [selected, setSelected] = useState<number | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [width, setWidth] = useState(0);
  const [doc, failDoc] = useDocument(open, fileUrl, fileMime);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const pageRefs = useRef(new Map<number, HTMLDivElement>());
  const drag = useRef<Drag | null>(null);

  // Fresh copy each time the dialog opens — not on every new `initialFields`
  // array, or a parent re-render would wipe the operator's unsaved boxes.
  const initialRef = useRef(initialFields);
  initialRef.current = initialFields;
  useEffect(() => {
    if (open) {
      setFields(withIds(initialRef.current));
      setSelected(null);
    }
  }, [open]);

  // Render pages at the viewer's width (re-rendered when it changes noticeably).
  useEffect(() => {
    if (!scroller) return;
    const measure = () => {
      const w = scroller.clientWidth - 2;
      setWidth((prev) => (Math.abs(prev - w) > 24 ? w : prev));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    return () => ro.disconnect();
  }, [scroller]);

  const removeField = useCallback((id: number) => {
    setFields((fs) => fs.filter((f) => f.id !== id));
    setSelected((s) => (s === id ? null : s));
  }, []);

  // Delete / Backspace removes the selected box (unless the user is typing).
  useEffect(() => {
    if (!open || selected === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      removeField(selected);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, selected, removeField]);

  const pageCount = doc.status === 'pdf' ? doc.pages.length : doc.status === 'image' ? 1 : 0;

  /** The page with the most area on screen, and how far down it is scrolled (fraction). */
  const mostVisiblePage = (): { page: number; topFrac: number } => {
    if (!scroller) return { page: 0, topFrac: 0 };
    const view = scroller.getBoundingClientRect();
    let best = { page: 0, topFrac: 0, area: -1 };
    pageRefs.current.forEach((el, page) => {
      const r = el.getBoundingClientRect();
      const visible = Math.max(0, Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top));
      if (visible > best.area) {
        const topFrac = r.height > 0 ? Math.max(0, (view.top - r.top) / r.height) : 0;
        best = { page, topFrac, area: visible };
      }
    });
    return { page: best.page, topFrac: best.topFrac };
  };

  const addField = (leg: SignatureLeg, kind: SignatureFieldKind) => {
    const { page, topFrac } = mostVisiblePage();
    const f = { ...defaultBox(kind, leg, page, topFrac), id: nextId++ };
    setFields((fs) => [...fs, f]);
    setSelected(f.id);
  };

  const onBoxPointerDown = (e: ReactPointerEvent, field: EditorField, mode: Drag['mode']) => {
    if (e.button !== 0) return;
    const pageEl = pageRefs.current.get(field.page);
    if (!pageEl) return;
    e.preventDefault();
    e.stopPropagation();
    const r = pageEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { id: field.id, mode, startX: e.clientX, startY: e.clientY, pageW: r.width, pageH: r.height, start: field };
    setSelected(field.id);
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.startX) / d.pageW;
    const dy = (e.clientY - d.startY) / d.pageH;
    const next = d.mode === 'move' ? moveBox(d.start, dx, dy) : resizeBox(d.start, dx, dy);
    setFields((fs) => fs.map((f) => (f.id === d.id ? next : f)));
  };

  const endDrag = () => {
    drag.current = null;
  };

  const save = () => onSave(roundFields(fields.map(({ id: _id, ...f }) => f)));

  const renderPage = (page: number, content: ReactNode) => (
    <div key={page} className="flex flex-col gap-1">
      {pageCount > 1 && <div className="text-xs font-medium text-muted">Page {page + 1}</div>}
      <div
        ref={(el) => {
          if (el) pageRefs.current.set(page, el);
          else pageRefs.current.delete(page);
        }}
        className="ix-light relative border border-hairline bg-canvas shadow-sm"
        onPointerDown={() => setSelected(null)}
      >
        {content}
        {fields
          .filter((f) => f.page === page)
          .map((f) => (
            <SpotBox key={f.id} field={f} selected={selected === f.id} onPointerDown={onBoxPointerDown} onDelete={removeField} />
          ))}
      </div>
    </div>
  );

  const ready = doc.status === 'pdf' || doc.status === 'image';

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={title}
        width={1000}
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {onRemoveAll && initialFields.length > 0 && (
              <Button variant="utility" size="sm" className="mr-auto" onClick={() => setConfirmRemove(true)} disabled={saving}>
                Remove spots
              </Button>
            )}
            <Button variant="utility" size="sm" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={save} disabled={saving || fields.length === 0}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {LEGS.map((leg) => (
              <div key={leg} className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`${LEG_LABEL[leg]} spots`}>
                <span className="flex items-center gap-1.5 text-sm font-medium text-ink">
                  <span aria-hidden className={cn('size-2.5 rounded-full border-2', LEG_STYLE[leg])} />
                  {LEG_LABEL[leg]}:
                </span>
                {FIELD_KINDS.map((kind) => (
                  <Button
                    key={kind}
                    variant="utility"
                    size="sm"
                    disabled={!ready}
                    aria-label={`Add ${LEG_LABEL[leg].toLowerCase()} ${FIELD_LABEL[kind].toLowerCase()}`}
                    onClick={() => addField(leg, kind)}
                  >
                    + {FIELD_LABEL[kind]}
                  </Button>
                ))}
              </div>
            ))}
          </div>
          <p className="text-xs text-muted">{HELP}</p>

          <div
            ref={setScroller}
            className="h-[60dvh] overflow-auto rounded-md bg-soft p-2 sm:p-3"
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            {doc.status === 'loading' && (
              <div className="flex h-full items-center justify-center text-sm text-muted">Opening document…</div>
            )}
            {doc.status === 'error' && (
              <div className="flex h-full items-center justify-center text-sm text-danger">Could not open this document</div>
            )}
            {doc.status === 'pdf' && (
              <div className="flex flex-col gap-4">
                {doc.pages.map((p, i) => renderPage(i, <PdfPageCanvas page={p} width={width} />))}
              </div>
            )}
            {doc.status === 'image' &&
              fileUrl &&
              renderPage(
                0,
                <img src={fileUrl} alt="Sample document" draggable={false} onError={failDoc} className="block h-auto w-full select-none" />,
              )}
          </div>
        </div>
      </Modal>
      {onRemoveAll && (
        <ConfirmDialog
          open={confirmRemove}
          title="Remove signature spots?"
          body="Future documents of this type from this client will no longer have marked signature spots."
          confirmLabel="Remove"
          busy={saving}
          onCancel={() => setConfirmRemove(false)}
          onConfirm={() => {
            setConfirmRemove(false);
            onRemoveAll();
          }}
        />
      )}
    </>
  );
}
