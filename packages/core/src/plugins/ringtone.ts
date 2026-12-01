import { definePlugin } from '../plugin';
import type { SoftphoneSnapshot } from '../types';
import { getMediaDevices, supportsSinkId, type MediaDevicesLike } from '../media/devices';
import { RINGBACK_PATTERN, RINGTONE_PATTERN, SoundLoopPlayer, type LoopPlayer } from './tone-player';

export interface RingtoneOptions {
  /** Overrides config.ringtoneUrl. Without a URL a Web Audio tone is generated. */
  ringtoneUrl?: string;
  /** Overrides config.ringbackUrl. */
  ringbackUrl?: string;
  /** 0..1, default 0.8. */
  volume?: number;
  /** Inject players (tests, custom sounds). */
  createPlayer?: (kind: 'ringtone' | 'ringback', url: string | undefined) => LoopPlayer;
  /** Inject device listing for `ringAllOutputs` (tests). Default `navigator.mediaDevices`. */
  mediaDevices?: MediaDevicesLike | null;
  /** Inject `setSinkId` support (tests). */
  sinkIdSupported?: () => boolean;
}

/**
 * Output devices to ring on besides `primary` (config `ringAllOutputs`): every `audiooutput`
 * except the `default` / `communications` aliases, the primary device, and devices in the same
 * physical group (`groupId`) as the default or the primary one.
 */
export function extraRingOutputs(devices: readonly MediaDeviceInfo[], primary: string | undefined): string[] {
  const outputs = devices.filter((d) => d.kind === 'audiooutput');
  const primaryId = primary || 'default';
  const groupOf = (id: string) => outputs.find((d) => d.deviceId === id)?.groupId;
  const skipGroups = new Set([groupOf('default'), groupOf(primaryId)].filter((g): g is string => Boolean(g)));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of outputs) {
    const id = d.deviceId;
    if (!id || id === 'default' || id === 'communications' || id === primaryId) continue;
    if (d.groupId && skipGroups.has(d.groupId)) continue;
    if (d.groupId && seen.has(d.groupId)) continue; // one entry per physical device
    if (d.groupId) seen.add(d.groupId);
    out.push(id);
  }
  return out;
}

/** Public API: `softphone.plugin<RingtoneApi>('ringtone')`. */
export interface RingtoneApi {
  /** What is currently playing. */
  readonly playing: 'ringtone' | 'ringback' | null;
  /** Silence the current ringtone until the ringing calls change. */
  silence(): void;
}

type Sound = 'ringtone' | 'ringback' | null;

/** Which sound the snapshot calls for: incoming ringing wins over outgoing ringback. */
export function desiredSound(snapshot: SoftphoneSnapshot): Sound {
  const unanswered = (s: string) => s === 'ringing' || s === 'setup';
  if (snapshot.calls.some((c) => c.direction === 'incoming' && unanswered(c.state))) return 'ringtone';
  // 'early' means the remote is sending audio (183), so no local ringback.
  if (snapshot.calls.some((c) => c.direction === 'outgoing' && c.state === 'ringing')) return 'ringback';
  return null;
}

/**
 * Plays the ringtone for incoming calls (on the selected ringer device) and
 * ringback for outgoing calls (on the speaker). Stops on answer/end. With
 * `ringAllOutputs`, the ringtone also plays on every other speaker.
 */
export function ringtonePlugin(options: RingtoneOptions = {}) {
  return definePlugin<RingtoneApi>({
    id: 'ringtone',
    setup({ api, logger }) {
      const volume = Math.min(1, Math.max(0, options.volume ?? 0.8));
      const urlFor = (kind: 'ringtone' | 'ringback') =>
        (kind === 'ringtone' ? (options.ringtoneUrl ?? api.config.ringtoneUrl) : (options.ringbackUrl ?? api.config.ringbackUrl)) ||
        undefined;
      const make =
        options.createPlayer ??
        ((kind: 'ringtone' | 'ringback', url: string | undefined): LoopPlayer =>
          new SoundLoopPlayer(url, kind === 'ringtone' ? RINGTONE_PATTERN : RINGBACK_PATTERN, volume, (failed) =>
            logger.warn(`Could not play ${kind} "${failed}"; using the built-in tone`),
          ));
      // One player per kind, rebuilt when the configured URL changes.
      const players: Partial<Record<'ringtone' | 'ringback', { url: string | undefined; player: LoopPlayer }>> = {};
      const player = (kind: 'ringtone' | 'ringback') => {
        const url = urlFor(kind);
        const cached = players[kind];
        if (cached && cached.url === url) return cached.player;
        cached?.player.stop();
        const fresh = { url, player: make(kind, url) };
        players[kind] = fresh;
        return fresh.player;
      };

      // ---- ring on every speaker (config ringAllOutputs) ---------------------------------
      const md = options.mediaDevices === undefined ? getMediaDevices() : (options.mediaDevices ?? undefined);
      const canSink = options.sinkIdSupported ?? supportsSinkId;
      const extras: LoopPlayer[] = [];
      let extrasGen = 0;
      const stopExtras = () => {
        extrasGen += 1;
        for (const p of extras.splice(0)) p.stop();
      };
      const startExtras = (primary: string | undefined, gain: number) => {
        stopExtras();
        if (!api.config.ringAllOutputs || !md || !canSink()) return;
        const gen = extrasGen;
        md.enumerateDevices()
          .then((devices) => {
            if (gen !== extrasGen) return; // stopped (answered) while listing
            for (const id of extraRingOutputs(devices, primary)) {
              const p = make('ringtone', urlFor('ringtone'));
              p.start(id, gain);
              extras.push(p);
            }
          })
          .catch((error: unknown) => logger.debug('Listing outputs for ringAllOutputs failed', error));
      };
      // Device names and ids stay hidden until the mic is allowed: ask once, up front, not mid-ring.
      let askedForDevices = false;
      const askForDevices = () => {
        if (askedForDevices || !api.config.ringAllOutputs) return;
        askedForDevices = true;
        void Promise.resolve(api.requestMicrophone?.()).catch(() => undefined);
      };

      let playing: Sound = null;
      let silencedFor: string | null = null;
      const ringingKey = (s: SoftphoneSnapshot) =>
        s.calls.filter((c) => c.direction === 'incoming' && c.state === 'ringing').map((c) => c.id).join(',');

      const evaluate = (snapshot: SoftphoneSnapshot) => {
        askForDevices();
        let want = desiredSound(snapshot);
        if (want === 'ringtone' && silencedFor !== null && silencedFor === ringingKey(snapshot)) want = null;
        if (silencedFor !== null && silencedFor !== ringingKey(snapshot)) silencedFor = null;
        if (want === playing) return;
        if (playing) players[playing]?.player.stop();
        if (playing === 'ringtone') stopExtras();
        playing = want;
        if (want) {
          const { selected, volume } = snapshot.devices;
          const gain = (want === 'ringtone' ? volume?.ringer : volume?.speaker) ?? 1;
          const sink = want === 'ringtone' ? (selected.ringer ?? selected.speaker) : selected.speaker;
          player(want).start(sink, gain);
          if (want === 'ringtone') startExtras(sink, gain);
        }
      };

      const unsubscribe = api.subscribe(evaluate);
      evaluate(api.getSnapshot());
      return {
        api: {
          get playing() {
            return playing;
          },
          silence() {
            silencedFor = ringingKey(api.getSnapshot());
            evaluate(api.getSnapshot());
          },
        },
        dispose() {
          unsubscribe();
          players.ringtone?.player.stop();
          players.ringback?.player.stop();
          stopExtras();
          playing = null;
        },
      };
    },
  });
}
