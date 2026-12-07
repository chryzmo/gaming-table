import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceCheck } from './DeviceCheck.tsx';
import { loadPreferences, savePreferences } from './devices.ts';

class FakeTrack {
  stopped = false;
  readonly kind: 'audio' | 'video';
  constructor(kind: 'audio' | 'video') {
    this.kind = kind;
  }
  stop() {
    this.stopped = true;
  }
}

function fakeStream(video: boolean, audio: boolean) {
  const tracks = [
    ...(video ? [new FakeTrack('video')] : []),
    ...(audio ? [new FakeTrack('audio')] : []),
  ];
  return {
    tracks,
    getTracks: () => tracks,
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
  };
}

interface Device {
  kind: MediaDeviceKind;
  deviceId: string;
  label: string;
}
const cam1: Device = { kind: 'videoinput', deviceId: 'cam1', label: 'Front camera' };
const cam2: Device = { kind: 'videoinput', deviceId: 'cam2', label: 'USB camera' };
const mic1: Device = { kind: 'audioinput', deviceId: 'mic1', label: 'Built-in mic' };

let devices: Device[];
let streams: ReturnType<typeof fakeStream>[];
let getUserMedia: ReturnType<typeof vi.fn>;

function install(gum: (c: MediaStreamConstraints) => Promise<unknown>) {
  getUserMedia = vi.fn(gum);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      enumerateDevices: () => Promise.resolve(devices),
      getUserMedia,
    },
  });
}

function grantAll(c: MediaStreamConstraints) {
  const s = fakeStream(!!c.video, !!c.audio);
  streams.push(s);
  return Promise.resolve(s);
}

class FakeAudioContext {
  createMediaStreamSource() {
    return { connect: () => undefined, disconnect: () => undefined };
  }
  createAnalyser() {
    return {
      fftSize: 512,
      getFloatTimeDomainData: (a: Float32Array) => a.fill(0.1),
    };
  }
  close() {
    return Promise.resolve();
  }
}

beforeEach(() => {
  window.localStorage.clear();
  devices = [cam1, cam2, mic1];
  streams = [];
  install(grantAll);
  vi.stubGlobal('AudioContext', FakeAudioContext);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('device check', () => {
  it('asks for nothing until the user starts the test', async () => {
    const user = userEvent.setup();
    render(<DeviceCheck />);
    expect(getUserMedia).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Test camera and microphone' }));
    expect(await screen.findByLabelText('Your camera preview')).toBeInTheDocument();
    expect(getUserMedia).toHaveBeenCalledWith({ video: true, audio: true });
    expect(screen.getByLabelText('Microphone level')).toBeInTheDocument();
    await waitFor(() => {
      expect(Number(screen.getByRole('meter').getAttribute('value'))).toBeGreaterThan(0);
    });
    expect(screen.getByLabelText('Camera')).toHaveDisplayValue('Front camera');
    expect(screen.getByLabelText('Microphone')).toHaveDisplayValue('Built-in mic');

    await user.click(screen.getByRole('button', { name: 'Stop test' }));
    expect(streams[0]?.tracks.every((t) => t.stopped)).toBe(true);
    expect(screen.queryByLabelText('Your camera preview')).not.toBeInTheDocument();
  });

  it('switches camera, remembers the choice and releases the old one', async () => {
    const user = userEvent.setup();
    render(<DeviceCheck />);
    await user.click(screen.getByRole('button', { name: 'Test camera and microphone' }));
    await screen.findByLabelText('Your camera preview');
    await user.selectOptions(screen.getByLabelText('Camera'), 'USB camera');
    await waitFor(() => {
      expect(getUserMedia).toHaveBeenLastCalledWith({
        video: { deviceId: { exact: 'cam2' } },
        audio: true,
      });
    });
    expect(streams[0]?.tracks.every((t) => t.stopped)).toBe(true);
    expect(loadPreferences().cameraId).toBe('cam2');
  });

  it('falls back to the default device when a saved one is gone', async () => {
    savePreferences({
      cameraId: 'unplugged',
      microphoneId: '',
      cameraOn: true,
      microphoneOn: true,
    });
    install((c) => {
      const v = c.video;
      if (typeof v === 'object' && JSON.stringify(v).includes('unplugged')) {
        return Promise.reject(new DOMException('gone', 'OverconstrainedError'));
      }
      return grantAll(c);
    });
    const user = userEvent.setup();
    render(<DeviceCheck />);
    await user.click(screen.getByRole('button', { name: 'Test camera and microphone' }));
    expect(await screen.findByLabelText('Your camera preview')).toBeInTheDocument();
    expect(getUserMedia).toHaveBeenLastCalledWith({ video: true, audio: true });
  });

  it('explains a blocked permission and that listening still works', async () => {
    install(() => Promise.reject(new DOMException('no', 'NotAllowedError')));
    const user = userEvent.setup();
    render(<DeviceCheck />);
    await user.click(screen.getByRole('button', { name: 'Test camera and microphone' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/blocked.*still join and listen/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('handles a device with no camera or no devices at all', async () => {
    devices = [mic1];
    const user = userEvent.setup();
    const { unmount } = render(<DeviceCheck />);
    await user.click(screen.getByRole('button', { name: 'Test camera and microphone' }));
    expect(await screen.findByText(/No camera/)).toBeInTheDocument();
    expect(getUserMedia).toHaveBeenCalledWith({ video: false, audio: true });
    unmount();
    expect(streams[0]?.tracks.every((t) => t.stopped)).toBe(true);

    devices = [];
    render(<DeviceCheck />);
    await user.click(screen.getByRole('button', { name: 'Test camera and microphone' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/No camera or microphone was found/);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('remembers whether to join with camera and microphone on', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<DeviceCheck />);
    await user.click(screen.getByLabelText('Turn my camera on'));
    expect(loadPreferences()).toMatchObject({ cameraOn: false, microphoneOn: true });
    unmount();
    render(<DeviceCheck />);
    expect(screen.getByLabelText('Turn my camera on')).not.toBeChecked();
    expect(screen.getByLabelText('Turn my microphone on')).toBeChecked();
  });

  it('ignores corrupt stored preferences', () => {
    window.localStorage.setItem('gt.media.preferences', '{"cameraId": 5, "cameraOn": "yes"');
    expect(loadPreferences()).toEqual({
      cameraId: '',
      microphoneId: '',
      cameraOn: true,
      microphoneOn: true,
    });
    window.localStorage.setItem('gt.media.preferences', '{"cameraId": 5, "cameraOn": "yes"}');
    expect(loadPreferences().cameraOn).toBe(true);
  });
});
