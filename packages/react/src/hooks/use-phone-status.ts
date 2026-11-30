import { useRef } from 'react';
import { phoneStatusKey, phoneStatusOf, type PhoneStatus } from 'sipkit-core';
import { useSoftphone } from './use-softphone';
import { useSoftphoneSnapshot } from './use-softphone-snapshot';

/**
 * What the phone is doing right now: `state` ('available' | 'ringing' | 'on-call' | …),
 * registration, every live call (ringing / dialing / connected / held), the active call,
 * mute, DND and free lines. Re-renders only when something in it changes.
 *
 *   const { state, ringing, activeCall, lines } = usePhoneStatus();
 */
export function usePhoneStatus(): PhoneStatus {
  const api = useSoftphone();
  const last = useRef<{ key: string; status: PhoneStatus } | null>(null);
  return useSoftphoneSnapshot((s) => {
    const status = phoneStatusOf(s, api.config.maxLines);
    const key = phoneStatusKey(status);
    if (last.current?.key === key) return last.current.status;
    last.current = { key, status };
    return status;
  });
}
