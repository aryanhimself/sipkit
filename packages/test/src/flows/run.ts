/**
 * Runs flows as `CallTester.call()` runs: filters by tag / name, plays each step on the call,
 * and keeps at most `concurrency` calls up at once.
 */

import type { CallOptions, CallResult, CallTester, TestCall } from '../types';
import { loadFlowFile, type Flow, type FlowFile, type FlowStep, type ParseFlowsOptions } from './schema';

export interface RunFlowsOptions {
  /** Calls at the same time. Default 1. */
  concurrency?: number;
  /** Only flows with one of these tags; `!tag` excludes flows with that tag. */
  filterTags?: string[];
  /** Only flows whose name matches (a string is a case-insensitive regular expression). */
  grep?: string | RegExp;
  /** Called as each call finishes (in completion order). */
  onResult?: (result: CallResult, flow: Flow) => void;
  /** Called for each flow that is not run, with the reason. */
  onSkip?: (flow: Flow, reason: string) => void;
  /** Options for loading files given as paths. */
  load?: Omit<ParseFlowsOptions, 'file'>;
}

export interface FlowSelection {
  run: Flow[];
  skipped: { flow: Flow; reason: string }[];
}

/** Split flows into those to run and those skipped (by `skip`, tags or grep). */
export function selectFlows(files: readonly FlowFile[], options: Pick<RunFlowsOptions, 'filterTags' | 'grep'> = {}): FlowSelection {
  const tags = (options.filterTags ?? []).map((t) => t.trim()).filter(Boolean);
  const include = tags.filter((t) => !t.startsWith('!'));
  const exclude = tags.filter((t) => t.startsWith('!')).map((t) => t.slice(1));
  const grep = toRegExp(options.grep);
  const out: FlowSelection = { run: [], skipped: [] };
  for (const flow of files.flatMap((f) => f.flows)) {
    let reason: string | undefined;
    if (flow.skip) reason = flow.skipReason ? `skipped: ${flow.skipReason}` : 'skipped';
    else if (include.length && !include.some((t) => flow.tags.includes(t))) reason = `no tag ${include.join(' / ')}`;
    else if (exclude.some((t) => flow.tags.includes(t))) reason = `tag ${exclude.find((t) => flow.tags.includes(t))} excluded`;
    else if (grep && !grep.test(flow.name)) reason = 'name does not match';
    if (reason) out.skipped.push({ flow, reason });
    else out.run.push(flow);
  }
  return out;
}

/**
 * Run the flows of these files (parsed files or paths) and return one result per call, in file
 * order. A failed check fails its call; the other calls still run.
 */
export async function runFlows(
  tester: CallTester,
  files: ReadonlyArray<FlowFile | string>,
  options: RunFlowsOptions = {},
): Promise<CallResult[]> {
  const loaded = await Promise.all(files.map((f) => (typeof f === 'string' ? loadFlowFile(f, options.load) : f)));
  const { run, skipped } = selectFlows(loaded, options);
  for (const s of skipped) options.onSkip?.(s.flow, s.reason);
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 1));
  return pool(run, concurrency, async (flow) => {
    const result = await runFlow(tester, flow);
    options.onResult?.(result, flow);
    return result;
  });
}

/** Place one flow's call. */
export async function runFlow(tester: CallTester, flow: Flow): Promise<CallResult> {
  const callOptions: CallOptions = { name: flow.name };
  if (flow.expect !== undefined) callOptions.expect = flow.expect;
  if (flow.timeout !== undefined) callOptions.timeout = flow.timeout;
  if (flow.record !== undefined) callOptions.record = flow.record;
  const startedAt = new Date().toISOString();
  try {
    return await tester.call(
      flow.dial,
      async (call) => {
        for (const step of flow.steps) await runStep(call, step);
      },
      callOptions,
    );
  } catch (err) {
    // `call()` reports failed checks in its result; this is a broken tester or browser.
    return {
      name: flow.name,
      number: flow.dial,
      passed: false,
      timings: {},
      quality: {},
      steps: [],
      timeline: [],
      error: err instanceof Error ? err.message : String(err),
      startedAt,
    };
  }
}

/** Play one step on a call. */
export async function runStep(call: TestCall, step: FlowStep): Promise<void> {
  switch (step.kind) {
    case 'ringing':
      return call.ringing(within(step));
    case 'answered':
      return call.answered(within(step));
    case 'outcome': {
      const opts: { within?: number; code?: number } = within(step);
      if (step.code !== undefined) opts.code = step.code;
      return call.outcome(step.expected, opts);
    }
    case 'audio':
      return call.hearsAudio(withMin(step));
    case 'silence':
      return call.silence(withMin(step));
    case 'tone':
      return call.hearsTone(step.frequency, withMin(step));
    case 'dtmf-heard':
      return call.hearsDtmf(step.digits, within(step));
    case 'press':
      return call.press(step.digits, step.gap !== undefined ? { gap: step.gap } : {});
    case 'play':
      return call.play(step.source);
    case 'wait':
      return call.wait(step.ms);
    case 'record':
      return step.path !== undefined ? call.record(step.path) : call.record();
    case 'hangup':
      return call.hangup();
    case 'hungup':
      return call.hungUp(within(step));
    case 'note':
      return call.note(step.text);
  }
}

function within(step: { within?: number }): { within?: number } {
  return step.within !== undefined ? { within: step.within } : {};
}

function withMin(step: { within?: number; min?: number }): { within?: number; min?: number } {
  const o: { within?: number; min?: number } = within(step);
  if (step.min !== undefined) o.min = step.min;
  return o;
}

function toRegExp(grep: string | RegExp | undefined): RegExp | undefined {
  if (grep === undefined || grep === '') return undefined;
  if (grep instanceof RegExp) return new RegExp(grep.source, grep.flags.replace('g', ''));
  try {
    return new RegExp(grep, 'i');
  } catch {
    return new RegExp(grep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }
}

/** Map items with at most `limit` running at once; results keep the input order. */
export async function pool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
