/**
 * One softphone per browser (docs/shared-instance.md):
 *
 * 1. Extension host: the sipkit browser extension runs the instance; this
 *    page is a remote client (`instance.preferExtension`). In mode 'auto'
 *    (the default) this is the only shared host: without the extension the
 *    page runs its own instance. When the extension is reloaded or updated
 *    the page attaches to the new one by itself.
 * 2. Web host: same-origin tabs elect a leader with the Web Locks API. The
 *    leader runs the real instance; other tabs are remote clients over
 *    BroadcastChannel. When the leader closes or reloads, the lock passes
 *    to another tab, which creates the instance (calling `resume()` when the
 *    instance has one) and the clients reattach.
 * 3. Plain local instance: `instance.mode: 'local'`, mode 'auto' without the
 *    extension, or no Web Locks / BroadcastChannel.
 */
import { resolveConfig, type ResolvedConfig, type SoftphoneConfigInput } from '../config';
import type { RegistrationState, SoftphoneApi, Unsubscribe } from '../types';
import {
  BroadcastClientTransport,
  BroadcastLeaderTransport,
  isWebFrame,
  webFrame,
  type ChannelLike,
} from './broadcast';
import {
  connectExtension,
  isExtensionPresent,
  isExtensionWindowMessage,
  type ExtensionUnavailableReason,
} from './extension-client';
import { createCdrLog, serveSoftphone, type CdrLog, type RemoteHostSession } from './host';
import { parseClientMessage, pickProvisioning, remoteMessage, type ClientByeMessage, type RemoteHostInfo } from './protocol';
import { RemoteSoftphone } from './remote-softphone';
import { createLoopbackPair, type RemoteTransport } from './transport';

/** Which host the shared softphone currently uses. */
export type SharedRole = 'extension' | 'leader' | 'client' | 'local';

/**
 * Why this page did not attach to the extension's instance:
 * `'not-installed'` (no extension content script on this page),
 * `'disabled'` (`preferExtension: false`), `'origin-not-allowed'` (the
 * extension does not allow this site), `'no-welcome'` (it answered but its
 * instance did not), or another handshake reason.
 */
export type ExtensionFallbackReason = 'not-installed' | 'disabled' | 'no-welcome' | ExtensionUnavailableReason;

/** Optional restore step a local instance may offer (reload continuity, see docs/shared-instance.md). */
export interface ResumableSoftphone extends SoftphoneApi {
  resume?(): Promise<void>;
}

export interface LocksLike {
  request(name: string, options: { signal?: AbortSignal }, callback: () => Promise<void>): Promise<unknown>;
}

export interface CreateSharedSoftphoneOptions {
  config: SoftphoneConfigInput;
  /** Creates the real instance when this tab must host it (e.g. `(c) => createSoftphone({ config: c, plugins })`). */
  createLocal: (config: SoftphoneConfigInput) => SoftphoneApi | Promise<SoftphoneApi>;
  /** Debug helpers (mock engine) clients may call on the leader through `debug()`. */
  debugMethods?: string[];
  /** Overrides for tests / non-window environments. */
  env?: {
    window?: Window;
    locks?: LocksLike | null;
    createChannel?: ((name: string) => ChannelLike) | null;
  };
  /** Called whenever the role changes (also once with the first role). */
  onRoleChange?: (role: SharedRole) => void;
  /**
   * Called when this page could not attach to the extension and hosts (or
   * looks for) an instance itself. When the extension is installed on the
   * page, a console warning with the reason is logged too.
   */
  onExtensionFallback?: (reason: ExtensionFallbackReason) => void;
}

/** What `createSharedSoftphone` returns in shared mode: a remote client that can also lead. */
export interface SharedSoftphone extends RemoteSoftphone {
  readonly role: SharedRole;
  /** Number of local instances this tab created (tests: only one tab per browser should create one). */
  readonly instancesCreated: number;
  onRoleChange(listener: (role: SharedRole) => void): Unsubscribe;
  destroy(): Promise<void>;
}

function randomId(): string {
  return (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
}

const FALLBACK_HINTS: Record<string, string> = {
  'origin-not-allowed': "this site is not in the extension's allowed sites (add it in the extension's Options, or build the extension with SIPKIT_EXT_ORIGINS)",
  'no-welcome': "the extension's softphone did not answer in time",
  'no-answer': 'the extension did not answer the handshake',
};

function reportFallback(options: CreateSharedSoftphoneOptions, win: Window | undefined, reason: ExtensionFallbackReason): void {
  try {
    options.onExtensionFallback?.(reason);
  } catch {
    /* listener errors must not break startup */
  }
  // Only worth a warning when the extension is here but did not take over: that is a setup problem.
  if (reason === 'not-installed' || reason === 'disabled' || !isExtensionPresent(win)) return;
  console.warn(
    `[sipkit] The sipkit extension is installed, but this page runs its own softphone: ${FALLBACK_HINTS[reason] ?? reason}. ` +
      'Calls on this page end when it reloads. See docs/browser-extension.md.',
  );
}

/**
 * Create the softphone for this page according to `config.instance`:
 * 'auto' (default) attaches to the extension's instance when the extension
 * runs on this page, else returns `createLocal(config)`; 'shared' also falls
 * back to a leader tab; 'local' always returns `createLocal(config)`.
 */
export async function createSharedSoftphone(options: CreateSharedSoftphoneOptions): Promise<SoftphoneApi | SharedSoftphone> {
  let cfg: ResolvedConfig;
  try {
    cfg = resolveConfig(options.config);
  } catch {
    return options.createLocal(options.config);
  }
  const mode = cfg.instance.mode;
  if (mode === 'local') return options.createLocal(options.config);

  const win = options.env?.window ?? (typeof window !== 'undefined' ? window : undefined);
  const clientId = randomId();

  // 1. Extension host.
  let reason: ExtensionFallbackReason = 'disabled';
  if (cfg.instance.preferExtension && win) {
    // 'auto' runs for every page by default: skip the handshake wait when no content script marked the page.
    if (mode === 'auto' && !isExtensionPresent(win)) reason = 'not-installed';
    else {
      const conn = await connectExtension({
        window: win,
        clientId,
        timeoutMs: cfg.instance.extensionTimeoutMs,
        onUnavailable: (r) => {
          reason = r === 'no-answer' && !isExtensionPresent(win) ? 'not-installed' : r;
        },
      });
      if (conn) {
        const remote = makeShared(new RemoteSoftphone({ clientId, initialConfig: options.config }), 'extension');
        try {
          await remote.connect(conn.transport, { timeoutMs: cfg.instance.extensionWelcomeTimeoutMs });
          keepAttached(remote, conn.transport, { win, clientId, cfg, config: options.config });
          await provisionIfNeeded(remote, options.config);
          return remote;
        } catch {
          remote.disconnect();
          reason = 'no-welcome';
        }
      }
    }
  }
  reportFallback(options, win, reason);
  if (mode === 'auto') return options.createLocal(options.config);

  // 2. Web host (leader tab).
  const locks = options.env?.locks !== undefined ? options.env.locks : ((globalThis.navigator as Navigator | undefined)?.locks as unknown as LocksLike | undefined);
  const createChannel =
    options.env?.createChannel !== undefined
      ? options.env.createChannel
      : typeof BroadcastChannel !== 'undefined'
        ? (name: string) => new BroadcastChannel(name) as unknown as ChannelLike
        : null;
  if (!locks || !createChannel) return options.createLocal(options.config);

  return startWebHost({ ...options, cfg, clientId, locks, createChannel, win });
}

const isPending = (state: RegistrationState) => state === 'registering' || state === 'connecting';

/** Run `fn` once the host's current registration attempt has succeeded or failed (not when the host goes away first). */
function onceSettled(remote: RemoteSoftphone, fn: () => void): void {
  const offs = [
    remote.subscribe((s) => {
      if (isPending(s.registration.state)) return;
      off();
      fn();
    }),
    remote.onStatus(() => off()),
  ];
  const off = () => offs.forEach((o) => o());
}

/** Re-send the page's credentials when the extension instance is not set up for them. */
async function provisionIfNeeded(remote: RemoteSoftphone, config: SoftphoneConfigInput): Promise<void> {
  const patch = pickProvisioning(config);
  if (!patch.username && !patch.registerHeaders?.length) return;
  const reg = remote.getSnapshot().registration.state;
  const same = remote.config.username === patch.username;
  if (same && reg === 'registered') return;
  if (same && isPending(reg)) {
    // Not necessarily signed in: after a browser restart or an update the extension tries the
    // account without its password, which fails. Decide once the attempt is over, without blocking.
    onceSettled(remote, () => void provisionIfNeeded(remote, config));
    return;
  }
  try {
    await remote.updateConfig(patch);
  } catch {
    /* the extension may ask the user to approve this site first */
  }
}

/** Retry delays after the extension went away; an `ext:announce` from a new content script retries at once. */
const REATTACH_DELAYS = [250, 500, 1_000, 1_500, 2_000, 2_500, 3_000, 4_000];

/**
 * Keep a page attached to the extension: when the extension is reloaded or
 * updated, drop its last state (it no longer holds) and attach to the new
 * instance. After the retries the page shows a failed registration, but still
 * attaches when a content script announces itself (extension turned on again).
 */
function keepAttached(
  remote: SharedSoftphone,
  first: RemoteTransport,
  o: { win: Window; clientId: string; cfg: ResolvedConfig; config: SoftphoneConfigInput },
): void {
  let stopped = false;
  let detached = false;
  let current = first;
  let connecting = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Credentials this page signed the extension in with: an update clears the extension's own copy. */
  let provisioned = pickProvisioning(o.config);

  const watch = (transport: RemoteTransport) => {
    current = transport;
    transport.onClose(() => {
      if (stopped) return;
      detached = true;
      attempt = 0;
      remote.hostLost({ state: 'connecting' });
      schedule();
    });
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const delay = REATTACH_DELAYS[attempt++];
    if (delay !== undefined) timer = setTimeout(() => void reattach(), delay);
    else remote.hostLost({ state: 'failed', reason: 'The sipkit browser extension is not running. Turn it on, or reload this page.' });
  };
  const reattach = async (): Promise<void> => {
    if (stopped || !detached || connecting) return;
    connecting = true;
    if (timer) clearTimeout(timer);
    timer = null;
    try {
      const conn = await connectExtension({ window: o.win, clientId: o.clientId, timeoutMs: o.cfg.instance.extensionTimeoutMs });
      if (!conn) throw new Error('No extension');
      if (stopped) return conn.transport.close();
      try {
        await remote.connect(conn.transport, { timeoutMs: o.cfg.instance.extensionWelcomeTimeoutMs });
      } catch (e) {
        conn.transport.close();
        throw e;
      }
      detached = false;
      watch(conn.transport);
    } catch {
      if (!stopped) schedule();
      return;
    } finally {
      connecting = false;
    }
    // Leave a phone that is already signed in alone, whoever signed it in.
    const signIn = () => {
      if (remote.getSnapshot().registration.state !== 'registered') void provisionIfNeeded(remote, provisioned);
    };
    if (isPending(remote.getSnapshot().registration.state)) onceSettled(remote, signIn);
    else signIn();
  };
  const onMessage = (e: MessageEvent) => {
    if (e.source !== o.win || e.origin !== o.win.location.origin) return;
    if (!isExtensionWindowMessage(e.data) || e.data.type !== 'ext:announce') return;
    // A content script announces itself once, when it starts: the one this page used belongs to a
    // previous run of the extension, even if its end went unnoticed.
    if (!detached) {
      current.send(remoteMessage<ClientByeMessage>({ type: 'bye', clientId: o.clientId }));
      current.close();
    }
    void reattach();
  };
  o.win.addEventListener('message', onMessage);

  const updateConfig = remote.updateConfig.bind(remote);
  remote.updateConfig = async (patch) => {
    await updateConfig(patch);
    provisioned = { ...provisioned, ...pickProvisioning(patch) };
  };
  // stop() and destroy() disconnect too: the page left on purpose, so don't come back.
  const disconnect = remote.disconnect.bind(remote);
  remote.disconnect = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    o.win.removeEventListener('message', onMessage);
    disconnect();
  };
  watch(first);
}

type Mutable = { role: SharedRole; instancesCreated: number; roleListeners: Set<(r: SharedRole) => void> };

function makeShared(remote: RemoteSoftphone, role: SharedRole, destroy?: () => Promise<void>): SharedSoftphone {
  const state: Mutable = { role, instancesCreated: 0, roleListeners: new Set() };
  const shared = remote as SharedSoftphone & { __shared: Mutable };
  shared.__shared = state;
  Object.defineProperties(shared, {
    role: { get: () => state.role, configurable: true },
    instancesCreated: { get: () => state.instancesCreated, configurable: true },
  });
  shared.onRoleChange = (l) => {
    state.roleListeners.add(l);
    return () => state.roleListeners.delete(l);
  };
  shared.destroy =
    destroy ??
    (async () => {
      remote.disconnect();
    });
  return shared;
}

function setRole(shared: SharedSoftphone, role: SharedRole): void {
  const state = (shared as SharedSoftphone & { __shared: Mutable }).__shared;
  if (state.role === role) return;
  state.role = role;
  for (const l of [...state.roleListeners]) l(role);
}

interface WebHostOptions extends CreateSharedSoftphoneOptions {
  cfg: ResolvedConfig;
  clientId: string;
  locks: LocksLike;
  createChannel: (name: string) => ChannelLike;
  win: Window | undefined;
}

async function startWebHost(o: WebHostOptions): Promise<SharedSoftphone> {
  const name = o.cfg.instance.channel;
  const channel = o.createChannel(name);
  const myId = o.clientId;
  const abort = new AbortController();
  let destroyed = false;
  let releaseLock: (() => void) | null = null;
  /** Latest provisioning (credentials) shared by the leader, for a takeover. */
  let handover: SoftphoneConfigInput = {};
  let local: SoftphoneApi | null = null;
  let leaderCleanup: (() => Promise<void>) | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let connecting = false;

  const remote = new RemoteSoftphone({ clientId: myId, initialConfig: o.config });
  const shared = makeShared(remote, 'client', destroy);
  if (o.onRoleChange) shared.onRoleChange(o.onRoleChange);
  const state = (shared as SharedSoftphone & { __shared: Mutable }).__shared;

  const onFrame = (e: MessageEvent) => {
    const f: unknown = e.data;
    if (!isWebFrame(f) || f.from === myId) return;
    if (f.kind === 'handover' && f.data && typeof f.data === 'object') handover = pickProvisioning(f.data);
    if (f.kind === 'leader' && state.role === 'client' && remote.status !== 'connected') scheduleConnect(0);
  };
  channel.addEventListener('message', onFrame);

  // ---- client path ----------------------------------------------------------
  function scheduleConnect(delay: number): void {
    if (destroyed || state.role !== 'client') return;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => void connectAsClient(), delay);
  }

  async function connectAsClient(): Promise<void> {
    if (destroyed || state.role !== 'client' || connecting) return;
    connecting = true;
    const transport = new BroadcastClientTransport(channel, myId);
    transport.onClose(() => {
      if (!destroyed && state.role === 'client') scheduleConnect(50);
    });
    try {
      await remote.connect(transport, { timeoutMs: 1_500 });
    } catch {
      transport.close();
      scheduleConnect(300);
    } finally {
      connecting = false;
    }
  }

  // ---- leader path ----------------------------------------------------------
  async function becomeLeader(): Promise<void> {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    setRole(shared, 'leader');
    const merged: SoftphoneConfigInput = { ...o.config, ...handover };
    // Leader-tab takeover keeps anchored calls (V2-RESUME-01): the resume descriptor
    // must be visible to whichever tab leads next, so it lives in localStorage here.
    const config: SoftphoneConfigInput = { ...merged, resume: { ...merged.resume, storage: 'local' } };
    const api = (await o.createLocal(config)) as ResumableSoftphone;
    state.instancesCreated++;
    local = api;
    const cdrLog: CdrLog = createCdrLog(api);
    const hostInfo: RemoteHostInfo = { kind: 'web', engine: api.getSnapshot().engine, debug: o.debugMethods };
    const sessions = new Map<string, { transport: BroadcastLeaderTransport; session: RemoteHostSession }>();

    const shareHandover = (patch: SoftphoneConfigInput) => {
      handover = { ...handover, ...patch };
      channel.postMessage(webFrame(myId, '*', 'handover', handover));
    };
    const onUpdateConfig = async (patch: SoftphoneConfigInput) => {
      await api.updateConfig(patch);
      shareHandover(patch);
    };

    const onLeaderFrame = (e: MessageEvent) => {
      const f: unknown = e.data;
      if (!isWebFrame(f) || f.from === myId) return;
      if (f.kind === 'leave') {
        const s = sessions.get(f.from);
        s?.transport.remoteClosed();
        return;
      }
      if (f.kind !== 'data' || (f.to !== 'leader' && f.to !== myId)) return;
      const msg = parseClientMessage(f.data);
      const existing = sessions.get(f.from);
      if (msg?.type === 'hello') {
        // A (re)connecting client: start a fresh session (serve sends the welcome).
        existing?.session.dispose('replaced');
        const transport = new BroadcastLeaderTransport(channel, myId, f.from, () => sessions.delete(f.from));
        const session = serveSoftphone(api, transport, {
          host: hostInfo,
          cdrLog,
          onUpdateConfig,
          onClose: () => sessions.delete(f.from),
        });
        sessions.set(f.from, { transport, session });
        // A tab that opened after the sign-in needs the credentials for a later takeover.
        if (Object.keys(handover).length) channel.postMessage(webFrame(myId, f.from, 'handover', handover));
        return;
      }
      existing?.transport.push(f.data);
    };
    channel.addEventListener('message', onLeaderFrame);
    const ping = setInterval(() => channel.postMessage(webFrame(myId, '*', 'ping')), 2_000);

    // Our own UI talks to the instance through a loopback.
    const [clientEnd, hostEnd] = createLoopbackPair();
    const ownSession = serveSoftphone(api, hostEnd, { host: hostInfo, cdrLog, onUpdateConfig });

    leaderCleanup = async () => {
      clearInterval(ping);
      channel.removeEventListener('message', onLeaderFrame);
      for (const s of sessions.values()) s.session.dispose('leader-leaving');
      sessions.clear();
      ownSession.dispose('leader-leaving');
      cdrLog.dispose();
      local = null;
      const d = api as SoftphoneApi & { destroy?: () => Promise<void> };
      await (d.destroy ? d.destroy() : api.stop()).catch(() => undefined);
    };

    await remote.connect(clientEnd, { local: api, timeoutMs: 5_000 });
    channel.postMessage(webFrame(myId, '*', 'leader'));
    try {
      // Reload continuity hook (core, separate work): restore the previous session when supported.
      if (typeof api.resume === 'function') await api.resume();
      else if (api.getSnapshot().app !== 'started') await api.start();
    } catch {
      /* registration errors surface through the snapshot / notifications */
    }
  }

  // Ask for leadership; until granted, be a client of the current leader.
  void o.locks
    .request(`${name}-host`, { signal: abort.signal }, async () => {
      if (destroyed) return;
      await becomeLeader();
      await new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
    })
    .catch(() => undefined);

  const onPageHide = () => {
    channel.postMessage(webFrame(myId, '*', 'leave'));
  };
  o.win?.addEventListener('pagehide', onPageHide);

  async function destroy(): Promise<void> {
    if (destroyed) return;
    destroyed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    o.win?.removeEventListener('pagehide', onPageHide);
    channel.postMessage(webFrame(myId, '*', 'leave'));
    abort.abort();
    remote.disconnect();
    await leaderCleanup?.();
    leaderCleanup = null;
    releaseLock?.();
    channel.removeEventListener('message', onFrame);
    channel.close();
  }

  // Wait briefly for a first state: either we lead (lock granted at once) or a leader welcomes us.
  await new Promise<void>((resolve) => {
    const t = setTimeout(resolve, 2_000);
    const off = remote.onStatus((s) => {
      if (s === 'connected') {
        clearTimeout(t);
        off();
        resolve();
      }
    });
    // Give the lock a tick to be granted before trying the client path.
    setTimeout(() => {
      if (state.role === 'client') void connectAsClient();
    }, 50);
  });
  void local;
  return shared;
}
