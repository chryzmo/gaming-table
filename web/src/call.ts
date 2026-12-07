import { useCallback, useEffect, useRef, useState } from 'react';
import { Room, RoomEvent, Track, VideoPresets } from 'livekit-client';
import { ApiError, fetchMediaToken, type MediaToken } from './api.ts';
import { classifyDeviceError, loadPreferences, type PreviewError } from './devices.ts';
import { reconnectDelays } from './live.ts';

/*
 * Voice/video call for an admitted participant, on LiveKit. The application
 * WebSocket decides who is admitted; this module only joins the media room
 * while told to, and reconnects with a fresh short-lived token after losing
 * the connection. Media failures stay contained here (ARCHITECTURE: media
 * failure must not disable the rest of the session).
 */

/** The parts of a media track the UI needs. */
export interface CallTrack {
  attach(element: HTMLMediaElement): HTMLMediaElement;
  detach(element: HTMLMediaElement): HTMLMediaElement;
}

interface CallPublication {
  track?: CallTrack | undefined;
  isMuted: boolean;
}

interface CallParticipant {
  identity: string;
  name?: string | undefined;
  isSpeaking: boolean;
  isMicrophoneEnabled: boolean;
  isCameraEnabled: boolean;
  getTrackPublication(source: Track.Source): CallPublication | undefined;
}

interface CallLocalParticipant extends CallParticipant {
  setMicrophoneEnabled(enabled: boolean, options?: { deviceId?: string }): Promise<unknown>;
  setCameraEnabled(enabled: boolean, options?: { deviceId?: string }): Promise<unknown>;
}

/** The subset of livekit-client's Room used here (tests supply a fake). */
export interface CallRoom {
  localParticipant: CallLocalParticipant;
  remoteParticipants: Map<string, CallParticipant>;
  canPlaybackAudio: boolean;
  connect(url: string, token: string): Promise<void>;
  disconnect(): Promise<void>;
  startAudio(): Promise<void>;
  on(event: RoomEvent, listener: () => void): unknown;
  off(event: RoomEvent, listener: () => void): unknown;
}

export interface CallTile {
  identity: string;
  name: string;
  role: 'dm' | 'guest';
  isLocal: boolean;
  speaking: boolean;
  micOn: boolean;
  cameraOn: boolean;
  /** Present when the camera is on and its video is available. */
  videoTrack?: CallTrack;
  /** Remote participants' microphone, for playback. */
  audioTrack?: CallTrack;
}

export type CallStatus = 'off' | 'connecting' | 'connected' | 'reconnecting' | 'unavailable';

export interface Call {
  status: CallStatus;
  tiles: CallTile[];
  micOn: boolean;
  cameraOn: boolean;
  /** A camera/microphone problem to explain; the call itself continues. */
  deviceError: { device: 'camera' | 'microphone'; reason: PreviewError } | null;
  /** The browser blocked sound until the user interacts with the page. */
  audioBlocked: boolean;
  toggleMic: () => void;
  toggleCamera: () => void;
  startAudio: () => void;
}

export interface CallDeps {
  createRoom: () => CallRoom;
  fetchToken: (campaignId: string) => Promise<MediaToken>;
}

export const defaultCallDeps: CallDeps = {
  createRoom: () =>
    new Room({
      adaptiveStream: true,
      dynacast: true,
      videoCaptureDefaults: { resolution: VideoPresets.h540.resolution },
    }),
  fetchToken: fetchMediaToken,
};

const refreshEvents: RoomEvent[] = [
  RoomEvent.ParticipantConnected,
  RoomEvent.ParticipantDisconnected,
  RoomEvent.ParticipantNameChanged,
  RoomEvent.TrackSubscribed,
  RoomEvent.TrackUnsubscribed,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
  RoomEvent.LocalTrackPublished,
  RoomEvent.LocalTrackUnpublished,
  RoomEvent.ActiveSpeakersChanged,
  RoomEvent.AudioPlaybackStatusChanged,
];

function fallbackName(identity: string) {
  return identity.startsWith('dm:') ? 'Game master' : 'Player';
}

function tileOf(p: CallParticipant, isLocal: boolean): CallTile {
  const camera = p.getTrackPublication(Track.Source.Camera);
  const mic = p.getTrackPublication(Track.Source.Microphone);
  const tile: CallTile = {
    identity: p.identity,
    name: p.name !== undefined && p.name !== '' ? p.name : fallbackName(p.identity),
    role: p.identity.startsWith('dm:') ? 'dm' : 'guest',
    isLocal,
    speaking: p.isSpeaking,
    micOn: p.isMicrophoneEnabled,
    cameraOn: p.isCameraEnabled,
  };
  if (camera?.track && !camera.isMuted) tile.videoTrack = camera.track;
  if (!isLocal && mic?.track) tile.audioTrack = mic.track;
  return tile;
}

/** The game master first, then everyone else in the order they joined. */
export function tilesOf(room: CallRoom): CallTile[] {
  const tiles = [
    tileOf(room.localParticipant, true),
    ...[...room.remoteParticipants.values()].map((p) => tileOf(p, false)),
  ];
  return [...tiles.filter((t) => t.role === 'dm'), ...tiles.filter((t) => t.role !== 'dm')];
}

const off: Omit<Call, 'toggleMic' | 'toggleCamera' | 'startAudio'> = {
  status: 'off',
  tiles: [],
  micOn: false,
  cameraOn: false,
  deviceError: null,
  audioBlocked: false,
};

/**
 * Joins the campaign's call while `active` (the session is live and this
 * participant is admitted) and leaves when it turns false.
 */
export function useCall(campaignId: string, active: boolean, deps = defaultCallDeps): Call {
  const [status, setStatus] = useState<CallStatus>('connecting');
  const [tiles, setTiles] = useState<CallTile[]>([]);
  const [micOn, setMicOn] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [deviceError, setDeviceError] = useState<Call['deviceError']>(null);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const roomRef = useRef<CallRoom | null>(null);
  const refreshRef = useRef<() => void>(() => undefined);
  const depsRef = useRef(deps);

  useEffect(() => {
    if (!active) return;
    const { createRoom, fetchToken } = depsRef.current;
    const prefs = loadPreferences();
    const micOptions = prefs.microphoneId ? { deviceId: prefs.microphoneId } : undefined;
    const cameraOptions = prefs.cameraId ? { deviceId: prefs.cameraId } : undefined;
    // What the participant wants; re-applied after every (re)connection.
    const want = { mic: prefs.microphoneOn, camera: prefs.cameraOn };
    const room = createRoom();
    roomRef.current = room;
    let stopped = false;
    // A function, so checks after `await` aren't narrowed by earlier ones.
    const isStopped = () => stopped;
    let joining = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refresh = () => {
      if (isStopped()) return;
      setTiles(tilesOf(room));
      setMicOn(room.localParticipant.isMicrophoneEnabled);
      setCameraOn(room.localParticipant.isCameraEnabled);
      setAudioBlocked(!room.canPlaybackAudio);
    };
    refreshRef.current = refresh;

    const schedule = () => {
      if (isStopped()) return;
      clearTimeout(timer);
      const delay = reconnectDelays[Math.min(attempt, reconnectDelays.length - 1)] ?? 10_000;
      attempt++;
      setStatus('reconnecting');
      timer = setTimeout(() => void join(), delay);
    };

    const enable = async (device: 'microphone' | 'camera') => {
      const lp = room.localParticipant;
      const set = (opts?: { deviceId?: string }) =>
        device === 'microphone'
          ? lp.setMicrophoneEnabled(true, opts)
          : lp.setCameraEnabled(true, opts);
      const opts = device === 'microphone' ? micOptions : cameraOptions;
      try {
        await set(opts);
      } catch (err) {
        let reason = classifyDeviceError(err);
        if (reason === 'not-found' && opts) {
          // The saved device is gone; use the default one.
          try {
            await set();
            return;
          } catch (retry) {
            reason = classifyDeviceError(retry);
          }
        }
        if (device === 'microphone') want.mic = false;
        else want.camera = false;
        if (!isStopped()) setDeviceError({ device, reason });
      }
    };

    const join = async () => {
      if (isStopped() || joining) return;
      joining = true;
      try {
        let token: MediaToken;
        try {
          token = await fetchToken(campaignId);
        } catch (err) {
          if (err instanceof ApiError && err.code === 'media_unavailable') {
            if (!isStopped()) setStatus('unavailable');
          } else {
            // Not (or no longer) admitted, throttled or offline. If admission
            // ended, the live session turns `active` off and this stops.
            schedule();
          }
          return;
        }
        try {
          await room.connect(token.url, token.token);
        } catch {
          schedule();
          return;
        }
        if (isStopped()) return;
        attempt = 0;
        setStatus('connected');
        refresh();
        if (want.mic) await enable('microphone');
        if (want.camera) await enable('camera');
        refresh();
      } finally {
        joining = false;
      }
    };

    const onReconnecting = () => {
      if (!isStopped()) setStatus('reconnecting');
    };
    const onReconnected = () => {
      if (!isStopped()) setStatus('connected');
      refresh();
    };
    // LiveKit resumes brief interruptions itself (Reconnecting/Reconnected).
    // A full disconnection needs a fresh token: tokens are short-lived.
    const onDisconnected = () => {
      refresh();
      if (!joining) schedule();
    };

    for (const e of refreshEvents) room.on(e, refresh);
    room.on(RoomEvent.Reconnecting, onReconnecting);
    room.on(RoomEvent.Reconnected, onReconnected);
    room.on(RoomEvent.Disconnected, onDisconnected);
    void join();

    return () => {
      stopped = true;
      clearTimeout(timer);
      for (const e of refreshEvents) room.off(e, refresh);
      room.off(RoomEvent.Reconnecting, onReconnecting);
      room.off(RoomEvent.Reconnected, onReconnected);
      room.off(RoomEvent.Disconnected, onDisconnected);
      void room.disconnect();
      roomRef.current = null;
      refreshRef.current = () => undefined;
      setStatus('connecting');
      setTiles([]);
      setMicOn(false);
      setCameraOn(false);
      setDeviceError(null);
      setAudioBlocked(false);
    };
  }, [campaignId, active]);

  const toggle = useCallback(async (device: 'microphone' | 'camera') => {
    const room = roomRef.current;
    if (!room) return;
    const lp = room.localParticipant;
    const next = device === 'microphone' ? !lp.isMicrophoneEnabled : !lp.isCameraEnabled;
    const prefs = loadPreferences();
    const id = device === 'microphone' ? prefs.microphoneId : prefs.cameraId;
    const opts = next && id ? { deviceId: id } : undefined;
    try {
      if (device === 'microphone') await lp.setMicrophoneEnabled(next, opts);
      else await lp.setCameraEnabled(next, opts);
      setDeviceError(null);
    } catch (err) {
      setDeviceError({ device, reason: classifyDeviceError(err) });
    }
    refreshRef.current();
  }, []);

  const toggleMic = useCallback(() => void toggle('microphone'), [toggle]);
  const toggleCamera = useCallback(() => void toggle('camera'), [toggle]);
  const startAudio = useCallback(() => {
    void roomRef.current
      ?.startAudio()
      .then(() => {
        refreshRef.current();
      })
      .catch(() => undefined);
  }, []);

  if (!active) return { ...off, toggleMic, toggleCamera, startAudio };
  return {
    status,
    tiles,
    micOn,
    cameraOn,
    deviceError,
    audioBlocked,
    toggleMic,
    toggleCamera,
    startAudio,
  };
}
