import type { Call, CallId, RegistrationStatus, SoftphoneApi, Unsubscribe } from './types';
import { phoneStatusKey, phoneStatusOf, type PhoneStatus } from './phone-status';

/** Friendly events derived from the core ones. */
export interface SoftphoneFriendlyEvents {
  /** Registered with the PBX: calls can be made and received. */
  registered: { registration: RegistrationStatus };
  /** No longer registered (signed out, stopped, network lost). */
  unregistered: { registration: RegistrationStatus; reason?: string };
  /** Registration failed (wrong password, server unreachable). */
  'registration:failed': { registration: RegistrationStatus; reason?: string };
  /** A call is ringing for you. */
  'call:incoming': { call: Call };
  /** You started a call. */
  'call:outgoing': { call: Call };
  /** The other party's phone is ringing (outgoing call). */
  'call:ringing': { call: Call };
  /** The call connected (first time; not after hold). */
  'call:answered': { call: Call };
  'call:held': { call: Call };
  /** Taken off hold. */
  'call:unheld': { call: Call };
  'call:muted': { call: Call };
  'call:unmuted': { call: Call };
  /** An incoming call was not answered (missed, rejected, DND, answered elsewhere). */
  'call:missed': { call: Call };
  /** Number of live calls changed: show / hide an "on a call" indicator. */
  'calls:changed': { calls: Call[]; activeCallId: CallId | null };
  /** The phone status changed (state, calls, active call, mute, DND, registration): see `getPhoneStatus`. */
  'status:changed': { status: PhoneStatus };
}


export type SoftphoneFriendlyEventName = keyof SoftphoneFriendlyEvents;

const isLive = (c: Call) => c.state !== 'disconnected';

/**
 * Friendly events (`call:incoming`, `call:answered`, `registered`, `status:changed`, …) derived
 * from the core events. Shared by window events and the React hooks so they always agree.
 */
export function subscribeFriendlyEvents(
  api: Pick<SoftphoneApi, 'on' | 'getSnapshot' | 'subscribe' | 'config'>,
  emit: <K extends SoftphoneFriendlyEventName>(name: K, detail: SoftphoneFriendlyEvents[K]) => void,
): Unsubscribe {
  let lastLive = api.getSnapshot().calls.filter(isLive).length;
  const callsChanged = () => {
    const s = api.getSnapshot();
    const live = s.calls.filter(isLive);
    if (live.length === lastLive) return;
    lastLive = live.length;
    emit('calls:changed', { calls: live, activeCallId: s.activeCallId });
  };
  const status = () => phoneStatusOf(api.getSnapshot(), api.config.maxLines);
  let lastStatus = phoneStatusKey(status());

  const offs = [
    api.on('registration:state', (registration: RegistrationStatus) => {
      if (registration.state === 'registered') emit('registered', { registration });
      else if (registration.state === 'failed') emit('registration:failed', { registration, reason: registration.reason });
      else if (registration.state === 'unregistered' || registration.state === 'idle') {
        emit('unregistered', { registration, reason: registration.reason });
      }
    }),
    api.on('call:created', ({ call }) => {
      emit(call.direction === 'incoming' ? 'call:incoming' : 'call:outgoing', { call });
      callsChanged();
    }),
    api.on('call:updated', ({ call, previous }) => {
      if (call.direction === 'outgoing' && (call.state === 'ringing' || call.state === 'early') && previous.state === 'setup') {
        emit('call:ringing', { call });
      }
      if (call.connectedAt && !previous.connectedAt) emit('call:answered', { call });
      else if (call.state === 'held' && previous.state === 'connected') emit('call:held', { call });
      else if (call.state === 'connected' && previous.state === 'held') emit('call:unheld', { call });
      if (call.muted !== previous.muted) emit(call.muted ? 'call:muted' : 'call:unmuted', { call });
      callsChanged();
    }),
    api.on('call:ended', ({ call }) => {
      if (call.direction === 'incoming' && !call.connectedAt) emit('call:missed', { call });
      callsChanged();
    }),
    // After every state change: one status:changed when the summary differs.
    api.subscribe(() => {
      const next = status();
      const key = phoneStatusKey(next);
      if (key === lastStatus) return;
      lastStatus = key;
      emit('status:changed', { status: next });
    }),
  ];
  return () => {
    for (const off of offs.splice(0)) off();
  };
}

