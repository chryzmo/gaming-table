import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RoomEvent, Track } from 'livekit-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type MediaToken } from './api.ts';
import type { CallDeps, CallRoom, CallTrack } from './call.ts';
import { CallPanel, gridColumns } from './ConversationView.tsx';
import { savePreferences } from './devices.ts';

class FakeTrack implements CallTrack {
  attached: HTMLMediaElement[] = [];
  attach(el: HTMLMediaElement) {
    this.attached.push(el);
    return el;
  }
  detach(el: HTMLMediaElement) {
    this.attached = this.attached.filter((e) => e !== el);
    return el;
  }
}

class FakeParticipant {
  isSpeaking = false;
  mic: { track: FakeTrack; isMuted: boolean } | undefined;
  camera: { track: FakeTrack; isMuted: boolean } | undefined;
  identity: string;
  name: string;
  constructor(identity: string, name: string) {
    this.identity = identity;
    this.name = name;
  }
  get isMicrophoneEnabled() {
    return !!this.mic && !this.mic.isMuted;
  }
  get isCameraEnabled() {
    return !!this.camera && !this.camera.isMuted;
  }
  getTrackPublication(source: Track.Source) {
    return source === Track.Source.Camera ? this.camera : this.mic;
  }
}

class FakeLocal extends FakeParticipant {
  failMic: Error | null = null;
  calls: string[] = [];
  private room: FakeRoom;
  constructor(room: FakeRoom) {
    super('guest:me', 'Grog');
    this.room = room;
  }
  setMicrophoneEnabled(on: boolean, opts?: { deviceId?: string }) {
    this.calls.push(`mic ${String(on)} ${opts?.deviceId ?? 'default'}`);
    if (on && this.failMic) return Promise.reject(this.failMic);
    this.mic = { track: this.mic?.track ?? new FakeTrack(), isMuted: !on };
    this.room.emit(RoomEvent.LocalTrackPublished);
    return Promise.resolve(undefined);
  }
  setCameraEnabled(on: boolean, opts?: { deviceId?: string }) {
    this.calls.push(`camera ${String(on)} ${opts?.deviceId ?? 'default'}`);
    this.camera = { track: this.camera?.track ?? new FakeTrack(), isMuted: !on };
    this.room.emit(RoomEvent.LocalTrackPublished);
    return Promise.resolve(undefined);
  }
}

class FakeRoom implements CallRoom {
  localParticipant: FakeLocal;
  remoteParticipants = new Map<string, FakeParticipant>();
  canPlaybackAudio = true;
  connects: string[] = [];
  disconnected = false;
  audioStarted = false;
  private listeners = new Map<RoomEvent, Set<() => void>>();
  constructor() {
    this.localParticipant = new FakeLocal(this);
  }
  connect(url: string, token: string) {
    this.connects.push(`${url} ${token}`);
    return Promise.resolve();
  }
  disconnect() {
    this.disconnected = true;
    return Promise.resolve();
  }
  startAudio() {
    this.audioStarted = true;
    this.canPlaybackAudio = true;
    this.emit(RoomEvent.AudioPlaybackStatusChanged);
    return Promise.resolve();
  }
  on(event: RoomEvent, fn: () => void) {
    const set = this.listeners.get(event) ?? new Set();
    set.add(fn);
    this.listeners.set(event, set);
    return this;
  }
  off(event: RoomEvent, fn: () => void) {
    this.listeners.get(event)?.delete(fn);
    return this;
  }
  emit(event: RoomEvent) {
    for (const fn of this.listeners.get(event) ?? []) fn();
  }
  /** Simulates a server-side change and its event. */
  change(event: RoomEvent, fn: () => void) {
    act(() => {
      fn();
      this.emit(event);
    });
  }
}

let room: FakeRoom;
let tokens: number;
let fetchToken: CallDeps['fetchToken'];
let deps: CallDeps;

function token(): MediaToken {
  tokens++;
  return { url: 'wss://media.example.com', room: 'r', token: `t${String(tokens)}`, identity: 'x' };
}

beforeEach(() => {
  window.localStorage.clear();
  room = new FakeRoom();
  tokens = 0;
  fetchToken = vi.fn(() => Promise.resolve(token()));
  deps = { createRoom: () => room, fetchToken: (id) => fetchToken(id) };
});

function addRemote(identity: string, name: string, opts: { camera?: boolean; mic?: boolean } = {}) {
  const p = new FakeParticipant(identity, name);
  if (opts.camera) p.camera = { track: new FakeTrack(), isMuted: false };
  if (opts.mic ?? true) p.mic = { track: new FakeTrack(), isMuted: false };
  room.change(RoomEvent.ParticipantConnected, () => room.remoteParticipants.set(identity, p));
  return p;
}

const tiles = () => within(screen.getByRole('list', { name: 'Call participants' }));

describe('call', () => {
  it('joins with a fresh token and publishes as chosen before joining', async () => {
    savePreferences({
      cameraId: 'cam2',
      microphoneId: 'mic2',
      cameraOn: false,
      microphoneOn: true,
    });
    render(<CallPanel campaignId="c1" active deps={deps} />);
    expect(screen.getByRole('status')).toHaveTextContent('Joining voice and video');
    await screen.findByRole('button', { name: 'Mute microphone' });
    expect(fetchToken).toHaveBeenCalledWith('c1');
    expect(room.connects).toEqual(['wss://media.example.com t1']);
    expect(room.localParticipant.calls).toEqual(['mic true mic2']);
    expect(screen.getByRole('button', { name: 'Turn camera on' })).toBeEnabled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows the game master first, cameras, audio-only tiles, mute and speaking', async () => {
    render(<CallPanel campaignId="c1" active deps={deps} />);
    await screen.findByRole('button', { name: 'Turn camera off' });
    const pike = addRemote('guest:2', 'Pike Trickfoot', { camera: false });
    const dm = addRemote('dm:1', 'Game master', { camera: true });

    const items = tiles().getAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('aria-label'))).toEqual([
      'Game master',
      'Grog (you)',
      'Pike Trickfoot',
    ]);
    // Cameras are attached to video elements; the self-view is mirrored.
    expect(dm.camera?.track.attached[0]?.tagName).toBe('VIDEO');
    expect(room.localParticipant.camera?.track.attached[0]).toHaveClass('mirrored');
    // Without a camera: initials. Remote microphones are played.
    const pikeTile = tiles().getByRole('listitem', { name: 'Pike Trickfoot' });
    expect(within(pikeTile).getByText('PT')).toBeInTheDocument();
    expect(pike.mic?.track.attached[0]?.tagName).toBe('AUDIO');
    // The local microphone is never played back (no echo).
    expect(room.localParticipant.mic?.track.attached).toEqual([]);

    room.change(RoomEvent.TrackMuted, () => {
      if (pike.mic) pike.mic.isMuted = true;
    });
    expect(within(pikeTile).getByRole('img', { name: 'Microphone off' })).toBeInTheDocument();

    room.change(RoomEvent.ActiveSpeakersChanged, () => {
      dm.isSpeaking = true;
    });
    const dmTile = tiles().getByRole('listitem', { name: 'Game master' });
    expect(dmTile).toHaveAttribute('data-speaking', 'true');
    expect(within(dmTile).getByText('speaking')).toBeInTheDocument();

    room.change(RoomEvent.ParticipantDisconnected, () => room.remoteParticipants.delete('guest:2'));
    expect(tiles().queryByRole('listitem', { name: 'Pike Trickfoot' })).not.toBeInTheDocument();
    expect(pike.mic?.track.attached).toEqual([]);
  });

  it('mutes and turns the camera off', async () => {
    const user = userEvent.setup();
    render(<CallPanel campaignId="c1" active deps={deps} />);
    await user.click(await screen.findByRole('button', { name: 'Mute microphone' }));
    await user.click(screen.getByRole('button', { name: 'Turn camera off' }));
    expect(room.localParticipant.calls.slice(-2)).toEqual([
      'mic false default',
      'camera false default',
    ]);
    const me = tiles().getByRole('listitem', { name: 'Grog (you)' });
    expect(within(me).getByRole('img', { name: 'Microphone off' })).toBeInTheDocument();
    expect(within(me).getByText('G')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unmute microphone' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn camera on' })).toBeInTheDocument();
  });

  it('offers Leave only when the page handles it', async () => {
    const user = userEvent.setup();
    const onLeave = vi.fn();
    const { rerender } = render(<CallPanel campaignId="c1" active deps={deps} />);
    await screen.findByRole('button', { name: 'Mute microphone' });
    expect(screen.queryByRole('button', { name: 'Leave' })).not.toBeInTheDocument();
    rerender(<CallPanel campaignId="c1" active deps={deps} onLeave={onLeave} />);
    await user.click(screen.getByRole('button', { name: 'Leave' }));
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('explains a blocked microphone and stays in the call to listen', async () => {
    room.localParticipant.failMic = new DOMException('no', 'NotAllowedError');
    render(<CallPanel campaignId="c1" active deps={deps} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your microphone is off: your browser blocked it',
    );
    addRemote('dm:1', 'Game master');
    expect(tiles().getByRole('listitem', { name: 'Game master' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unmute microphone' })).toBeEnabled();
  });

  it('reconnects with a new token after losing the connection', async () => {
    render(<CallPanel campaignId="c1" active deps={deps} />);
    await screen.findByRole('button', { name: 'Mute microphone' });
    room.change(RoomEvent.Disconnected, () => {
      room.localParticipant.mic = undefined;
      room.localParticipant.camera = undefined;
    });
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting');
    await waitFor(() => {
      expect(room.connects).toEqual(['wss://media.example.com t1', 'wss://media.example.com t2']);
    });
    await screen.findByRole('button', { name: 'Mute microphone' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    // The microphone and camera are published again.
    expect(room.localParticipant.calls.filter((c) => c.startsWith('mic true'))).toHaveLength(2);
  });

  it('keeps retrying while the token is refused, then stops when admission ends', async () => {
    let refuse = true;
    fetchToken = vi.fn(() =>
      refuse
        ? Promise.reject(new ApiError(409, 'not_admitted', 'not admitted'))
        : Promise.resolve(token()),
    );
    const { rerender } = render(<CallPanel campaignId="c1" active deps={deps} />);
    expect(await screen.findByRole('status')).toHaveTextContent('Reconnecting');
    refuse = false;
    await screen.findByRole('button', { name: 'Mute microphone' }, { timeout: 3000 });

    rerender(<CallPanel campaignId="c1" active={false} deps={deps} />);
    expect(room.disconnected).toBe(true);
    expect(screen.queryByRole('region', { name: 'Voice and video' })).not.toBeInTheDocument();
  });

  it('says when this server has no voice and video', async () => {
    fetchToken = vi.fn(() =>
      Promise.reject(new ApiError(503, 'media_unavailable', 'media unavailable')),
    );
    render(<CallPanel campaignId="c1" active deps={deps} />);
    expect(await screen.findByText(/Voice and video aren’t available/)).toBeInTheDocument();
    expect(room.connects).toEqual([]);
    expect(screen.queryByRole('button', { name: /microphone/ })).not.toBeInTheDocument();
  });

  it('offers to turn on sound when the browser blocks playback', async () => {
    const user = userEvent.setup();
    room.canPlaybackAudio = false;
    render(<CallPanel campaignId="c1" active deps={deps} />);
    await user.click(await screen.findByRole('button', { name: 'Turn on sound' }));
    expect(room.audioStarted).toBe(true);
    expect(screen.queryByRole('button', { name: 'Turn on sound' })).not.toBeInTheDocument();
  });

  it('sizes the grid for the number of people', () => {
    expect([1, 2, 4, 5, 8, 9, 10].map(gridColumns)).toEqual([1, 2, 2, 3, 3, 3, 4]);
  });
});
