import { useSyncExternalStore } from 'react';
import type { SoftphoneApi } from 'sipkit-core';

/** How the conference participant list starts. */
export type ConferenceParticipantsMode = 'auto' | 'always' | 'collapsed';

/** Call preferences from Settings → Calls; kept per account in localStorage. */
export interface CallPrefs {
  /** Concurrent calls (core `maxLines`). */
  maxLines?: number;
  /** Conference participant list: shown, collapsed, or auto (collapsed above {@link AUTO_COLLAPSE_ABOVE}). */
  conferenceParticipants?: ConferenceParticipantsMode;
  /** Open the floating call window by itself when switching tabs during a call. Default true. */
  autoPopOut?: boolean;
}

/** Auto mode shows the list for up to this many parties and collapses it above. */
export const AUTO_COLLAPSE_ABOVE = 3;
export const MAX_LINES_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const MODES: readonly ConferenceParticipantsMode[] = ['auto', 'always', 'collapsed'];

const key = (username: string) => `sipkit:call-prefs:${username || 'anonymous'}`;
const listeners = new Set<() => void>();
/** Session copy for when localStorage is blocked, so changes still apply until reload. */
const memory = new Map<string, CallPrefs>();

export function loadCallPrefs(username: string): CallPrefs {
  const k = key(username);
  const out: CallPrefs = {};
  try {
    const raw = globalThis.localStorage.getItem(k);
    if (raw) {
      const v = JSON.parse(raw) as Record<string, unknown>;
      if (typeof v.maxLines === 'number' && Number.isInteger(v.maxLines) && v.maxLines >= 1 && v.maxLines <= 8) {
        out.maxLines = v.maxLines;
      }
      if (typeof v.autoPopOut === 'boolean') out.autoPopOut = v.autoPopOut;
      if (MODES.includes(v.conferenceParticipants as ConferenceParticipantsMode)) {
        out.conferenceParticipants = v.conferenceParticipants as ConferenceParticipantsMode;
      }
    }
  } catch {
    return memory.get(k) ?? {};
  }
  return out;
}

export function saveCallPrefs(username: string, patch: CallPrefs): CallPrefs {
  const next = { ...loadCallPrefs(username), ...patch };
  try {
    globalThis.localStorage.setItem(key(username), JSON.stringify(next));
  } catch {
    memory.set(key(username), next); // storage blocked: keep it for this session
  }
  for (const l of listeners) l();
  return next;
}

/** Apply the saved line count (if any). The user's own choice wins over the host default. */
export async function applySavedCallPrefs(api: SoftphoneApi): Promise<void> {
  const saved = loadCallPrefs(api.config.username).maxLines;
  if (saved === undefined || saved === api.config.maxLines) return;
  await api.updateConfig({ maxLines: saved });
}

/** Live conference participant mode for an account; re-renders when Settings changes it. */
export function useConferenceParticipantsMode(username: string): ConferenceParticipantsMode {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => loadCallPrefs(username).conferenceParticipants ?? 'auto',
    () => 'auto',
  );
}

/** Live "pop out the call when I switch tabs" choice for an account (default on). */
export function useAutoPopOut(username: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => loadCallPrefs(username).autoPopOut ?? true,
    () => true,
  );
}
