import { describe, expect, it } from 'vitest';
import { clampView, fitView, scaleLimits, zoomAt } from './MapView.tsx';

const map = { width: 2000, height: 1000 };
const box = { width: 1000, height: 1000 };

describe('map view geometry', () => {
  it('fits the whole map, centred', () => {
    expect(fitView(map, box)).toEqual({ scale: 0.5, x: 0, y: 250 });
    expect(fitView({ width: 100, height: 400 }, box)).toEqual({ scale: 2.5, x: 375, y: 0 });
  });

  it('zooms around the pointer, keeping that map point under it', () => {
    const v = fitView(map, box);
    const px = 300;
    const py = 400;
    const before = { x: (px - v.x) / v.scale, y: (py - v.y) / v.scale };
    const z = zoomAt(v, 2, px, py, map, box);
    expect(z.scale).toBe(1);
    expect((px - z.x) / z.scale).toBeCloseTo(before.x);
    expect((py - z.y) / z.scale).toBeCloseTo(before.y);
  });

  it('limits zoom between half the fitted size and 4× the pixels', () => {
    const { min, max } = scaleLimits(map, box);
    let v = fitView(map, box);
    for (let i = 0; i < 50; i++) v = zoomAt(v, 2, 500, 500, map, box);
    expect(v.scale).toBe(max);
    expect(max).toBe(4);
    for (let i = 0; i < 50; i++) v = zoomAt(v, 0.5, 500, 500, map, box);
    expect(v.scale).toBe(min);
    expect(min).toBe(0.25);
  });

  it('never lets the map leave the screen entirely', () => {
    const v = { scale: 1, x: 0, y: 0 };
    const far = clampView({ ...v, x: -99999, y: 99999 }, map, box);
    // At least a quarter of the visible extent stays on screen.
    expect(far.x + map.width).toBeGreaterThanOrEqual(250);
    expect(far.y).toBeLessThanOrEqual(750);
  });
});
