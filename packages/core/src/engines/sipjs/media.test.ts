import { afterEach, describe, expect, it, vi } from 'vitest';
import { SipJsEngine } from './engine';
import { resolveConfig } from '../../config';

class FakeStream {
  constructor(private tracks: { kind: string; stop: () => void }[] = []) {}
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  getTracks() {
    return this.tracks;
  }
}

type Internals = {
  audioSettings: unknown;
  inputDeviceId: string | undefined;
  processMicrophone: unknown;
  audioConstraints(): MediaTrackConstraints & { voiceIsolation?: boolean };
  captureMedia(c: MediaStreamConstraints, sdh: object): Promise<FakeStream>;
  mediaCleanups: WeakMap<object, () => void>;
};

function engine(audioProcessing = {}) {
  const e = new SipJsEngine() as unknown as Internals;
  e.audioSettings = resolveConfig({ username: '1', websocketUrls: ['wss://x'], domain: 'x', audioProcessing }).audioProcessing;
  return e;
}

afterEach(() => vi.unstubAllGlobals());

describe('SipJsEngine microphone capture', () => {
  it('asks the browser for its voice processing, with voice isolation only when wanted', () => {
    const e = engine({ noiseSuppression: false });
    e.inputDeviceId = 'usb';
    expect(e.audioConstraints()).toEqual({
      deviceId: { exact: 'usb' },
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: true,
    });
    expect(engine({ voiceIsolation: true }).audioConstraints().voiceIsolation).toBe(true);
  });

  it('sends the processed mic and stops the raw mic and processing when released', async () => {
    const rawStop = vi.fn();
    const video = { kind: 'video', stop: vi.fn() };
    vi.stubGlobal('MediaStream', FakeStream);
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn(async () => new FakeStream([{ kind: 'audio', stop: rawStop }, video])) },
    });
    const processedTrack = { kind: 'audio', stop: vi.fn() };
    const dispose = vi.fn();
    const e = engine();
    e.processMicrophone = vi.fn(async () => ({ stream: new FakeStream([processedTrack]), dispose }));
    const sdh = {};
    const out = await e.captureMedia({ audio: {}, video: true }, sdh);
    expect(out.getTracks()).toEqual([processedTrack, video]);
    expect(rawStop).not.toHaveBeenCalled();

    // Capturing again (device switch) releases the previous capture.
    await e.captureMedia({ audio: {}, video: false }, sdh);
    expect(rawStop).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    e.mediaCleanups.get(sdh)?.();
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('returns the raw stream untouched when no plugin processes the mic', async () => {
    const raw = new FakeStream([{ kind: 'audio', stop: vi.fn() }]);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => raw) } });
    vi.stubGlobal('MediaStream', FakeStream);
    const e = engine();
    const input: FakeStream[] = [];
    e.processMicrophone = vi.fn(async (s: FakeStream) => {
      input.push(s);
      return { stream: s, dispose: vi.fn() };
    });
    expect(await e.captureMedia({ audio: {} }, {})).toBe(raw);
  });
});

// ---- mute modes ---------------------------------------------------------------------

import { Web } from 'sip.js';

class FakeTrack {
  enabled = true;
  stopped = false;
  constructor(readonly kind = 'audio', readonly id = Math.random().toString(36)) {}
  stop() {
    this.stopped = true;
  }
}

function fakeCall() {
  const mic = new FakeTrack();
  const local = {
    tracks: [mic as unknown as MediaStreamTrack],
    getAudioTracks() {
      return this.tracks.filter((t) => t.kind === 'audio');
    },
    removeTrack(t: MediaStreamTrack) {
      this.tracks = this.tracks.filter((x) => x !== t);
    },
    addTrack(t: MediaStreamTrack) {
      this.tracks.push(t);
    },
  };
  const sender = {
    track: mic as unknown as MediaStreamTrack | null,
    replaceTrack: vi.fn(async (t: MediaStreamTrack | null) => {
      sender.track = t;
    }),
  };
  const sdh = Object.create(Web.SessionDescriptionHandler.prototype) as object;
  Object.defineProperty(sdh, 'peerConnection', { value: { getSenders: () => [sender], getReceivers: () => [] } });
  Object.defineProperty(sdh, 'localMediaStream', { value: local });
  const entry = { session: { sessionDescriptionHandler: sdh }, established: true, held: false, muted: false } as never;
  return { mic, local, sender, entry };
}

type MuteInternals = Internals & {
  entries: Map<string, unknown>;
  setMuted(id: string, muted: boolean): void;
  setMuteMode(mode: string): Promise<void>;
  setAudioProcessing(a: unknown): Promise<void>;
};

async function settle(e: MuteInternals, id = 'c1') {
  await (e.entries.get(id) as { muteOp?: Promise<void> }).muteOp;
}

describe('SipJsEngine mute modes', () => {
  it("'silence' (default) switches the track off and keeps sending", () => {
    const e = engine() as MuteInternals;
    const c = fakeCall();
    e.entries = new Map([['c1', c.entry]]);
    e.setMuted('c1', true);
    expect(c.mic.enabled).toBe(false);
    expect(c.sender.track).toBe(c.mic);
    e.setMuted('c1', false);
    expect(c.mic.enabled).toBe(true);
  });

  it("'stop' sends nothing while muted and restores the same track", async () => {
    const e = engine() as MuteInternals;
    await e.setMuteMode('stop');
    const c = fakeCall();
    e.entries = new Map([['c1', c.entry]]);
    e.setMuted('c1', true);
    await settle(e);
    expect(c.sender.track).toBeNull();
    expect(c.mic.stopped).toBe(false);
    e.setMuted('c1', false);
    await settle(e);
    expect(c.sender.track).toBe(c.mic);
    expect(c.mic.enabled).toBe(true);
  });

  it("'release' turns the microphone off and captures it again on unmute", async () => {
    const fresh = new FakeTrack();
    vi.stubGlobal('MediaStream', FakeStream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => new FakeStream([fresh])) } });
    const e = engine() as MuteInternals;
    await e.setMuteMode('release');
    const c = fakeCall();
    e.entries = new Map([['c1', c.entry]]);
    e.setMuted('c1', true);
    await settle(e);
    expect(c.sender.track).toBeNull();
    expect(c.mic.stopped).toBe(true);
    expect(c.local.getAudioTracks()).toEqual([]);

    // Changing voice settings while muted must not start sending.
    await e.setAudioProcessing({ noiseSuppression: false, echoCancellation: true, autoGainControl: true, voiceIsolation: false });
    expect(c.sender.track).toBeNull();

    e.setMuted('c1', false);
    await settle(e);
    expect(c.sender.track).toBe(fresh);
    expect(c.local.getAudioTracks()).toEqual([fresh]);
  });

  it('fast mute / unmute toggles end in the right state', async () => {
    const e = engine() as MuteInternals;
    await e.setMuteMode('stop');
    const c = fakeCall();
    e.entries = new Map([['c1', c.entry]]);
    e.setMuted('c1', true);
    e.setMuted('c1', false);
    e.setMuted('c1', true);
    await settle(e);
    expect(c.sender.track).toBeNull();
    e.setMuted('c1', false);
    await settle(e);
    expect(c.sender.track).toBe(c.mic);
  });
});
