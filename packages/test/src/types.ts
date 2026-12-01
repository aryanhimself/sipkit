/**
 * Public types of sipkit-test: the tester, a call under test, and results.
 */

/** How a call ended up. */
export type CallOutcome = 'answered' | 'busy' | 'rejected' | 'no-answer' | 'unavailable' | 'failed' | 'cancelled';

export interface TesterOptions {
  /** WebSocket URL of the PBX, e.g. 'wss://pbx.example.com:8089/ws'. */
  server: string;
  username: string;
  password: string;
  /** SIP domain; default: the server's host. */
  domain?: string;
  displayName?: string;
  /** STUN / TURN servers. */
  iceServers?: RTCIceServer[];
  /**
   * DTMF method for `press()`. Default 'auto': RFC 4733 when the PBX can receive it at the audio
   * codec's clock rate, otherwise SIP INFO (Asterisk with Opus offers only telephone-event/8000).
   */
  dtmfMode?: 'auto' | 'rfc4733' | 'info';
  /** Register before calling. Default true; outgoing-only load tests can turn it off. */
  register?: boolean;
  /** Prefix added to dialled numbers (outside line). */
  techPrefix?: string;
  /** Show the browser. Default false (headless). */
  headless?: boolean;
  /** Most calls at the same time (one browser page each). Default 4. */
  concurrency?: number;
  /** Accept self-signed / invalid TLS certificates (dev PBX only). Default false. */
  ignoreTlsErrors?: boolean;
  /** Chromium to use, when Playwright's own (`npx playwright install chromium`) is not installed. */
  executablePath?: string;
  /** Folder for recordings and reports. Default './sipkit-test-results'. */
  outDir?: string;
  /** Audio detection tuning. */
  audio?: AudioTuning;
  /** Default timeout of steps without `within`. Default 10 s. */
  stepTimeoutMs?: number;
  /** Seconds to wait for registration. Default 15. */
  registerTimeoutSec?: number;
  /** Log SIP traffic of the test browser to the console. */
  traceSip?: boolean;
}

export interface AudioTuning {
  /** Level that counts as audio (dBFS). Default -45. */
  thresholdDb?: number;
  /** Pause inside a prompt that does not end it (ms). Default 300. */
  hangoverMs?: number;
  /** Shortest sound that counts as audio (ms). Default 60. */
  minAudioMs?: number;
}

/** Options shared by waiting steps. Durations are ms or strings like '3s' / '800ms'. */
export interface Within {
  within?: number | string;
}

/** Something to play into the call as your voice. */
export type PlaySource =
  | string // path to a WAV / MP3 / OGG file
  | { file: string }
  | { tone: number | number[]; duration?: number | string }
  | { silence: number | string };

/** One call under test. Every method waits for its condition or throws with a clear message. */
export interface TestCall {
  readonly id: string;
  readonly number: string;
  /** The far end's phone is ringing (180 / 183). */
  ringing(opts?: Within): Promise<void>;
  /** The call was answered. */
  answered(opts?: Within): Promise<void>;
  /** The call ends with this outcome (e.g. 'busy') and, optionally, SIP code. */
  outcome(expected: CallOutcome, opts?: Within & { code?: number }): Promise<void>;
  /** Audio is heard for at least `min` (default 300 ms), e.g. a prompt playing. */
  hearsAudio(opts?: Within & { min?: number | string }): Promise<void>;
  /** The line is quiet for at least `min` (default 800 ms), e.g. a prompt finished. */
  silence(opts?: Within & { min?: number | string }): Promise<void>;
  /** A steady tone at `frequency` Hz (or a pair such as [480, 620]) for at least `min` (default 200 ms), e.g. a beep. */
  hearsTone(frequency: number | number[], opts?: Within & { min?: number | string }): Promise<void>;
  /** These DTMF digits are heard (in-band) on the line, in order. */
  hearsDtmf(digits: string, opts?: Within): Promise<void>;
  /** Send DTMF (method from `dtmfMode`). `gap` between digits, default 150 ms. */
  press(digits: string, opts?: { gap?: number | string }): Promise<void>;
  /** Play audio into the call as your voice; resolves when it has finished. */
  play(source: PlaySource): Promise<void>;
  /** Do nothing for a while. */
  wait(duration: number | string): Promise<void>;
  /** Save what the far end said (WAV, 16 kHz mono) to `path` when the call ends. Default: in outDir. */
  record(path?: string): void;
  /** Hang up. */
  hangup(): Promise<void>;
  /** The far end hangs up. */
  hungUp(opts?: Within): Promise<void>;
  /** A note in the timeline and report. */
  note(text: string): void;
}

export interface CallTimings {
  /** Dial to first ringing / early media (post-dial delay). */
  ringingMs?: number;
  /** Dial to answer. */
  answerMs?: number;
  /** Answer to end. */
  talkMs?: number;
  /** Dial to end. */
  totalMs?: number;
}

export interface CallQualitySummary {
  /** Lowest MOS seen (1–4.5). */
  minMos?: number;
  avgMos?: number;
  /** Highest packet loss seen (%). */
  maxLossPct?: number;
  maxJitterMs?: number;
  /** Audio packets moved in both directions. */
  audioBothWays?: boolean;
}

export interface TimelineEvent {
  /** ms since dialling. */
  t: number;
  type: 'state' | 'audio' | 'silence' | 'tone' | 'dtmf-heard' | 'dtmf-sent' | 'play' | 'step' | 'note' | 'error';
  detail: string;
}

export interface StepResult {
  name: string;
  passed: boolean;
  /** Time the step took. */
  ms: number;
  error?: string;
}

export interface CallResult {
  /** Test name (flow name or `call(number)` label). */
  name: string;
  number: string;
  passed: boolean;
  outcome?: CallOutcome;
  /** Final SIP status, when the call failed with one. */
  sipCode?: number;
  /** Who ended the call. */
  endedBy?: 'local' | 'remote';
  timings: CallTimings;
  quality: CallQualitySummary;
  steps: StepResult[];
  timeline: TimelineEvent[];
  /** Path of the recording, when `record()` was used. */
  recording?: string;
  error?: string;
  startedAt: string;
}

export interface CallOptions {
  /** Name in reports. Default: "Call <number>". */
  name?: string;
  /** Fail when the call ends with another outcome. Default: no check. */
  expect?: CallOutcome;
  /** Hard limit for the whole call, then it is hung up and fails. Default 120 s. */
  timeout?: number | string;
  /** Record the call (same as `call.record()`). */
  record?: boolean | string;
}

export interface CallTester {
  /** Place a call, run `script` on it, hang up if still up, and return the result. Never throws for a failed check. */
  call(number: string, script?: (call: TestCall) => Promise<void>, options?: CallOptions): Promise<CallResult>;
  /** Results of every call so far. */
  readonly results: readonly CallResult[];
  /** Unregister and close the browser. */
  close(): Promise<void>;
}
