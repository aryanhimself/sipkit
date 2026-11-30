import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { GridIcon, MicIcon, MicOffIcon, PauseIcon, PhoneIcon, PhoneOffIcon, PlayIcon } from 'lucide-react';
import type { Call } from 'sipkit-core';
import { isLiveCall, useCallTimer, useCallVideo, useCalls, useSoftphone, useSoftphoneSnapshot } from 'sipkit-react';
import { Button } from '@/components/ui/button';
import { useI18n, useT } from '@/i18n/context';
import { callTitle, formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { CallAvatar } from '../call-avatar';
import { callStatusText } from '../call-screen';
import { CallQualityIndicator } from '../call-quality';
import { useContactLookup } from '../contacts';
import { collectStyles, documentPip, onAutoPip, preparePipDocument } from './pip-window';
import { useHangupAllowed } from '@/lib/hangup';

export interface CallPipState {
  /** The browser can open a floating call window (Chrome / Edge 116+). */
  supported: boolean;
  /** The floating window is open. */
  open: boolean;
  /** Open it (call from a click). */
  popOut(): void;
  close(): void;
}

const NOOP: CallPipState = { supported: false, open: false, popOut: () => undefined, close: () => undefined };
export const CallPipContext = createContext<CallPipState>(NOOP);
export const useCallPip = () => useContext(CallPipContext);

const isRinging = (c: Call) => c.direction === 'incoming' && (c.state === 'setup' || c.state === 'ringing' || c.state === 'early');

interface OpenWindow {
  win: Window;
  mount: HTMLElement;
  /** Opened by Chrome's automatic picture-in-picture (tab switch), not a click. */
  auto: boolean;
}

/**
 * Floating call window (Document Picture-in-Picture). Opens from the call screen's Pop out
 * button, or by itself when the user switches tabs during a call (`autoPopOut`). Closes when
 * the last call ends, and when the user comes back to an automatically opened tab.
 */
export function CallPipProvider({
  enabled,
  autoPopOut,
  rootRef,
  theme,
  style,
  title,
  children,
}: {
  enabled: boolean;
  autoPopOut: boolean;
  rootRef: RefObject<HTMLElement | null>;
  theme: 'light' | 'dark';
  style: CSSProperties;
  title: string;
  children: ReactNode;
}) {
  const calls = useCalls();
  const [open, setOpen] = useState<OpenWindow | null>(null);
  const openRef = useRef<OpenWindow | null>(null);
  openRef.current = open;
  const opening = useRef(false);
  const pip = enabled ? documentPip() : undefined;
  const live = calls.filter(isLiveCall);
  const hasCall = live.length > 0;
  const inCall = live.some((c) => c.state === 'connected' || c.state === 'held');
  const hasVideo = live.some((c) => c.hasVideo);

  const close = useCallback(() => {
    openRef.current?.win.close();
    setOpen(null);
  }, []);

  const popOutWith = useCallback(
    async (auto: boolean) => {
      if (!pip) return;
      if (openRef.current) {
        openRef.current.win.focus();
        return;
      }
      if (opening.current) return;
      opening.current = true;
      try {
        const win = await pip.requestWindow({ width: hasVideo ? 360 : 320, height: hasVideo ? 320 : 208 });
        const mount = preparePipDocument(win, collectStyles(rootRef.current), title);
        win.addEventListener('pagehide', () => {
          if (openRef.current?.win === win) setOpen(null);
        });
        setOpen({ win, mount, auto });
      } catch {
        // No user activation, or the browser refused: the call stays in the page.
      } finally {
        opening.current = false;
      }
    },
    [pip, hasVideo, rootRef, title],
  );
  const popOut = useCallback(() => void popOutWith(false), [popOutWith]);

  // Last call ended: nothing to float.
  useEffect(() => {
    if (!hasCall && open) close();
  }, [hasCall, open, close]);

  // Chrome's automatic picture-in-picture while in a call (tab switch).
  useEffect(() => {
    if (!pip || !autoPopOut || !inCall) return;
    return onAutoPip(() => void popOutWith(true));
  }, [pip, autoPopOut, inCall, popOutWith]);

  // Back on the tab: close a window that opened by itself (the page shows the call again).
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible' && openRef.current?.auto) close();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [close]);

  // Unmount (widget removed): close the window.
  useEffect(() => () => openRef.current?.win.close(), []);

  const state: CallPipState = pip ? { supported: true, open: Boolean(open), popOut, close } : NOOP;

  return (
    <CallPipContext.Provider value={state}>
      {children}
      {open &&
        createPortal(
          <div
            className="sipkit-phone flex min-w-0 flex-1 flex-col bg-background text-foreground"
            data-theme={theme}
            data-pip="true"
            style={style}
          >
            <PipCallView />
          </div>,
          open.mount,
        )}
    </CallPipContext.Provider>
  );
}

/** What the floating window shows: a ringing call first, otherwise the active call with controls. */
export function PipCallView() {
  const calls = useCalls();
  const activeId = useSoftphoneSnapshot((s) => s.activeCallId);
  const t = useT();
  const live = calls.filter(isLiveCall);
  const ringing = live.find(isRinging);
  const active = live.find((c) => c.id === activeId && !isRinging(c)) ?? live.find((c) => !isRinging(c));
  if (!ringing && !active) return null;
  return (
    <section aria-label={t('pip.region')} data-testid="pip-call" className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      {ringing && <PipIncoming call={ringing} compact={Boolean(active)} />}
      {active && <PipActive call={active} compact={Boolean(ringing)} />}
    </section>
  );
}

function PipIncoming({ call, compact }: { call: Call; compact: boolean }) {
  const api = useSoftphone();
  const lookup = useContactLookup();
  const t = useT();
  const name = callTitle(call, lookup(call.remoteNumber)?.name);
  const run = (fn: () => Promise<unknown>) => () => void fn().catch(() => undefined);
  const canDecline = useHangupAllowed();
  return (
    <div data-testid="pip-incoming" className="flex items-center gap-3 rounded-lg border border-primary/30 bg-primary/8 p-2">
      {!compact && <CallAvatar name={name} ringing size="sm" />}
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-primary">{t('incoming.title')}</p>
        <p className="truncate text-sm font-semibold" title={name}>
          {name}
        </p>
        {name !== formatNumber(call.remoteNumber) && (
          <p className="truncate text-xs text-muted-foreground">{formatNumber(call.remoteNumber)}</p>
        )}
      </div>
      {canDecline && (
        <Button
          size="icon"
          variant="call-end"
          className="rounded-full"
          aria-label={t('incoming.decline')}
          onClick={run(() => api.reject(call.id))}
        >
          <PhoneOffIcon aria-hidden />
        </Button>
      )}
      <Button
        size="icon"
        variant="call-accept"
        className="rounded-full"
        aria-label={t('incoming.answer')}
        onClick={run(() => api.answer(call.id, call.hasVideo ? { video: false } : undefined))}
      >
        <PhoneIcon aria-hidden />
      </Button>
    </div>
  );
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'] as const;

function PipActive({ call, compact }: { call: Call; compact: boolean }) {
  const api = useSoftphone();
  const lookup = useContactLookup();
  const timer = useCallTimer(call);
  const i18n = useI18n();
  const { t } = i18n;
  const video = useCallVideo(call.id);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [keypad, setKeypad] = useState(false);
  const canHangUp = useHangupAllowed();
  const name = callTitle(call, lookup(call.remoteNumber)?.name);
  const connected = call.state === 'connected' || call.state === 'held';
  const held = call.state === 'held';
  const showVideo = !compact && !keypad && Boolean(video.remoteStream);

  useEffect(() => {
    const el = videoRef.current;
    if (el && el.srcObject !== video.remoteStream) el.srcObject = video.remoteStream;
  }, [video.remoteStream, showVideo]);

  const run = (fn: () => Promise<unknown> | void) => () => void Promise.resolve().then(fn).catch(() => undefined);

  return (
    <div data-testid="pip-active" data-call-state={call.state} className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-2">
        {!showVideo && <CallAvatar name={name} size="sm" />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold" title={name}>
            {name}
          </p>
          <p
            className={cn(
              'text-xs tabular-nums',
              held ? 'text-warning-foreground dark:text-warning' : connected ? 'text-success' : 'text-muted-foreground',
            )}
            data-testid="pip-status"
          >
            {callStatusText(call, i18n.duration(timer.elapsedMs), 0, t)}
          </p>
        </div>
        <CallQualityIndicator call={call} />
      </div>

      {showVideo && (
        <video ref={videoRef} autoPlay playsInline muted className="min-h-0 flex-1 rounded-md bg-black object-cover" />
      )}

      {keypad && !compact && (
        <div className="grid flex-1 grid-cols-6 gap-1" role="group" aria-label={t('controls.keypad')}>
          {KEYS.map((k) => (
            <Button key={k} size="sm" variant="secondary" className="h-8 tabular-nums" onClick={run(() => api.sendDtmf(k, call.id))}>
              {k}
            </Button>
          ))}
        </div>
      )}

      {!compact && (
        <div role="toolbar" aria-label={t('controls.toolbar')} className="mt-auto flex items-center justify-center gap-2">
          <Button
            size="icon"
            variant={call.muted ? 'destructive' : 'secondary'}
            className="rounded-full"
            aria-pressed={call.muted}
            aria-label={call.muted ? t('controls.unmute') : t('controls.mute')}
            disabled={!connected}
            onClick={() => api.mute(!call.muted, call.id)}
          >
            {call.muted ? <MicOffIcon aria-hidden /> : <MicIcon aria-hidden />}
          </Button>
          <Button
            size="icon"
            variant={held ? 'default' : 'secondary'}
            className="rounded-full"
            aria-pressed={held}
            aria-label={held ? t('controls.resume') : t('controls.hold')}
            disabled={!connected}
            onClick={run(() => api.hold(!held, call.id))}
          >
            {held ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />}
          </Button>
          <Button
            size="icon"
            variant={keypad ? 'default' : 'secondary'}
            className="rounded-full"
            aria-pressed={keypad}
            aria-label={keypad ? t('controls.hideKeypad') : t('controls.keypad')}
            disabled={!connected}
            onClick={() => setKeypad((v) => !v)}
          >
            <GridIcon aria-hidden />
          </Button>
          {canHangUp && (
            <Button
              size="icon"
              variant="call-end"
              className="rounded-full"
              aria-label={t('controls.hangUp')}
              onClick={run(() => api.hangup(call.id))}
            >
              <PhoneOffIcon aria-hidden />
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
