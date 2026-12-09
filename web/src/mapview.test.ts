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

  it('fits, zooms and pans within a visible area', () => {
    const area = { x: 1200, y: 600, width: 400, height: 200 };
    const v = fitView(area, box);
    expect(v.scale).toBe(2.5);
    // The area is centred: its top-left corner lands at (0, 250).
    expect(area.x * v.scale + v.x).toBeCloseTo(0);
    expect(area.y * v.scale + v.y).toBeCloseTo(250);
    // Zoom limits follow the area, not the whole map.
    expect(scaleLimits(area, box)).toEqual({ min: 1.25, max: 5 });
    // Panning far away still keeps part of the area on screen.
    const far = clampView({ ...v, x: 99999, y: -99999 }, area, box);
    const left = area.x * far.scale + far.x;
    const top = area.y * far.scale + far.y;
    expect(left).toBeLessThanOrEqual(750);
    expect(top + area.height * far.scale).toBeGreaterThanOrEqual(125);
  });
});
