import { useMemo } from 'react';
import type { AnswerOptions, Call, CallId } from 'sipkit-core';
import { useSoftphone } from './use-softphone';
import { useSoftphoneSnapshot } from './use-softphone-snapshot';

export interface UseCallResult {
  /** The call, or null once it has ended and left the snapshot. */
  call: Call | null;
  /** This call is the one the user is working with. */
  isActive: boolean;
  /** Make it the active call (other lines are held when `autoHoldOtherLines` is on and it is resumed). */
  activate(): void;
  answer(options?: AnswerOptions): Promise<void>;
  /** Reject an unanswered incoming call (default 486 Busy Here). */
  decline(statusCode?: number): Promise<void>;
  hangup(): Promise<void>;
  hold(on: boolean): Promise<void>;
  toggleHold(): Promise<void>;
  mute(on: boolean): void;
  toggleMute(): void;
  sendDtmf(tones: string): Promise<void>;
  /** Blind transfer. */
  transfer(target: string): Promise<void>;
}

/**
 * One call and its controls, by id: for UIs that show several calls at once (one row per line).
 *
 *   function CallRow({ id }) {
 *     const { call, toggleHold, hangup } = useCall(id);
 *     …
 *   }
 */
export function useCall(callId: CallId): UseCallResult {
  const api = useSoftphone();
  const call = useSoftphoneSnapshot((s) => s.calls.find((c) => c.id === callId) ?? null);
  const isActive = useSoftphoneSnapshot((s) => s.activeCallId === callId);
  const actions = useMemo(() => {
    const current = () => api.getSnapshot().calls.find((c) => c.id === callId);
    return {
      activate: () => api.setActiveCall(callId),
      answer: (options?: AnswerOptions) => api.answer(callId, options),
      decline: (statusCode?: number) => api.reject(callId, statusCode),
      hangup: () => api.hangup(callId),
      hold: (on: boolean) => api.hold(on, callId),
      toggleHold: () => api.hold(current()?.state !== 'held', callId),
      mute: (on: boolean) => api.mute(on, callId),
      toggleMute: () => api.mute(!current()?.muted, callId),
      sendDtmf: (tones: string) => api.sendDtmf(tones, callId),
      transfer: (target: string) => api.transfer(target, callId),
    };
  }, [api, callId]);
  return { call, isActive, ...actions };
}
