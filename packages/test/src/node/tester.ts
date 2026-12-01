/**
 * `callTester()`: places test calls through sipkit in headless Chromium and checks what happens.
 * Each concurrent call gets its own page (one softphone each); the page runs src/browser/runtime.ts.
 */
import { createServer, type Server } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import { parseDuration } from '../audio/analysis';
import type { RuntimeConfig, RuntimeResult, WaitKind } from '../browser/runtime';
import type {
  CallOptions,
  CallOutcome,
  CallResult,
  CallTester,
  PlaySource,
  StepResult,
  TestCall,
  TesterOptions,
  Within,
} from '../types';

const RUNTIME_FILE = 'runtime.iife.js';
const CHROMIUM_ARGS = [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
];

/** Thrown by a failed step; carries the step name. */
class StepError extends Error {}

async function runtimeSource(): Promise<string> {
  // dist/index.js → dist/runtime.iife.js (also works from src when built first).
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [join(here, RUNTIME_FILE), join(here, '..', RUNTIME_FILE), join(here, '..', '..', 'dist', RUNTIME_FILE)]) {
    try {
      return await readFile(candidate, 'utf8');
    } catch {
      /* next */
    }
  }
  throw new Error(`sipkit-test: ${RUNTIME_FILE} not found next to the package (build the package first)`);
}

/** Serves the runtime page on 127.0.0.1 (a secure context, so WebRTC and the microphone work). */
async function startServer(js: string): Promise<{ server: Server; url: string }> {
  const html = `<!doctype html><meta charset="utf-8"><title>sipkit-test</title><script src="/runtime.js"></script>`;
  const server = createServer((req, res) => {
    if (req.url === '/runtime.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(js);
    } else {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html);
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { server, url: `http://127.0.0.1:${port}/` };
}

const errorMessage = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  // page.evaluate wraps errors: "page.evaluate: Error: <message>\n    at ..."
  const m = /Error: ([^\n]+)/.exec(msg);
  return (m ? m[1]! : msg.split('\n')[0]!).trim();
};

const slug = (s: string) => s.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'call';

interface Worker {
  page: Page;
  busy: boolean;
}

export async function callTester(options: TesterOptions): Promise<CallTester> {
  if (!options.server || !options.username) throw new Error('sipkit-test: `server` and `username` are required');
  const outDir = resolve(options.outDir ?? 'sipkit-test-results');
  const stepTimeout = options.stepTimeoutMs ?? 10_000;
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const runtimeConfig: RuntimeConfig = {
    server: options.server,
    username: options.username,
    password: options.password,
    domain: options.domain,
    displayName: options.displayName ?? 'sipkit-test',
    iceServers: options.iceServers,
    dtmfMode: options.dtmfMode ?? 'auto',
    register: options.register ?? true,
    techPrefix: options.techPrefix,
    audio: {
      thresholdDb: options.audio?.thresholdDb ?? -45,
      hangoverMs: options.audio?.hangoverMs ?? 300,
      minAudioMs: options.audio?.minAudioMs ?? 60,
    },
    registerTimeoutSec: options.registerTimeoutSec ?? 15,
    traceSip: options.traceSip ?? false,
  };

  const { chromium } = await import('playwright-core');
  let browser: Browser;
  try {
    browser = await chromium.launch({
      headless: options.headless ?? true,
      args: options.ignoreTlsErrors ? [...CHROMIUM_ARGS, '--ignore-certificate-errors'] : CHROMIUM_ARGS,
      ...(options.executablePath ? { executablePath: options.executablePath } : {}),
    });
  } catch (error) {
    throw new Error(
      `sipkit-test: could not start Chromium (${errorMessage(error)}). Install it with "npx playwright install chromium", or pass executablePath.`,
    );
  }
  const { server, url } = await startServer(await runtimeSource());

  const workers: Worker[] = [];
  const waiting: ((w: Worker) => void)[] = [];

  async function newWorker(): Promise<Worker> {
    const context = await browser.newContext({ permissions: ['microphone'], ignoreHTTPSErrors: options.ignoreTlsErrors ?? false });
    const page = await context.newPage();
    if (options.traceSip) page.on('console', (m) => console.log(`[browser] ${m.text()}`));
    await page.goto(url);
    await page.waitForFunction(() => Boolean(window.__sipkitTest));
    try {
      await page.evaluate((cfg) => window.__sipkitTest.init(cfg), runtimeConfig);
    } catch (error) {
      await context.close();
      throw new Error(`sipkit-test: ${errorMessage(error)}`);
    }
    return { page, busy: false };
  }

  async function acquire(): Promise<Worker> {
    const idle = workers.find((w) => !w.busy);
    if (idle) {
      idle.busy = true;
      return idle;
    }
    if (workers.length < concurrency) {
      const placeholder = { page: null as unknown as Page, busy: true };
      workers.push(placeholder);
      try {
        const w = await newWorker();
        placeholder.page = w.page;
        return placeholder;
      } catch (error) {
        workers.splice(workers.indexOf(placeholder), 1);
        throw error;
      }
    }
    return new Promise((r) => waiting.push(r));
  }

  function release(w: Worker): void {
    const next = waiting.shift();
    if (next) next(w);
    else w.busy = false;
  }

  const results: CallResult[] = [];

  async function call(number: string, script?: (call: TestCall) => Promise<void>, callOptions: CallOptions = {}): Promise<CallResult> {
    const name = callOptions.name ?? `Call ${number}`;
    const startedAt = new Date().toISOString();
    const steps: StepResult[] = [];
    let recordPath: string | undefined =
      callOptions.record === true ? join(outDir, `${slug(name)}-${Date.now()}.wav`) : typeof callOptions.record === 'string' ? resolve(callOptions.record) : undefined;
    let error: string | undefined;
    let worker: Worker | undefined;
    let page: Page | undefined;

    try {
      worker = await acquire();
      page = worker.page;
    } catch (e) {
      const result: CallResult = {
        name, number, passed: false, timings: {}, quality: {}, steps, timeline: [], error: errorMessage(e), startedAt,
      };
      results.push(result);
      return result;
    }
    const p = page;
    const ev = <T, A>(fn: (arg: A) => T | Promise<T>, arg: A) => p.evaluate(fn as never, arg) as Promise<T>;
    const wait = (w: WaitKind, within: Within['within']) =>
      ev(({ w, ms }) => window.__sipkitTest.waitFor(w, ms), { w, ms: parseDuration(within, stepTimeout) });

    /** Runs a step, records it, and turns failures into a StepError with the step's name. */
    const step = async (label: string, fn: () => Promise<void>) => {
      const t = Date.now();
      await ev((s) => window.__sipkitTest.step(s), label).catch(() => undefined);
      try {
        await fn();
        steps.push({ name: label, passed: true, ms: Date.now() - t });
      } catch (e) {
        const msg = errorMessage(e);
        steps.push({ name: label, passed: false, ms: Date.now() - t, error: msg });
        throw new StepError(`${label}: ${msg}`);
      }
    };

    let callId = '';
    const testCall: TestCall = {
      get id() {
        return callId;
      },
      number,
      ringing: (o = {}) => step('ringing', () => wait({ kind: 'ringing' }, o.within).then(() => undefined)),
      answered: (o = {}) => step('answered', () => wait({ kind: 'answered' }, o.within).then(() => undefined)),
      outcome: (expected: CallOutcome, o: Within & { code?: number } = {}) =>
        step(`outcome ${expected}${o.code ? ` (${o.code})` : ''}`, async () => {
          await wait({ kind: 'ended' }, o.within ?? 30_000);
          const r = await ev(() => window.__sipkitTest.result(), undefined);
          if (r.outcome !== expected) throw new Error(`ended ${r.outcome}${r.sipCode ? ` (SIP ${r.sipCode})` : ''}, expected ${expected}`);
          if (o.code !== undefined && r.sipCode !== o.code) throw new Error(`SIP ${r.sipCode ?? 'none'}, expected ${o.code}`);
        }),
      hearsAudio: (o = {}) => {
        const minMs = parseDuration(o.min, 300);
        return step(`hears audio${o.min ? ` ${minMs} ms` : ''}`, () => wait({ kind: 'audio', minMs }, o.within).then(() => undefined));
      },
      silence: (o = {}) => {
        const minMs = parseDuration(o.min, 800);
        return step(`silence ${minMs} ms`, () => wait({ kind: 'silence', minMs }, o.within).then(() => undefined));
      },
      hearsTone: (frequency, o = {}) => {
        const minMs = parseDuration(o.min, 200);
        const frequencies = [frequency].flat();
        return step(`tone ${frequencies.join('+')} Hz`, () => wait({ kind: 'tone', frequencies, minMs }, o.within).then(() => undefined));
      },
      hearsDtmf: (digits, o = {}) => step(`hears DTMF ${digits}`, () => wait({ kind: 'dtmf', digits }, o.within).then(() => undefined)),
      press: (digits, o = {}) =>
        step(`press ${digits}`, () => ev(({ d, g }) => window.__sipkitTest.press(d, g), { d: digits, g: parseDuration(o.gap, 150) })),
      play: (source: PlaySource) =>
        step(`play ${describe(source)}`, async () => {
          const arg = await playArg(source);
          await ev((a) => window.__sipkitTest.play(a), arg);
        }),
      wait: (duration) => step(`wait ${parseDuration(duration, 0)} ms`, () => new Promise((r) => setTimeout(r, parseDuration(duration, 0)))),
      record: (path) => {
        recordPath = path ? resolve(path) : join(outDir, `${slug(name)}-${Date.now()}.wav`);
      },
      hangup: () => step('hang up', () => ev(() => window.__sipkitTest.hangup(), undefined)),
      hungUp: (o = {}) =>
        step('far end hangs up', async () => {
          await wait({ kind: 'ended' }, o.within ?? 30_000);
          const r = await ev(() => window.__sipkitTest.result(), undefined);
          if (r.endedBy !== 'remote') throw new Error('the call was ended by the tester, not the far end');
        }),
      note: (text) => void ev((t) => window.__sipkitTest.note(t), text).catch(() => undefined),
    };

    const hardLimit = parseDuration(callOptions.timeout, 120_000);
    let limitTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      callId = await ev((n) => window.__sipkitTest.dial(n), number);
      const run = (script ?? (async (c: TestCall) => c.answered()))(testCall);
      await Promise.race([
        run,
        new Promise<never>((_, reject) => {
          limitTimer = setTimeout(() => reject(new StepError(`call took longer than ${hardLimit / 1000} s`)), hardLimit);
        }),
      ]);
    } catch (e) {
      error = e instanceof StepError ? e.message : errorMessage(e);
    } finally {
      clearTimeout(limitTimer);
    }

    // Hang up if still up, then collect.
    await ev(() => window.__sipkitTest.hangup(), undefined).catch(() => undefined);
    await wait({ kind: 'ended' }, 5000).catch(() => undefined);
    let r: RuntimeResult = { timings: {}, quality: {}, timeline: [] };
    try {
      r = await ev(() => window.__sipkitTest.result(), undefined);
    } catch (e) {
      error ??= errorMessage(e);
    }
    if (!error && callOptions.expect && r.outcome !== callOptions.expect) {
      error = `ended ${r.outcome ?? 'unknown'}${r.sipCode ? ` (SIP ${r.sipCode})` : ''}, expected ${callOptions.expect}`;
    }
    let recording: string | undefined;
    if (recordPath) {
      try {
        const b64 = await ev(() => window.__sipkitTest.recordingWav(), undefined);
        await mkdir(dirname(recordPath), { recursive: true });
        await writeFile(recordPath, Buffer.from(b64, 'base64'));
        recording = recordPath;
      } catch (e) {
        error ??= `saving the recording failed: ${errorMessage(e)}`;
      }
    }
    if (worker) release(worker);

    const result: CallResult = {
      name,
      number,
      passed: !error,
      outcome: r.outcome,
      sipCode: r.sipCode,
      endedBy: r.endedBy,
      timings: r.timings,
      quality: r.quality,
      steps,
      timeline: r.timeline,
      recording,
      error,
      startedAt,
    };
    results.push(result);
    return result;
  }

  return {
    call,
    get results() {
      return results;
    },
    async close() {
      await Promise.all(workers.map((w) => w.page?.evaluate(() => window.__sipkitTest.close()).catch(() => undefined)));
      await browser.close().catch(() => undefined);
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

function describe(source: PlaySource): string {
  if (typeof source === 'string') return source;
  if ('file' in source) return source.file;
  if ('tone' in source) return `tone ${[source.tone].flat().join('+')} Hz`;
  return `silence ${parseDuration(source.silence, 0)} ms`;
}

async function playArg(source: PlaySource): Promise<{ base64?: string; label?: string; tone?: number[]; durationMs?: number; silenceMs?: number }> {
  if (typeof source === 'string' || 'file' in source) {
    const file = typeof source === 'string' ? source : source.file;
    const bytes = await readFile(file).catch(() => {
      throw new Error(`cannot read ${file}`);
    });
    return { base64: bytes.toString('base64'), label: file };
  }
  if ('tone' in source) return { tone: [source.tone].flat(), durationMs: parseDuration(source.duration, 500) };
  return { silenceMs: parseDuration(source.silence, 0) };
}
