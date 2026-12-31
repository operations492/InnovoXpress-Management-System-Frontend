/**
 * Anchored popover — a trigger plus a floating panel positioned beneath it, or
 * above it when it does not fit below and there is more room above.
 * The panel is rendered in a PORTAL to document.body with `position: fixed`,
 * computed from the trigger's bounding rect, so it overlays the table instead of
 * living inside the scroll container (which would otherwise extend the scroll area).
 * Closes on outside-click and Esc; follows the trigger on scroll/resize.
 *
 * The panel is a Radix layer with its own focus scope, like the dialogs it opens
 * over. Being drawn outside an open Modal, it would otherwise be unreachable from
 * the keyboard (the Modal pulls the focus back) and Esc would close the Modal too.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { DismissableLayer, FocusScope } from 'radix-ui/internal';
import { ABOVE_WINDOWS } from '@/components/ui/open-windows';

interface PopoverProps {
  open: boolean;
  onClose: () => void;
  /** The always-visible trigger (a button). */
  trigger: ReactNode;
  /** Panel content, shown when open. */
  children: ReactNode;
  align?: 'left' | 'right';
  width?: number;
  /** Panel max-height before it scrolls. */
  maxHeight?: number;
  /** It lies over an open window: the click beside it that closes it leaves that window open. */
  overWindow?: boolean;
}

export function Popover({
  open,
  onClose,
  trigger,
  children,
  align = 'left',
  width,
  maxHeight,
  overWindow = false,
}: PopoverProps) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{
    top?: number;
    bottom?: number;
    /** What is left of the screen on that side: a tall panel scrolls instead of being cut off. */
    room: number;
    left: number;
    width: number;
  } | null>(null);
  const drawn = pos !== null;

  // Position from the trigger rect; re-measure on scroll/resize so it stays attached.
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const el = anchorRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      // On a phone a 560px panel would run off the screen: cap it at the
      // viewport (8px each side) and slide it back inside the edges.
      const vw = window.innerWidth;
      const w = Math.min(width ?? r.width, vw - 16);
      const wanted = align === 'right' ? r.right - w : r.left;
      // 6px from the trigger, 8px from the edge of the screen.
      const below = window.innerHeight - r.bottom - 14;
      const above = r.top - 14;
      const needs = Math.min(panelRef.current?.scrollHeight ?? 0, maxHeight ?? Infinity);
      setPos({
        ...(needs > below && above > below
          ? { bottom: window.innerHeight - r.top + 6, room: above }
          : { top: r.bottom + 6, room: below }),
        left: Math.max(8, Math.min(wanted, vw - w - 8)),
        width: w,
      });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
    // `drawn`: the panel's height is known only once it is there.
  }, [open, align, width, maxHeight, drawn]);

  // Outside-click (ignore clicks on the trigger or inside the portaled panel).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (anchorRef.current?.contains(t)) return;
      if (panelRef.current?.contains(t)) return;
      onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, onClose]);

  return (
    <div ref={anchorRef} style={{ position: 'relative', display: 'inline-flex' }}>
      {trigger}
      {open &&
        pos &&
        createPortal(
          <FocusScope.Root
            asChild
            loop
            // The focus goes back to the trigger, unless closing the panel already
            // put it somewhere: a click on another field, or a window it opened.
            onUnmountAutoFocus={(e) => {
              if (document.activeElement !== document.body) e.preventDefault();
            }}
          >
            <DismissableLayer.Root
              ref={panelRef}
              {...ABOVE_WINDOWS}
              role="dialog"
              className="ix-menu-panel"
              disableOutsidePointerEvents={overWindow}
              onEscapeKeyDown={() => onClose()}
              // An open window stops every scroll outside itself, and hears of it at the document.
              onWheel={(e) => e.stopPropagation()}
              onTouchMove={(e) => e.stopPropagation()}
              style={{
                position: 'fixed',
                top: pos.top,
                bottom: pos.bottom,
                left: pos.left,
                width: width === undefined ? undefined : pos.width,
                maxWidth: 'calc(100vw - 16px)',
                maxHeight: Math.min(maxHeight ?? Infinity, pos.room),
                overflowY: 'auto',
                zIndex: 1100,
                outline: 'none',
                background: 'var(--bg-menu-panel)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-md)',
                boxShadow: 'var(--shadow-dropdown)',
              }}
            >
              {children}
            </DismissableLayer.Root>
          </FocusScope.Root>,
          document.body,
        )}
    </div>
  );
}
