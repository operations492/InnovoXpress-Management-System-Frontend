import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button, Modal, Popover } from '@/ui';

/**
 * The order card's More menu is a Popover inside a Modal. The panel is drawn on
 * the body, outside the dialog, whose focus trap would keep a keyboard user out
 * of it and whose Esc would close the whole card.
 */
function Menu({ onPick }: { onPick: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      width={200}
      trigger={<Button onClick={() => setOpen((o) => !o)}>More</Button>}
    >
      <button onClick={() => setOpen(false)}>Label</button>
      <button
        onClick={() => {
          setOpen(false);
          onPick();
        }}
      >
        Change Status
      </button>
    </Popover>
  );
}

const more = () => screen.getByRole('button', { name: 'More', hidden: true });
const item = (name: string) => screen.queryByText(name);

describe.each([
  ['inside a window', true],
  ['on a page', false],
])('Popover %s', (_where, inWindow) => {
  function open() {
    const onClose = vi.fn();
    const onPick = vi.fn();
    const menu = <Menu onPick={onPick} />;
    render(
      inWindow ? (
        <Modal open title="Order" onClose={onClose}>
          <input aria-label="External ID" />
          {menu}
        </Modal>
      ) : (
        <>
          <input aria-label="External ID" />
          {menu}
        </>
      ),
    );
    return { onClose, onPick, user: userEvent.setup() };
  }

  it('is worked from the keyboard, from opening it to picking an item', async () => {
    const { user, onPick } = open();
    more().focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(item('Label')).toHaveFocus());

    await user.tab();
    expect(item('Change Status')).toHaveFocus();
    // Tab stays in the menu until it is closed.
    await user.tab();
    expect(item('Label')).toHaveFocus();
    await user.tab({ shift: true });
    await user.keyboard('{Enter}');
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(item('Label')).not.toBeInTheDocument();
  });

  it('Esc closes the menu only, and the focus goes back to its button', async () => {
    const { user, onClose } = open();
    more().focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(item('Label')).toHaveFocus());

    await user.keyboard('{Escape}');
    expect(item('Label')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(more()).toHaveFocus());

    // The next Esc is the window's own again.
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(inWindow ? 1 : 0);
  });

  it('is scrolled with the wheel, also over a window that holds the page still', async () => {
    const { user } = open();
    await user.click(more());
    // False when something stopped the browser from scrolling.
    expect(fireEvent.wheel(item('Label')!, { deltaY: 40 })).toBe(true);
    expect(fireEvent.touchMove(item('Label')!, { changedTouches: [{ clientX: 0, clientY: 0 }] })).toBe(true);
  });

  it('is worked with the mouse as before: pick, press again, press elsewhere', async () => {
    const { user, onPick, onClose } = open();
    await user.click(more());
    await user.click(screen.getByText('Change Status'));
    expect(onPick).toHaveBeenCalledTimes(1);

    await user.click(more());
    expect(item('Label')).toBeInTheDocument();
    await user.click(more());
    expect(item('Label')).not.toBeInTheDocument();

    await user.click(more());
    await user.click(screen.getByLabelText('External ID'));
    expect(item('Label')).not.toBeInTheDocument();
    expect(screen.getByLabelText('External ID')).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
  });
});

/** jsdom has no layout: the trigger's place and the panel's height are given. The screen is 768 high. */
describe('Popover on a screen', () => {
  function place(triggerTop: number, height: number, maxHeight?: number) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      { top: triggerTop, bottom: triggerTop + 32, left: 100, right: 200, width: 100, height: 32 } as DOMRect,
    );
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(height);
    render(
      <Popover open onClose={() => {}} trigger={<Button>More</Button>} maxHeight={maxHeight}>
        Change Status
      </Popover>,
    );
    return screen.getByRole('dialog').style;
  }
  afterEach(() => vi.restoreAllMocks());

  it('opens below its trigger while it fits there', () => {
    expect(place(300, 250)).toMatchObject({ top: '338px', bottom: '' });
  });

  it('opens above it when it does not fit below: the last row of a table', () => {
    expect(place(700, 250)).toMatchObject({ top: '', bottom: '74px', maxHeight: '686px' });
  });

  it('stays below when there is even less room above', () => {
    expect(place(100, 2000)).toMatchObject({ top: '138px', bottom: '', maxHeight: '622px' });
  });

  it('needs no more room than its own limit', () => {
    expect(place(300, 2000, 400)).toMatchObject({ top: '338px', bottom: '', maxHeight: '400px' });
  });
});
