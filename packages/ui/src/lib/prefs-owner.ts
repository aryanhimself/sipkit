import type { SoftphoneApi } from 'sipkit-core';

type MaybeRemote = SoftphoneApi & {
  role?: string;
  host?: { kind?: string } | null;
  status?: string;
  onStatus?: (listener: (status: string) => void) => () => void;
};

/**
 * Who keeps this window's settings (dial prefix, voice processing, lines, mute mode):
 * - 'extension': the browser extension stores them for every window, so a page or the popup must
 *   not push its own saved copy (different origins keep different copies: the older one would win);
 * - 'here': this window applies its saved copy on start;
 * - 'unknown': still connecting, ask again once connected.
 */
export function settingsOwner(api: SoftphoneApi): 'extension' | 'here' | 'unknown' {
  const a = api as MaybeRemote;
  if (a.role === 'extension' || a.host?.kind === 'extension') return 'extension';
  const remote = typeof a.onStatus === 'function';
  if (remote && a.status !== 'connected' && a.role !== 'leader' && a.role !== 'local') return 'unknown';
  return 'here';
}

/** Run `apply` once if this window keeps its own settings; waits for the connection when unknown. */
export function whenSettingsAreMine(api: SoftphoneApi, apply: () => void): () => void {
  const decide = () => {
    const owner = settingsOwner(api);
    if (owner === 'here') apply();
    return owner !== 'unknown';
  };
  if (decide()) return () => undefined;
  let off: (() => void) | undefined;
  off = (api as MaybeRemote).onStatus?.(() => {
    if (decide()) {
      off?.();
      off = undefined;
    }
  });
  return () => off?.();
}
