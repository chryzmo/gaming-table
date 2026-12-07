/**
 * Local camera/microphone handling for the pre-join check. Nothing here talks
 * to the server: previews stay in the browser, and preferences are stored in
 * this browser only.
 */

export interface MediaPreferences {
  /** Preferred device IDs; empty means the browser default. */
  cameraId: string;
  microphoneId: string;
  /** Whether to join with the camera / microphone on. */
  cameraOn: boolean;
  microphoneOn: boolean;
}

export const defaultPreferences: MediaPreferences = {
  cameraId: '',
  microphoneId: '',
  cameraOn: true,
  microphoneOn: true,
};

const storageKey = 'gt.media.preferences';

export function loadPreferences(storage: Storage = window.localStorage): MediaPreferences {
  try {
    const raw: unknown = JSON.parse(storage.getItem(storageKey) ?? 'null');
    if (typeof raw !== 'object' || raw === null) return { ...defaultPreferences };
    const r = raw as Record<string, unknown>;
    return {
      cameraId: typeof r.cameraId === 'string' ? r.cameraId : '',
      microphoneId: typeof r.microphoneId === 'string' ? r.microphoneId : '',
      cameraOn: typeof r.cameraOn === 'boolean' ? r.cameraOn : true,
      microphoneOn: typeof r.microphoneOn === 'boolean' ? r.microphoneOn : true,
    };
  } catch {
    return { ...defaultPreferences };
  }
}

export function savePreferences(prefs: MediaPreferences, storage: Storage = window.localStorage) {
  try {
    storage.setItem(storageKey, JSON.stringify(prefs));
  } catch {
    // Storage may be unavailable (private mode); preferences are a convenience.
  }
}

export interface MediaDevices {
  cameras: MediaDeviceInfo[];
  microphones: MediaDeviceInfo[];
}

export interface DeviceList extends MediaDevices {
  /** Whether any device of each kind exists (known even before permission). */
  hasCamera: boolean;
  hasMicrophone: boolean;
}

/** Lists devices. Before permission is granted, IDs and labels are empty. */
export async function listDevices(): Promise<DeviceList> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return {
    cameras: all.filter((d) => d.kind === 'videoinput' && d.deviceId !== ''),
    microphones: all.filter((d) => d.kind === 'audioinput' && d.deviceId !== ''),
    hasCamera: all.some((d) => d.kind === 'videoinput'),
    hasMicrophone: all.some((d) => d.kind === 'audioinput'),
  };
}

export type PreviewError = 'unsupported' | 'denied' | 'not-found' | 'in-use' | 'failed';

export class DeviceAccessError extends Error {
  readonly reason: PreviewError;
  constructor(reason: PreviewError) {
    super(reason);
    this.name = 'DeviceAccessError';
    this.reason = reason;
  }
}

export function classifyDeviceError(err: unknown): PreviewError {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'not-found';
  if (name === 'NotReadableError' || name === 'AbortError') return 'in-use';
  return 'failed';
}

/**
 * Opens the requested devices. Falls back to the default device when a saved
 * device ID no longer exists. Throws DeviceAccessError.
 */
export async function openPreview(
  want: { video: boolean; audio: boolean },
  prefs: Pick<MediaPreferences, 'cameraId' | 'microphoneId'>,
): Promise<MediaStream> {
  if (!('mediaDevices' in navigator) || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    throw new DeviceAccessError('unsupported');
  }
  const build = (useSaved: boolean): MediaStreamConstraints => ({
    video: want.video
      ? useSaved && prefs.cameraId
        ? { deviceId: { exact: prefs.cameraId } }
        : true
      : false,
    audio: want.audio
      ? useSaved && prefs.microphoneId
        ? { deviceId: { exact: prefs.microphoneId } }
        : true
      : false,
  });
  try {
    return await navigator.mediaDevices.getUserMedia(build(true));
  } catch (err) {
    const reason = classifyDeviceError(err);
    if (reason === 'not-found' && (prefs.cameraId || prefs.microphoneId)) {
      try {
        return await navigator.mediaDevices.getUserMedia(build(false));
      } catch (retry) {
        throw new DeviceAccessError(classifyDeviceError(retry));
      }
    }
    throw new DeviceAccessError(reason);
  }
}

export function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((t) => {
    t.stop();
  });
}

/**
 * Calls onLevel (0..1) about 20 times a second with the microphone's loudness.
 * Returns a function that stops measuring.
 */
export function watchLevel(stream: MediaStream, onLevel: (level: number) => void): () => void {
  const Ctor = window.AudioContext as typeof AudioContext | undefined;
  if (!Ctor || stream.getAudioTracks().length === 0) return () => undefined;
  const ctx = new Ctor();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const s of samples) sum += s * s;
    const rms = Math.sqrt(sum / samples.length);
    // Speech RMS is roughly 0.01-0.3; scale so normal speech fills the meter.
    onLevel(Math.min(1, rms * 4));
  }, 50);
  return () => {
    clearInterval(timer);
    source.disconnect();
    void ctx.close();
  };
}
