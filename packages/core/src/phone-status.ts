import type { Call, CallId, RegistrationState, SoftphoneApi, SoftphoneSnapshot } from './types';

/**
 * One word for what the phone is doing, for a status light or a presence badge.
 * Precedence: offline / connecting → ringing (an incoming call waits) → on-call → on-hold
 * (every call held) → dialing → dnd → available.
 */
export type PhoneState = 'offline' | 'connecting' | 'available' | 'dnd' | 'ringing' | 'dialing' | 'on-call' | 'on-hold';

/** Everything an app usually needs to know about the phone right now, from one snapshot. */
export interface PhoneStatus {
  state: PhoneState;
  registration: RegistrationState;
  registered: boolean;
  dnd: boolean;
  /** Live calls (not ended), by line. */
  calls: Call[];
  /** The call the user is working with, or null. */
  activeCall: Call | null;
  activeCallId: CallId | null;
  /** Incoming calls waiting to be answered. */
  ringing: Call[];
  /** Outgoing calls not answered yet. */
  dialing: Call[];
  /** Connected calls (talking, not on hold). */
  connected: Call[];
  held: Call[];
  /** At least one connected or held call. */
  onCall: boolean;
  /** The active call is muted. */
  muted: boolean;
  inConference: boolean;
  lines: { used: number; max: number; free: number };
}

const LIVE = new Set<Call['state']>(['setup', 'ringing', 'early', 'connected', 'held']);
const isRingingIn = (c: Call) => c.direction === 'incoming' && (c.state === 'setup' || c.state === 'ringing' || c.state === 'early');

/** Summarise a snapshot. Pure: call it from any framework, a test or the console. */
export function phoneStatusOf(snapshot: SoftphoneSnapshot, maxLines: number): PhoneStatus {
  const calls = snapshot.calls.filter((c) => LIVE.has(c.state)).sort((a, b) => a.line - b.line);
  const ringing = calls.filter(isRingingIn);
  const dialing = calls.filter((c) => c.direction === 'outgoing' && (c.state === 'setup' || c.state === 'ringing' || c.state === 'early'));
  const connected = calls.filter((c) => c.state === 'connected');
  const held = calls.filter((c) => c.state === 'held');
  const activeCall = calls.find((c) => c.id === snapshot.activeCallId) ?? null;
  const reg = snapshot.registration.state;
  const registered = reg === 'registered';
  const state: PhoneState =
    !registered && calls.length === 0
      ? reg === 'connecting' || reg === 'registering'
        ? 'connecting'
        : 'offline'
      : ringing.length
        ? 'ringing'
        : connected.length
          ? 'on-call'
          : held.length
            ? 'on-hold'
            : dialing.length
              ? 'dialing'
              : snapshot.dnd
                ? 'dnd'
                : 'available';
  return {
    state,
    registration: reg,
    registered,
    dnd: snapshot.dnd,
    calls,
    activeCall,
    activeCallId: activeCall?.id ?? null,
    ringing,
    dialing,
    connected,
    held,
    onCall: connected.length + held.length > 0,
    muted: Boolean(activeCall?.muted),
    inConference: calls.some((c) => c.inConference),
    lines: { used: calls.length, max: maxLines, free: Math.max(0, maxLines - calls.length) },
  };
}

/** The phone's status right now. */
export function getPhoneStatus(api: Pick<SoftphoneApi, 'getSnapshot' | 'config'>): PhoneStatus {
  return phoneStatusOf(api.getSnapshot(), api.config.maxLines);
}

/** A cheap key that changes when anything a status UI shows changes. */
export function phoneStatusKey(s: PhoneStatus): string {
  return [
    s.state,
    s.registration,
    s.dnd ? 1 : 0,
    s.activeCallId ?? '',
    s.muted ? 1 : 0,
    s.lines.max,
    ...s.calls.map((c) => `${c.id}:${c.state}:${c.muted ? 1 : 0}:${c.inConference ? 1 : 0}`),
  ].join('|');
}
