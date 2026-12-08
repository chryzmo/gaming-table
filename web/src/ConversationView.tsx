import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { useCall, type Call, type CallDeps, type CallTile, type CallTrack } from './call.ts';
import type { PreviewError } from './devices.ts';
import { CameraIcon, LeaveIcon, MicIcon } from './icons.tsx';

/** Grid columns for n tiles: as large as possible, up to 8+ people. */
export function gridColumns(n: number): number {
  if (n <= 1) return 1;
  if (n <= 4) return 2;
  if (n <= 9) return 3;
  return 4;
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : [words[0]];
  return letters
    .map((w) => (w ? Array.from(w)[0] : ''))
    .join('')
    .toUpperCase();
}

function TrackVideo({ track, mirrored }: { track: CallTrack; mirrored: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  return (
    <video ref={ref} className={mirrored ? 'mirrored' : undefined} autoPlay playsInline muted />
  );
}

function TrackAudio({ track }: { track: CallTrack }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  return <audio ref={ref} autoPlay />;
}

function MicOffIcon() {
  return (
    <svg
      role="img"
      aria-label="Microphone off"
      className="mic-off"
      viewBox="0 0 24 24"
      width="18"
      height="18"
    >
      <title>Microphone off</title>
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        d="M9 9v3a3 3 0 0 0 5.1 2.1M15 10V5a3 3 0 0 0-5.9-.8M19 11a7 7 0 0 1-1.2 3.9M5 11a7 7 0 0 0 11.5 5.4M12 18v3M3 3l18 18"
      />
    </svg>
  );
}

function Tile({ tile }: { tile: CallTile }) {
  const label = tile.isLocal ? `${tile.name} (you)` : tile.name;
  return (
    <li className="call-tile" data-speaking={tile.speaking} aria-label={label}>
      {tile.videoTrack ? (
        <TrackVideo track={tile.videoTrack} mirrored={tile.isLocal} />
      ) : (
        <div className="avatar" aria-hidden="true">
          {initials(tile.name)}
        </div>
      )}
      <div className="tile-label">
        <span className="tile-name">{label}</span>
        {!tile.micOn && <MicOffIcon />}
        {tile.speaking && <span className="visually-hidden">speaking</span>}
      </div>
    </li>
  );
}

const deviceErrorText: Record<PreviewError, string> = {
  denied: 'your browser blocked it. Allow it for this site in the address bar, then try again.',
  'not-found': 'it wasn’t found. Check that it is connected.',
  'in-use': 'another app is using it.',
  unsupported: 'this browser can’t use it here.',
  failed: 'it couldn’t be started.',
};

const statusText: Partial<Record<Call['status'], string>> = {
  connecting: 'Joining voice and video…',
  reconnecting: 'Voice and video connection lost. Reconnecting…',
  unavailable: 'Voice and video aren’t available on this server.',
};

/** Conversation mode: large video feeds of everyone, with the call's controls. */
export function ConversationView({
  call,
  onLeave,
  stage,
}: {
  call: Call;
  onLeave?: (() => void) | undefined;
  /** Shared content (the battle map) shown large, with the video tiles beside it. */
  stage?: ReactNode;
}) {
  const cols = gridColumns(call.tiles.length);
  const rows = Math.max(1, Math.ceil(call.tiles.length / cols));
  const text = statusText[call.status];
  const connected = call.status === 'connected';
  return (
    <section className="conversation" aria-label="Voice and video">
      <div className="call-notices">
        {text && (
          <p role="status" className={call.status === 'reconnecting' ? 'notice' : 'hint'}>
            {text}
          </p>
        )}
        {call.audioBlocked && (
          <div className="notice button-row start" role="alert">
            <span>Your browser paused the sound.</span>
            <button type="button" onClick={call.startAudio}>
              Turn on sound
            </button>
          </div>
        )}
        {call.deviceError && (
          <p role="alert" className="error">
            Your {call.deviceError.device} is off: {deviceErrorText[call.deviceError.reason]}
          </p>
        )}
      </div>
      <div className="call-stage" data-with-content={stage ? true : undefined}>
        {stage && <div className="stage-content">{stage}</div>}
        {stage && call.tiles.length > 0 && (
          <ul className="call-strip" aria-label="Call participants">
            {call.tiles.map((t) => (
              <Tile key={t.identity} tile={t} />
            ))}
          </ul>
        )}
        {!stage && call.tiles.length > 0 && (
          <ul
            className="call-grid"
            aria-label="Call participants"
            style={
              {
                '--cols': cols,
                '--rows': rows,
                // Phones: one column for up to three people, else two.
                '--cols-narrow': call.tiles.length <= 3 ? 1 : 2,
              } as CSSProperties
            }
          >
            {call.tiles.map((t) => (
              <Tile key={t.identity} tile={t} />
            ))}
          </ul>
        )}
      </div>
      {call.tiles.map((t) =>
        t.audioTrack ? <TrackAudio key={`audio-${t.identity}`} track={t.audioTrack} /> : null,
      )}
      <div className="control-bar">
        {call.status !== 'unavailable' && (
          <>
            <button
              type="button"
              className="round"
              data-off={!call.micOn}
              aria-label={call.micOn ? 'Mute microphone' : 'Unmute microphone'}
              title={call.micOn ? 'Mute microphone' : 'Unmute microphone'}
              disabled={!connected}
              onClick={call.toggleMic}
            >
              <MicIcon off={!call.micOn} />
            </button>
            <button
              type="button"
              className="round"
              data-off={!call.cameraOn}
              aria-label={call.cameraOn ? 'Turn camera off' : 'Turn camera on'}
              title={call.cameraOn ? 'Turn camera off' : 'Turn camera on'}
              disabled={!connected}
              onClick={call.toggleCamera}
            >
              <CameraIcon off={!call.cameraOn} />
            </button>
          </>
        )}
        {onLeave && (
          <>
            <span className="control-divider" aria-hidden="true" />
            <button type="button" className="leave" onClick={onLeave}>
              <LeaveIcon />
              Leave
            </button>
          </>
        )}
      </div>
    </section>
  );
}

/** Joins the call while `active` and shows conversation mode. */
export function CallPanel({
  campaignId,
  active,
  onLeave,
  stage,
  deps,
}: {
  campaignId: string;
  active: boolean;
  onLeave?: (() => void) | undefined;
  stage?: ReactNode;
  deps?: CallDeps;
}) {
  const call = useCall(campaignId, active, deps);
  if (!active) return null;
  return <ConversationView call={call} onLeave={onLeave} stage={stage} />;
}
