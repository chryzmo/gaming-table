import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';

/** Placement of the map: screen = map * scale + (x, y), in CSS pixels. */
export interface View {
  scale: number;
  x: number;
  y: number;
}

interface Size {
  width: number;
  height: number;
}

/**
 * The part of the map a viewer is confined to, in map pixels: the whole map
 * (x and y omitted) or, for players, the visible area.
 */
export type Area = Size & { x?: number; y?: number };

/** The view that shows the whole area, centred. */
export function fitView(area: Area, box: Size): View {
  if (box.width <= 0 || box.height <= 0) return { scale: 1, x: 0, y: 0 };
  const scale = Math.min(box.width / area.width, box.height / area.height);
  return {
    scale,
    x: (box.width - area.width * scale) / 2 - (area.x ?? 0) * scale,
    y: (box.height - area.height * scale) / 2 - (area.y ?? 0) * scale,
  };
}

/** Zoom limits: from half the fitted size up to 4× the image's pixels. */
export function scaleLimits(area: Area, box: Size): { min: number; max: number } {
  const fit = fitView(area, box).scale;
  return { min: fit / 2, max: Math.max(4, fit * 2) };
}

/** Keeps at least a quarter of the area's shorter visible side on screen. */
export function clampView(v: View, area: Area, box: Size): View {
  const w = area.width * v.scale;
  const h = area.height * v.scale;
  const keepX = Math.min(w, box.width) / 4;
  const keepY = Math.min(h, box.height) / 4;
  // Where the area's top-left corner is on screen.
  const ox = (area.x ?? 0) * v.scale;
  const oy = (area.y ?? 0) * v.scale;
  return {
    scale: v.scale,
    x: Math.min(box.width - keepX, Math.max(keepX - w, v.x + ox)) - ox,
    y: Math.min(box.height - keepY, Math.max(keepY - h, v.y + oy)) - oy,
  };
}

/** Zooms by factor around a point of the box, keeping that point fixed. */
export function zoomAt(
  v: View,
  factor: number,
  px: number,
  py: number,
  area: Area,
  box: Size,
): View {
  const { min, max } = scaleLimits(area, box);
  const scale = Math.min(max, Math.max(min, v.scale * factor));
  const k = scale / v.scale;
  return clampView({ scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k }, area, box);
}

type Load = 'loading' | 'loaded' | 'failed';

/** What a parent may ask the map. */
export interface MapViewHandle {
  /** The map point at the centre of the screen, clamped to the map. */
  centre: () => { x: number; y: number };
  /** The part of the map on screen, clamped to the map. */
  onScreen: () => { x: number; y: number; width: number; height: number };
}

/**
 * Shows a map image that each person pans and zooms on their own screen:
 * drag or arrow keys to pan, the wheel, pinch, +/− or the buttons to zoom,
 * and 0 or "Fit" to see it all. With a visible area, only that part of the
 * image is drawn and the view stays on it (D45: concealment only).
 */
export function MapView({
  src,
  width,
  height,
  label,
  visibleArea = null,
  children,
  viewRef,
  onBackgroundClick,
}: {
  src: string;
  width: number;
  height: number;
  /** Accessible name, e.g. the scene's name. */
  label: string;
  /** For players: the only part of the map shown, or null for all of it. */
  visibleArea?: { x: number; y: number; width: number; height: number } | null;
  /**
   * Content on the map (tokens), positioned in map pixels. It receives the
   * current scale (screen pixels per map pixel).
   */
  children?: (scale: number) => ReactNode;
  viewRef?: RefObject<MapViewHandle | null>;
  /** A click (not a pan or pinch) on the map itself, not on its content. */
  onBackgroundClick?: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });
  // Null means fitted: until the person pans or zooms, the map refits
  // whenever the box resizes.
  const [view, setView] = useState<View | null>(null);
  const [load, setLoad] = useState<Load>('loading');
  const helpId = useId();
  const map = { width, height };
  // The part of the map this viewer is confined to.
  const area: Area = visibleArea ?? map;

  // A different image starts fitted again.
  const [shown, setShown] = useState({ src, width, height });
  if (shown.src !== src || shown.width !== width || shown.height !== height) {
    setShown({ src, width, height });
    setView(null);
    setLoad('loading');
  }

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => {
      setBox({ width: el.clientWidth, height: el.clientHeight });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  // A view chosen before the area changed is kept, but brought back to it.
  const current: View | null =
    box.width > 0 ? (view ? clampView(view, area, box) : fitView(area, box)) : null;

  useImperativeHandle(viewRef, () => ({
    centre: () => {
      if (!current) return { x: width / 2, y: height / 2 };
      const x = (box.width / 2 - current.x) / current.scale;
      const y = (box.height / 2 - current.y) / current.scale;
      return { x: Math.min(width, Math.max(0, x)), y: Math.min(height, Math.max(0, y)) };
    },
    onScreen: () => {
      if (!current) return { x: 0, y: 0, width, height };
      const left = Math.max(0, -current.x / current.scale);
      const top = Math.max(0, -current.y / current.scale);
      const right = Math.min(width, (box.width - current.x) / current.scale);
      const bottom = Math.min(height, (box.height - current.y) / current.scale);
      return right > left && bottom > top
        ? { x: left, y: top, width: right - left, height: bottom - top }
        : { x: 0, y: 0, width, height };
    },
  }));

  const ax = visibleArea?.x ?? 0;
  const ay = visibleArea?.y ?? 0;
  const aw = visibleArea?.width ?? width;
  const ah = visibleArea?.height ?? height;
  const update = useCallback(
    (fn: (v: View) => View) => {
      if (box.width <= 0) return;
      const a = { x: ax, y: ay, width: aw, height: ah };
      setView((v) => fn(v ? clampView(v, a, box) : fitView(a, box)));
    },
    [box, ax, ay, aw, ah],
  );

  // The wheel needs a non-passive listener to stop the page scrolling.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
      update((v) =>
        zoomAt(
          v,
          factor,
          e.clientX - r.left,
          e.clientY - r.top,
          { x: ax, y: ay, width: aw, height: ah },
          box,
        ),
      );
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
    };
  }, [update, ax, ay, aw, ah, box]);

  // Pointers: one drags, two pinch.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  // A press that hasn't travelled (or been joined by a second pointer) is a click.
  const press = useRef<{ id: number; x: number; y: number; click: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    press.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      click: pointers.current.size === 0,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const ps = pointers.current;
    const prev = ps.get(e.pointerId);
    if (!prev) return;
    const p = press.current;
    if (p?.click && Math.hypot(e.clientX - p.x, e.clientY - p.y) >= 3) p.click = false;
    if (ps.size > 1 && p) p.click = false;
    const el = boxRef.current;
    if (!el) return;
    if (ps.size === 1) {
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      ps.set(e.pointerId, { x: e.clientX, y: e.clientY });
      update((v) => clampView({ ...v, x: v.x + dx, y: v.y + dy }, area, box));
      return;
    }
    const others = [...ps.entries()].filter(([id]) => id !== e.pointerId);
    const other = others[0]?.[1];
    if (!other) return;
    const before = Math.hypot(prev.x - other.x, prev.y - other.y);
    const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
    ps.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (before < 1) return;
    const r = el.getBoundingClientRect();
    const mx = (e.clientX + other.x) / 2 - r.left;
    const my = (e.clientY + other.y) / 2 - r.top;
    update((v) => zoomAt(v, after / before, mx, my, area, box));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    const p = press.current;
    if (p?.id !== e.pointerId) return;
    press.current = null;
    if (e.type === 'pointerup' && p.click) onBackgroundClick?.();
  };

  const zoomCentre = (factor: number) => {
    update((v) => zoomAt(v, factor, box.width / 2, box.height / 2, area, box));
  };
  const fit = () => {
    setView(null);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const step = Math.max(40, Math.min(box.width, box.height) / 8);
    const pan = (dx: number, dy: number) => {
      update((v) => clampView({ ...v, x: v.x + dx, y: v.y + dy }, area, box));
    };
    switch (e.key) {
      case 'ArrowLeft':
        pan(step, 0);
        break;
      case 'ArrowRight':
        pan(-step, 0);
        break;
      case 'ArrowUp':
        pan(0, step);
        break;
      case 'ArrowDown':
        pan(0, -step);
        break;
      case '+':
      case '=':
        zoomCentre(1.25);
        break;
      case '-':
      case '_':
        zoomCentre(0.8);
        break;
      case '0':
        fit();
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  return (
    <div className="map-view">
      <div
        ref={boxRef}
        className="map-viewport"
        tabIndex={0}
        role="group"
        aria-roledescription="map"
        aria-label={label}
        aria-describedby={helpId}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div
          className="map-surface"
          style={{
            width,
            height,
            // Lets content keep a constant on-screen size, e.g. outlines.
            ['--map-scale' as string]: current?.scale ?? 1,
            // Until the box is measured the image loads unseen.
            ...(current
              ? {
                  transform: `translate(${String(current.x)}px, ${String(current.y)}px) scale(${String(current.scale)})`,
                }
              : { opacity: 0 }),
          }}
        >
          <img
            src={src}
            alt=""
            width={width}
            height={height}
            draggable={false}
            style={
              visibleArea
                ? {
                    // In the image's own pixels, before the view's transform.
                    clipPath: `inset(${String(visibleArea.y)}px ${String(width - visibleArea.x - visibleArea.width)}px ${String(height - visibleArea.y - visibleArea.height)}px ${String(visibleArea.x)}px)`,
                  }
                : undefined
            }
            onLoad={() => {
              setLoad('loaded');
            }}
            onError={() => {
              setLoad('failed');
            }}
          />
          {children?.(current?.scale ?? 1)}
        </div>
        {load !== 'loaded' && (
          <p className="map-status" role={load === 'failed' ? 'alert' : 'status'}>
            {load === 'failed' ? 'The map couldn’t be loaded.' : 'Loading map…'}
          </p>
        )}
      </div>
      <p id={helpId} className="visually-hidden">
        Drag or use the arrow keys to move around. Scroll, pinch or press plus and minus to zoom;
        press 0 to see {visibleArea ? 'all you can see' : 'the whole map'}.
      </p>
      <div className="map-zoom" role="group" aria-label="Zoom">
        <button
          type="button"
          className="map-zoom-button"
          aria-label="Zoom in"
          title="Zoom in"
          onClick={() => {
            zoomCentre(1.25);
          }}
        >
          +
        </button>
        <button
          type="button"
          className="map-zoom-button"
          aria-label="Zoom out"
          title="Zoom out"
          onClick={() => {
            zoomCentre(0.8);
          }}
        >
          −
        </button>
        <button
          type="button"
          className="map-zoom-button fit"
          title={visibleArea ? 'Show all you can see' : 'Show the whole map'}
          onClick={fit}
        >
          Fit
        </button>
      </div>
    </div>
  );
}
