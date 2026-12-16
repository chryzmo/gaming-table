import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import type { Rect } from './api.ts';
import { moveRect, resizeRect, roundRect, sameRect, type Corner } from './visibility.ts';

const corners: { corner: Corner; label: string }[] = [
  { corner: 'nw', label: 'top-left' },
  { corner: 'ne', label: 'top-right' },
  { corner: 'sw', label: 'bottom-left' },
  { corner: 'se', label: 'bottom-right' },
];

// Keyboard changes are sent this long after the last arrow key, as for tokens.
const keyCommitDelay = 400;
// Pointer travel (screen pixels) below which a press does nothing.
const dragThreshold = 3;

type Part = 'move' | Corner;

interface Drag {
  part: Part;
  pointerId: number;
  startX: number;
  startY: number;
  from: Rect;
  moved: boolean;
}

/**
 * The DM's view of the visible area: an outline with the rest of the map
 * dimmed, drawn on the map surface in map pixels. While editing, drag the
 * area to move it or a corner to resize it; the focused part also moves with
 * the arrow keys (Shift for larger steps). Only the final rectangle is sent.
 */
export function VisibilityFrame({
  area,
  mapWidth,
  mapHeight,
  scale,
  editing,
  onChange,
  onDone,
  onActivate,
  moveRef,
}: {
  area: Rect;
  mapWidth: number;
  mapHeight: number;
  /** Screen pixels per map pixel. */
  scale: number;
  editing: boolean;
  onChange: (r: Rect) => Promise<void>;
  /** Escape while editing. */
  onDone: () => void;
  /** A press on the area while it isn't being edited: it becomes active and that press drags it. */
  onActivate?: () => void;
  moveRef?: RefObject<HTMLButtonElement | null>;
}) {
  const map = { width: mapWidth, height: mapHeight };
  // The rectangle being dragged, or sent and not yet back from the server.
  const [local, setLocal] = useState<Rect | null>(null);
  // The area when the local rectangle was sent: any change from it settles.
  const [sentFrom, setSentFrom] = useState<Rect | null>(null);
  const drag = useRef<Drag | null>(null);
  const keyTimer = useRef<{ timer: ReturnType<typeof setTimeout>; send: () => void } | null>(null);

  // A keyboard change still waiting is sent rather than lost.
  useEffect(
    () => () => {
      const pending = keyTimer.current;
      if (!pending) return;
      clearTimeout(pending.timer);
      keyTimer.current = null;
      pending.send();
    },
    [],
  );

  if (sentFrom && !sameRect(sentFrom, area)) {
    setSentFrom(null);
    setLocal(null);
  }

  const shown = local ?? area;

  const commit = (r: Rect) => {
    const rounded = roundRect(r, map);
    if (sameRect(rounded, area)) {
      setLocal(null);
      return;
    }
    setLocal(rounded);
    setSentFrom(area);
    onChange(rounded).catch(() => {
      setSentFrom(null);
      setLocal(null);
    });
  };

  const apply = (part: Part, from: Rect, dx: number, dy: number) =>
    part === 'move' ? moveRect(from, dx, dy, map) : resizeRect(from, part, dx, dy, map);

  const partOf = (el: HTMLElement) => el.dataset.part as Part;

  const handlers = {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      const part = partOf(e.currentTarget);
      e.stopPropagation();
      if (!editing) onActivate?.();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = {
        part,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        from: shown,
        moved: false,
      };
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      const part = partOf(e.currentTarget);
      const d = drag.current;
      if (d?.part !== part || d.pointerId !== e.pointerId) return;
      e.stopPropagation();
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (!d.moved && Math.hypot(dx, dy) < dragThreshold) return;
      d.moved = true;
      setLocal(apply(part, d.from, dx / scale, dy / scale));
    },
    onPointerUp: (e: PointerEvent<HTMLButtonElement>) => {
      const part = partOf(e.currentTarget);
      const d = drag.current;
      if (d?.part !== part || d.pointerId !== e.pointerId) return;
      e.stopPropagation();
      drag.current = null;
      if (!d.moved) return;
      commit(apply(part, d.from, (e.clientX - d.startX) / scale, (e.clientY - d.startY) / scale));
    },
    onPointerCancel: (e: PointerEvent<HTMLButtonElement>) => {
      if (drag.current?.part === partOf(e.currentTarget)) {
        drag.current = null;
        setLocal(null);
      }
    },
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onDone();
        return;
      }
      // 10 (or 40) screen pixels at the current zoom.
      const step = (e.shiftKey ? 40 : 10) / scale;
      const delta: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      const dir = delta[e.key];
      if (!dir) return;
      e.preventDefault();
      e.stopPropagation();
      const next = apply(partOf(e.currentTarget), shown, dir[0], dir[1]);
      setLocal(next);
      if (keyTimer.current) clearTimeout(keyTimer.current.timer);
      const send = () => {
        commit(next);
      };
      keyTimer.current = {
        timer: setTimeout(() => {
          keyTimer.current = null;
          send();
        }, keyCommitDelay),
        send,
      };
    },
  };

  const style = {
    left: shown.x,
    top: shown.y,
    width: shown.width,
    height: shown.height,
    '--vis-spread': Math.max(mapWidth, mapHeight),
  } as CSSProperties;

  return (
    <div
      className="vis-frame"
      data-editing={editing || undefined}
      data-testid="visible-area"
      style={style}
    >
      <button
        ref={moveRef}
        type="button"
        className="vis-move"
        data-part="move"
        tabIndex={editing ? undefined : -1}
        aria-label={
          editing
            ? 'Visible area. Drag or use the arrow keys to move it.'
            : 'Edit the visible area. Press and drag to move it.'
        }
        {...handlers}
      />
      {editing &&
        corners.map(({ corner, label }) => (
          <button
            key={corner}
            type="button"
            className="vis-handle"
            data-part={corner}
            aria-label={`Resize the visible area from its ${label} corner`}
            {...handlers}
          />
        ))}
    </div>
  );
}
