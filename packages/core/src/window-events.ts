import type { SoftphoneApi, SoftphoneEvents, Unsubscribe } from './types';
import { subscribeFriendlyEvents, type SoftphoneFriendlyEvents } from './friendly-events';

/**
 * Window events (docs/events.md): every softphone event as a DOM `CustomEvent` on `window`
 * (`sipkit:<event>`), plus friendly events for the moments apps build UI around
 * (`sipkit:call:incoming`, `sipkit:call:answered`, `sipkit:registered`, …).
 *
 *   window.addEventListener('sipkit:call:incoming', (e) => showBanner(e.detail.call));
 *
 * `detail` is a plain JSON copy, so listeners can keep or change it without touching the
 * softphone's state. Works with any `SoftphoneApi` (local, shared / extension client, mock).
 */

export type { SoftphoneFriendlyEvents } from './friendly-events';

/** Core events forwarded by default (`log` and `state:changed` are noisy; opt in with `include`). */
type ForwardedCore = Exclude<keyof SoftphoneEvents, 'log' | 'state:changed'>;

/** `detail` of every `sipkit:*` window event, keyed by event name without the prefix. */
export type SoftphoneWindowEvents = Pick<SoftphoneEvents, ForwardedCore> &
  Partial<Pick<SoftphoneEvents, 'log' | 'state:changed'>> &
  SoftphoneFriendlyEvents;

export type SoftphoneWindowEventName = keyof SoftphoneWindowEvents;

/** Window event map for the default `sipkit:` prefix (typed `addEventListener`). */
export type SipkitWindowEventMap = {
  [K in SoftphoneWindowEventName as `sipkit:${K}`]: CustomEvent<SoftphoneWindowEvents[K]>;
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface WindowEventMap extends SipkitWindowEventMap {}
}

export const WINDOW_EVENT_PREFIX = 'sipkit:';

const CORE_EVENTS: readonly (keyof SoftphoneEvents)[] = [
  'app:state',
  'registration:state',
  'registration:resuming',
  'call:created',
  'call:updated',
  'call:ended',
  'call:resumed',
  'call:dtmf-received',
  'call:quality',
  'call:video',
  'cdr',
  'notification',
  'voicemail:updated',
  'voicemail:list',
  'dnd:changed',
  'presence:changed',
  'message:received',
  'message:status',
  'conversation:read',
  'push:changed',
  'push:action',
  'log',
  'state:changed',
];
const OPT_IN: ReadonlySet<string> = new Set(['log', 'state:changed']);

export interface WindowEventsOptions {
  /** Where to dispatch. Default `window` (`globalThis`). */
  target?: EventTarget;
  /** Event name prefix. Default `'sipkit:'`. */
  prefix?: string;
  /** Also forward these opt-in events: `'log'`, `'state:changed'`. */
  include?: ('log' | 'state:changed')[];
  /** Do not dispatch these (names without the prefix). */
  exclude?: SoftphoneWindowEventName[];
}

type Api = Pick<SoftphoneApi, 'on' | 'getSnapshot' | 'subscribe' | 'config'>;

/** Plain copy of a payload: listeners can keep or change it freely. */
function plain<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

/** Active bridges: softphone → target → prefix → listeners + how many callers use them. */
const bridged = new WeakMap<object, Map<EventTarget, Map<string, { stop: Unsubscribe; users: number }>>>();

/**
 * Dispatch the softphone's events on `window` (or `options.target`). Each event is dispatched
 * once per softphone + target + prefix however many callers turn it on (config, `<Softphone
 * windowEvents>`); it stops when every caller has unsubscribed.
 */
export function bridgeEventsToWindow(api: Api, options: WindowEventsOptions = {}): Unsubscribe {
  const target = options.target ?? (globalThis as unknown as EventTarget);
  if (!target || typeof (target as EventTarget).dispatchEvent !== 'function' || typeof CustomEvent === 'undefined') {
    return () => undefined;
  }
  const prefix = options.prefix ?? WINDOW_EVENT_PREFIX;
  let byTarget = bridged.get(api);
  if (!byTarget) bridged.set(api, (byTarget = new Map()));
  let byPrefix = byTarget.get(target);
  if (!byPrefix) byTarget.set(target, (byPrefix = new Map()));
  const release = (entry: { stop: Unsubscribe; users: number }) => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (--entry.users === 0) entry.stop();
    };
  };
  const existing = byPrefix.get(prefix);
  if (existing) {
    existing.users += 1;
    return release(existing);
  }

  const exclude = new Set<string>(options.exclude ?? []);
  const include = new Set<string>(options.include ?? []);
  const emit = (name: string, detail: unknown) => {
    if (exclude.has(name)) return;
    try {
      target.dispatchEvent(new CustomEvent(prefix + name, { detail: plain(detail) }));
    } catch {
      // A throwing listener must not break the softphone.
    }
  };

  const offs: Unsubscribe[] = [];
  for (const name of CORE_EVENTS) {
    if (OPT_IN.has(name) && !include.has(name)) continue;
    offs.push(api.on(name, (payload) => emit(name, payload)));
  }

  offs.push(subscribeFriendlyEvents(api, (name, detail) => emit(name, detail)));

  const entry = {
    users: 1,
    stop: () => {
      for (const o of offs.splice(0)) o();
      byPrefix.delete(prefix);
    },
  };
  byPrefix.set(prefix, entry);
  return release(entry);
}
