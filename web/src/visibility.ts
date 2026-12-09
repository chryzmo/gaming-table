import type { Rect } from './api.ts';

interface Size {
  width: number;
  height: number;
}

/** A corner of the visible area, by compass direction. */
export type Corner = 'nw' | 'ne' | 'sw' | 'se';

/** The smallest side the editor allows, in map pixels (the server allows 1). */
export function minSide(map: Size): number {
  return Math.max(1, Math.min(32, map.width, map.height));
}

/** Moves the area by (dx, dy), keeping it on the map. */
export function moveRect(r: Rect, dx: number, dy: number, map: Size): Rect {
  return {
    ...r,
    x: Math.min(map.width - r.width, Math.max(0, r.x + dx)),
    y: Math.min(map.height - r.height, Math.max(0, r.y + dy)),
  };
}

/** Moves one corner by (dx, dy); the opposite corner stays put. */
export function resizeRect(r: Rect, corner: Corner, dx: number, dy: number, map: Size): Rect {
  const min = minSide(map);
  let left = r.x;
  let top = r.y;
  let right = r.x + r.width;
  let bottom = r.y + r.height;
  if (corner === 'nw' || corner === 'sw') left = Math.min(right - min, Math.max(0, left + dx));
  else right = Math.max(left + min, Math.min(map.width, right + dx));
  if (corner === 'nw' || corner === 'ne') top = Math.min(bottom - min, Math.max(0, top + dy));
  else bottom = Math.max(top + min, Math.min(map.height, bottom + dy));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Rounds to whole map pixels, staying on the map and at least 1 pixel each way. */
export function roundRect(r: Rect, map: Size): Rect {
  const left = Math.min(map.width - 1, Math.max(0, Math.round(r.x)));
  const top = Math.min(map.height - 1, Math.max(0, Math.round(r.y)));
  const right = Math.max(left + 1, Math.min(map.width, Math.round(r.x + r.width)));
  const bottom = Math.max(top + 1, Math.min(map.height, Math.round(r.y + r.height)));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** A first area: the middle half of the given region (e.g. what the DM is looking at). */
export function initialRect(region: Rect, map: Size): Rect {
  const width = Math.max(minSide(map), region.width / 2);
  const height = Math.max(minSide(map), region.height / 2);
  return roundRect(
    moveRect(
      {
        x: region.x + (region.width - width) / 2,
        y: region.y + (region.height - height) / 2,
        width: Math.min(width, map.width),
        height: Math.min(height, map.height),
      },
      0,
      0,
      map,
    ),
    map,
  );
}

export function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
