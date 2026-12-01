import { describe, expect, it } from 'vitest';
import {
  ActivityTracker,
  DtmfDecoder,
  dbfs,
  detectDtmfFrame,
  encodeWav,
  parseDuration,
  toneRatio,
} from './analysis';

const SR = 48000;
const FRAME = 960; // 20 ms

function tone(freqs: number[], ms: number, amp = 0.3, sr = SR): Float32Array {
  const n = Math.round((sr * ms) / 1000);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) for (const f of freqs) out[i]! += (amp / freqs.length) * Math.sin((2 * Math.PI * f * i) / sr);
  return out;
}
function noise(ms: number, amp = 0.2): Float32Array {
  const out = new Float32Array(Math.round((SR * ms) / 1000));
  let x = 12345;
  for (let i = 0; i < out.length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out[i] = ((x / 0x7fffffff) * 2 - 1) * amp;
  }
  return out;
}
const frames = (s: Float32Array) => Array.from({ length: Math.floor(s.length / FRAME) }, (_, i) => s.subarray(i * FRAME, (i + 1) * FRAME));

describe('levels and tones', () => {
  it('measures dBFS', () => {
    expect(dbfs(new Float32Array(FRAME))).toBe(-Infinity);
    expect(dbfs(tone([1000], 20, 1))).toBeCloseTo(-3, 0);
  });

  it('tells a tone from noise', () => {
    expect(toneRatio(tone([440], 20), 440, SR)).toBeGreaterThan(0.9);
    expect(toneRatio(tone([440], 20), 1000, SR)).toBeLessThan(0.05);
    expect(toneRatio(noise(20), 440, SR)).toBeLessThan(0.1);
  });
});

describe('DTMF', () => {
  it('recognises every key', () => {
    const map: Record<string, [number, number]> = {
      '1': [697, 1209], '5': [770, 1336], '9': [852, 1477], '0': [941, 1336], '*': [941, 1209], '#': [941, 1477], D: [941, 1633],
    };
    for (const [key, f] of Object.entries(map)) expect(detectDtmfFrame(tone(f, 20), SR)).toBe(key);
  });

  it('ignores single tones, noise and quiet audio', () => {
    expect(detectDtmfFrame(tone([697], 20), SR)).toBeNull();
    expect(detectDtmfFrame(noise(20), SR)).toBeNull();
    expect(detectDtmfFrame(tone([697, 1209], 20, 0.001), SR)).toBeNull();
  });

  it('decodes a key sequence with gaps, once per press', () => {
    const seq = [
      ...frames(tone([697, 1209], 100)), ...frames(new Float32Array(FRAME * 3)),
      ...frames(tone([770, 1336], 100)), ...frames(new Float32Array(FRAME * 3)),
      ...frames(tone([941, 1477], 100)),
    ];
    const dec = new DtmfDecoder();
    const keys = seq.map((f) => dec.push(detectDtmfFrame(f, SR))).filter(Boolean);
    expect(keys.join('')).toBe('15#');
  });
});

describe('ActivityTracker', () => {
  it('finds a prompt between silences and bridges short pauses', () => {
    const tr = new ActivityTracker(-45, 60, 300);
    const timeline = [
      ...Array(25).fill(-90), // 500 ms silence
      ...Array(40).fill(-20), // 800 ms speech
      ...Array(5).fill(-90), // 100 ms pause: still the same prompt
      ...Array(20).fill(-20),
      ...Array(30).fill(-90), // 600 ms silence: prompt over
    ];
    timeline.forEach((db, i) => tr.push((i + 1) * 20, db));
    const [first, second] = tr.history;
    expect(first).toMatchObject({ kind: 'silence', start: 0, end: 520 });
    expect(second!.kind).toBe('audio');
    expect(second!.end - second!.start).toBeGreaterThan(1200);
    expect(tr.current.kind).toBe('silence');
  });
});

describe('helpers', () => {
  it('parses durations', () => {
    expect(parseDuration('800ms', 0)).toBe(800);
    expect(parseDuration('1.5s', 0)).toBe(1500);
    expect(parseDuration('2m', 0)).toBe(120000);
    expect(parseDuration(undefined, 7)).toBe(7);
    expect(() => parseDuration('soon', 0)).toThrow(/Invalid duration/);
  });

  it('writes a valid WAV header', () => {
    const wav = encodeWav(new Float32Array([0, 0.5, -0.5]), 8000);
    const text = new TextDecoder().decode(wav.subarray(0, 4)) + new TextDecoder().decode(wav.subarray(8, 12));
    expect(text).toBe('RIFFWAVE');
    expect(wav.length).toBe(44 + 6);
  });
});
