import { useSoftphone, useSoftphoneSnapshot } from 'sipkit-react';

/**
 * False when config `disableHangup` is on: the UI shows no way to end or decline a call
 * (the host app can still call `hangup()` / `reject()`). Follows config changes.
 */
export function useHangupAllowed(): boolean {
  const api = useSoftphone();
  return useSoftphoneSnapshot(() => !api.config.disableHangup);
}
