import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { campaignAssetFileURL, tokenArtURL, type Rect, type Token } from './api.ts';

/** Up to two initials of a token label, e.g. "Goblin Archer" → "GA". */
export function tokenInitials(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean);
  const first = Array.from(words[0] ?? '')[0] ?? '';
  const second = words.length > 1 ? (Array.from(words[words.length - 1] ?? '')[0] ?? '') : '';
  return (first + second).toUpperCase();
}

/** Clamps a centre to a rectangle (the map, or for players the visible area), as the server requires. */
export function clampTo(x: number, y: number, r: Rect) {
  return {
    x: Math.min(r.x + r.width, Math.max(r.x, x)),
    y: Math.min(r.y + r.height, Math.max(r.y, y)),
  };
}

// Pointer travel (screen pixels) below which a press is a click, not a drag.
const dragThreshold = 4;
// Keyboard moves are sent this long after the last arrow key, so holding a
// key sends one move rather than exceeding the message rate.
const keyCommitDelay = 400;

interface Drag {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  fromX: number;
  fromY: number;
  moved: boolean;
}

/**
 * The tokens of a scene, drawn on the map surface in map pixels. Anyone may
 * drag a token (or focus it and use the arrow keys); only the final position
 * is sent. The local position is kept until the server's state arrives, or
 * dropped if the move is rejected.
 */
export function TokenLayer({
  campaignId,
  tokens,
  mapWidth,
  mapHeight,
  bounds = null,
  scale,
  onMove,
  selectedId = null,
  onSelect,
}: {
  campaignId: string;
  tokens: Token[];
  mapWidth: number;
  mapHeight: number;
  /** Where tokens may be moved, if not the whole map: the players' visible area. */
  bounds?: Rect | null;
  /** Screen pixels per map pixel. */
  scale: number;
  onMove: (id: string, x: number, y: number) => Promise<void>;
  selectedId?: string | null;
  /** Called on a click (not a drag); the DM selects tokens to edit them. */
  onSelect?: (id: string | null) => void;
}) {
  // Local positions of tokens being dragged or awaiting the server.
  const [local, setLocal] = useState<Record<string, { x: number; y: number }>>({});
  const drag = useRef<Drag | null>(null);
  const area = bounds ?? { x: 0, y: 0, width: mapWidth, height: mapHeight };
  const keyTimer = useRef<{
    id: string;
    timer: ReturnType<typeof setTimeout>;
    send: () => void;
  } | null>(null);

  // A keyboard move still waiting to be sent is sent now rather than lost,
  // e.g. when the DM shows the scene to players straight after it.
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

  const settle = (id: string) => {
    setLocal((l) => Object.fromEntries(Object.entries(l).filter(([k]) => k !== id)));
  };

  const commit = (id: string, x: number, y: number) => {
    onMove(id, x, y).then(
      () => {
        settle(id);
      },
      () => {
        settle(id);
      },
    );
  };

  return (
    <ul className="token-layer" aria-label="Tokens">
      {tokens.map((t) => {
        const pos = local[t.id] ?? t;
        const style = {
          left: pos.x - t.size / 2,
          top: pos.y - t.size / 2,
          width: t.size,
          height: t.size,
          '--token-size': t.size,
        } as CSSProperties;
        return (
          <li
            key={t.id}
            className="token"
            data-color={t.color}
            data-hidden={t.hidden || undefined}
            data-selected={selectedId === t.id || undefined}
            data-dragging={local[t.id] !== undefined || undefined}
            style={style}
          >
            <button
              type="button"
              className="token-button"
              aria-label={t.hidden ? `${t.label} (hidden from players)` : t.label}
              aria-pressed={onSelect ? selectedId === t.id : undefined}
              title={t.label}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = {
                  id: t.id,
                  pointerId: e.pointerId,
                  startX: e.clientX,
                  startY: e.clientY,
                  fromX: pos.x,
                  fromY: pos.y,
                  moved: false,
                };
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (d?.id !== t.id || d.pointerId !== e.pointerId) return;
                e.stopPropagation();
                const dx = e.clientX - d.startX;
                const dy = e.clientY - d.startY;
                if (!d.moved && Math.hypot(dx, dy) < dragThreshold) return;
                d.moved = true;
                const p = clampTo(d.fromX + dx / scale, d.fromY + dy / scale, area);
                setLocal((l) => ({ ...l, [t.id]: p }));
              }}
              onPointerUp={(e) => {
                const d = drag.current;
                if (d?.id !== t.id || d.pointerId !== e.pointerId) return;
                e.stopPropagation();
                drag.current = null;
                if (!d.moved) {
                  onSelect?.(selectedId === t.id ? null : t.id);
                  return;
                }
                const p = clampTo(
                  d.fromX + (e.clientX - d.startX) / scale,
                  d.fromY + (e.clientY - d.startY) / scale,
                  area,
                );
                setLocal((l) => ({ ...l, [t.id]: p }));
                commit(t.id, p.x, p.y);
              }}
              onPointerCancel={() => {
                if (drag.current?.id === t.id) {
                  drag.current = null;
                  settle(t.id);
                }
              }}
              onClick={(e) => {
                // Keyboard activation (Enter/Space) selects; pointer clicks
                // were handled on pointer up.
                if (e.detail === 0) onSelect?.(selectedId === t.id ? null : t.id);
              }}
              onKeyDown={(e) => {
                const step = Math.max(t.size / 2, 8 / scale) * (e.shiftKey ? 4 : 1);
                const delta: Record<string, [number, number]> = {
                  ArrowLeft: [-step, 0],
                  ArrowRight: [step, 0],
                  ArrowUp: [0, -step],
                  ArrowDown: [0, step],
                };
                const dir = delta[e.key];
                if (!dir) {
                  if (e.key === 'Escape' && selectedId === t.id && onSelect) {
                    e.stopPropagation();
                    onSelect(null);
                  }
                  return;
                }
                e.preventDefault();
                e.stopPropagation();
                const p = clampTo(pos.x + dir[0], pos.y + dir[1], area);
                setLocal((l) => ({ ...l, [t.id]: p }));
                if (keyTimer.current) clearTimeout(keyTimer.current.timer);
                const send = () => {
                  commit(t.id, p.x, p.y);
                };
                keyTimer.current = {
                  id: t.id,
                  timer: setTimeout(() => {
                    keyTimer.current = null;
                    send();
                  }, keyCommitDelay),
                  send,
                };
              }}
            >
              {t.assetId ? (
                <img src={campaignAssetFileURL(campaignId, t.assetId)} alt="" draggable={false} />
              ) : t.art ? (
                <TokenArtImage art={t.art} />
              ) : (
                <span className="token-initials" aria-hidden="true">
                  {tokenInitials(t.label)}
                </span>
              )}
            </button>
            <span className="token-name" aria-hidden="true">
              {t.label}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** A starter silhouette, tinted by CSS (a mask over a pale fill). */
export function TokenArtImage({ art }: { art: NonNullable<Token['art']> }) {
  return (
    <span
      className="token-art"
      data-art={art}
      aria-hidden="true"
      style={{ maskImage: `url(${tokenArtURL(art)})` }}
    />
  );
}
