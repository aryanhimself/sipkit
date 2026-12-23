import { describe, expect, it, vi } from 'vitest';
import { MessageChannel as NodeMessageChannel } from 'node:worker_threads';
import { createTestSoftphone } from '../testing';
import { resolveConfig, type SoftphoneConfigInput } from '../config';
import type { SoftphoneApi } from '../types';
import {
  EXTENSION_BRIDGE_NS,
  EXTENSION_PRESENCE_ATTRIBUTE,
  MessagePortTransport,
  RemoteSoftphone,
  connectExtension,
  createCdrLog,
  createLoopbackPair,
  createSharedSoftphone,
  isExtensionPresent,
  isExtensionWindowMessage,
  parseClientMessage,
  parseHostMessage,
  pickPreferences,
  pickProvisioning,
  publicConfig,
  remoteMessage,
  sanitizeSnapshot,
  serveSoftphone,
  validateCommand,
  type ChannelLike,
  type LocksLike,
  type SharedSoftphone,
} from './index';

const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(check: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('protocol', () => {
  it('whitelists commands and checks their arguments', () => {
    expect(validateCommand('call', ['1002'])).toBe(true);
    expect(validateCommand('call', ['1002', { video: true }])).toBe(true);
    expect(validateCommand('call', ['1002', { video: true, evil: 1 }])).toBe(false);
    expect(validateCommand('call', [''])).toBe(false);
    expect(validateCommand('call', [42])).toBe(false);
    expect(validateCommand('hold', ['yes'])).toBe(false);
    expect(validateCommand('sendDtmf', ['12#*'])).toBe(true);
    expect(validateCommand('sendDtmf', ['<script>'])).toBe(false);
    expect(validateCommand('reject', ['c1', 200])).toBe(false);
    expect(validateCommand('hangup', ['c1', 'extra'])).toBe(false);
    expect(validateCommand('start', [])).toBe(false);
    expect(validateCommand('stop', [])).toBe(false);
    expect(validateCommand('plugin', ['x'])).toBe(false);
    expect(validateCommand('__proto__', [])).toBe(false);
    expect(validateCommand('setVolume', ['speaker', 2])).toBe(false);
  });

  it('parses only namespaced, versioned, well-formed messages', () => {
    expect(parseClientMessage(remoteMessage({ type: 'hello', clientId: 'abc' }))).not.toBeNull();
    expect(parseClientMessage({ type: 'hello', clientId: 'abc' })).toBeNull();
    expect(parseClientMessage({ ...remoteMessage({ type: 'hello', clientId: 'abc' }), v: 2 })).toBeNull();
    expect(parseClientMessage(remoteMessage({ type: 'hello', clientId: 'a b' }))).toBeNull();
    expect(parseClientMessage(remoteMessage({ type: 'command', id: 1, name: 'call', args: ['1'] }))).not.toBeNull();
    expect(parseClientMessage(remoteMessage({ type: 'command', id: -1, name: 'call', args: ['1'] }))).toBeNull();
    expect(parseClientMessage(remoteMessage({ type: 'command', id: 1, name: 'stop', args: [] } as never))).toBeNull();
    // A host message is not a client message and vice versa.
    expect(parseClientMessage(remoteMessage({ type: 'state', snapshot: {} } as never))).toBeNull();
    expect(parseHostMessage(remoteMessage({ type: 'state', snapshot: { app: 'x' } } as never))).toBeNull();
    expect(parseHostMessage(remoteMessage({ type: 'event', name: 'log', payload: {} } as never))).toBeNull();
  });

  it('never shares secrets in the config', () => {
    const cfg = resolveConfig({
      username: '1001',
      password: 'hunter2',
      registerHeaders: ['Authorization: Bearer abc'],
      extraHeaders: ['X-Secret: 1'],
      iceServers: [{ urls: 'turn:t', username: 'u', credential: 'turnpw' }],
      voicemail: { enabled: true, api: { baseUrl: 'https://vm', token: 'vmtoken', getToken: async () => 'x' } },
      push: { enabled: true, token: 'pushtoken' },
    });
    const pub = publicConfig(cfg);
    const text = JSON.stringify(pub);
    for (const secret of ['hunter2', 'Bearer abc', 'X-Secret', 'turnpw', 'vmtoken', 'pushtoken']) expect(text).not.toContain(secret);
    expect(pub.username).toBe('1001');
    // The UI can still build a config from it.
    expect(resolveConfig(pub).voicemail.enabled).toBe(true);
  });

  it('validates preference keys from updateConfig', () => {
    expect(
      pickPreferences({
        audioProcessing: { noiseSuppression: false, evil: 1, voiceIsolation: 'yes' },
        techPrefix: '9',
        techPrefixMinDigits: 7.5,
        password: 'p',
      }),
    ).toEqual({ audioProcessing: { noiseSuppression: false }, techPrefix: '9' });
    expect(pickPreferences({ maxLines: 6 })).toEqual({ maxLines: 6 });
    expect(pickPreferences({ maxLines: 9 })).toEqual({});
  });

  it('keeps only provisioning keys from updateConfig', () => {
    expect(
      pickProvisioning({ username: '1002', password: 'p', techPrefix: '9', registerHeaders: ['Authorization: Bearer t'], websocketUrls: 'nope' }),
    ).toEqual({ username: '1002', password: 'p', registerHeaders: ['Authorization: Bearer t'] });
  });
});

async function hostWithClient(api: SoftphoneApi) {
  const [clientEnd, hostEnd] = createLoopbackPair();
  const cdrLog = createCdrLog(api);
  const session = serveSoftphone(api, hostEnd, { host: { kind: 'local', engine: 'fake' }, cdrLog });
  const remote = new RemoteSoftphone();
  await remote.connect(clientEnd);
  return { remote, session, clientEnd, hostEnd };
}

describe('RemoteSoftphone over a host session', () => {
  it('mirrors state and executes commands on the host instance', async () => {
    const { softphone, engine } = await createTestSoftphone();
    const { remote } = await hostWithClient(softphone);
    expect(remote.status).toBe('connected');
    expect(remote.getSnapshot().registration.state).toBe('registered');
    expect(remote.config.username).toBe('1001');
    expect(remote.config.password).toBe('');

    const created = vi.fn();
    remote.on('call:created', created);
    engine.simulateIncomingCall({ remoteNumber: '1002' });
    await until(() => remote.getSnapshot().calls.length === 1);
    expect(created).toHaveBeenCalled();
    const id = remote.getSnapshot().calls[0]!.id;
    expect(id).toBe(softphone.getSnapshot().calls[0]!.id);

    await remote.answer(id);
    await until(() => remote.getSnapshot().calls[0]?.state === 'connected');
    remote.mute(true, id);
    await until(() => softphone.getSnapshot().calls[0]?.muted === true);
    await remote.hold(true, id);
    expect(softphone.getSnapshot().calls[0]?.hold).not.toBe('none');

    await expect(remote.sendDtmf('<x>')).rejects.toThrow(/refused/i);
    await remote.hangup(id);
    await until(() => remote.getSnapshot().calls.length === 0);
    // Recent calls come from the host's CDR log.
    const history = remote.plugin<{ list(): unknown[] }>('call-history');
    expect(history?.list()).toHaveLength(1);
  });

  it('applies provisioning and preference keys from a client, nothing else', async () => {
    const { softphone } = await createTestSoftphone();
    const { remote } = await hostWithClient(softphone);
    await remote.updateConfig({ displayName: 'Agent', techPrefix: '9', autoAnswer: true } as never);
    expect(softphone.config.displayName).toBe('Agent');
    expect(softphone.config.techPrefix).toBe('9');
    expect(softphone.config.autoAnswer).toBe(false);
  });

  it('sends preference changes to onPreferences without provisioning', async () => {
    const { softphone } = await createTestSoftphone();
    const [clientEnd, hostEnd] = createLoopbackPair();
    const onUpdateConfig = vi.fn(async () => undefined);
    const onPreferences = vi.fn(async () => undefined);
    serveSoftphone(softphone, hostEnd, { host: { kind: 'extension', engine: 'fake' }, onUpdateConfig, onPreferences });
    const remote = new RemoteSoftphone();
    await remote.connect(clientEnd);
    const audio = { noiseSuppression: false, echoCancellation: true, autoGainControl: true, voiceIsolation: true };
    await remote.updateConfig({ audioProcessing: audio, techPrefixMinDigits: 7 });
    expect(onPreferences).toHaveBeenCalledWith({ audioProcessing: audio, techPrefixMinDigits: 7 });
    expect(onUpdateConfig).not.toHaveBeenCalled(); // no approval window for a settings switch
    await remote.updateConfig({ username: '1002', techPrefix: 'x9' });
    expect(onUpdateConfig).toHaveBeenCalledWith({ username: '1002' });
    expect(onPreferences).toHaveBeenCalledTimes(1); // invalid prefix dropped
  });

  it('merges a partial audioProcessing change with the current settings', async () => {
    const { softphone } = await createTestSoftphone({ config: { audioProcessing: { voiceIsolation: true } } });
    const { remote } = await hostWithClient(softphone);
    await remote.updateConfig({ audioProcessing: { noiseSuppression: false } });
    expect(softphone.config.audioProcessing).toMatchObject({ noiseSuppression: false, voiceIsolation: true });
  });

  it('a second client attaching mid-call gets the same call (reload)', async () => {
    const { softphone, engine } = await createTestSoftphone();
    const first = await hostWithClient(softphone);
    engine.simulateIncomingCall({ remoteNumber: '1002' });
    await until(() => first.remote.getSnapshot().calls.length === 1);
    await first.remote.answer();
    await until(() => softphone.getSnapshot().calls[0]?.state === 'connected');
    const before = softphone.getSnapshot().calls[0]!;
    first.remote.disconnect(); // the page reloads
    await tick();
    expect(softphone.getSnapshot().calls[0]?.state).toBe('connected');
    const second = await hostWithClient(softphone);
    const call = second.remote.getSnapshot().calls[0]!;
    expect(call.id).toBe(before.id);
    expect(call.connectedAt).toBe(before.connectedAt);
    expect(call.state).toBe('connected');
  });

  it('rejects pending commands and reports detached when the host goes away', async () => {
    const { softphone } = await createTestSoftphone();
    const { remote, session } = await hostWithClient(softphone);
    session.dispose('test');
    await until(() => remote.status === 'detached');
    await expect(remote.register()).rejects.toThrow(/not connected/i);
    // The last snapshot stays (no flicker).
    expect(remote.getSnapshot().registration.state).toBe('registered');
  });

  it('sanitizeSnapshot drops non-JSON meta and the push subscription', () => {
    const snap = sanitizeSnapshot({
      app: 'started',
      registration: { state: 'registered' },
      calls: [{ id: 'c', meta: { fn: () => 1, ok: 1 } } as never],
      activeCallId: null,
      devices: { available: [], selected: {} },
      engine: 'x',
      voicemail: {} as never,
      dnd: false,
      presence: {},
      chat: {} as never,
      push: { subscribed: true } as never,
    });
    expect(snap.push).toBeUndefined();
    expect(snap.calls[0]!.meta).toEqual({ ok: 1 });
  });
});

// ---------------------------------------------------------------------------
// Extension handshake
// ---------------------------------------------------------------------------

interface FakeWindow {
  win: Window;
  posted: { data: unknown; ports: unknown[] }[];
  /** Simulates a message event from this window (like a content script would post). */
  dispatch(data: unknown, ports?: unknown[], source?: unknown, origin?: string): void;
  onPost(fn: (data: unknown, ports: unknown[]) => void): void;
}

/** `present`: the extension's content script marked the page (EXTENSION_PRESENCE_ATTRIBUTE). */
function fakeWindow(origin = 'https://crm.example.com', present = false): FakeWindow {
  const listeners = new Set<(e: MessageEvent) => void>();
  const posted: FakeWindow['posted'] = [];
  const postHooks: ((d: unknown, p: unknown[]) => void)[] = [];
  const win = {
    location: { origin },
    document: { documentElement: { hasAttribute: (name: string) => present && name === EXTENSION_PRESENCE_ATTRIBUTE } },
    addEventListener: (_t: string, l: (e: MessageEvent) => void) => listeners.add(l),
    removeEventListener: (_t: string, l: (e: MessageEvent) => void) => listeners.delete(l),
    postMessage: (data: unknown, _origin: string, ports: unknown[] = []) => {
      posted.push({ data, ports });
      for (const h of postHooks) h(data, ports);
    },
  } as unknown as Window;
  return {
    win,
    posted,
    dispatch(data, ports = [], source = win, o = origin) {
      for (const l of [...listeners]) l({ data, ports, source, origin: o } as unknown as MessageEvent);
    },
    onPost: (fn) => postHooks.push(fn),
  };
}

describe('extension handshake', () => {
  const g = globalThis as unknown as { MessageChannel: unknown };
  const original = g.MessageChannel;
  const useNodeChannels = () => {
    g.MessageChannel = NodeMessageChannel;
    return () => {
      g.MessageChannel = original;
    };
  };

  it('resolves null when no extension answers', async () => {
    const restore = useNodeChannels();
    const { win, posted } = fakeWindow();
    const result = await connectExtension({ window: win, clientId: 'c1', timeoutMs: 30 });
    expect(result).toBeNull();
    expect(isExtensionWindowMessage(posted[0]!.data)).toBe(true);
    restore();
  });

  it('connects through the acked port and gets the host welcome', async () => {
    const restore = useNodeChannels();
    const { softphone } = await createTestSoftphone();
    const fw = fakeWindow();
    // Fake content script: ack + serve the softphone over the page's port.
    fw.onPost((data, ports) => {
      if (!isExtensionWindowMessage(data) || data.type !== 'ext:hello') return;
      const port = ports[0] as MessagePort;
      port.postMessage({ ns: EXTENSION_BRIDGE_NS, v: 1, type: 'ext:ack', extensionVersion: '1.0.0' });
      serveSoftphone(softphone, new MessagePortTransport(port), { host: { kind: 'extension', engine: 'fake' } });
    });
    const conn = await connectExtension({ window: fw.win, clientId: 'c1', timeoutMs: 500 });
    expect(conn?.extensionVersion).toBe('1.0.0');
    const remote = new RemoteSoftphone();
    await remote.connect(conn!.transport);
    expect(remote.host?.kind).toBe('extension');
    expect(remote.getSnapshot().registration.state).toBe('registered');
    remote.disconnect();
    restore();
  });

  it('a refusal (origin not allowed) means no extension', async () => {
    const restore = useNodeChannels();
    const fw = fakeWindow();
    fw.onPost((data, ports) => {
      if (isExtensionWindowMessage(data) && data.type === 'ext:hello')
        (ports[0] as MessagePort).postMessage({ ns: EXTENSION_BRIDGE_NS, v: 1, type: 'ext:refused', reason: 'origin-not-allowed' });
    });
    const reasons: string[] = [];
    expect(await connectExtension({ window: fw.win, clientId: 'c1', timeoutMs: 500, onUnavailable: (r) => reasons.push(r) })).toBeNull();
    expect(reasons).toEqual(['origin-not-allowed']);
    restore();
  });

  it("reports 'no-answer' when nothing acks, and reads the presence marker", async () => {
    const restore = useNodeChannels();
    const reasons: string[] = [];
    expect(await connectExtension({ window: fakeWindow().win, clientId: 'c1', timeoutMs: 20, onUnavailable: (r) => reasons.push(r) })).toBeNull();
    expect(reasons).toEqual(['no-answer']);
    expect(isExtensionPresent(fakeWindow().win)).toBe(false);
    expect(isExtensionPresent(fakeWindow(undefined, true).win)).toBe(true);
    expect(isExtensionPresent({} as Window)).toBe(false);
    restore();
  });

  it('retries when the content script announces itself late, and ignores foreign windows', async () => {
    const restore = useNodeChannels();
    const fw = fakeWindow();
    let ready = false;
    fw.onPost((data, ports) => {
      if (ready && isExtensionWindowMessage(data) && data.type === 'ext:hello')
        (ports[0] as MessagePort).postMessage({ ns: EXTENSION_BRIDGE_NS, v: 1, type: 'ext:ack' });
    });
    const pending = connectExtension({ window: fw.win, clientId: 'c1', timeoutMs: 300 });
    ready = true;
    // An announce from another frame / origin must be ignored.
    fw.dispatch({ ns: EXTENSION_BRIDGE_NS, v: 1, type: 'ext:announce' }, [], {}, 'https://evil.example');
    expect(fw.posted).toHaveLength(1);
    fw.dispatch({ ns: EXTENSION_BRIDGE_NS, v: 1, type: 'ext:announce' });
    const conn = await pending;
    expect(conn).not.toBeNull();
    conn?.transport.close();
    restore();
  });
});

// ---------------------------------------------------------------------------
// Web host: leader election over Web Locks + BroadcastChannel (fakes)
// ---------------------------------------------------------------------------

function fakeLocks(): LocksLike {
  const queues = new Map<string, { cb: () => Promise<void>; signal?: AbortSignal; resolve: (v: unknown) => void }[]>();
  const held = new Set<string>();
  const pump = (name: string) => {
    if (held.has(name)) return;
    const q = queues.get(name) ?? [];
    let next = q.shift();
    while (next?.signal?.aborted) next = q.shift();
    if (!next) return;
    held.add(name);
    const job = next;
    void job
      .cb()
      .catch(() => undefined)
      .finally(() => {
        held.delete(name);
        job.resolve(undefined);
        pump(name);
      });
  };
  return {
    request(name, options, cb) {
      return new Promise((resolve) => {
        const q = queues.get(name) ?? [];
        q.push({ cb, signal: options.signal, resolve });
        queues.set(name, q);
        options.signal?.addEventListener('abort', () => resolve(undefined));
        pump(name);
      });
    },
  };
}

function fakeChannels(): (name: string) => ChannelLike {
  const members = new Map<string, Set<{ listeners: Set<(e: MessageEvent) => void> }>>();
  return (name) => {
    const me = { listeners: new Set<(e: MessageEvent) => void>() };
    const set = members.get(name) ?? new Set();
    set.add(me);
    members.set(name, set);
    return {
      postMessage(message) {
        const data = structuredClone(message);
        for (const m of set) if (m !== me) queueMicrotask(() => m.listeners.forEach((l) => l({ data } as MessageEvent)));
      },
      addEventListener: (_t, l) => me.listeners.add(l),
      removeEventListener: (_t, l) => me.listeners.delete(l),
      close: () => set.delete(me),
    };
  };
}

describe('createSharedSoftphone', () => {
  const g = globalThis as unknown as { MessageChannel: unknown };
  const useNodeChannels = () => {
    const original = g.MessageChannel;
    g.MessageChannel = NodeMessageChannel;
    return () => {
      g.MessageChannel = original;
    };
  };
  /** A fake content script: ack every hello and serve `softphone`, or refuse with `refuse`. */
  const fakeContentScript = (fw: FakeWindow, softphone: SoftphoneApi | null, refuse?: string) =>
    fw.onPost((data, ports) => {
      if (!isExtensionWindowMessage(data) || data.type !== 'ext:hello') return;
      const port = ports[0] as MessagePort;
      if (refuse || !softphone) {
        port.postMessage({ ns: EXTENSION_BRIDGE_NS, v: 1, type: 'ext:refused', reason: refuse ?? 'unavailable' });
        return;
      }
      port.postMessage({ ns: EXTENSION_BRIDGE_NS, v: 1, type: 'ext:ack' });
      serveSoftphone(softphone, new MessagePortTransport(port), { host: { kind: 'extension', engine: 'fake' } });
    });

  it("mode 'local' returns the local instance", async () => {
    const local = { tag: 'local' } as unknown as SoftphoneApi;
    const fw = fakeWindow(undefined, true);
    const result = await createSharedSoftphone({ config: { instance: { mode: 'local' } }, createLocal: () => local, env: { window: fw.win } });
    expect(result).toBe(local);
    expect(fw.posted).toHaveLength(0);
  });

  it("mode 'auto' (default) without the extension creates the local instance at once, quietly", async () => {
    const local = { tag: 'local' } as unknown as SoftphoneApi;
    const fw = fakeWindow();
    const reasons: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = await createSharedSoftphone({ config: {}, createLocal: () => local, env: { window: fw.win }, onExtensionFallback: (r) => reasons.push(r) });
    expect(result).toBe(local);
    expect(fw.posted).toHaveLength(0); // no handshake, no wait
    expect(reasons).toEqual(['not-installed']);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("mode 'auto' attaches to the extension's instance when it runs on the page", async () => {
    const restore = useNodeChannels();
    const { softphone } = await createTestSoftphone();
    const fw = fakeWindow(undefined, true);
    fakeContentScript(fw, softphone);
    const createLocal = vi.fn();
    const result = (await createSharedSoftphone({ config: {}, createLocal, env: { window: fw.win } })) as SharedSoftphone;
    expect(result.role).toBe('extension');
    expect(createLocal).not.toHaveBeenCalled();
    expect(result.getSnapshot().registration.state).toBe('registered');
    await result.destroy();
    restore();
  });

  /** A content script whose extension can be reloaded: `unload()` drops its pages, `load()` starts a new one. */
  const reloadableExtension = (fw: FakeWindow) => {
    let host: SoftphoneApi | null = null;
    let port: MessagePort | null = null;
    const patches: SoftphoneConfigInput[] = [];
    fw.onPost((data, ports) => {
      if (!host || !isExtensionWindowMessage(data) || data.type !== 'ext:hello') return;
      port = ports[0] as MessagePort;
      port.postMessage({ ns: EXTENSION_BRIDGE_NS, v: 1, type: 'ext:ack' });
      serveSoftphone(host, new MessagePortTransport(port), {
        host: { kind: 'extension', engine: 'fake' },
        onUpdateConfig: async (patch) => void patches.push(patch),
      });
    });
    return {
      patches,
      load(next: SoftphoneApi) {
        host = next;
        fw.dispatch({ ns: EXTENSION_BRIDGE_NS, v: 1, type: 'ext:announce' });
      },
      unload() {
        host = null;
        port?.postMessage(remoteMessage({ type: 'host-bye', reason: 'extension-unavailable' }));
      },
    };
  };

  it('drops the old state when the extension is reloaded and attaches to the new one', async () => {
    const restore = useNodeChannels();
    const first = await createTestSoftphone();
    const fw = fakeWindow(undefined, true);
    const ext = reloadableExtension(fw);
    ext.load(first.softphone);
    const remote = (await createSharedSoftphone({ config: {}, createLocal: vi.fn(), env: { window: fw.win } })) as SharedSoftphone;
    await remote.call('1002');
    await until(() => remote.getSnapshot().calls.length === 1);
    const states: string[] = [];
    const ended: string[] = [];
    remote.on('registration:state', (r) => states.push(r.state));
    remote.on('call:ended', ({ call }) => ended.push(call.state));

    ext.unload();
    await until(() => remote.status === 'detached');
    // Not "registered" with a live call any more.
    expect(remote.getSnapshot()).toMatchObject({ registration: { state: 'connecting' }, calls: [], activeCallId: null });
    expect(ended).toEqual(['disconnected']);
    await expect(remote.call('1003')).rejects.toMatchObject({ code: 'HOST_UNAVAILABLE' });

    const second = await createTestSoftphone();
    ext.load(second.softphone);
    await until(() => remote.status === 'connected');
    expect(remote.getSnapshot().registration.state).toBe('registered');
    expect(states).toEqual(['connecting', 'registered']);
    await remote.call('1004');
    expect(second.softphone.getSnapshot().calls).toHaveLength(1);
    // A signed-in extension is left alone.
    expect(ext.patches).toEqual([]);
    await remote.destroy();
    restore();
  });

  it('signs a reloaded extension in again with the credentials this page gave it', async () => {
    const restore = useNodeChannels();
    const first = await createTestSoftphone();
    const fw = fakeWindow(undefined, true);
    const ext = reloadableExtension(fw);
    ext.load(first.softphone);
    const remote = (await createSharedSoftphone({ config: {}, createLocal: vi.fn(), env: { window: fw.win } })) as SharedSoftphone;
    await remote.updateConfig({ username: '1009', password: 'pw' });
    expect(ext.patches).toHaveLength(1);
    ext.unload();
    await until(() => remote.status === 'detached');
    const second = await createTestSoftphone();
    await second.softphone.unregister();
    ext.load(second.softphone);
    await until(() => ext.patches.length === 2);
    expect(ext.patches[1]).toMatchObject({ username: '1009', password: 'pw' });
    await remote.destroy();
    restore();
  });

  it('waits for an attempt without the password to fail before signing the extension in', async () => {
    const restore = useNodeChannels();
    // The extension kept the account but lost the password: it is registering, and will fail.
    const pending = () => createTestSoftphone({ config: { username: '1009' }, engineOptions: { autoRegister: false } });
    const first = await pending();
    expect(first.softphone.getSnapshot().registration.state).toBe('registering');
    const fw = fakeWindow(undefined, true);
    const ext = reloadableExtension(fw);
    ext.load(first.softphone);
    // On page load (browser restart)...
    const remote = (await createSharedSoftphone({
      config: { username: '1009', password: 'pw' },
      createLocal: vi.fn(),
      env: { window: fw.win },
    })) as SharedSoftphone;
    expect(ext.patches).toHaveLength(0);
    first.engine.simulateRegistrationFailure(401, 'Unauthorized');
    await until(() => ext.patches.length === 1);
    expect(ext.patches[0]).toMatchObject({ username: '1009', password: 'pw' });

    // ...and after the extension was updated.
    ext.unload();
    await until(() => remote.status === 'detached');
    const second = await pending();
    ext.load(second.softphone);
    await until(() => remote.status === 'connected');
    expect(ext.patches).toHaveLength(1);
    second.engine.simulateRegistrationFailure(401, 'Unauthorized');
    await until(() => ext.patches.length === 2);

    // An attempt that succeeds needs nothing from the page.
    ext.unload();
    await until(() => remote.status === 'detached');
    const third = await pending();
    ext.load(third.softphone);
    await until(() => remote.status === 'connected');
    third.engine.simulateRegistered();
    await until(() => remote.getSnapshot().registration.state === 'registered');
    await tick();
    expect(ext.patches).toHaveLength(2);
    await remote.destroy();
    restore();
  });

  it('shows a failed registration when the extension stays away, and still attaches when it returns', async () => {
    const restore = useNodeChannels();
    const { softphone } = await createTestSoftphone();
    const fw = fakeWindow(undefined, true);
    const ext = reloadableExtension(fw);
    ext.load(softphone);
    const remote = (await createSharedSoftphone({
      config: { instance: { extensionTimeoutMs: 200 } },
      createLocal: vi.fn(),
      env: { window: fw.win },
    })) as SharedSoftphone;
    vi.useFakeTimers();
    try {
      ext.unload();
      await vi.waitFor(() => expect(remote.status).toBe('detached'));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(remote.getSnapshot().registration).toMatchObject({ state: 'failed', reason: expect.stringContaining('extension') });
    } finally {
      vi.useRealTimers();
    }
    ext.load(softphone);
    await until(() => remote.status === 'connected');
    expect(remote.getSnapshot().registration.state).toBe('registered');
    await remote.destroy();
    restore();
  });

  it('moves to a new content script even when the end of the old one went unnoticed', async () => {
    const restore = useNodeChannels();
    const first = await createTestSoftphone();
    const second = await createTestSoftphone();
    const fw = fakeWindow(undefined, true);
    const ext = reloadableExtension(fw);
    ext.load(first.softphone);
    const remote = (await createSharedSoftphone({ config: {}, createLocal: vi.fn(), env: { window: fw.win } })) as SharedSoftphone;
    ext.load(second.softphone); // no host-bye from the old one
    expect(remote.getSnapshot().registration.state).toBe('connecting');
    await until(() => remote.status === 'connected');
    await remote.call('1004');
    expect(second.softphone.getSnapshot().calls).toHaveLength(1);
    expect(first.softphone.getSnapshot().calls).toHaveLength(0);
    await remote.destroy();
    restore();
  });

  it('does not attach again after stop()', async () => {
    const restore = useNodeChannels();
    const { softphone } = await createTestSoftphone();
    const fw = fakeWindow(undefined, true);
    const ext = reloadableExtension(fw);
    ext.load(softphone);
    const remote = (await createSharedSoftphone({ config: {}, createLocal: vi.fn(), env: { window: fw.win } })) as SharedSoftphone;
    await remote.stop();
    const hellos = fw.posted.length;
    ext.load(softphone);
    await new Promise((r) => setTimeout(r, 400));
    expect(remote.status).toBe('detached');
    expect(fw.posted).toHaveLength(hellos);
    restore();
  });

  it("mode 'auto' falls back to its own instance and warns when the extension refuses the site", async () => {
    const restore = useNodeChannels();
    const local = { tag: 'local' } as unknown as SoftphoneApi;
    const fw = fakeWindow(undefined, true);
    fakeContentScript(fw, null, 'origin-not-allowed');
    const reasons: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = await createSharedSoftphone({ config: {}, createLocal: () => local, env: { window: fw.win }, onExtensionFallback: (r) => reasons.push(r) });
    expect(result).toBe(local);
    expect(reasons).toEqual(['origin-not-allowed']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('allowed sites');
    warn.mockRestore();
    restore();
  });

  it('falls back to a local instance without Web Locks', async () => {
    const local = { tag: 'local' } as unknown as SoftphoneApi;
    const result = await createSharedSoftphone({
      config: { instance: { mode: 'shared', preferExtension: false } },
      createLocal: () => local,
      env: { locks: null, createChannel: fakeChannels() },
    });
    expect(result).toBe(local);
  });

  it('elects one leader, mirrors state to clients and hands over on leave', async () => {
    const locks = fakeLocks();
    const createChannel = fakeChannels();
    const engines: Awaited<ReturnType<typeof createTestSoftphone>>['engine'][] = [];
    const createLocal = async (config: object) => {
      const { softphone, engine } = await createTestSoftphone({ config, start: false });
      engines.push(engine);
      return softphone;
    };
    const config = { instance: { mode: 'shared' as const, preferExtension: false } };
    const env = { locks, createChannel, window: undefined };

    const a = (await createSharedSoftphone({ config, createLocal, env })) as SharedSoftphone;
    await until(() => a.role === 'leader' && a.getSnapshot().registration.state === 'registered');
    const b = (await createSharedSoftphone({ config, createLocal, env })) as SharedSoftphone;
    await until(() => b.status === 'connected');
    expect(b.role).toBe('client');
    expect(a.instancesCreated).toBe(1);
    expect(b.instancesCreated).toBe(0);
    expect(b.getSnapshot().registration.state).toBe('registered');

    // Incoming call rings on the leader; tab B answers it.
    engines[0]!.simulateIncomingCall({ remoteNumber: '1002' });
    await until(() => b.getSnapshot().calls.length === 1);
    await b.answer(b.getSnapshot().calls[0]!.id);
    await until(() => a.getSnapshot().calls[0]?.state === 'connected');

    // The leader goes away: B takes over and creates the (only) new instance.
    await a.destroy();
    await until(() => b.role === 'leader' && b.getSnapshot().registration.state === 'registered');
    expect(b.instancesCreated).toBe(1);
    expect(engines).toHaveLength(2);
    await b.destroy();
  });
});
