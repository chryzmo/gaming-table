import { useCallback, useEffect, useRef, useState } from 'react';
import {
  isRecord,
  parseSceneMap,
  parseToken,
  parseVisibility,
  type Scene,
  type Token,
} from './api.ts';

/** Application WebSocket protocol version this client understands. */
export const protocolVersion = 3;

/** Close codes after which the client must not reconnect (see internal/session). */
export const closeRemoved = 4001;
export const closeCampaignDeleted = 4002;
export const closeUnauthorized = 4003;

export interface LiveParticipant {
  guestId: string;
  displayName: string;
}

/** One recipient's view of a campaign's live state. */
export interface LiveState {
  you: { role: 'dm' | 'guest'; guestId?: string; displayName?: string; admitted: boolean };
  session: { live: boolean; startedAt: string | null };
  /** Null when this participant is not admitted. */
  dmConnected: boolean | null;
  participants: LiveParticipant[];
  /** The battle map the DM shares; null when none, or when not admitted. */
  scene: SharedScene | null;
  /** The image the DM presents over the scene; null when none, or when not admitted. */
  presentation: Presentation | null;
  /** The live session's dice rolls this participant may see, oldest first. */
  rolls: Roll[];
}

export type RollAudience = 'public' | 'dm' | 'private';

/** One die of a roll; dropped dice don't count. */
export interface RolledDie {
  value: number;
  dropped: boolean;
}

/** A term of a rolled expression: dice when `sides` > 0, else the modifier `value`. */
export interface RolledTerm {
  sign: 1 | -1;
  count: number;
  sides: number;
  keep: number;
  keepLowest: boolean;
  value: number;
  dice: RolledDie[];
  total: number;
}

/** A dice roll, rolled by the server. */
export interface Roll {
  id: string;
  at: string;
  roller: { role: 'dm' | 'guest'; guestId?: string; displayName?: string };
  audience: RollAudience;
  /** Canonical form, e.g. "2d20kh1 + 5". */
  expression: string;
  terms: RolledTerm[];
  total: number;
}

const num = (v: unknown, fallback = 0): number | null =>
  v === undefined ? fallback : typeof v === 'number' && Number.isInteger(v) ? v : null;

function parseTerm(v: unknown): RolledTerm | null {
  if (!isRecord(v) || (v.sign !== 1 && v.sign !== -1)) return null;
  const count = num(v.count);
  const sides = num(v.sides);
  const keep = num(v.keep);
  const value = num(v.value);
  const total = num(v.total, NaN);
  const rawDice = v.dice ?? [];
  if (count === null || sides === null || keep === null || value === null || total === null) {
    return null;
  }
  if (Number.isNaN(total) || !Array.isArray(rawDice)) return null;
  const dice: RolledDie[] = [];
  for (const d of rawDice) {
    if (!isRecord(d) || typeof d.value !== 'number') return null;
    dice.push({ value: d.value, dropped: d.dropped === true });
  }
  return {
    sign: v.sign,
    count,
    sides,
    keep,
    keepLowest: v.keepLowest === true,
    value,
    dice,
    total,
  };
}

export function parseRoll(v: unknown): Roll | null {
  if (
    !isRecord(v) ||
    typeof v.id !== 'string' ||
    typeof v.at !== 'string' ||
    typeof v.expression !== 'string' ||
    typeof v.total !== 'number' ||
    (v.audience !== 'public' && v.audience !== 'dm' && v.audience !== 'private') ||
    !Array.isArray(v.terms) ||
    !isRecord(v.roller) ||
    (v.roller.role !== 'dm' && v.roller.role !== 'guest')
  ) {
    return null;
  }
  const terms = v.terms.map(parseTerm);
  if (terms.some((t) => t === null)) return null;
  const { roller } = v;
  return {
    id: v.id,
    at: v.at,
    roller: {
      role: roller.role === 'dm' ? 'dm' : 'guest',
      ...(typeof roller.guestId === 'string' ? { guestId: roller.guestId } : {}),
      ...(typeof roller.displayName === 'string' ? { displayName: roller.displayName } : {}),
    },
    audience: v.audience,
    expression: v.expression,
    terms: terms.filter((t): t is RolledTerm => t !== null),
    total: v.total,
  };
}

/** An image the DM shows everyone (its library name is not sent). */
export interface Presentation {
  assetId: string;
  width: number;
  height: number;
}

function parsePresentation(v: unknown): Presentation | null | undefined {
  if (v === null) return null;
  return isRecord(v) &&
    typeof v.assetId === 'string' &&
    typeof v.width === 'number' &&
    typeof v.height === 'number' &&
    v.width > 0 &&
    v.height > 0
    ? { assetId: v.assetId, width: v.width, height: v.height }
    : undefined;
}

/** The shared scene with its tokens (guests receive only visible ones). */
export interface SharedScene extends Scene {
  tokens: Token[];
}

export type LiveStatus =
  | 'connecting'
  | 'open'
  | 'reconnecting'
  /** Terminal states: */
  | 'removed'
  | 'deleted'
  | 'not-allowed';

export type LiveCommand =
  | 'startSession'
  | 'endSession'
  | 'getSnapshot'
  | 'shareScene'
  | 'stopSharing'
  | 'moveToken'
  | 'present'
  | 'stopPresenting'
  | 'roll';

/** Extra command fields: shareScene requires sceneId. */
export interface LiveCommandParams {
  sceneId?: string;
  /** present: the library image to show. */
  assetId?: string;
  /** moveToken: the token and its new centre in map pixels. */
  tokenId?: string;
  x?: number;
  y?: number;
  /** roll: the dice expression and who sees the result. */
  expression?: string;
  audience?: RollAudience;
}

export class LiveCommandError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'LiveCommandError';
    this.code = code;
  }
}

function parseParticipant(v: unknown): LiveParticipant | null {
  return isRecord(v) && typeof v.guestId === 'string' && typeof v.displayName === 'string'
    ? { guestId: v.guestId, displayName: v.displayName }
    : null;
}

/** Validates a server snapshot; returns null for anything unexpected. */
export function parseSnapshot(v: unknown): { rev: number; state: LiveState } | null {
  if (!isRecord(v) || v.type !== 'snapshot' || v.protocol !== protocolVersion) return null;
  if (typeof v.rev !== 'number' || !isRecord(v.state)) return null;
  const { you, session, dmConnected, participants, scene } = v.state;
  // Added without a protocol change: missing means none.
  const presentation = parsePresentation(v.state.presentation ?? null);
  if (presentation === undefined) return null;
  const rawRolls = v.state.rolls ?? [];
  if (!Array.isArray(rawRolls)) return null;
  const rolls = rawRolls.map(parseRoll);
  if (rolls.some((r) => r === null)) return null;
  if (
    !isRecord(you) ||
    (you.role !== 'dm' && you.role !== 'guest') ||
    typeof you.admitted !== 'boolean'
  ) {
    return null;
  }
  if (!isRecord(session) || typeof session.live !== 'boolean') return null;
  if (session.startedAt !== null && typeof session.startedAt !== 'string') return null;
  if (dmConnected !== null && typeof dmConnected !== 'boolean') return null;
  if (!Array.isArray(participants)) return null;
  const parsed = participants.map(parseParticipant);
  if (parsed.some((p) => p === null)) return null;
  let sharedScene: SharedScene | null = null;
  if (scene !== null) {
    if (
      !isRecord(scene) ||
      typeof scene.id !== 'string' ||
      typeof scene.name !== 'string' ||
      !Array.isArray(scene.tokens)
    ) {
      return null;
    }
    const map = parseSceneMap(scene.map);
    // Required in protocol 3: never fall back to showing the whole map.
    const visibility = parseVisibility(scene.visibility);
    const tokens = scene.tokens.map(parseToken);
    if (!map || visibility === undefined || tokens.some((t) => t === null)) return null;
    sharedScene = {
      id: scene.id,
      name: scene.name,
      map,
      visibility,
      tokens: tokens.filter((t): t is Token => t !== null),
    };
  }
  return {
    rev: v.rev,
    state: {
      you: {
        role: you.role,
        admitted: you.admitted,
        ...(typeof you.guestId === 'string' ? { guestId: you.guestId } : {}),
        ...(typeof you.displayName === 'string' ? { displayName: you.displayName } : {}),
      },
      session: { live: session.live, startedAt: session.startedAt },
      dmConnected,
      participants: parsed.filter((p): p is LiveParticipant => p !== null),
      scene: sharedScene,
      presentation,
      rolls: rolls.filter((r): r is Roll => r !== null),
    },
  };
}

export function liveURL(campaignId: string, location: Location = window.location): string {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${location.host}/api/campaigns/${encodeURIComponent(campaignId)}/live`;
}

/** Reconnect delays in ms; the last repeats. */
export const reconnectDelays = [500, 1000, 2000, 5000, 10000];

interface Pending {
  resolve: () => void;
  reject: (err: Error) => void;
}

export interface LiveSession {
  status: LiveStatus;
  state: LiveState | null;
  /** Sends a command; resolves on the server's result, rejects with LiveCommandError. */
  send: (type: LiveCommand, params?: LiveCommandParams) => Promise<void>;
}

/**
 * Connects to a campaign's live session and keeps the latest snapshot.
 * Reconnects with backoff after unexpected disconnections. Because a refused
 * handshake is indistinguishable from a network failure in the browser,
 * `checkAccess` (a REST call) runs before each reconnection; when it reports
 * false the connection stops for good.
 */
export function useLiveSession(
  campaignId: string,
  checkAccess: () => Promise<boolean>,
): LiveSession {
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [state, setState] = useState<LiveState | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const pendingRef = useRef(new Map<string, Pending>());
  const checkRef = useRef(checkAccess);
  const counterRef = useRef(0);

  useEffect(() => {
    checkRef.current = checkAccess;
  }, [checkAccess]);

  useEffect(() => {
    let stopped = false;
    let attempt = 0;
    let lastRev = -1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = pendingRef.current;

    const failPending = () => {
      for (const p of pending.values())
        p.reject(new LiveCommandError('disconnected', 'Connection lost.'));
      pending.clear();
    };

    const connect = () => {
      if (stopped) return;
      const socket = new WebSocket(liveURL(campaignId));
      socketRef.current = socket;
      lastRev = -1;

      socket.onopen = () => {
        attempt = 0;
      };
      socket.onmessage = (event: MessageEvent) => {
        if (typeof event.data !== 'string') return;
        let msg: unknown;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!isRecord(msg)) return;
        if (msg.type === 'snapshot') {
          const snap = parseSnapshot(msg);
          if (!snap) {
            // Unknown protocol or shape: stop rather than misrender.
            stopped = true;
            setStatus('not-allowed');
            socket.close();
            return;
          }
          if (snap.rev < lastRev) return;
          lastRev = snap.rev;
          setState(snap.state);
          setStatus('open');
          return;
        }
        if ((msg.type === 'result' || msg.type === 'error') && typeof msg.requestId === 'string') {
          const p = pending.get(msg.requestId);
          if (!p) return;
          pending.delete(msg.requestId);
          if (msg.type === 'result') p.resolve();
          else
            p.reject(
              new LiveCommandError(
                typeof msg.code === 'string' ? msg.code : 'error',
                typeof msg.message === 'string' ? msg.message : 'Request failed.',
              ),
            );
        }
      };
      socket.onclose = (event: CloseEvent) => {
        if (socketRef.current === socket) socketRef.current = null;
        failPending();
        if (stopped) return;
        if (event.code === closeRemoved) {
          setStatus('removed');
          return;
        }
        if (event.code === closeCampaignDeleted) {
          setStatus('deleted');
          return;
        }
        if (event.code === closeUnauthorized) {
          setStatus('not-allowed');
          return;
        }
        scheduleReconnect();
      };
    };

    const scheduleReconnect = () => {
      setStatus('reconnecting');
      const delay = reconnectDelays[Math.min(attempt, reconnectDelays.length - 1)] ?? 10000;
      attempt++;
      timer = setTimeout(() => {
        checkRef.current().then(
          (allowed) => {
            if (stopped) return;
            if (allowed) connect();
            else setStatus('not-allowed');
          },
          // Server unreachable: keep trying.
          () => {
            if (!stopped) scheduleReconnect();
          },
        );
      }, delay);
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      failPending();
      socketRef.current?.close(1000);
      socketRef.current = null;
    };
  }, [campaignId]);

  const send = useCallback((type: LiveCommand, params?: LiveCommandParams) => {
    const socket = socketRef.current;
    if (socket?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new LiveCommandError('disconnected', 'Not connected.'));
    }
    counterRef.current++;
    const requestId = `r${String(counterRef.current)}`;
    return new Promise<void>((resolve, reject) => {
      pendingRef.current.set(requestId, { resolve, reject });
      socket.send(JSON.stringify({ type, requestId, ...params }));
    });
  }, []);

  return { status, state, send };
}
