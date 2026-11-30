import { describe, expect, it, vi } from 'vitest';
import { createTestSoftphone } from '../testing';
import { createMemoryStorage } from '../storage';
import { callHistoryPlugin, type CallHistoryApi } from './call-history';
import { contactsPlugin, type ContactsApi } from './contacts';
import { ringtonePlugin, type RingtoneApi } from './ringtone';
import {
  browserNotificationsPlugin,
  INCOMING_CALL_ACTION_MESSAGE,
  type BrowserNotificationsApi,
  type IncomingCallNotificationData,
  type NotificationRegistrationLike,
  type NotificationWorkerContainerLike,
} from './browser-notifications';
import { ToneLoopPlayer, UrlLoopPlayer, type LoopPlayer } from './tone-player';
import { callByEngineIncoming, flush } from '../__tests__/helpers';

describe('callHistoryPlugin', () => {
  it('persists CDRs newest-first, capped, and survives restarts', async () => {
    const storage = createMemoryStorage();
    const { softphone, engine } = await createTestSoftphone({ storage, plugins: [callHistoryPlugin({ max: 2 })] });
    const history = softphone.plugin<CallHistoryApi>('call-history')!;
    const onChange = vi.fn();
    history.onChange(onChange);
    for (const n of ['1', '2', '3']) {
      const c = await softphone.call(n);
      engine.simulateRemoteHangup(c.id);
    }
    expect(history.list().map((r) => r.called)).toEqual(['3', '2']);
    expect(onChange).toHaveBeenCalledTimes(3);
    await softphone.destroy();

    const again = await createTestSoftphone({ storage, plugins: [callHistoryPlugin({ max: 2 })] });
    const h2 = again.softphone.plugin<CallHistoryApi>('call-history')!;
    expect(h2.list()).toHaveLength(2);
    h2.remove(h2.list()[0]!.callId);
    expect(h2.list()).toHaveLength(1);
    h2.clear();
    expect(h2.list()).toEqual([]);
  });

  it('records busy rejections', async () => {
    const { softphone, engine } = await createTestSoftphone({
      config: { rejectOnBusy: true },
      plugins: [callHistoryPlugin()],
    });
    await softphone.call('1');
    engine.simulateIncomingCall({ remoteNumber: '777' });
    expect(softphone.plugin<CallHistoryApi>('call-history')!.list()[0]).toMatchObject({ caller: '777', reason: 'busy' });
  });
});

describe('contactsPlugin', () => {
  it('supports CRUD, search and number lookup with persistence', async () => {
    const storage = createMemoryStorage();
    const { softphone } = await createTestSoftphone({
      storage,
      plugins: [contactsPlugin({ initial: [{ name: 'Zed', number: '1009' }] })],
    });
    const contacts = softphone.plugin<ContactsApi>('contacts')!;
    const onChange = vi.fn();
    contacts.onChange(onChange);
    const alice = contacts.add({ name: ' Alice ', number: '+1 (555) 010-0001', email: 'alice@x.com' });
    contacts.add({ name: 'Bob', number: '1002', notes: 'support desk' });
    expect(contacts.list().map((c) => c.name)).toEqual(['Alice', 'Bob', 'Zed']);
    expect(contacts.search('ali').map((c) => c.name)).toEqual(['Alice']);
    expect(contacts.search('555-010').map((c) => c.name)).toEqual(['Alice']);
    expect(contacts.search('desk').map((c) => c.name)).toEqual(['Bob']);
    expect(contacts.search('').length).toBe(3);
    expect(contacts.findByNumber('+15550100001')?.id).toBe(alice.id);
    expect(contacts.update(alice.id, { favorite: true }).favorite).toBe(true);
    expect(() => contacts.update('nope', {})).toThrow(RangeError);
    expect(() => contacts.add({ name: '', number: '1' })).toThrow(TypeError);
    expect(() => contacts.add({ name: 'x', number: '--' })).toThrow(TypeError);
    contacts.remove(alice.id);
    expect(contacts.get(alice.id)).toBeUndefined();
    expect(onChange).toHaveBeenCalledTimes(4);

    const again = await createTestSoftphone({ storage, plugins: [contactsPlugin({ initial: [{ name: 'Q', number: '1' }] })] });
    expect(again.softphone.plugin<ContactsApi>('contacts')!.list().map((c) => c.name)).toEqual(['Bob', 'Zed']);
  });
});

describe('ringtonePlugin', () => {
  function recorder() {
    const log: string[] = [];
    const createPlayer = (kind: 'ringtone' | 'ringback', url: string | undefined): LoopPlayer => ({
      start: (sink, gain) => log.push(`start:${kind}:${url ?? 'tone'}:${sink ?? '-'}:${gain ?? 1}`),
      stop: () => log.push(`stop:${kind}`),
    });
    return { log, createPlayer };
  }

  it('plays ringtone on incoming, stops on answer, plays ringback on outgoing ringing', async () => {
    const { log, createPlayer } = recorder();
    const { softphone, engine } = await createTestSoftphone({
      config: { ringtoneUrl: 'ring.mp3' },
      plugins: [ringtonePlugin({ createPlayer })],
    });
    const ringtone = softphone.plugin<RingtoneApi>('ringtone')!;
    const id = engine.simulateIncomingCall();
    expect(ringtone.playing).toBe('ringtone');
    await softphone.answer(callByEngineIncoming(softphone, id).id);
    expect(ringtone.playing).toBeNull();
    await softphone.hangup();
    const out = await softphone.call('1002');
    engine.simulateRinging(out.id);
    expect(ringtone.playing).toBe('ringback');
    engine.simulateEarlyMedia(out.id);
    expect(ringtone.playing).toBeNull();
    expect(log).toEqual(['start:ringtone:ring.mp3:-:1', 'stop:ringtone', 'start:ringback:tone:-:1', 'stop:ringback']);
  });

  it('uses the ringer device and volume, supports silence, stops on dispose', async () => {
    const { log, createPlayer } = recorder();
    const { softphone, engine } = await createTestSoftphone({ plugins: [ringtonePlugin({ createPlayer })] });
    await softphone.setDevice('ringer', 'usb-ring');
    softphone.setVolume('ringer', 0.5);
    const id = engine.simulateIncomingCall();
    expect(log.at(-1)).toBe('start:ringtone:tone:usb-ring:0.5');
    softphone.plugin<RingtoneApi>('ringtone')!.silence();
    expect(log.at(-1)).toBe('stop:ringtone');
    engine.simulateIncomingCall({ remoteNumber: '3' }); // a new call rings again
    expect(log.at(-1)).toMatch(/^start:ringtone/);
    engine.simulateCallEnded(id, 'cancelled');
    await softphone.destroy();
    expect(log.at(-1)).toBe('stop:ringtone');
  });

  it('UrlLoopPlayer loops the URL and ToneLoopPlayer schedules a cadence', async () => {
    const el = { src: '', loop: false, volume: 1, play: vi.fn(async () => undefined), pause: vi.fn(), removeAttribute: vi.fn(), load: vi.fn() };
    const url = new UrlLoopPlayer('a.mp3', 0.5, () => el as unknown as HTMLAudioElement);
    url.start(undefined, 0.5);
    await Promise.resolve();
    await Promise.resolve();
    expect(el).toMatchObject({ src: 'a.mp3', loop: true, volume: 0.25 });
    expect(el.play).toHaveBeenCalled();
    url.stop();
    expect(el.pause).toHaveBeenCalled();

    vi.useFakeTimers();
    const setValueAtTime = vi.fn();
    const node = () => ({ connect: vi.fn(), start: vi.fn(), frequency: { value: 0 }, gain: { value: 0, setValueAtTime } });
    const ctx = {
      currentTime: 0,
      state: 'running',
      close: vi.fn(async () => undefined),
      createGain: node,
      createOscillator: node,
      createMediaStreamDestination: () => ({ stream: {} }),
    };
    const audio = { srcObject: null as unknown, play: vi.fn(async () => undefined), pause: vi.fn() };
    const tone = new ToneLoopPlayer(
      { frequencies: [400, 450], cadence: [1, 2] },
      1,
      () => ctx as unknown as AudioContext,
      () => audio as unknown as HTMLAudioElement,
    );
    tone.start(undefined);
    expect(setValueAtTime).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(3000);
    expect(setValueAtTime).toHaveBeenCalledTimes(4);
    tone.stop();
    expect(ctx.close).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});

describe('browserNotificationsPlugin', () => {
  function fakeNotification(permission: NotificationPermission) {
    const instances: Array<{ title: string; options?: NotificationOptions; close: () => void; closed: boolean; onclick: null | (() => void) }> = [];
    class FakeNotification {
      static permission = permission;
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      closed = false;
      onclick: null | (() => void) = null;
      constructor(public title: string, public options?: NotificationOptions) {
        instances.push(this);
      }
      close() {
        this.closed = true;
      }
    }
    return { Impl: FakeNotification as unknown as typeof Notification, instances };
  }

  it('notifies for incoming calls while hidden and closes on answer', async () => {
    const { Impl, instances } = fakeNotification('granted');
    const { softphone, engine } = await createTestSoftphone({
      plugins: [browserNotificationsPlugin({ NotificationImpl: Impl, isPageHidden: () => true })],
    });
    const id = engine.simulateIncomingCall({ remoteNumber: '2000', remoteDisplayName: 'Bob' });
    expect(instances).toHaveLength(1);
    expect(instances[0]).toMatchObject({ title: 'Incoming call', options: { body: 'Bob (2000)' } });
    await softphone.answer(callByEngineIncoming(softphone, id).id);
    expect(instances[0]!.closed).toBe(true);
  });

  it('skips when visible, not granted, or outgoing; exposes permission API', async () => {
    const granted = fakeNotification('granted');
    let hidden = false;
    const a = await createTestSoftphone({
      plugins: [browserNotificationsPlugin({ NotificationImpl: granted.Impl, isPageHidden: () => hidden })],
    });
    a.engine.simulateIncomingCall();
    await a.softphone.call('1');
    hidden = true;
    await a.softphone.call('2').catch(() => undefined);
    expect(granted.instances).toHaveLength(0);

    const denied = fakeNotification('default');
    const b = await createTestSoftphone({
      plugins: [browserNotificationsPlugin({ NotificationImpl: denied.Impl, isPageHidden: () => true })],
    });
    b.engine.simulateIncomingCall();
    expect(denied.instances).toHaveLength(0);
    const api = b.softphone.plugin<BrowserNotificationsApi>('browser-notifications')!;
    expect(api.supported).toBe(true);
    expect(api.permission).toBe('default');
    expect(await api.requestPermission()).toBe('granted');
  });
});

describe('browserNotificationsPlugin with a service worker', () => {
  function fakeNotificationCtor(maxActions?: number) {
    const plain: Array<{ title: string; closed: boolean }> = [];
    class FakeNotification {
      static permission: NotificationPermission = 'granted';
      static maxActions = maxActions;
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      closed = false;
      onclick: null | (() => void) = null;
      constructor(public title: string) {
        plain.push(this);
      }
      close() {
        this.closed = true;
      }
    }
    return { Impl: FakeNotification as unknown as typeof Notification, plain };
  }

  function fakeWorker() {
    const shown: Array<{ title: string; options: NotificationOptions & Record<string, unknown>; closed: boolean }> = [];
    const registration: NotificationRegistrationLike = {
      active: {},
      showNotification: async (title, options) => void shown.push({ title, options: options as never, closed: false }),
      getNotifications: async (filter) =>
        shown
          .filter((n) => !n.closed && (!filter?.tag || n.options.tag === filter.tag))
          .map((n) => ({ tag: String(n.options.tag), close: () => void (n.closed = true) })),
    };
    const listeners = new Set<(e: { data: unknown }) => void>();
    const container: NotificationWorkerContainerLike = {
      getRegistration: vi.fn(async () => registration),
      register: vi.fn(async () => registration),
      addEventListener: (_t, l) => void listeners.add(l),
      removeEventListener: (_t, l) => void listeners.delete(l),
      startMessages: vi.fn(),
    };
    /** What the service worker posts back on a click (packages/ui/src/push/service-worker.ts). */
    const click = (action: 'answer' | 'decline' | 'open', index = shown.length - 1) => {
      const data = shown[index]!.options.data as IncomingCallNotificationData;
      for (const l of listeners) l({ data: { type: INCOMING_CALL_ACTION_MESSAGE, action, callId: data.callId, instance: data.instance } });
    };
    return { registration, container, shown, listeners, click };
  }

  async function setup(opts: { focused?: boolean; hidden?: boolean; maxActions?: number; worker?: boolean } = {}) {
    const n = fakeNotificationCtor(opts.maxActions);
    const w = fakeWorker();
    const focus = vi.fn();
    const state = { focused: opts.focused ?? false, hidden: opts.hidden ?? false };
    const t = await createTestSoftphone({
      plugins: [
        browserNotificationsPlugin({
          NotificationImpl: n.Impl,
          isPageHidden: () => state.hidden,
          hasFocus: () => state.focused,
          serviceWorkerContainer: opts.worker === false ? null : w.container,
          focusWindow: focus,
          labels: { answer: 'Pick up', decline: 'Not now' },
        }),
      ],
    });
    const api = t.softphone.plugin<BrowserNotificationsApi>('browser-notifications')!;
    await api.ready();
    return { ...t, ...n, ...w, focus, state, api };
  }

  it('shows Answer / Decline when the window has no focus, nothing when focused (default)', async () => {
    const s = await setup({ focused: true });
    s.engine.simulateIncomingCall({ remoteNumber: '2000' });
    await flush();
    expect(s.shown).toHaveLength(0);

    s.state.focused = false;
    const id = s.engine.simulateIncomingCall({ remoteNumber: '2001', remoteDisplayName: 'Ann' });
    await flush();
    const call = callByEngineIncoming(s.softphone, id);
    expect(s.shown).toHaveLength(1);
    expect(s.shown[0]).toMatchObject({
      title: 'Incoming call',
      options: {
        body: 'Ann (2001)',
        tag: `sipkit-ring-${call.id}`,
        requireInteraction: true,
        renotify: true,
        silent: false,
        actions: [
          { action: 'answer', title: 'Pick up' },
          { action: 'decline', title: 'Not now' },
        ],
        data: { sipkit: 'incoming-call', callId: call.id },
      },
    });
    expect(s.plain).toHaveLength(0);
    expect(s.container.startMessages).toHaveBeenCalled();
  });

  it("supports when: 'hidden' and the legacy onlyWhenHidden flag", async () => {
    const n = fakeNotificationCtor();
    const t = await createTestSoftphone({
      plugins: [browserNotificationsPlugin({ NotificationImpl: n.Impl, onlyWhenHidden: false, hasFocus: () => true, isPageHidden: () => false, serviceWorkerContainer: null })],
    });
    t.engine.simulateIncomingCall();
    expect(n.plain).toHaveLength(1);

    const m = fakeNotificationCtor();
    const u = await createTestSoftphone({
      plugins: [browserNotificationsPlugin({ NotificationImpl: m.Impl, when: 'hidden', hasFocus: () => false, isPageHidden: () => false, serviceWorkerContainer: null })],
    });
    u.engine.simulateIncomingCall();
    expect(m.plain).toHaveLength(0);
  });

  it('Answer from the worker answers the call and focuses the window', async () => {
    const s = await setup();
    const id = s.engine.simulateIncomingCall();
    await flush();
    const call = callByEngineIncoming(s.softphone, id);
    s.click('answer');
    await flush();
    expect(s.focus).toHaveBeenCalled();
    expect(s.softphone.getCall(call.id)?.state).toBe('connected');
    expect(s.shown[0]!.closed).toBe(true);
  });

  it('Decline from the worker rejects with 486 without focusing', async () => {
    const s = await setup();
    const id = s.engine.simulateIncomingCall();
    await flush();
    const call = callByEngineIncoming(s.softphone, id);
    const reject = vi.spyOn(s.softphone, 'reject');
    s.click('decline');
    await flush();
    expect(reject).toHaveBeenCalledWith(call.id, 486);
    expect(s.focus).not.toHaveBeenCalled();
    expect(s.softphone.getCall(call.id)).toBeUndefined();
  });

  it('ignores stale, unknown and foreign actions', async () => {
    const s = await setup();
    const id = s.engine.simulateIncomingCall();
    await flush();
    const call = callByEngineIncoming(s.softphone, id);
    const answer = vi.spyOn(s.softphone, 'answer');
    for (const l of s.listeners) {
      l({ data: { type: INCOMING_CALL_ACTION_MESSAGE, action: 'answer', callId: 'nope' } });
      l({ data: { type: INCOMING_CALL_ACTION_MESSAGE, action: 'answer', callId: call.id, instance: 'other-tab' } });
      l({ data: { type: 'something-else', action: 'answer', callId: call.id } });
    }
    expect(answer).not.toHaveBeenCalled();
    s.engine.simulateRemoteHangup(id);
    s.click('answer');
    await flush();
    expect(answer).not.toHaveBeenCalled();
  });

  it('closes the notification when the call is answered elsewhere, ends, or on dispose', async () => {
    const s = await setup();
    const a = s.engine.simulateIncomingCall();
    await flush();
    await s.softphone.answer(callByEngineIncoming(s.softphone, a).id); // e.g. answered in the app UI
    await flush();
    expect(s.shown[0]!.closed).toBe(true);

    const b = s.engine.simulateIncomingCall();
    await flush();
    expect(s.shown[1]!.closed).toBe(false);
    s.engine.simulateRemoteHangup(b);
    await flush();
    expect(s.shown[1]!.closed).toBe(true);

    s.engine.simulateIncomingCall();
    await flush();
    await s.softphone.destroy();
    await flush();
    expect(s.shown[2]!.closed).toBe(true);
    expect(s.listeners.size).toBe(0);
  });

  it('falls back to a plain notification without a worker', async () => {
    const s = await setup({ worker: false });
    s.engine.simulateIncomingCall();
    expect(s.plain).toHaveLength(1);
    expect(s.api.actionsSupported).toBe(false);
  });

  it('falls back when the container has no registration, and registers serviceWorkerUrl only when asked', async () => {
    const n = fakeNotificationCtor();
    const w = fakeWorker();
    w.container.getRegistration = vi.fn(async () => undefined);
    const t = await createTestSoftphone({
      plugins: [browserNotificationsPlugin({ NotificationImpl: n.Impl, hasFocus: () => false, serviceWorkerContainer: w.container })],
    });
    const api = t.softphone.plugin<BrowserNotificationsApi>('browser-notifications')!;
    await api.ready();
    t.engine.simulateIncomingCall();
    await flush();
    expect(n.plain).toHaveLength(1);
    expect(w.container.register).not.toHaveBeenCalled();

    const u = await createTestSoftphone({
      plugins: [
        browserNotificationsPlugin({
          NotificationImpl: n.Impl,
          hasFocus: () => false,
          serviceWorkerContainer: w.container,
          serviceWorkerUrl: '/sipkit-push-sw.js',
          serviceWorkerScope: '/',
        }),
      ],
    });
    await u.softphone.plugin<BrowserNotificationsApi>('browser-notifications')!.ready();
    expect(w.container.register).toHaveBeenCalledWith('/sipkit-push-sw.js', { scope: '/' });
    expect(u.softphone.plugin<BrowserNotificationsApi>('browser-notifications')!.actionsSupported).toBe(true);
  });

  it('actionsSupported needs a worker and maxActions > 0', async () => {
    expect((await setup()).api.actionsSupported).toBe(true);
    expect((await setup({ maxActions: 2 })).api.actionsSupported).toBe(true);
    expect((await setup({ maxActions: 0 })).api.actionsSupported).toBe(false);
    expect((await setup({ worker: false })).api.actionsSupported).toBe(false);
  });

  it('test() shows a sample notification even when focused', async () => {
    const s = await setup({ focused: true });
    expect(await s.api.test({ body: 'This is how calls will look' })).toBe(true);
    expect(s.shown[0]).toMatchObject({
      title: 'Incoming call',
      options: { body: 'This is how calls will look', data: { callId: 'sipkit-test', test: true } },
    });
    s.click('answer'); // nothing to answer: ignored
    s.click('open');
    expect(s.focus).toHaveBeenCalledTimes(1);

    const p = await setup({ worker: false });
    expect(await p.api.test()).toBe(true);
    expect(p.plain[0]!.title).toBe('Incoming call');

    const n = fakeNotificationCtor();
    (n.Impl as unknown as { permission: string }).permission = 'denied';
    const d = await createTestSoftphone({ plugins: [browserNotificationsPlugin({ NotificationImpl: n.Impl, serviceWorkerContainer: null })] });
    expect(await d.softphone.plugin<BrowserNotificationsApi>('browser-notifications')!.test()).toBe(false);
  });
});
