import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  DeviceAccessError,
  listDevices,
  loadPreferences,
  openPreview,
  savePreferences,
  stopStream,
  watchLevel,
  type DeviceList,
  type MediaPreferences,
  type PreviewError,
} from './devices.ts';

type TestState =
  | { status: 'idle' }
  | { status: 'starting' }
  | { status: 'running'; stream: MediaStream }
  | { status: 'error'; reason: PreviewError | 'no-devices' };

const errorText: Record<PreviewError | 'no-devices', string> = {
  denied:
    'Your browser blocked the camera and microphone. Allow them for this site (usually via the icon in the address bar), then try again.',
  'not-found': 'The selected camera or microphone was not found. Check that it is connected.',
  'no-devices': 'No camera or microphone was found on this device.',
  'in-use': 'Your camera or microphone is in use by another app. Close it and try again.',
  unsupported:
    'This browser can’t use cameras and microphones here. Use a current Chrome, Edge, Firefox or Safari, over HTTPS.',
  failed: 'Couldn’t start your camera or microphone. Try again.',
};

/**
 * Pre-join camera and microphone check. Starts only when asked (no
 * unprompted permission request), runs entirely in the browser and stores the
 * chosen devices in this browser only.
 */
export function DeviceCheck() {
  const [prefs, setPrefs] = useState<MediaPreferences>(loadPreferences);
  const [devices, setDevices] = useState<DeviceList | null>(null);
  const [test, setTest] = useState<TestState>({ status: 'idle' });
  const [level, setLevel] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const ids = { camera: useId(), mic: useId(), heading: useId() };

  const update = (change: Partial<MediaPreferences>) => {
    setPrefs((p) => {
      const next = { ...p, ...change };
      savePreferences(next);
      return next;
    });
  };

  const stop = useCallback(() => {
    stopStream(streamRef.current);
    streamRef.current = null;
    setLevel(0);
    setTest({ status: 'idle' });
  }, []);

  const start = useCallback(async (p: MediaPreferences) => {
    stopStream(streamRef.current);
    streamRef.current = null;
    setTest({ status: 'starting' });
    try {
      const found = await listDevices();
      if (!found.hasCamera && !found.hasMicrophone) {
        setDevices(found);
        setTest({ status: 'error', reason: 'no-devices' });
        return;
      }
      const stream = await openPreview({ video: found.hasCamera, audio: found.hasMicrophone }, p);
      streamRef.current = stream;
      // Labels and IDs are available once permission is granted.
      setDevices(await listDevices());
      setTest({ status: 'running', stream });
    } catch (err) {
      setTest({
        status: 'error',
        reason: err instanceof DeviceAccessError ? err.reason : 'failed',
      });
    }
  }, []);

  // Release devices when the check goes away (e.g. when the session starts).
  useEffect(
    () => () => {
      stopStream(streamRef.current);
    },
    [],
  );

  const stream = test.status === 'running' ? test.stream : null;
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream;
    if (!stream) return;
    return watchLevel(stream, setLevel);
  }, [stream]);

  const hasVideo = (stream?.getVideoTracks().length ?? 0) > 0;
  const hasAudio = (stream?.getAudioTracks().length ?? 0) > 0;

  return (
    <section aria-labelledby={ids.heading} className="panel stack device-check">
      <h3 id={ids.heading}>Camera and microphone</h3>
      {test.status === 'idle' && (
        <p className="hint">
          Check how you look and sound before the session. Nothing is sent until you’re let in.
        </p>
      )}
      {test.status === 'error' && (
        <p role="alert" className="error">
          {errorText[test.reason]} You can still join and listen.
        </p>
      )}
      {stream && (
        <div className="stack">
          {hasVideo ? (
            <video
              ref={videoRef}
              className="preview"
              autoPlay
              playsInline
              muted
              aria-label="Your camera preview"
            />
          ) : (
            <p className="hint">No camera: others will see your name instead.</p>
          )}
          {hasAudio && (
            <label>
              Microphone level
              <meter min={0} max={1} low={0.05} value={level} />
            </label>
          )}
        </div>
      )}
      {devices && devices.cameras.length > 0 && (
        <label htmlFor={ids.camera}>
          Camera
          <select
            id={ids.camera}
            value={prefs.cameraId || (devices.cameras[0]?.deviceId ?? '')}
            onChange={(e) => {
              update({ cameraId: e.target.value });
              if (stream) void start({ ...prefs, cameraId: e.target.value });
            }}
          >
            {devices.cameras.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Camera ${String(i + 1)}`}
              </option>
            ))}
          </select>
        </label>
      )}
      {devices && devices.microphones.length > 0 && (
        <label htmlFor={ids.mic}>
          Microphone
          <select
            id={ids.mic}
            value={prefs.microphoneId || (devices.microphones[0]?.deviceId ?? '')}
            onChange={(e) => {
              update({ microphoneId: e.target.value });
              if (stream) void start({ ...prefs, microphoneId: e.target.value });
            }}
          >
            {devices.microphones.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Microphone ${String(i + 1)}`}
              </option>
            ))}
          </select>
        </label>
      )}
      <fieldset className="stack">
        <legend>When I join</legend>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={prefs.cameraOn}
            onChange={(e) => {
              update({ cameraOn: e.target.checked });
            }}
          />
          Turn my camera on
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={prefs.microphoneOn}
            onChange={(e) => {
              update({ microphoneOn: e.target.checked });
            }}
          />
          Turn my microphone on
        </label>
      </fieldset>
      <div className="button-row start">
        {stream ? (
          <button type="button" className="secondary" onClick={stop}>
            Stop test
          </button>
        ) : (
          <button
            type="button"
            className="secondary"
            disabled={test.status === 'starting'}
            onClick={() => void start(prefs)}
          >
            {test.status === 'starting'
              ? 'Starting…'
              : test.status === 'error'
                ? 'Try again'
                : 'Test camera and microphone'}
          </button>
        )}
      </div>
    </section>
  );
}
