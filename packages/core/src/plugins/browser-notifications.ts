import { definePlugin } from '../plugin';
import type { Call, CallId } from '../types';

type NotificationCtor = {
  new (title: string, options?: NotificationOptions): Notification;
  readonly permission: NotificationPermission;
  /** Buttons a notification can show (Chromium); undefined where the browser does not say. */
  readonly maxActions?: number;
  requestPermission(): Promise<NotificationPermission>;
};

/** The part of `ServiceWorkerRegistration` the plugin uses (injectable for tests). */
export interface NotificationRegistrationLike {
  /** `null` while the worker is still installing (not usable yet). */
  readonly active?: unknown;
  showNotification(title: string, options?: NotificationOptions): Promise<void>;
  getNotifications?(filter?: { tag?: string }): Promise<Array<{ tag?: string; close(): void }>>;
}

/** The part of `navigator.serviceWorker` the plugin uses (injectable for tests). */
export interface NotificationWorkerContainerLike {
  getRegistration(clientUrl?: string): Promise<NotificationRegistrationLike | undefined>;
  register?(url: string, options?: { scope?: string }): Promise<NotificationRegistrationLike>;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  startMessages?(): void;
}

/** When to show the notification. */
export type BrowserNotificationsWhen =
  /** Only while the tab is hidden (another tab, minimised). */
  | 'hidden'
  /** While the tab is hidden or the window has no focus (the user is in another app). */
  | 'unfocused'
  /** For every incoming call. */
  | 'always';

export interface BrowserNotificationsLabels {
  /** Answer button (default "Answer"). */
  answer?: string;
  /** Decline button (default "Decline"). */
  decline?: string;
}

export interface BrowserNotificationsOptions {
  /** When to notify (default 'unfocused'). */
  when?: BrowserNotificationsWhen;
  /** @deprecated Use `when`. true = 'hidden', false = 'always'. Ignored when `when` is set. */
  onlyWhenHidden?: boolean;
  icon?: string;
  /** Build the title/body for an incoming call. */
  format?: (call: Call) => { title: string; body?: string };
  /** Button labels (translate them per language). */
  labels?: BrowserNotificationsLabels;
  /**
   * Service worker registration that shows the notification with Answer / Decline buttons.
   * Default: `navigator.serviceWorker.getRegistration()` (the worker that controls this page, e.g.
   * `sipkit-push-sw.js`). Without a worker the plugin shows a plain notification (click = focus).
   */
  serviceWorker?:
    | NotificationRegistrationLike
    | ServiceWorkerRegistration
    | (() => Promise<NotificationRegistrationLike | ServiceWorkerRegistration | undefined>);
  /** Register this worker when none is found (e.g. '/sipkit-push-sw.js'). Default: never register. */
  serviceWorkerUrl?: string;
  /** Scope for `serviceWorkerUrl` (default: the worker's directory). */
  serviceWorkerScope?: string;
  /** Inject the Notification constructor (tests); defaults to globalThis.Notification. */
  NotificationImpl?: NotificationCtor;
  /** Inject page visibility (tests); defaults to document.visibilityState === 'hidden'. */
  isPageHidden?: () => boolean;
  /** Inject window focus (tests); defaults to document.hasFocus(). */
  hasFocus?: () => boolean;
  /** Inject `navigator.serviceWorker` (tests). */
  serviceWorkerContainer?: NotificationWorkerContainerLike | null;
  /** Inject window focusing (tests); defaults to window.focus(). */
  focusWindow?: () => void;
}

/** Public API: `softphone.plugin<BrowserNotificationsApi>('browser-notifications')`. */
export interface BrowserNotificationsApi {
  readonly supported: boolean;
  readonly permission: NotificationPermission | 'unsupported';
  /**
   * True when notifications get Answer / Decline buttons: a service worker is available and the
   * browser shows actions (`Notification.maxActions > 0` where defined; Firefox and Safari show none).
   * False until the worker lookup finished (see `ready`).
   */
  readonly actionsSupported: boolean;
  /** Resolves when the service worker lookup is done (`actionsSupported` is final). */
  ready(): Promise<void>;
  /** Must be called from a user gesture in most browsers. */
  requestPermission(): Promise<NotificationPermission | 'unsupported'>;
  /**
   * Show a sample incoming-call notification now (ignores `when`), e.g. for a
   * "Send test alert" button. Resolves false when permission is not granted or it failed.
   */
  test(text?: { title?: string; body?: string }): Promise<boolean>;
}

/** Message the service worker posts to the page when a call notification is clicked. */
export const INCOMING_CALL_ACTION_MESSAGE = 'sipkit:incoming-call-action';
/** `data.sipkit` of a call notification shown by this plugin. */
export const INCOMING_CALL_NOTIFICATION_KIND = 'incoming-call';
/** Tag prefix of call notifications shown by this plugin (`sipkit-ring-<callId>`). */
export const INCOMING_CALL_NOTIFICATION_TAG = 'sipkit-ring-';

export type IncomingCallAction = 'answer' | 'decline' | 'open';

/** `notification.data` of a call notification (read by the service worker). */
export interface IncomingCallNotificationData {
  sipkit: typeof INCOMING_CALL_NOTIFICATION_KIND;
  callId: string;
  /** Plugin instance that showed it; the page ignores actions for other instances. */
  instance: string;
  /** Page that showed it (the worker focuses that tab, or opens it when it was closed). */
  url?: string;
  remoteNumber?: string;
  remoteDisplayName?: string;
  test?: boolean;
}

/** Message posted by the worker: `{ type: INCOMING_CALL_ACTION_MESSAGE, action, callId, instance? }`. */
export interface IncomingCallActionMessage {
  type: typeof INCOMING_CALL_ACTION_MESSAGE;
  action: IncomingCallAction;
  callId: string;
  instance?: string;
}

const TEST_CALL_ID = 'sipkit-test';

const defaultFormat = (call: Call) => ({
  title: 'Incoming call',
  body: call.remoteDisplayName ? `${call.remoteDisplayName} (${call.remoteNumber})` : call.remoteNumber,
});

function resolveWhen(options: BrowserNotificationsOptions): BrowserNotificationsWhen {
  if (options.when) return options.when;
  if (options.onlyWhenHidden === true) return 'hidden';
  if (options.onlyWhenHidden === false) return 'always';
  return 'unfocused';
}

const isRinging = (call: Call | undefined) =>
  Boolean(call && call.direction === 'incoming' && (call.state === 'ringing' || call.state === 'setup'));

function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID?.() ?? Math.random().toString(36).slice(2);
}

/** Wait (bounded) until a freshly registered worker is active; showNotification needs one. */
function waitActive(reg: NotificationRegistrationLike, timeoutMs = 10_000): Promise<void> {
  const r = reg as Partial<ServiceWorkerRegistration>;
  const worker = r.installing ?? r.waiting;
  if (r.active || !worker) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    worker.addEventListener('statechange', () => {
      if (worker.state === 'activated' || worker.state === 'redundant') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

type Shown = { kind: 'plain'; n: Notification } | { kind: 'worker'; reg: NotificationRegistrationLike; tag: string };

/**
 * Shows a system notification for incoming calls while the user is elsewhere (default: the
 * window has no focus). With a service worker (e.g. `sipkit-push-sw.js`) it has Answer / Decline
 * buttons that act on the call without switching to the browser first; otherwise clicking it
 * focuses the window. It closes when the call is answered (anywhere), stops ringing or ends.
 */
export function browserNotificationsPlugin(options: BrowserNotificationsOptions = {}) {
  return definePlugin<BrowserNotificationsApi>({
    id: 'browser-notifications',
    setup({ api, logger }) {
      const Impl =
        options.NotificationImpl ?? (globalThis as { Notification?: NotificationCtor }).Notification;
      const hidden =
        options.isPageHidden ??
        (() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
      const hasFocus =
        options.hasFocus ??
        (() => (typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? document.hasFocus() : true));
      const focusWindow = options.focusWindow ?? (() => (globalThis as { focus?: () => void }).focus?.());
      const container: NotificationWorkerContainerLike | undefined =
        options.serviceWorkerContainer === null
          ? undefined
          : (options.serviceWorkerContainer ??
            (typeof navigator !== 'undefined'
              ? ((navigator as { serviceWorker?: NotificationWorkerContainerLike }).serviceWorker ?? undefined)
              : undefined));
      const format = options.format ?? defaultFormat;
      const when = resolveWhen(options);
      const instance = randomId();
      const shown = new Map<CallId, Shown>();
      let disposed = false;

      // ------------------------------------------------------------- service worker lookup
      let registration: NotificationRegistrationLike | undefined;
      let registering: Promise<NotificationRegistrationLike | undefined> | undefined;
      const usable = (reg: NotificationRegistrationLike | undefined) =>
        reg && typeof reg.showNotification === 'function' && reg.active !== null ? reg : undefined;

      const lookup: (() => Promise<NotificationRegistrationLike | undefined>) | undefined = (() => {
        const opt = options.serviceWorker;
        if (typeof opt === 'function') return async () => (await opt()) as NotificationRegistrationLike | undefined;
        if (opt) return async () => opt as NotificationRegistrationLike;
        if (!container) return undefined;
        return async () => {
          if (options.serviceWorkerUrl) {
            const existing = await container.getRegistration(options.serviceWorkerScope || options.serviceWorkerUrl);
            if (usable(existing)) return existing;
            if (!container.register) return undefined;
            registering ??= container
              .register(options.serviceWorkerUrl, options.serviceWorkerScope ? { scope: options.serviceWorkerScope } : undefined)
              .then(async (reg) => {
                await waitActive(reg);
                return reg;
              })
              .catch((error: unknown) => {
                logger.warn('Notification service worker registration failed', error);
                registering = undefined;
                return undefined;
              });
            return registering;
          }
          return container.getRegistration();
        };
      })();

      /** The worker registration, or undefined (plain notifications). Retried until one is found. */
      const getRegistration = async (): Promise<NotificationRegistrationLike | undefined> => {
        if (registration || !lookup) return registration;
        try {
          registration = usable(await lookup());
        } catch (error) {
          logger.warn('Notification service worker lookup failed', error);
        }
        return registration;
      };
      const initial = getRegistration();

      // ------------------------------------------------------------- showing / closing
      const labels = { answer: options.labels?.answer ?? 'Answer', decline: options.labels?.decline ?? 'Decline' };
      const pageUrl = () => (typeof location !== 'undefined' ? location.href : undefined);

      const close = (id: CallId) => {
        const entry = shown.get(id);
        shown.delete(id);
        if (!entry) return;
        if (entry.kind === 'plain') {
          entry.n.close();
          return;
        }
        void closeTag(entry.reg, entry.tag);
      };
      const closeTag = async (reg: NotificationRegistrationLike, tag: string) => {
        try {
          for (const n of (await reg.getNotifications?.({ tag })) ?? []) if (!n.tag || n.tag === tag) n.close();
        } catch (error) {
          logger.debug('Closing notification failed', error);
        }
      };

      const showPlain = (call: Call, text: { title: string; body?: string }): boolean => {
        if (!Impl) return false;
        const n = new Impl(text.title, {
          body: text.body,
          icon: options.icon,
          tag: `${INCOMING_CALL_NOTIFICATION_TAG}${call.id}`,
          requireInteraction: true,
        });
        n.onclick = () => {
          focusWindow();
          close(call.id);
        };
        shown.set(call.id, { kind: 'plain', n });
        return true;
      };

      const showWorker = async (
        reg: NotificationRegistrationLike,
        call: Call,
        text: { title: string; body?: string },
        test = false,
      ) => {
        const tag = `${INCOMING_CALL_NOTIFICATION_TAG}${call.id}`;
        const data: IncomingCallNotificationData = {
          sipkit: INCOMING_CALL_NOTIFICATION_KIND,
          callId: call.id,
          instance,
          ...(pageUrl() ? { url: pageUrl() } : {}),
          remoteNumber: call.remoteNumber,
          ...(call.remoteDisplayName ? { remoteDisplayName: call.remoteDisplayName } : {}),
          ...(test ? { test: true } : {}),
        };
        // `actions` / `renotify` are not in TypeScript's DOM lib any more.
        const notificationOptions = {
          body: text.body,
          icon: options.icon,
          tag,
          requireInteraction: true,
          renotify: true,
          silent: false,
          // config disableHangup: no way to decline from the alert either.
          actions: api.config.disableHangup
            ? [{ action: 'answer', title: labels.answer }]
            : [
                { action: 'answer', title: labels.answer },
                { action: 'decline', title: labels.decline },
              ],
          data,
        } as NotificationOptions;
        shown.set(call.id, { kind: 'worker', reg, tag });
        await reg.showNotification(text.title, notificationOptions);
      };

      const shouldShow = () => {
        if (when === 'always') return true;
        if (when === 'hidden') return hidden();
        return hidden() || !hasFocus();
      };

      const notify = (call: Call) => {
        let text: { title: string; body?: string };
        try {
          text = format(call);
        } catch (error) {
          logger.warn('Notification format failed', error);
          return;
        }
        const plain = () => {
          try {
            showPlain(call, text);
          } catch (error) {
            logger.warn('Notification failed', error);
          }
        };
        if (!lookup) {
          plain();
          return;
        }
        void getRegistration().then(async (reg) => {
          // The call may have been answered / ended while the worker was looked up.
          if (disposed || !isRinging(api.getSnapshot().calls.find((c) => c.id === call.id))) return;
          if (!reg) {
            plain();
            return;
          }
          try {
            await showWorker(reg, call, text);
            if (!shown.has(call.id)) await closeTag(reg, `${INCOMING_CALL_NOTIFICATION_TAG}${call.id}`);
          } catch (error) {
            logger.warn('Notification with actions failed, showing a plain one', error);
            shown.delete(call.id);
            plain();
          }
        });
      };

      const offCreated = api.on('call:created', ({ call }) => {
        if (!Impl || call.direction !== 'incoming') return;
        if (Impl.permission !== 'granted') return;
        if (!shouldShow()) return;
        notify(call);
      });
      const offUpdated = api.on('call:updated', ({ call }) => {
        if (call.state !== 'ringing' && call.state !== 'setup') close(call.id);
      });
      const offEnded = api.on('call:ended', ({ call }) => close(call.id));

      // ------------------------------------------------------------- worker → page actions
      const onMessage = (event: { data: unknown }) => {
        const msg = event.data as Partial<IncomingCallActionMessage> | null;
        if (!msg || msg.type !== INCOMING_CALL_ACTION_MESSAGE || typeof msg.callId !== 'string') return;
        if (msg.instance !== undefined && msg.instance !== instance) return;
        const action = msg.action;
        if (action !== 'answer' && action !== 'decline' && action !== 'open') return;
        const call = api.getSnapshot().calls.find((c) => c.id === msg.callId);
        if (!isRinging(call)) {
          // Stale (answered elsewhere, ended) or the test alert: nothing to act on.
          if (action === 'open' && (msg.callId === TEST_CALL_ID || call)) focusWindow();
          return;
        }
        close(msg.callId);
        if (action === 'decline') {
          if (api.config.disableHangup) return; // an alert shown before the option was turned on
          api.reject(msg.callId, 486).catch((error: unknown) => logger.warn('Decline from notification failed', error));
          return;
        }
        focusWindow();
        if (action === 'answer') {
          api.answer(msg.callId).catch((error: unknown) => logger.warn('Answer from notification failed', error));
        }
      };
      container?.addEventListener('message', onMessage);
      container?.startMessages?.();

      const actionsSupported = () =>
        Boolean(registration) && (Impl?.maxActions === undefined || Impl.maxActions > 0);

      return {
        api: {
          get supported() {
            return Boolean(Impl);
          },
          get permission() {
            return Impl ? Impl.permission : 'unsupported';
          },
          get actionsSupported() {
            return actionsSupported();
          },
          async ready() {
            await initial;
          },
          async requestPermission() {
            return Impl ? Impl.requestPermission() : 'unsupported';
          },
          async test(text) {
            if (!Impl || Impl.permission !== 'granted') return false;
            const call = {
              id: TEST_CALL_ID,
              direction: 'incoming',
              state: 'ringing',
              remoteNumber: '1000',
              remoteDisplayName: 'Test caller',
            } as Call;
            let content: { title: string; body?: string };
            try {
              const base = format(call);
              content = { title: text?.title ?? base.title, body: text?.body ?? base.body };
            } catch {
              content = { title: text?.title ?? 'Incoming call', body: text?.body ?? 'Test caller (1000)' };
            }
            close(TEST_CALL_ID);
            try {
              const reg = await getRegistration();
              if (reg) {
                try {
                  await showWorker(reg, call, content, true);
                  return true;
                } catch (error) {
                  logger.warn('Test notification with actions failed, showing a plain one', error);
                  shown.delete(TEST_CALL_ID);
                }
              }
              return showPlain(call, content);
            } catch (error) {
              logger.warn('Test notification failed', error);
              return false;
            }
          },
        },
        dispose() {
          disposed = true;
          offCreated();
          offUpdated();
          offEnded();
          container?.removeEventListener('message', onMessage);
          for (const id of [...shown.keys()]) close(id);
        },
      };
    },
  });
}
