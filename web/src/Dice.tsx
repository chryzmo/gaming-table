import { useEffect, useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { CloseIcon, DiceIcon } from './icons.tsx';
import {
  LiveCommandError,
  type LiveSession,
  type LiveState,
  type Roll,
  type RollAudience,
} from './live.ts';

/** The dice on the tray's quick buttons. */
export const quickDice = [4, 6, 8, 10, 12, 20, 100] as const;

/**
 * Adds one die with `sides` to an expression: "1d20" for an empty one, one
 * more of a plain term already there ("1d6" → "2d6"), otherwise "+ 1dS".
 */
export function addDie(expression: string, sides: number): string {
  const text = expression.trim();
  if (text === '') return `1d${String(sides)}`;
  const s = sides === 100 ? '(?:100|%)' : String(sides);
  // A plain, added term: at the start or after "+", not followed by more
  // digits or a keep.
  const m = new RegExp(`(^|\\+\\s*)(\\d*)\\s*d\\s*${s}(?![\\d%kK])`, 'i').exec(text);
  if (m) {
    const count = (m[2] ? Number(m[2]) : 1) + 1;
    return `${text.slice(0, m.index)}${m[1] ?? ''}${String(count)}d${String(sides)}${text.slice(m.index + m[0].length)}`;
  }
  return `${text} + 1d${String(sides)}`;
}

/** Whether `you` rolled `roll` (any of your connections). */
export function isMine(roll: Roll, you: LiveState['you']): boolean {
  return roll.roller.role === 'dm'
    ? you.role === 'dm'
    : you.role === 'guest' && roll.roller.guestId === you.guestId;
}

export function rollerName(roll: Roll, you: LiveState['you']): string {
  if (isMine(roll, you)) return 'You';
  if (roll.roller.role === 'dm') return 'Game master';
  return roll.roller.displayName ?? 'A player';
}

/** Who else sees a roll, for rolls not shown to everyone. */
export function audienceLabel(roll: Roll, you: LiveState['you']): string | null {
  switch (roll.audience) {
    case 'public':
      return null;
    case 'private':
      return 'Only you';
    case 'dm':
      return isMine(roll, you) ? 'You and the game master' : 'Only you and them';
  }
}

/** A plain sentence describing a roll, for screen readers and notices. */
export function describeRoll(roll: Roll, you: LiveState['you']): string {
  return `${rollerName(roll, you)} rolled ${roll.expression}: ${String(roll.total)}`;
}

function rollError(err: unknown): string {
  if (err instanceof LiveCommandError) {
    switch (err.code) {
      case 'invalid_expression':
        return `Check the dice: ${err.message.replace(/^invalid dice expression: /, '')}.`;
      case 'rate_limited':
        return 'Too many rolls. Wait a moment.';
      case 'not_live':
        return 'Dice can be rolled once the session has started.';
      case 'disconnected':
        return 'Not connected. Try again in a moment.';
    }
  }
  return 'The roll didn’t go through. Try again.';
}

function Breakdown({ roll }: { roll: Roll }) {
  return (
    <span className="roll-breakdown">
      {roll.terms.map((t, i) => {
        const sign = i > 0 ? (t.sign < 0 ? ' − ' : ' + ') : t.sign < 0 ? '−' : '';
        if (t.sides === 0) {
          return (
            <span key={i}>
              {sign}
              {t.value}
            </span>
          );
        }
        return (
          <span key={i}>
            {sign}
            <span className="roll-dice">
              {t.dice.map((d, j) => (
                <span key={j} className="die" data-dropped={d.dropped}>
                  {d.value}
                  {d.dropped && <span className="visually-hidden"> (dropped)</span>}
                </span>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}

/**
 * The dice tray, docked beside the call: quick dice, an expression, who sees
 * the result, and the session's rolls this participant may see. The server
 * rolls; nothing here decides a result.
 */
export function DiceTray({
  rolls,
  you,
  onRoll,
  onClose,
}: {
  rolls: Roll[];
  you: LiveState['you'];
  onRoll: (expression: string, audience: RollAudience) => Promise<void>;
  onClose: () => void;
}) {
  const [expression, setExpression] = useState('');
  const [audience, setAudience] = useState<RollAudience>('public');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const inputId = useId();
  const choices: [RollAudience, string][] =
    you.role === 'dm'
      ? [
          ['public', 'Everyone'],
          ['private', 'Only me'],
        ]
      : [
          ['public', 'Everyone'],
          ['dm', 'Me and the game master'],
          ['private', 'Only me'],
        ];

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function roll(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (expression.trim() === '' || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onRoll(expression, audience);
    } catch (err) {
      setError(rollError(err));
    } finally {
      setBusy(false);
      // The Roll button was disabled meanwhile, which drops focus; the
      // expression is where the next roll starts.
      inputRef.current?.focus();
    }
  }

  const newestFirst = [...rolls].reverse();
  return (
    <aside
      className="dice-tray"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="dice-tray-header">
        <h2 id={titleId}>Dice</h2>
        <button
          type="button"
          className="ghost icon-button"
          aria-label="Close dice"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      <form className="dice-form stack-tight" onSubmit={(e) => void roll(e)} noValidate>
        <div className="dice-quick" role="group" aria-label="Add a die">
          {quickDice.map((sides) => (
            <button
              key={sides}
              type="button"
              className="secondary"
              aria-label={`Add a d${String(sides)}`}
              onClick={() => {
                setExpression((x) => addDie(x, sides));
                setError(null);
                inputRef.current?.focus();
              }}
            >
              d{sides}
            </button>
          ))}
        </div>
        <label htmlFor={inputId}>Dice to roll</label>
        <div className="dice-input-row">
          <input
            ref={inputRef}
            id={inputId}
            value={expression}
            maxLength={100}
            autoComplete="off"
            spellCheck={false}
            placeholder="e.g. 2d20kh1 + 5"
            aria-describedby={`${inputId}-hint`}
            onChange={(e) => {
              setExpression(e.target.value);
              setError(null);
            }}
          />
          {expression !== '' && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setExpression('');
                setError(null);
                inputRef.current?.focus();
              }}
            >
              Clear
            </button>
          )}
        </div>
        <p id={`${inputId}-hint`} className="hint">
          Add modifiers like + 3. Keep the highest or lowest with kh or kl, e.g. 4d6kh3.
        </p>
        <fieldset className="size-choice dice-audience">
          <legend>Who sees the result</legend>
          {choices.map(([value, label]) => (
            <label key={value} className="radio-label">
              <input
                type="radio"
                name="audience"
                value={value}
                checked={audience === value}
                onChange={() => {
                  setAudience(value);
                }}
              />
              {label}
            </label>
          ))}
        </fieldset>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button type="submit" className="primary" disabled={busy || expression.trim() === ''}>
          {busy ? 'Rolling…' : 'Roll'}
        </button>
      </form>
      {newestFirst.length === 0 ? (
        <p className="hint dice-empty">No rolls yet this session.</p>
      ) : (
        <ol className="roll-list" aria-label="Rolls">
          {newestFirst.map((r) => {
            const who = audienceLabel(r, you);
            return (
              <li
                key={r.id}
                className="roll"
                data-mine={isMine(r, you)}
                aria-label={describeRoll(r, you)}
              >
                <div className="roll-head">
                  <span className="roll-who">{rollerName(r, you)}</span>
                  {who && <span className="roll-audience">{who}</span>}
                </div>
                <div className="roll-body">
                  <span className="roll-total">
                    <DiceIcon />
                    {r.total}
                  </span>
                  <span className="roll-detail">
                    <span className="roll-expression">{r.expression}</span>
                    <Breakdown roll={r} />
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </aside>
  );
}

/**
 * Tracks rolls by others that arrived while the tray was closed: `unseen`
 * marks the Dice button and `notice` is the latest, shown briefly. Rolls
 * already in the history when the page loads count as seen.
 */
export function useRollNotices(
  rolls: Roll[] | null,
  you: LiveState['you'] | null,
  open: boolean,
): { unseen: boolean; notice: Roll | null; markSeen: () => void } {
  const latest = you ? rolls?.findLast((r) => !isMine(r, you)) : undefined;
  const latestId = latest?.id ?? null;
  // undefined until the first snapshot: what is there then is not news.
  const [seenId, setSeenId] = useState<string | null | undefined>(undefined);
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  if (rolls !== null && seenId === undefined) setSeenId(latestId);
  const fresh = !open && seenId !== undefined && latestId !== null && latestId !== seenId;
  const notice = fresh && latest && latestId !== dismissedId ? latest : null;

  // Each notice shows for a few seconds; snapshots in between don't extend it.
  const noticeId = notice?.id ?? null;
  useEffect(() => {
    if (noticeId === null) return;
    const t = setTimeout(() => {
      setDismissedId(noticeId);
    }, 6000);
    return () => {
      clearTimeout(t);
    };
  }, [noticeId]);

  return {
    unseen: fresh,
    notice,
    markSeen: () => {
      setSeenId(latestId);
    },
  };
}

/**
 * The dice for a table page, while the session is live: the top-bar toggle,
 * the tray to dock beside the call, and the notice of others' rolls while
 * the tray is closed. Opening the tray is each participant's own choice.
 */
export function useDiceTray(
  state: LiveState | null,
  send: LiveSession['send'],
): { button: ReactNode; dock: ReactNode; notice: ReactNode } {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const available = state !== null && state.session.live && state.you.admitted;
  const { unseen, notice, markSeen } = useRollNotices(
    available ? state.rolls : null,
    state?.you ?? null,
    open && available,
  );
  if (!available) return { button: null, dock: null, notice: null };

  const close = () => {
    markSeen();
    setOpen(false);
    requestAnimationFrame(() => buttonRef.current?.focus());
  };
  return {
    button: (
      <button
        ref={buttonRef}
        type="button"
        className="secondary map-button"
        aria-pressed={open}
        data-unseen={unseen}
        aria-label={unseen ? 'Dice (new rolls)' : 'Dice'}
        onClick={() => {
          if (open) close();
          else {
            markSeen();
            setOpen(true);
          }
        }}
      >
        <DiceIcon />
        Dice
      </button>
    ),
    dock: open && (
      <DiceTray
        rolls={state.rolls}
        you={state.you}
        onRoll={(expression, audience) => send('roll', { expression, audience })}
        onClose={close}
      />
    ),
    notice: (
      <div role="status" className="roll-notice-region">
        {notice && (
          <p className="roll-notice">
            <DiceIcon />
            {describeRoll(notice, state.you)}
          </p>
        )}
      </div>
    ),
  };
}
