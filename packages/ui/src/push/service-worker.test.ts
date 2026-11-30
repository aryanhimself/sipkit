import { describe, expect, it, vi } from 'vitest';
import {
  INCOMING_CALL_ACTION_MESSAGE,
  INCOMING_CALL_NOTIFICATION_KIND,
  browserNotificationsPlugin,
  type BrowserNotificationsApi,
  type NotificationWorkerContainerLike,
  PUSH_LAUNCH_PARAMS,
  PUSH_NOTIFICATION_TAG,
  PUSH_WORKER_CONFIG_MESSAGE,
  PUSH_WORKER_MESSAGE,
  parseLaunch,
} from 'sipkit-core';
import { createTestSoftphone } from 'sipkit-core/testing';
import { CALL_ACTION_MESSAGE, CALL_NOTIFICATION_KIND, CONFIG_MESSAGE, LAUNCH_MESSAGE, LAUNCH_PARAMS, NOTIFICATION_TAG, installPushWorker, type PushWorkerScope } from './service-worker';

const NOW = 1_800_000_000_000;

type FakeWindow = { url: string; id?: string; focused?: boolean; visibilityState?: string };

function fakeScope(windows: FakeWindow[] = []) {
  const listeners = new Map<string, (e: unknown) => void>();
  const shown: Array<{ title: string; options: Record<string, unknown>; closed: boolean }> = [];
  const posted: unknown[] = [];
  const opened: string[] = [];
  const fetches: Array<{ url: string; init: Record<string, unknown> }> = [];
  const store = new Map<string, unknown>();
  const clients = windows.map((w) => ({
    ...w,
    focus: vi.fn(async function (this: unknown) {
      return client;
    }),
    postMessage: vi.fn((m: unknown) => void posted.push(m)),
  }));
  const client = clients[0]!;
  const scope: PushWorkerScope = {
    registration: {
      scope: 'https://app.test/',
      showNotification: async (title, options) => void shown.push({ title, options, closed: false }),
      getNotifications: async (filter) =>
        shown
          .filter((n) => !n.closed && (!filter?.tag || n.options.tag === filter.tag))
          .map((n) => ({ tag: String(n.options.tag), data: n.options.data, close: () => void (n.closed = true) })),
    },
    clients: {
      matchAll: async () => clients,
      openWindow: async (url) => {
        opened.push(url);
        return null;
      },
      claim: async () => undefined,
    },
    skipWaiting: async () => undefined,
    addEventListener: (type, l) => void listeners.set(type, l as (e: unknown) => void),
    caches: {
      open: async () => ({
        match: async (k: string) => (store.has(k) ? { json: async () => store.get(k) } : undefined),
        put: async (k: string, res: unknown) => void store.set(k, await (res as Response).json()),
      }),
    },
    fetch: async (url, init) => {
      fetches.push({ url, init });
      return {};
    },
  };
  const fire = async (type: string, event: Record<string, unknown>) => {
    const waits: Promise<unknown>[] = [];
    listeners.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  return { scope, shown, posted, opened, fetches, fire, listeners, clients };
}

const incoming = {
  v: 1,
  type: 'incoming-call',
  callId: '1800000000.7',
  extension: '1002',
  callerId: '1001',
  callerName: 'Front desk',
  at: NOW,
  ttl: 45,
  decline: { exp: 99, sig: 'sig' },
};

describe('push service worker', () => {
  it('uses the same protocol constants as core', () => {
    expect(LAUNCH_PARAMS).toEqual(PUSH_LAUNCH_PARAMS);
    expect(LAUNCH_MESSAGE).toBe(PUSH_WORKER_MESSAGE);
    expect(CONFIG_MESSAGE).toBe(PUSH_WORKER_CONFIG_MESSAGE);
    expect(NOTIFICATION_TAG).toBe(PUSH_NOTIFICATION_TAG);
  });

  it('shows an incoming call notification with Answer / Decline, localised by the page', async () => {
    const f = fakeScope();
    installPushWorker(f.scope, () => NOW + 1000);
    await f.fire('message', { data: { type: CONFIG_MESSAGE, config: { appUrl: 'https://app.test/phone', labels: { title: 'आगमन कल', answer: 'उत्तर' } } } });
    await f.fire('push', { data: { json: () => incoming } });
    expect(f.shown).toHaveLength(1);
    expect(f.shown[0]!.title).toBe('आगमन कल');
    expect(f.shown[0]!.options).toMatchObject({
      body: 'Front desk (1001) is calling',
      tag: 'sipkit-call-1800000000.7',
      requireInteraction: true,
      actions: [
        { action: 'answer', title: 'उत्तर' },
        { action: 'decline', title: 'Decline' },
      ],
    });
  });

  it('skips stale calls and closes cancelled ones', async () => {
    const f = fakeScope();
    const api = installPushWorker(f.scope, () => NOW + 60_000);
    await api.handlePush(incoming);
    expect(f.shown).toHaveLength(0);
    const g = fakeScope();
    const api2 = installPushWorker(g.scope, () => NOW);
    await api2.handlePush(incoming);
    await api2.handlePush({ v: 1, type: 'call-cancelled', callId: incoming.callId, extension: '1002' });
    expect(g.shown[0]!.closed).toBe(true);
  });

  it('Answer focuses the open softphone and posts the launch', async () => {
    const f = fakeScope([{ url: 'https://app.test/phone?tab=1' }]);
    const api = installPushWorker(f.scope, () => NOW);
    await f.fire('message', { data: { type: CONFIG_MESSAGE, config: { appUrl: 'https://app.test/phone' } } });
    await api.handleClick({ tag: 'x', data: incoming, close: vi.fn() }, 'answer');
    expect(f.posted).toEqual([{ type: LAUNCH_MESSAGE, launch: { action: 'answer', pushCallId: incoming.callId, caller: '1001' } }]);
    expect(f.opened).toHaveLength(0);
  });

  it('opens the app with a deep link core understands when no tab is open', async () => {
    const f = fakeScope();
    const api = installPushWorker(f.scope, () => NOW);
    await f.fire('message', { data: { type: CONFIG_MESSAGE, config: { appUrl: 'https://app.test/phone?tab=1' } } });
    await api.handleClick({ tag: 'x', data: incoming, close: vi.fn() }, '');
    const url = new URL(f.opened[0]!);
    expect(url.pathname).toBe('/phone');
    expect(url.searchParams.get('tab')).toBe('1');
    expect(parseLaunch(url.search)).toEqual({ action: 'open', pushCallId: incoming.callId, caller: '1001', at: NOW });
  });

  it('Decline posts the signed decline to the push service', async () => {
    const f = fakeScope();
    const api = installPushWorker(f.scope, () => NOW);
    await f.fire('message', { data: { type: CONFIG_MESSAGE, config: { serviceUrl: 'https://push.test/' } } });
    await api.handleClick({ tag: 'x', data: incoming, close: vi.fn() }, 'decline');
    expect(f.fetches[0]!.url).toBe('https://push.test/calls/1800000000.7/decline');
    expect(JSON.parse(String(f.fetches[0]!.init.body))).toEqual({ extension: '1002', exp: 99, sig: 'sig' });
    expect(f.opened).toHaveLength(0);
  });
});

describe('service worker: call notifications from the page', () => {
  const pageCall = (extra: Record<string, unknown> = {}) => ({
    sipkit: 'incoming-call',
    callId: 'c-1',
    instance: 'tab-a',
    url: 'https://app.test/phone?x=1',
    ...extra,
  });

  it('uses the same constants as core', () => {
    expect(CALL_ACTION_MESSAGE).toBe(INCOMING_CALL_ACTION_MESSAGE);
    expect(CALL_NOTIFICATION_KIND).toBe(INCOMING_CALL_NOTIFICATION_KIND);
  });

  it('Answer focuses the tab that showed it and posts the action to the tabs', async () => {
    const f = fakeScope([{ url: 'https://app.test/other' }, { url: 'https://app.test/phone?x=1' }]);
    installPushWorker(f.scope);
    const close = vi.fn();
    await f.fire('notificationclick', { notification: { tag: 'sipkit-ring-c-1', data: pageCall(), close }, action: 'answer' });
    expect(close).toHaveBeenCalled();
    expect(f.clients[1]!.focus).toHaveBeenCalled();
    expect(f.clients[0]!.focus).not.toHaveBeenCalled();
    expect(f.clients[1]!.postMessage).toHaveBeenCalledWith({ type: CALL_ACTION_MESSAGE, action: 'answer', callId: 'c-1', instance: 'tab-a' });
    expect(f.opened).toHaveLength(0);
    expect(f.fetches).toHaveLength(0);
  });

  it('prefers the client id, then the focused / visible tab', async () => {
    const f = fakeScope([{ url: 'https://app.test/a', id: 'w1' }, { url: 'https://app.test/b', id: 'w2', visibilityState: 'visible' }]);
    const api = installPushWorker(f.scope);
    await api.handleClick({ tag: 't', data: pageCall({ url: undefined }), close: vi.fn() }, '');
    expect(f.clients[1]!.focus).toHaveBeenCalled();
    await api.handleClick({ tag: 't', data: pageCall({ clientId: 'w1' }), close: vi.fn() }, 'answer');
    expect(f.clients[0]!.focus).toHaveBeenCalled();
    expect(f.posted.at(-1)).toMatchObject({ action: 'answer' });
    expect(f.posted.at(-3)).toMatchObject({ action: 'open' });
  });

  it('Decline posts without focusing', async () => {
    const f = fakeScope([{ url: 'https://app.test/phone?x=1' }]);
    const api = installPushWorker(f.scope);
    await api.handleClick({ tag: 't', data: pageCall(), close: vi.fn() }, 'decline');
    expect(f.clients[0]!.focus).not.toHaveBeenCalled();
    expect(f.posted).toEqual([{ type: CALL_ACTION_MESSAGE, action: 'decline', callId: 'c-1', instance: 'tab-a' }]);
  });

  it('opens the app when no tab is left (not for Decline)', async () => {
    const f = fakeScope();
    const api = installPushWorker(f.scope);
    await api.handleClick({ tag: 't', data: pageCall(), close: vi.fn() }, 'decline');
    expect(f.opened).toEqual([]);
    await api.handleClick({ tag: 't', data: pageCall(), close: vi.fn() }, 'answer');
    expect(f.opened).toEqual(['https://app.test/phone?x=1']);
    await api.handleClick({ tag: 't', data: pageCall({ url: undefined }), close: vi.fn() }, '');
    expect(f.opened[1]).toBe('https://app.test/');
  });

  it('round trip: plugin notification → worker click → the page answers / declines', async () => {
    const f = fakeScope([{ url: 'https://app.test/phone' }]);
    installPushWorker(f.scope);
    const listeners = new Set<(e: { data: unknown }) => void>();
    const container: NotificationWorkerContainerLike = {
      getRegistration: async () => ({ active: {}, ...f.scope.registration }) as never,
      addEventListener: (_t, l) => void listeners.add(l),
      removeEventListener: (_t, l) => void listeners.delete(l),
    };
    class FakeNotification {
      static permission = 'granted';
      static requestPermission = async () => 'granted';
      close() {}
    }
    const focusWindow = vi.fn();
    const { softphone, engine } = await createTestSoftphone({
      plugins: [
        browserNotificationsPlugin({
          NotificationImpl: FakeNotification as unknown as typeof Notification,
          hasFocus: () => false,
          serviceWorkerContainer: container,
          focusWindow,
        }),
      ],
    });
    await softphone.plugin<BrowserNotificationsApi>('browser-notifications')!.ready();
    const flush = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    const clickAndDeliver = async (action: string) => {
      const n = f.shown.at(-1)!;
      f.posted.length = 0;
      await f.fire('notificationclick', {
        notification: { tag: String(n.options.tag), data: n.options.data, close: () => void (n.closed = true) },
        action,
      });
      for (const m of f.posted) for (const l of listeners) l({ data: m });
      await flush();
    };

    engine.simulateIncomingCall({ remoteNumber: '2000' });
    await flush();
    expect(f.shown).toHaveLength(1);
    const first = softphone.getSnapshot().calls[0]!;
    await clickAndDeliver('answer');
    expect(f.clients[0]!.focus).toHaveBeenCalled();
    expect(softphone.getCall(first.id)?.state).toBe('connected');
    await softphone.hangup(first.id);

    engine.simulateIncomingCall({ remoteNumber: '2001' });
    await flush();
    expect(f.shown).toHaveLength(2);
    const second = softphone.getSnapshot().calls.find((c) => c.remoteNumber === '2001')!;
    await clickAndDeliver('decline');
    expect(softphone.getCall(second.id)).toBeUndefined();
    await softphone.destroy();
  });
});
