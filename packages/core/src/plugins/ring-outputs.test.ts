import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestSoftphone } from '../testing';
import { Softphone } from '../softphone';
import { extraRingOutputs, ringtonePlugin } from './ringtone';
import { SoundLoopPlayer, type LoopPlayer } from './tone-player';
import { browserNotificationsPlugin } from './browser-notifications';
import { callByEngineIncoming } from '../__tests__/helpers';

const dev = (deviceId: string, groupId: string, kind: MediaDeviceKind = 'audiooutput') =>
  ({ deviceId, groupId, kind, label: deviceId, toJSON: () => ({}) }) as MediaDeviceInfo;

// Headset is the default output; laptop speakers and an HDMI screen are the other outputs.
const DEVICES = [
  dev('default', 'g-headset'),
  dev('communications', 'g-headset'),
  dev('headset', 'g-headset'),
  dev('speakers', 'g-laptop'),
  dev('hdmi', 'g-screen'),
  dev('mic', 'g-headset', 'audioinput'),
];

afterEach(() => SoundLoopPlayer.failedUrls.clear());

describe('extraRingOutputs', () => {
  it('skips the default / communications aliases and the default device group', () => {
    expect(extraRingOutputs(DEVICES, undefined)).toEqual(['speakers', 'hdmi']);
  });
  it('also skips the device the ringtone already plays on', () => {
    expect(extraRingOutputs(DEVICES, 'speakers')).toEqual(['hdmi']);
  });
  it('is empty without device ids (no microphone permission yet)', () => {
    expect(extraRingOutputs([dev('', ''), dev('', '')], undefined)).toEqual([]);
  });
});

function setup(config: Record<string, unknown> = {}, opts: { sinkIdSupported?: boolean } = {}) {
  const log: string[] = [];
  const createPlayer = (kind: 'ringtone' | 'ringback', url: string | undefined): LoopPlayer => ({
    start: (sink) => log.push(`start:${kind}:${url ?? 'tone'}:${sink ?? 'default'}`),
    stop: () => log.push(`stop:${kind}`),
  });
  const mediaDevices = { enumerateDevices: vi.fn(async () => DEVICES) };
  const plugin = ringtonePlugin({ createPlayer, mediaDevices, sinkIdSupported: () => opts.sinkIdSupported ?? true });
  return { log, mediaDevices, plugin, config };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('ringAllOutputs', () => {
  it('rings on every other speaker and stops on all of them when answered', async () => {
    const s = setup();
    const { softphone, engine } = await createTestSoftphone({ config: { ringAllOutputs: true, ringtoneUrl: '/ring.wav' }, plugins: [s.plugin] });
    const id = engine.simulateIncomingCall();
    await tick();
    expect(s.log).toEqual(['start:ringtone:/ring.wav:default', 'start:ringtone:/ring.wav:speakers', 'start:ringtone:/ring.wav:hdmi']);
    s.log.length = 0;
    await softphone.answer(callByEngineIncoming(softphone, id).id);
    expect(s.log.filter((l) => l === 'stop:ringtone')).toHaveLength(3);
    await softphone.destroy();
  });

  it('keeps ringing until the last of two ringing calls stops', async () => {
    const s = setup();
    const { softphone, engine } = await createTestSoftphone({ config: { ringAllOutputs: true }, plugins: [s.plugin] });
    const a = engine.simulateIncomingCall({ remoteNumber: '1' });
    const b = engine.simulateIncomingCall({ remoteNumber: '2' });
    await tick();
    s.log.length = 0;
    engine.simulateRemoteHangup(a);
    expect(s.log).toEqual([]); // b still rings
    engine.simulateRemoteHangup(b);
    expect(s.log.filter((l) => l === 'stop:ringtone')).toHaveLength(3);
    await softphone.destroy();
  });

  it('does not start extra speakers when the call is answered while devices are listed', async () => {
    const s = setup();
    let release!: () => void;
    s.mediaDevices.enumerateDevices.mockImplementation(() => new Promise((r) => (release = () => r(DEVICES))));
    const { softphone, engine } = await createTestSoftphone({ config: { ringAllOutputs: true }, plugins: [s.plugin] });
    const id = engine.simulateIncomingCall();
    await softphone.answer(callByEngineIncoming(softphone, id).id); // before the device list arrives
    release();
    await tick();
    expect(s.log.filter((l) => l.startsWith('start:'))).toEqual(['start:ringtone:tone:default']);
    await softphone.destroy();
  });

  it('is skipped quietly without setSinkId, and off by default', async () => {
    const noSink = setup({}, { sinkIdSupported: false });
    const a = await createTestSoftphone({ config: { ringAllOutputs: true }, plugins: [noSink.plugin] });
    a.engine.simulateIncomingCall();
    await tick();
    expect(noSink.log).toEqual(['start:ringtone:tone:default']);
    expect(noSink.mediaDevices.enumerateDevices).not.toHaveBeenCalled();
    await a.softphone.destroy();

    const off = setup();
    const b = await createTestSoftphone({ plugins: [off.plugin] });
    b.engine.simulateIncomingCall();
    await tick();
    expect(off.log).toEqual(['start:ringtone:tone:default']);
    await b.softphone.destroy();
  });

  it('asks for the microphone once at start-up so output devices are visible', async () => {
    const s = setup();
    const request = vi.spyOn(Softphone.prototype, 'requestMicrophone').mockResolvedValue('granted');
    const { softphone } = await createTestSoftphone({ config: { ringAllOutputs: true }, plugins: [s.plugin] });
    await softphone.updateConfig({ displayName: 'x' });
    expect(request).toHaveBeenCalledTimes(1);
    request.mockRestore();
    await softphone.destroy();
  });
});

describe('ringtone URL', () => {
  it('follows config changes without a restart', async () => {
    const s = setup();
    const { softphone, engine } = await createTestSoftphone({ config: { ringtoneUrl: '/a.wav' }, plugins: [s.plugin] });
    const a = engine.simulateIncomingCall();
    engine.simulateRemoteHangup(a);
    await softphone.updateConfig({ ringtoneUrl: '/b.wav' });
    engine.simulateIncomingCall();
    expect(s.log.filter((l) => l.startsWith('start:'))).toEqual(['start:ringtone:/a.wav:default', 'start:ringtone:/b.wav:default']);
    await softphone.destroy();
  });

  it('falls back to the built-in tone when the file cannot be played, once per page', () => {
    const audio: { listeners: Record<string, () => void>; play: () => Promise<void> }[] = [];
    const createAudio = () => {
      const el = {
        listeners: {} as Record<string, () => void>,
        addEventListener(t: string, f: () => void) {
          el.listeners[t] = f;
        },
        play: () => Promise.resolve(),
        pause() {},
        removeAttribute() {},
        load() {},
      };
      audio.push(el);
      return el as unknown as HTMLAudioElement;
    };
    const onFallback = vi.fn();
    const p = new SoundLoopPlayer('/missing.wav', { frequencies: [400], cadence: [1] }, 1, onFallback, createAudio);
    const tone = vi.spyOn((p as unknown as { tone: { start: () => void } }).tone, 'start').mockImplementation(() => undefined);
    p.start(undefined);
    expect(tone).not.toHaveBeenCalled();
    audio[0]!.listeners.error!(); // 404
    expect(onFallback).toHaveBeenCalledWith('/missing.wav');
    expect(tone).toHaveBeenCalledTimes(1);
    p.stop();

    // A second player for the same URL goes straight to the tone, without a new warning.
    const again = new SoundLoopPlayer('/missing.wav', { frequencies: [400], cadence: [1] }, 1, onFallback, createAudio);
    const tone2 = vi.spyOn((again as unknown as { tone: { start: () => void } }).tone, 'start').mockImplementation(() => undefined);
    again.start(undefined);
    expect(tone2).toHaveBeenCalledTimes(1);
    expect(audio).toHaveLength(1);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });
});

describe('disableHangup and call alerts', () => {
  it('shows only Answer on the alert, and ignores a stale Decline', async () => {
    const shown: NotificationOptions[] = [];
    const reg = {
      showNotification: vi.fn(async (_t: string, o: NotificationOptions) => void shown.push(o)),
      getNotifications: vi.fn(async () => []),
    };
    const listeners: ((e: MessageEvent) => void)[] = [];
    const container = {
      getRegistration: vi.fn(async () => reg),
      addEventListener: (_: string, f: (e: MessageEvent) => void) => listeners.push(f),
      removeEventListener: () => undefined,
    };
    const Notification = Object.assign(function () {}, { permission: 'granted', maxActions: 2, requestPermission: async () => 'granted' });
    const { softphone, engine } = await createTestSoftphone({
      config: { disableHangup: true },
      plugins: [
        browserNotificationsPlugin({
          when: 'always',
          NotificationImpl: Notification as never,
          serviceWorkerContainer: container as never,
        }),
      ],
    });
    await new Promise((r) => setTimeout(r, 0));
    const engineId = engine.simulateIncomingCall();
    await vi.waitFor(() => expect(shown).toHaveLength(1));
    expect((shown[0] as { actions?: { action: string }[] }).actions?.map((a) => a.action)).toEqual(['answer']);
    const call = callByEngineIncoming(softphone, engineId);
    const reject = vi.spyOn(softphone, 'reject');
    const data = shown[0]!.data as { instance: string };
    listeners.forEach((l) => l({ data: { type: 'sipkit:incoming-call-action', action: 'decline', callId: call.id, instance: data.instance } } as MessageEvent));
    expect(reject).not.toHaveBeenCalled();
    await softphone.destroy();
  });
});
