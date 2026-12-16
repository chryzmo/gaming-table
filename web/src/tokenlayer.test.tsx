import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Token } from './api.ts';
import { TokenLayer } from './Tokens.tsx';
import { VisibilityFrame } from './VisibilityFrame.tsx';

const goblin: Token = {
  id: 't1',
  label: 'Goblin',
  color: 'green',
  size: 40,
  x: 200,
  y: 150,
  hidden: false,
  assetId: null,
  art: null,
};

describe('keyboard moves', () => {
  it('sends a pending token move when the layer goes away', () => {
    const onMove = vi.fn(() => Promise.resolve());
    const { unmount } = render(
      <TokenLayer
        campaignId="c1"
        tokens={[goblin]}
        mapWidth={400}
        mapHeight={300}
        scale={1}
        onMove={onMove}
      />,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'Goblin' }), { key: 'ArrowLeft' });
    expect(onMove).not.toHaveBeenCalled();
    unmount();
    expect(onMove).toHaveBeenCalledWith('t1', 180, 150);
  });

  it('keeps a player’s token inside the visible area', () => {
    vi.useFakeTimers();
    try {
      const onMove = vi.fn(() => Promise.resolve());
      render(
        <TokenLayer
          campaignId="c1"
          tokens={[goblin]}
          mapWidth={400}
          mapHeight={300}
          bounds={{ x: 100, y: 100, width: 110, height: 100 }}
          scale={1}
          onMove={onMove}
        />,
      );
      fireEvent.keyDown(screen.getByRole('button', { name: 'Goblin' }), {
        key: 'ArrowRight',
        shiftKey: true,
      });
      vi.advanceTimersByTime(500);
      expect(onMove).toHaveBeenCalledWith('t1', 210, 150);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a pending visible-area change when the frame goes away', () => {
    const onChange = vi.fn(() => Promise.resolve());
    const { unmount } = render(
      <VisibilityFrame
        area={{ x: 100, y: 100, width: 200, height: 100 }}
        mapWidth={400}
        mapHeight={300}
        scale={1}
        editing
        onChange={onChange}
        onDone={() => undefined}
      />,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: /^Visible area\./ }), {
      key: 'ArrowDown',
    });
    fireEvent.keyDown(
      screen.getByRole('button', { name: 'Resize the visible area from its bottom-right corner' }),
      { key: 'ArrowRight', shiftKey: true },
    );
    unmount();
    // Moved down 10, then widened by 40; one change is sent.
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ x: 100, y: 110, width: 240, height: 100 });
  });

  it('activates an idle visible area on the press that starts dragging it', () => {
    HTMLElement.prototype.setPointerCapture = vi.fn();
    const onChange = vi.fn(() => Promise.resolve());
    const onActivate = vi.fn();
    function Frame() {
      const [editing, setEditing] = useState(false);
      return (
        <VisibilityFrame
          area={{ x: 100, y: 100, width: 200, height: 100 }}
          mapWidth={400}
          mapHeight={300}
          scale={1}
          editing={editing}
          onChange={onChange}
          onDone={() => undefined}
          onActivate={() => {
            onActivate();
            setEditing(true);
          }}
        />
      );
    }
    render(<Frame />);
    const idle = screen.getByRole('button', { name: /^Edit the visible area/ });
    fireEvent.pointerDown(idle, { pointerId: 1, button: 0, clientX: 150, clientY: 150 });
    expect(onActivate).toHaveBeenCalledTimes(1);
    // The same press carries on as a drag, now that the area is active.
    const active = screen.getByRole('button', { name: /^Visible area\./ });
    fireEvent.pointerMove(active, { pointerId: 1, clientX: 170, clientY: 160 });
    fireEvent.pointerUp(active, { pointerId: 1, clientX: 170, clientY: 160 });
    expect(onChange).toHaveBeenCalledWith({ x: 120, y: 110, width: 200, height: 100 });
  });
});
