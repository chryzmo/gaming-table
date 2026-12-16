import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MapView } from './MapView.tsx';

function setup() {
  const onBackgroundClick = vi.fn();
  render(
    <MapView
      src="/map.png"
      width={400}
      height={300}
      label="Map"
      onBackgroundClick={onBackgroundClick}
    >
      {() => (
        <button
          type="button"
          onPointerDown={(e) => {
            e.stopPropagation();
          }}
          onPointerUp={(e) => {
            e.stopPropagation();
          }}
        >
          Token
        </button>
      )}
    </MapView>,
  );
  return { onBackgroundClick, map: screen.getByRole('group', { name: 'Map' }) };
}

describe('map background click', () => {
  it('reports a click on the map', () => {
    const { onBackgroundClick, map } = setup();
    fireEvent.pointerDown(map, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(map, { pointerId: 1, button: 0, clientX: 51, clientY: 50 });
    expect(onBackgroundClick).toHaveBeenCalledTimes(1);
  });

  it('does not report a pan', () => {
    const { onBackgroundClick, map } = setup();
    fireEvent.pointerDown(map, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(map, { pointerId: 1, clientX: 90, clientY: 50 });
    fireEvent.pointerUp(map, { pointerId: 1, button: 0, clientX: 90, clientY: 50 });
    expect(onBackgroundClick).not.toHaveBeenCalled();
  });

  it('does not report a click on content that handles it', () => {
    const { onBackgroundClick } = setup();
    const token = screen.getByRole('button', { name: 'Token' });
    fireEvent.pointerDown(token, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(token, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
    expect(onBackgroundClick).not.toHaveBeenCalled();
  });
});
