/**
 * Runs inside the test browser: one sipkit softphone, what it hears (level, prompts, tones, DTMF,
 * recording) and what it says (WAV files, tones, silence instead of a microphone). Driven from Node
 * through `window.__sipkitTest` (see src/node/tester.ts). One call at a time per page.
 */
import { createSoftphone, definePlugin, type Call, type SoftphoneApi } from 'sipkit-core';
import { ActivityTracker, DtmfDecoder, dbfs, detectDtmfFrame, encodeWav, toneRatio } from '../audio/analysis';
import type { AudioTuning, CallOutcome, TimelineEvent } from '../types';

export interface RuntimeConfig {
  server: string;
  username: string;
  password: string;
  domain?: string;
  displayName?: string;
  iceServers?: RTCIceServer[];
  dtmfMode: 'auto' | 'rfc4733' | 'info';
  register: boolean;
  techPrefix?: string;
  audio: Required<AudioTuning>;
  registerTimeoutSec: number;
  traceSip: boolean;
}

export type WaitKind =
  | { kind: 'ringing' }
  | { kind: 'answered' }
  | { kind: 'ended' }
  | { kind: 'audio'; minMs: number }
  | { kind: 'silence'; minMs: number }
  | { kind: 'tone'; frequencies: number[]; minMs: number }
  | { kind: 'dtmf'; digits: string };

export interface RuntimeResult {
  outcome?: CallOutcome;
  sipCode?: number;
  endedBy?: 'local' | 'remote';
  timings: { ringingMs?: number; answerMs?: number; talkMs?: number; totalMs?: number };
  quality: { minMos?: number; avgMos?: number; maxLossPct?: number; maxJitterMs?: number; audioBothWays?: boolean };
  timeline: TimelineEvent[];
}

const SAMPLE_RATE = 48000;
const FRAME = 960; // 20 ms
const RECORD_RATE = 16000;
/** Share of a frame's energy a tone must hold: one frequency of a dual tone (480+620) holds about half. */
const TONE_RATIO_SINGLE = 0.4;
const TONE_RATIO_MULTI = 0.6;

/** Turns the capture worklet's 128-sample blocks into posted Float32 blocks. */
const CAPTURE_WORKLET = `
class SipkitCapture extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor('sipkit-capture', SipkitCapture);
`;

function outcomeOf(call: Call): CallOutcome {
  if (call.connectedAt) return 'answered';
  const code = call.disconnectCode;
  const reason = call.disconnectReason;
  if (reason === 'local-hangup' || reason === 'cancelled') return 'cancelled';
  if (code === 486 || code === 600 || reason === 'busy') return 'busy';
  if (code === 480 || code === 404 || code === 410 || code === 604) return 'unavailable';
  if (code === 408 || reason === 'no-answer') return 'no-answer';
  if (code === 403 || code === 603 || reason === 'rejected') return 'rejected';
  return 'failed';
}

class TestRuntime {
  private api: SoftphoneApi | null = null;
  private cfg!: RuntimeConfig;
  private ctx!: AudioContext;
  /** What the call sends instead of a microphone. */
  private voice!: MediaStreamAudioDestinationNode;
  private callId: string | null = null;
  private t0 = 0;
  private timeline: TimelineEvent[] = [];
  private ringingAt?: number;
  private answeredAt?: number;
  private endedAt?: number;
  private endedBy?: 'local' | 'remote';
  private localHangup = false;
  private ended: Call | null = null;
  // ---- hearing
  private captureNode: AudioWorkletNode | null = null;
  private captureSource: MediaStreamAudioSourceNode | null = null;
  private pending = new Float32Array(0);
  private mediaT = 0;
  private mediaOffset = 0;
  private activity!: ActivityTracker;
  private dtmf = new DtmfDecoder();
  private heardDigits: { t: number; key: string }[] = [];
  private toneFrames = new Map<string, number>(); // "440+620" → consecutive ms
  private tonesHeard = new Map<string, number>(); // longest run seen
  private recording: Float32Array[] = [];
  private qualitySamples: { mos: number; loss: number; jitter: number }[] = [];
  private heardPackets = false;
  private sentPackets = false;
  private listeners = new Set<() => void>();

  private currentCall(): Call | undefined {
    return this.callId ? this.api?.getSnapshot().calls.find((c) => c.id === this.callId) : undefined;
  }

  now(): number {
    return performance.now() - this.t0;
  }

  private log(type: TimelineEvent['type'], detail: string): void {
    this.timeline.push({ t: Math.round(this.now()), type, detail });
  }

  private changed(): void {
    for (const l of [...this.listeners]) l();
  }

  async init(cfg: RuntimeConfig): Promise<{ registered: boolean }> {
    this.cfg = cfg;
    this.activity = new ActivityTracker(cfg.audio.thresholdDb, cfg.audio.minAudioMs, cfg.audio.hangoverMs);
    this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    await this.ctx.resume();
    this.voice = this.ctx.createMediaStreamDestination();
    // A constant noise floor (~-80 dBFS, inaudible) so the call always sends audio packets, like a
    // real microphone: pure digital silence may send nothing, and strict PBXs hang up on that.
    const floor = this.ctx.createBuffer(1, SAMPLE_RATE, SAMPLE_RATE);
    const data = floor.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 1e-4;
    const floorNode = this.ctx.createBufferSource();
    floorNode.buffer = floor;
    floorNode.loop = true;
    floorNode.connect(this.voice);
    floorNode.start();
    const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }));
    await this.ctx.audioWorklet.addModule(url);

    // The call sends `voice` (WAV files, tones, silence), never the test machine's microphone.
    const voicePlugin = definePlugin({
      id: 'sipkit-test-voice',
      // A fresh copy of the voice track per call: the call stops its track when it ends.
      setup: () => ({
        hooks: {
          processMicrophone: () => {
            const track = this.voice.stream.getAudioTracks()[0]!.clone();
            return { stream: new MediaStream([track]), dispose: () => track.stop() };
          },
        },
      }),
    });
    const host = new URL(cfg.server).hostname;
    this.api = createSoftphone({
      config: {
        websocketUrls: [cfg.server],
        username: cfg.username,
        password: cfg.password,
        domain: cfg.domain || host,
        displayName: cfg.displayName,
        dtmfMode: cfg.dtmfMode === 'info' ? 'info' : cfg.dtmfMode === 'rfc4733' ? 'rfc2833' : 'auto',
        autoRegister: cfg.register,
        techPrefix: cfg.techPrefix,
        iceServers: cfg.iceServers,
        callQualityInterval: 1,
        earlyMedia: true,
        traceSip: cfg.traceSip,
        logLevel: cfg.traceSip ? 'debug' : 'warn',
        audioProcessing: { noiseSuppression: false, echoCancellation: false, autoGainControl: false, voiceIsolation: false },
        resume: { enabled: false },
      },
      plugins: [voicePlugin],
    });
    const api = this.api;
    api.on('call:updated', ({ call, previous }) => this.onCall(call, previous.state));
    api.on('call:ended', ({ call }) => this.onEnded(call));
    api.on('call:quality', ({ callId, quality }) => {
      if (callId !== this.callId) return;
      // An IVR waiting for a key often sends no RTP at all: those intervals say nothing about
      // quality, so MOS / loss / jitter only count intervals where audio moved.
      if (!quality.noAudio) {
        this.qualitySamples.push({
          mos: quality.mos,
          loss: quality.inbound?.packetLossPct ?? 0,
          jitter: quality.inbound?.jitterMs ?? 0,
        });
      }
      // noAudio says which direction carried no packets in this interval.
      const missing = quality.noAudio;
      if (missing !== 'receive' && missing !== 'both') this.heardPackets = true;
      if (missing !== 'send' && missing !== 'both') this.sentPackets = true;
    });
    await api.start();
    if (!cfg.register) return { registered: false };
    const deadline = Date.now() + cfg.registerTimeoutSec * 1000;
    while (Date.now() < deadline) {
      const reg = api.getSnapshot().registration;
      if (reg.state === 'registered') return { registered: true };
      if (reg.state === 'failed') throw new Error(`Registration failed: ${reg.reason ?? 'unknown reason'}${reg.code ? ` (${reg.code})` : ''}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Not registered after ${cfg.registerTimeoutSec} s (server ${cfg.server})`);
  }

  async dial(number: string): Promise<string> {
    if (!this.api) throw new Error('Not initialised');
    if (this.callId && !this.ended) throw new Error('A call is already in progress on this tester');
    this.reset();
    this.t0 = performance.now();
    this.log('state', `dialling ${number}`);
    const call = await this.api.call(number);
    this.callId = call.id;
    return call.id;
  }

  private reset(): void {
    this.stopCapture();
    this.timeline = [];
    this.ringingAt = this.answeredAt = this.endedAt = undefined;
    this.endedBy = undefined;
    this.localHangup = false;
    this.ended = null;
    this.mediaT = 0;
    this.mediaOffset = 0;
    this.pending = new Float32Array(0);
    this.activity = new ActivityTracker(this.cfg.audio.thresholdDb, this.cfg.audio.minAudioMs, this.cfg.audio.hangoverMs);
    this.dtmf = new DtmfDecoder();
    this.heardDigits = [];
    this.toneFrames.clear();
    this.tonesHeard.clear();
    this.recording = [];
    this.qualitySamples = [];
    this.heardPackets = false;
    this.sentPackets = false;
  }

  private onCall(call: Call, previous: Call['state']): void {
    if (call.id !== this.callId || call.state === previous) return;
    this.log('state', `${previous} → ${call.state}${call.disconnectCode ? ` (${call.disconnectCode})` : ''}`);
    if ((call.state === 'ringing' || call.state === 'early') && this.ringingAt === undefined) this.ringingAt = this.now();
    if (call.state === 'early' || call.state === 'connected') this.startCapture();
    if (call.state === 'connected' && this.answeredAt === undefined) this.answeredAt = this.now();
    this.changed();
  }

  private onEnded(call: Call): void {
    if (call.id !== this.callId) return;
    this.ended = call;
    this.endedAt = this.now();
    this.endedBy = this.localHangup ? 'local' : 'remote';
    this.log('state', `ended: ${outcomeOf(call)}${call.disconnectCode ? ` (SIP ${call.disconnectCode})` : ''} by ${this.endedBy}`);
    this.stopCapture();
    this.changed();
  }

  // ---- hearing --------------------------------------------------------------------

  private startCapture(): void {
    if (this.captureNode || !this.api || !this.callId) return;
    // The remote stream can appear a moment after the state change; retry briefly.
    const remote = this.api.getAudioStreams?.(this.callId).remote;
    if (!remote || remote.getAudioTracks().length === 0) {
      setTimeout(() => this.startCapture(), 50);
      return;
    }
    this.mediaOffset = this.now();
    this.captureSource = this.ctx.createMediaStreamSource(remote);
    this.captureNode = new AudioWorkletNode(this.ctx, 'sipkit-capture');
    this.captureNode.port.onmessage = (e: MessageEvent<Float32Array>) => this.onSamples(e.data);
    this.captureSource.connect(this.captureNode);
    // Keep the node pulling without making sound.
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.captureNode.connect(mute).connect(this.ctx.destination);
  }

  private stopCapture(): void {
    this.captureSource?.disconnect();
    this.captureNode?.disconnect();
    if (this.captureNode) this.captureNode.port.onmessage = null;
    this.captureSource = null;
    this.captureNode = null;
  }

  private onSamples(block: Float32Array): void {
    const merged = new Float32Array(this.pending.length + block.length);
    merged.set(this.pending);
    merged.set(block, this.pending.length);
    let offset = 0;
    while (merged.length - offset >= FRAME) {
      this.onFrame(merged.subarray(offset, offset + FRAME));
      offset += FRAME;
    }
    this.pending = merged.slice(offset);
  }

  private onFrame(frame: Float32Array): void {
    this.mediaT += 20;
    const t = this.mediaOffset + this.mediaT;
    this.record(frame);
    const level = dbfs(frame);
    const closed = this.activity.push(t, level);
    if (closed && closed.end - closed.start >= 100) {
      this.log(closed.kind, `${closed.kind} ${Math.round(closed.end - closed.start)} ms`);
    }
    const key = this.dtmf.push(detectDtmfFrame(frame, SAMPLE_RATE));
    if (key) {
      this.heardDigits.push({ t, key });
      this.log('dtmf-heard', key);
    }
    for (const key of this.toneFrames.keys()) {
      const freqs = key.split('+').map(Number);
      const ratio = freqs.reduce((sum, f) => sum + toneRatio(frame, f, SAMPLE_RATE), 0);
      const on = level > this.cfg.audio.thresholdDb && ratio > (freqs.length > 1 ? TONE_RATIO_MULTI : TONE_RATIO_SINGLE);
      const ms = on ? this.toneFrames.get(key)! + 20 : 0;
      this.toneFrames.set(key, ms);
      if (on) this.tonesHeard.set(key, Math.max(this.tonesHeard.get(key) ?? 0, ms));
    }
    this.changed();
  }

  /** Keep the far end's audio, downsampled to 16 kHz (every 3rd sample of a 48 kHz frame). */
  private record(frame: Float32Array): void {
    const step = SAMPLE_RATE / RECORD_RATE;
    const out = new Float32Array(frame.length / step);
    for (let i = 0; i < out.length; i++) out[i] = frame[i * step]!;
    this.recording.push(out);
  }

  /** The recording as base64 WAV. */
  recordingWav(): string {
    const total = this.recording.reduce((n, c) => n + c.length, 0);
    const all = new Float32Array(total);
    let o = 0;
    for (const c of this.recording) {
      all.set(c, o);
      o += c.length;
    }
    const wav = encodeWav(all, RECORD_RATE);
    let bin = '';
    for (let i = 0; i < wav.length; i += 0x8000) bin += String.fromCharCode(...wav.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  // ---- waiting --------------------------------------------------------------------

  private satisfied(w: WaitKind, since: number, startedAt: number): boolean | string {
    switch (w.kind) {
      case 'ringing':
        if (this.ringingAt !== undefined || this.answeredAt !== undefined) return true;
        break;
      case 'answered':
        if (this.answeredAt !== undefined) return true;
        break;
      case 'ended':
        if (this.ended) return true;
        return false;
      case 'audio': {
        const cur = this.activity.current;
        if (cur.kind === 'audio' && this.mediaNow() - Math.max(cur.since, 0) >= w.minMs) return true;
        if (this.activity.history.some((s) => s.kind === 'audio' && s.end >= since && s.end - s.start >= w.minMs)) return true;
        break;
      }
      case 'silence': {
        const cur = this.activity.current;
        if (this.captureNode && cur.kind === 'silence' && this.mediaNow() - Math.max(cur.since, startedAt) >= w.minMs) return true;
        break;
      }
      case 'tone':
        if ((this.toneFrames.get(w.frequencies.join('+')) ?? 0) >= w.minMs) return true;
        break;
      case 'dtmf': {
        const heard = this.heardDigits.filter((d) => d.t >= since).map((d) => d.key).join('');
        if (heard.includes(w.digits)) return true;
        break;
      }
    }
    if (this.ended) {
      const outcome = outcomeOf(this.ended);
      return `the call ended first (${outcome}${this.ended.disconnectCode ? `, SIP ${this.ended.disconnectCode}` : ''}, by ${this.endedBy})`;
    }
    return false;
  }

  /** Media clock: ms since dialling, advanced by received audio (falls back to wall time). */
  private mediaNow(): number {
    return this.captureNode ? this.mediaOffset + this.mediaT : this.now();
  }

  /** Resolves when the condition holds; rejects with a readable reason on timeout or call end. */
  waitFor(w: WaitKind, timeoutMs: number): Promise<{ at: number }> {
    const since = this.mediaNow();
    const startedAt = since;
    if (w.kind === 'tone' && !this.toneFrames.has(w.frequencies.join('+'))) this.toneFrames.set(w.frequencies.join('+'), 0);
    return new Promise((resolve, reject) => {
      const check = () => {
        const r = this.satisfied(w, since, startedAt);
        if (r === true) {
          done();
          resolve({ at: Math.round(this.now()) });
        } else if (typeof r === 'string') {
          done();
          reject(new Error(r));
        }
      };
      const timer = setTimeout(() => {
        done();
        reject(new Error(this.timeoutReason(w, timeoutMs)));
      }, timeoutMs);
      const done = () => {
        clearTimeout(timer);
        this.listeners.delete(check);
      };
      this.listeners.add(check);
      check();
    });
  }

  private timeoutReason(w: WaitKind, ms: number): string {
    const s = `${(ms / 1000).toFixed(ms % 1000 ? 1 : 0)} s`;
    const state = this.currentCall()?.state;
    switch (w.kind) {
      case 'ringing':
        return `not ringing after ${s} (call state: ${state ?? 'none'})`;
      case 'answered':
        return `not answered after ${s} (call state: ${state ?? 'none'})`;
      case 'ended':
        return `still up after ${s}`;
      case 'audio':
        return this.captureNode ? `no audio of ${w.minMs} ms within ${s}` : `no audio within ${s}: no media yet (call state: ${state})`;
      case 'silence':
        return `no ${w.minMs} ms of silence within ${s} (audio kept playing)`;
      case 'tone': {
        const key = w.frequencies.join('+');
        const best = this.tonesHeard.get(key) ?? 0;
        return `no ${key} Hz tone of ${w.minMs} ms within ${s}${best ? ` (longest ${best} ms)` : ''}`;
      }
      case 'dtmf': {
        const heard = this.heardDigits.map((d) => d.key).join('');
        return `DTMF "${w.digits}" not heard within ${s}${heard ? ` (heard "${heard}")` : ''}`;
      }
    }
  }

  // ---- speaking -------------------------------------------------------------------

  async press(digits: string, gapMs: number): Promise<void> {
    if (!this.api || !this.callId) throw new Error('No call');
    for (const d of digits) {
      await this.api.sendDtmf(d, this.callId);
      this.log('dtmf-sent', d);
      await new Promise((r) => setTimeout(r, gapMs));
    }
  }

  /** Play a WAV/MP3 (bytes) or a tone / silence into the call; resolves when finished. */
  async play(source: { base64?: string; label?: string; tone?: number[]; durationMs?: number; silenceMs?: number }): Promise<void> {
    if (source.silenceMs !== undefined) {
      this.log('play', `silence ${source.silenceMs} ms`);
      await new Promise((r) => setTimeout(r, source.silenceMs));
      return;
    }
    if (source.tone) {
      const ms = source.durationMs ?? 500;
      this.log('play', `tone ${source.tone.join('+')} Hz ${ms} ms`);
      const gain = this.ctx.createGain();
      gain.gain.value = 0.3 / source.tone.length;
      gain.connect(this.voice);
      const oscs = source.tone.map((f) => {
        const o = this.ctx.createOscillator();
        o.frequency.value = f;
        o.connect(gain);
        o.start();
        return o;
      });
      await new Promise((r) => setTimeout(r, ms));
      oscs.forEach((o) => o.stop());
      gain.disconnect();
      return;
    }
    if (!source.base64) throw new Error('Nothing to play');
    const bin = atob(source.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const buffer = await this.ctx.decodeAudioData(bytes.buffer);
    this.log('play', `${source.label ?? 'audio'} (${buffer.duration.toFixed(1)} s)`);
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.voice);
    await new Promise<void>((resolve) => {
      node.onended = () => resolve();
      node.start();
    });
    node.disconnect();
  }

  note(text: string): void {
    this.log('note', text);
  }

  step(text: string): void {
    this.log('step', text);
  }

  async hangup(): Promise<void> {
    if (!this.api || !this.callId || this.ended) return;
    this.localHangup = true;
    await this.api.hangup(this.callId).catch(() => undefined);
  }

  result(): RuntimeResult {
    const q = this.qualitySamples;
    const call = this.ended ?? this.currentCall();
    return {
      outcome: this.ended ? outcomeOf(this.ended) : this.answeredAt !== undefined ? 'answered' : undefined,
      sipCode: call?.disconnectCode,
      endedBy: this.endedBy,
      timings: {
        ringingMs: this.ringingAt !== undefined ? Math.round(this.ringingAt) : undefined,
        answerMs: this.answeredAt !== undefined ? Math.round(this.answeredAt) : undefined,
        talkMs: this.answeredAt !== undefined && this.endedAt !== undefined ? Math.round(this.endedAt - this.answeredAt) : undefined,
        totalMs: this.endedAt !== undefined ? Math.round(this.endedAt) : undefined,
      },
      quality: {
        ...(q.length
          ? {
              minMos: Math.min(...q.map((x) => x.mos)),
              avgMos: Math.round((q.reduce((a, x) => a + x.mos, 0) / q.length) * 100) / 100,
              maxLossPct: Math.max(...q.map((x) => x.loss)),
              maxJitterMs: Math.max(...q.map((x) => x.jitter)),
            }
          : {}),
        ...(this.answeredAt !== undefined ? { audioBothWays: this.heardPackets && this.sentPackets } : {}),
      },
      timeline: this.timeline,
    };
  }

  async close(): Promise<void> {
    await this.hangup();
    const api = this.api as (SoftphoneApi & { destroy?: () => Promise<void> }) | null;
    await api?.destroy?.();
    await this.ctx?.close().catch(() => undefined);
  }
}

declare global {
  interface Window {
    __sipkitTest: TestRuntime;
  }
}

window.__sipkitTest = new TestRuntime();
