import { describe, expect, it } from 'vitest';
import { initialRect, minSide, moveRect, resizeRect, roundRect, sameRect } from './visibility.ts';

const map = { width: 1000, height: 600 };
const r = { x: 100, y: 100, width: 300, height: 200 };

describe('visible area editing', () => {
  it('moves within the map', () => {
    expect(moveRect(r, 50, -20, map)).toEqual({ ...r, x: 150, y: 80 });
    expect(moveRect(r, -500, 9999, map)).toEqual({ ...r, x: 0, y: 400 });
  });

  it('resizes from a corner, keeping the opposite corner fixed', () => {
    expect(resizeRect(r, 'se', 50, 20, map)).toEqual({ x: 100, y: 100, width: 350, height: 220 });
    expect(resizeRect(r, 'nw', -50, -20, map)).toEqual({ x: 50, y: 80, width: 350, height: 220 });
    expect(resizeRect(r, 'ne', 10, 10, map)).toEqual({ x: 100, y: 110, width: 310, height: 190 });
    expect(resizeRect(r, 'sw', 10, 10, map)).toEqual({ x: 110, y: 100, width: 290, height: 210 });
  });

  it('stops at the map edges and at the smallest size', () => {
    expect(resizeRect(r, 'se', 9999, 9999, map)).toEqual({
      x: 100,
      y: 100,
      width: 900,
      height: 500,
    });
    expect(resizeRect(r, 'nw', -9999, -9999, map)).toEqual({ x: 0, y: 0, width: 400, height: 300 });
    const tiny = resizeRect(r, 'se', -9999, -9999, map);
    expect(tiny.width).toBe(minSide(map));
    expect(tiny.height).toBe(minSide(map));
    // Dragging a corner past the opposite one does not flip the area.
    expect(resizeRect(r, 'nw', 9999, 9999, map)).toEqual({
      x: 400 - minSide(map),
      y: 300 - minSide(map),
      width: minSide(map),
      height: minSide(map),
    });
  });

  it('keeps tiny maps editable', () => {
    expect(minSide({ width: 10, height: 4 })).toBe(4);
    expect(minSide({ width: 1, height: 1 })).toBe(1);
  });

  it('rounds to whole pixels the server accepts', () => {
    expect(roundRect({ x: 10.4, y: 0.6, width: 100.3, height: 50.2 }, map)).toEqual({
      x: 10,
      y: 1,
      width: 101,
      height: 50,
    });
    expect(roundRect({ x: 999.8, y: 599.9, width: 0.1, height: 0.1 }, map)).toEqual({
      x: 999,
      y: 599,
      width: 1,
      height: 1,
    });
  });

  it('starts with the middle half of what the DM is looking at', () => {
    expect(initialRect({ x: 0, y: 0, width: 1000, height: 600 }, map)).toEqual({
      x: 250,
      y: 150,
      width: 500,
      height: 300,
    });
    expect(initialRect({ x: 900, y: 500, width: 100, height: 100 }, map)).toEqual({
      x: 925,
      y: 525,
      width: 50,
      height: 50,
    });
  });

  it('compares areas', () => {
    expect(sameRect(r, { ...r })).toBe(true);
    expect(sameRect(r, { ...r, x: 1 })).toBe(false);
    expect(sameRect(null, null)).toBe(true);
    expect(sameRect(r, null)).toBe(false);
  });
});
