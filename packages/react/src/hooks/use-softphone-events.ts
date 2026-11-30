import { useEffect, useRef } from 'react';
import {
  getPhoneStatus,
  subscribeFriendlyEvents,
  type Call,
  type CallId,
  type Cdr,
  type ChatConversation,
  type ChatMessage,
  type PhoneStatus,
  type RegistrationStatus,
  type SoftphoneFriendlyEventName,
  type SoftphoneNotification,
} from 'sipkit-core';
import { useSoftphone } from './use-softphone';

/** Second argument of every call handler: the whole phone at that moment (all calls, active call, lines). */
export interface CallEventContext {
  status: PhoneStatus;
}

/**
 * Callbacks for the moments apps build UI around. Every call handler gets the call it is about
 * (with its `id` and `line`, so several calls can be told apart) and the full status.
 */
export interface SoftphoneEventHandlers {
  /** Registered with the PBX: calls can be made and received. */
  onRegistered?(registration: RegistrationStatus): void;
  /** No longer registered (signed out, stopped, connection lost). */
  onUnregistered?(registration: RegistrationStatus): void;
  /** Registration failed (`registration.reason`, `registration.code`). */
  onRegistrationFailed?(registration: RegistrationStatus): void;
  /** A call is ringing for you. */
  onIncomingCall?(call: Call, ctx: CallEventContext): void;
  /** You started a call. */
  onOutgoingCall?(call: Call, ctx: CallEventContext): void;
  /** The other phone is ringing (outgoing call). */
  onRinging?(call: Call, ctx: CallEventContext): void;
  /** The call connected (once; not after hold). */
  onAnswered?(call: Call, ctx: CallEventContext): void;
  onHold?(call: Call, ctx: CallEventContext): void;
  /** Taken off hold. */
  onResume?(call: Call, ctx: CallEventContext): void;
  onMute?(call: Call, ctx: CallEventContext): void;
  onUnmute?(call: Call, ctx: CallEventContext): void;
  /** An incoming call ended without being answered here. */
  onMissedCall?(call: Call, ctx: CallEventContext): void;
  /** Any call ended (`call.disconnectReason`, `call.disconnectCode`). */
  onCallEnded?(call: Call, ctx: CallEventContext): void;
  /** The number of live calls changed. */
  onCallsChanged?(calls: Call[], ctx: CallEventContext): void;
  /** Anything in the phone status changed (state, calls, active call, mute, DND, registration). */
  onStatusChange?(status: PhoneStatus): void;
  /** A finished call record (history, CRM logging). */
  onCdr?(cdr: Cdr): void;
  /** A message for the user (toast text, translated by `code`). */
  onNotification?(notification: SoftphoneNotification): void;
  /** A chat message arrived. */
  onMessage?(message: ChatMessage, conversation: ChatConversation): void;
  /** A DTMF digit arrived on a call. */
  onDtmf?(digit: string, callId: CallId): void;
}

const CALL_HANDLERS: Partial<Record<SoftphoneFriendlyEventName, keyof SoftphoneEventHandlers>> = {
  'call:incoming': 'onIncomingCall',
  'call:outgoing': 'onOutgoingCall',
  'call:ringing': 'onRinging',
  'call:answered': 'onAnswered',
  'call:held': 'onHold',
  'call:unheld': 'onResume',
  'call:muted': 'onMute',
  'call:unmuted': 'onUnmute',
  'call:missed': 'onMissedCall',
};

/**
 * Subscribe to softphone events with plain callbacks, for the component's lifetime.
 * Handlers may change between renders without resubscribing.
 *
 *   useSoftphoneEvents({
 *     onIncomingCall: (call) => showBanner(call),
 *     onAnswered: (call) => openTicket(call.remoteNumber),
 *     onCallEnded: (call, { status }) => status.calls.length === 0 && closeBanner(),
 *   });
 */
export function useSoftphoneEvents(handlers: SoftphoneEventHandlers): void {
  const api = useSoftphone();
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    const ctx = (): CallEventContext => ({ status: getPhoneStatus(api) });
    const call = (name: keyof SoftphoneEventHandlers, c: Call) =>
      (ref.current[name] as ((call: Call, ctx: CallEventContext) => void) | undefined)?.(c, ctx());
    const offs = [
      subscribeFriendlyEvents(api, (name, detail) => {
        const h = ref.current;
        const d = detail as { call?: Call; registration?: RegistrationStatus; calls?: Call[]; status?: PhoneStatus };
        const handler = CALL_HANDLERS[name];
        if (handler && d.call) return call(handler, d.call);
        switch (name) {
          case 'registered':
            return h.onRegistered?.(d.registration!);
          case 'unregistered':
            return h.onUnregistered?.(d.registration!);
          case 'registration:failed':
            return h.onRegistrationFailed?.(d.registration!);
          case 'calls:changed':
            return h.onCallsChanged?.(d.calls!, ctx());
          case 'status:changed':
            return h.onStatusChange?.(d.status!);
        }
      }),
      api.on('call:ended', ({ call: c }) => call('onCallEnded', c)),
      api.on('cdr', (cdr) => ref.current.onCdr?.(cdr)),
      api.on('notification', (n) => ref.current.onNotification?.(n)),
      api.on('message:received', ({ message, conversation }) => ref.current.onMessage?.(message, conversation)),
      api.on('call:dtmf-received', ({ digit, callId }) => ref.current.onDtmf?.(digit, callId)),
    ];
    return () => offs.forEach((off) => off());
  }, [api]);
}
