/**
 * Audio analysis for call tests: level, speech / silence segments, single tones (Goertzel) and
 * DTMF. Pure functions on PCM frames (Float32, -1..1), shared by the browser runtime and tests.
 */

/** Root mean square of a frame. */
export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!;
  return Math.sqrt(sum / samples.length);
}

/** Level in dBFS (0 = full scale, -Infinity = digital silence). */
export function dbfs(samples: Float32Array): number {
  const r = rms(samples);
  return r > 0 ? 20 * Math.log10(r) : -Infinity;
}

/** Power of one frequency in a frame (Goertzel), normalised so a full-scale sine is about 0.25. */
export function goertzel(samples: Float32Array, frequency: number, sampleRate: number): number {
  const n = samples.length;
  if (n === 0) return 0;
  // Exact frequency (not the nearest bin): short frames have coarse bins (50 Hz at 20 ms).
  const w = (2 * Math.PI * frequency) / sampleRate;
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s0 = samples[i]! + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return power / (n * n);
}

/** Share of the frame's energy at `frequency` (0..1): high for a clean tone, low for speech or noise. */
export function toneRatio(samples: Float32Array, frequency: number, sampleRate: number): number {
  const r = rms(samples);
  if (r === 0) return 0;
  // A sine of amplitude A has rms A/√2 and Goertzel power A²/4, so 2·power / rms² ≈ 1 for a pure tone.
  return Math.min(1, (2 * goertzel(samples, frequency, sampleRate)) / (r * r));
}

const DTMF_ROWS = [697, 770, 852, 941] as const;
const DTMF_COLS = [1209, 1336, 1477, 1633] as const;
const DTMF_KEYS = ['123A', '456B', '789C', '*0#D'] as const;

/**
 * The DTMF key in a frame, or null. Both a row and a column tone must stand out: each carries a
 * clear share of the energy, and the strongest row / column beat the others in their group.
 */
export function detectDtmfFrame(samples: Float32Array, sampleRate: number, minLevelDb = -40): string | null {
  if (dbfs(samples) < minLevelDb) return null;
  const rows = DTMF_ROWS.map((f) => toneRatio(samples, f, sampleRate));
  const cols = DTMF_COLS.map((f) => toneRatio(samples, f, sampleRate));
  const best = (xs: number[]) => {
    let i = 0;
    for (let j = 1; j < xs.length; j++) if (xs[j]! > xs[i]!) i = j;
    const second = Math.max(...xs.filter((_, j) => j !== i));
    return { i, value: xs[i]!, second };
  };
  const r = best(rows);
  const c = best(cols);
  // Each tone of the pair holds ~half the energy; require a clear winner in both groups.
  if (r.value < 0.2 || c.value < 0.2) return null;
  if (r.value < r.second * 4 || c.value < c.second * 4) return null;
  if (r.value + c.value < 0.6) return null; // speech / noise with energy elsewhere
  return DTMF_KEYS[r.i]![c.i]!;
}

/** Turns per-frame DTMF detections into key presses (debounced; a key counts once per press). */
export class DtmfDecoder {
  private current: string | null = null;
  private count = 0;
  private emitted = false;
  private gap = 0;

  /** `minFrames`: consecutive frames needed for a key (~40 ms at 20 ms frames). */
  constructor(private readonly minFrames = 2, private readonly minGapFrames = 1) {}

  /** Feed one frame's detection; returns the key when a press is recognised. */
  push(key: string | null): string | null {
    if (key === null) {
      this.gap += 1;
      if (this.gap >= this.minGapFrames) {
        this.current = null;
        this.count = 0;
        this.emitted = false;
      }
      return null;
    }
    this.gap = 0;
    if (key !== this.current) {
      this.current = key;
      this.count = 1;
      this.emitted = false;
    } else {
      this.count += 1;
    }
    if (!this.emitted && this.count >= this.minFrames) {
      this.emitted = true;
      return key;
    }
    return null;
  }
}

/** A stretch of audio or silence on the line. */
export interface Segment {
  kind: 'audio' | 'silence';
  /** ms since the call's media started. */
  start: number;
  end: number;
}

/**
 * Splits the line into audio and silence. A frame counts as audio above `thresholdDb`; short gaps
 * (`hangoverMs`) inside a prompt do not end it, and short blips (`minAudioMs`) do not start one.
 */
export class ActivityTracker {
  private segments: Segment[] = [];
  private state: 'audio' | 'silence' = 'silence';
  private since = 0;
  private candidate: { kind: 'audio' | 'silence'; since: number } | null = null;

  constructor(
    private readonly thresholdDb = -45,
    private readonly minAudioMs = 60,
    private readonly hangoverMs = 300,
  ) {}

  /** Feed one frame; `t` is the frame's end time (ms). Returns the segment that just closed, if any. */
  push(t: number, levelDb: number): Segment | null {
    const kind = levelDb >= this.thresholdDb ? 'audio' : 'silence';
    if (kind === this.state) {
      this.candidate = null;
      return null;
    }
    this.candidate ??= { kind, since: t };
    const needed = kind === 'audio' ? this.minAudioMs : this.hangoverMs;
    if (t - this.candidate.since < needed) return null;
    const closed: Segment = { kind: this.state, start: this.since, end: this.candidate.since };
    this.segments.push(closed);
    this.state = kind;
    this.since = this.candidate.since;
    this.candidate = null;
    return closed;
  }

  /** What the line is doing now, and since when. */
  get current(): { kind: 'audio' | 'silence'; since: number } {
    return { kind: this.state, since: this.since };
  }

  /** Closed segments so far. */
  get history(): readonly Segment[] {
    return this.segments;
  }
}

/** Parse "800ms", "3s", "1.5s", "2m" or a number of ms. */
export function parseDuration(value: string | number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value === 'number') return value;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m)?\s*$/i.exec(value);
  if (!m) throw new Error(`Invalid duration "${value}" (use e.g. 800ms, 3s, 1m)`);
  const n = Number(m[1]);
  const unit = (m[2] ?? 'ms').toLowerCase();
  return unit === 'm' ? n * 60_000 : unit === 's' ? n * 1000 : n;
}

/** 16-bit PCM WAV from mono Float32 samples. */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buffer);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}
