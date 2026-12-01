/**
 * Flow files: calls described in YAML or JSON, validated into typed flows the runner can play.
 *
 * A file is one flow (`name`, `dial`, `steps`, ...) or `{ flows: [...] }`, with optional top-level
 * `defaults`. Every problem is reported with the file, flow and step it was found in.
 */

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseDuration } from '../audio/analysis';
import type { CallOutcome, PlaySource } from '../types';

export const CALL_OUTCOMES: readonly CallOutcome[] = [
  'answered',
  'busy',
  'rejected',
  'no-answer',
  'unavailable',
  'failed',
  'cancelled',
];

/** One step of a flow, with durations already in ms and paths resolved. */
export type FlowStep =
  | { kind: 'ringing'; within?: number }
  | { kind: 'answered'; within?: number }
  | { kind: 'outcome'; expected: CallOutcome; code?: number; within?: number }
  | { kind: 'audio'; min?: number; within?: number }
  | { kind: 'silence'; min?: number; within?: number }
  | { kind: 'tone'; frequency: number | number[]; min?: number; within?: number }
  | { kind: 'dtmf-heard'; digits: string; within?: number }
  | { kind: 'press'; digits: string; gap?: number }
  | { kind: 'play'; source: PlaySource }
  | { kind: 'wait'; ms: number }
  | { kind: 'record'; path?: string }
  | { kind: 'hangup' }
  | { kind: 'hungup'; within?: number }
  | { kind: 'note'; text: string };

export type FlowStepKind = FlowStep['kind'];

export interface Flow {
  name: string;
  /** Number to dial. */
  dial: string;
  /** Fail when the call ends with another outcome. */
  expect?: CallOutcome;
  /** Hard limit for the whole call (ms). */
  timeout?: number;
  /** Record the far end: `true` (default path in the results folder) or a file path. */
  record?: boolean | string;
  steps: FlowStep[];
  /** Listed but not run. */
  skip: boolean;
  skipReason?: string;
  tags: string[];
  /** File the flow came from (as given), for reports and errors. */
  file: string;
  /** Position of the flow in its file (0-based). */
  index: number;
}

export interface FlowFile {
  /** Path as given (or a label for parsed text). */
  file: string;
  flows: Flow[];
}

export interface FlowDefaults {
  within?: number;
  expect?: CallOutcome;
  record?: boolean | string;
  timeout?: number;
  tags?: string[];
}

export interface ParseFlowsOptions {
  /** Name of the source in error messages and `Flow.file`. Default '<flows>'. */
  file?: string;
  /** Folder that relative `play` / `record` paths resolve against. Default: the file's folder, or cwd. */
  baseDir?: string;
  /** Variables for `${VAR}` expansion. Default `process.env`. */
  env?: Record<string, string | undefined>;
}

/** A flow file problem; the message names the file, flow and step. */
export class FlowError extends Error {
  override readonly name = 'FlowError';
}

// --- Step grammar -----------------------------------------------------------------------------

interface StepSpec {
  /** Field a scalar value maps to, e.g. `{ press: "1" }` → digits. */
  main?: string;
  /** The main field must be given. */
  required?: boolean;
  /** Other fields (as nested object keys or sibling keys). */
  options: readonly string[];
  /** Waiting step: gets the default `within`. */
  waits?: boolean;
}

const STEPS: Record<FlowStepKind, StepSpec> = {
  ringing: { options: ['within'], waits: true },
  answered: { options: ['within'], waits: true },
  outcome: { main: 'expected', required: true, options: ['code', 'within'], waits: true },
  audio: { options: ['min', 'within'], waits: true },
  silence: { options: ['min', 'within'], waits: true },
  tone: { main: 'frequency', required: true, options: ['min', 'within'], waits: true },
  'dtmf-heard': { main: 'digits', required: true, options: ['within'], waits: true },
  press: { main: 'digits', required: true, options: ['gap'] },
  play: { main: 'file', required: false, options: ['tone', 'duration', 'silence'] },
  wait: { main: 'duration', required: true, options: [] },
  record: { main: 'path', options: [] },
  hangup: { options: [] },
  hungup: { options: ['within'], waits: true },
  note: { main: 'text', required: true, options: [] },
};

const STEP_NAMES = Object.keys(STEPS) as FlowStepKind[];
const FLOW_KEYS = ['name', 'dial', 'expect', 'timeout', 'record', 'steps', 'skip', 'tags', 'within'] as const;
const DEFAULT_KEYS = ['within', 'expect', 'record', 'timeout', 'tags'] as const;
const FILE_KEYS = ['flows', 'defaults'] as const;

// --- Public API -------------------------------------------------------------------------------

/** Read and validate a flow file (YAML or JSON). Relative paths in it resolve against its folder. */
export async function loadFlowFile(path: string, options: Omit<ParseFlowsOptions, 'file'> = {}): Promise<FlowFile> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new FlowError(code === 'ENOENT' ? `${path}: file not found` : `${path}: cannot read file (${errorText(err)})`);
  }
  return parseFlows(text, { baseDir: dirname(resolve(path)), ...options, file: path });
}

/** Validate flow file text (YAML or JSON). */
export function parseFlows(text: string, options: ParseFlowsOptions = {}): FlowFile {
  const file = options.file ?? '<flows>';
  let raw: unknown;
  try {
    // Failsafe schema: every scalar stays a string, so "0123" or "1e3" keep their digits.
    // Numbers and booleans are converted per field below.
    raw = parseYaml(text, { schema: 'failsafe' });
  } catch (err) {
    throw new FlowError(`${file}: invalid YAML / JSON: ${firstLine(errorText(err))}`);
  }
  return validateFile(raw, {
    file,
    baseDir: options.baseDir ?? (options.file ? dirname(resolve(options.file)) : process.cwd()),
    env: options.env ?? process.env,
  });
}

/** Expand `${VAR}` and `${VAR:-default}` in a string; `$${...}` stays literal. Throws for unset variables. */
export function expandEnv(value: string, env: Record<string, string | undefined>): string {
  return value.replace(/\$(\$?)\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (whole, escape: string, name: string, fallback?: string) => {
    if (escape) return whole.slice(1);
    const v = env[name];
    if (v !== undefined && v !== '') return v;
    if (fallback !== undefined) return fallback;
    throw new Error(`environment variable "${name}" is not set`);
  });
}

/** Short human name of a step, e.g. `press 1234#` or `tone 440 Hz`. */
export function describeStep(step: FlowStep): string {
  switch (step.kind) {
    case 'outcome':
      return `outcome ${step.expected}${step.code !== undefined ? ` (${step.code})` : ''}`;
    case 'tone':
      return `tone ${[step.frequency].flat().join('+')} Hz`;
    case 'dtmf-heard':
      return `dtmf-heard ${step.digits}`;
    case 'press':
      return `press ${step.digits}`;
    case 'play': {
      const s = step.source;
      if (typeof s === 'string') return `play ${s}`;
      if ('file' in s) return `play ${s.file}`;
      if ('tone' in s) return `play tone ${Array.isArray(s.tone) ? s.tone.join('+') : s.tone} Hz`;
      return `play silence ${s.silence}ms`;
    }
    case 'wait':
      return `wait ${step.ms}ms`;
    case 'record':
      return step.path ? `record ${step.path}` : 'record';
    case 'note':
      return `note ${step.text}`;
    default:
      return step.kind;
  }
}

// --- Validation -------------------------------------------------------------------------------

interface Ctx {
  file: string;
  baseDir: string;
  env: Record<string, string | undefined>;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isEmpty = (v: unknown) => v === null || v === undefined || v === '';

function validateFile(raw: unknown, ctx: Ctx): FlowFile {
  const fail = (msg: string): never => {
    throw new FlowError(`${ctx.file}: ${msg}`);
  };
  if (!isObj(raw)) fail('expected a flow (name, dial, steps) or { flows: [...] }');
  const top = raw as Obj;

  let defaults: FlowDefaults = {};
  if (top.defaults !== undefined) {
    const d = expandTree(top.defaults, ctx.env, (m) => fail(`defaults: ${m}`));
    defaults = validateDefaults(d, (m) => fail(`defaults: ${m}`), ctx);
  }

  let rawFlows: unknown[];
  if ('flows' in top) {
    checkKeys(top, FILE_KEYS, 'top-level key', fail);
    if (!Array.isArray(top.flows)) fail('"flows" must be a list');
    rawFlows = top.flows as unknown[];
  } else {
    const { defaults: _ignored, ...flow } = top;
    rawFlows = [flow];
  }
  return { file: ctx.file, flows: rawFlows.map((f, i) => validateFlow(f, i, defaults, ctx)) };
}

function validateDefaults(raw: unknown, fail: (m: string) => never, ctx: Ctx): FlowDefaults {
  if (!isObj(raw)) return fail('must be a mapping');
  checkKeys(raw, DEFAULT_KEYS, 'key', fail);
  const d: FlowDefaults = {};
  if (!isEmpty(raw.within)) d.within = toDuration(raw.within, 'within', fail);
  if (!isEmpty(raw.expect)) d.expect = toOutcome(raw.expect, 'expect', fail);
  if (!isEmpty(raw.record)) d.record = toRecord(raw.record, ctx, fail);
  if (!isEmpty(raw.timeout)) d.timeout = toDuration(raw.timeout, 'timeout', fail);
  if (!isEmpty(raw.tags)) d.tags = toTags(raw.tags, fail);
  return d;
}

function validateFlow(raw: unknown, index: number, defaults: FlowDefaults, ctx: Ctx): Flow {
  let label = `flow #${index + 1}`;
  const fail = (msg: string): never => {
    throw new FlowError(`${ctx.file}: ${label}: ${msg}`);
  };
  if (!isObj(raw)) return fail('expected a mapping with name, dial and steps');

  // Name first, so later errors can quote it.
  const name = isEmpty(raw.name) ? undefined : expandTree(raw.name, ctx.env, fail);
  if (name === undefined) fail('missing "name"');
  if (typeof name !== 'string') return fail('"name" must be text');
  label = `flow "${name}"`;

  checkKeys(raw, FLOW_KEYS, 'key', fail);
  const { steps: rawSteps, ...rest } = raw;
  const f = expandTree(rest, ctx.env, fail) as Obj;

  if (isEmpty(f.dial)) fail('missing "dial" (number to call)');
  const dial = toText(f.dial, 'dial', fail);

  const flow: Flow = {
    name,
    dial,
    steps: [],
    skip: false,
    tags: [...(defaults.tags ?? [])],
    file: ctx.file,
    index,
  };
  const expect = isEmpty(f.expect) ? defaults.expect : toOutcome(f.expect, 'expect', fail);
  if (expect !== undefined) flow.expect = expect;
  const timeout = isEmpty(f.timeout) ? defaults.timeout : toDuration(f.timeout, 'timeout', fail);
  if (timeout !== undefined) flow.timeout = timeout;
  const record = isEmpty(f.record) ? defaults.record : toRecord(f.record, ctx, fail);
  if (record !== undefined && record !== false) flow.record = record;
  if (!isEmpty(f.skip)) {
    const b = toBool(f.skip);
    if (b === undefined) {
      flow.skip = true;
      flow.skipReason = toText(f.skip, 'skip', fail);
    } else flow.skip = b;
  }
  if (!isEmpty(f.tags)) {
    for (const t of toTags(f.tags, fail)) if (!flow.tags.includes(t)) flow.tags.push(t);
  }
  const within = isEmpty(f.within) ? defaults.within : toDuration(f.within, 'within', fail);

  if (!isEmpty(rawSteps)) {
    if (!Array.isArray(rawSteps)) fail('"steps" must be a list');
    flow.steps = (rawSteps as unknown[]).map((s, i) => {
      const stepFail = (msg: string): never => {
        throw new FlowError(`${ctx.file}: ${label}, step ${i + 1}: ${msg}`);
      };
      return validateStep(expandTree(s, ctx.env, stepFail), within, ctx, stepFail);
    });
  }
  return flow;
}

function validateStep(raw: unknown, within: number | undefined, ctx: Ctx, fail: (m: string) => never): FlowStep {
  let kind: FlowStepKind;
  let value: unknown;
  let siblings: Obj = {};

  if (typeof raw === 'string') {
    const name = raw.trim();
    if (!isStepName(name)) return fail(unknownStep(name));
    kind = name;
  } else if (isObj(raw)) {
    const keys = Object.keys(raw);
    const named = keys.filter(isStepName);
    if (named.length === 0) return fail(keys.length ? unknownStep(keys[0]!) : 'empty step');
    if (named.length > 1) return fail(`more than one action in a step (${named.join(', ')}); use one per list item`);
    kind = named[0]!;
    value = raw[kind];
    const { [kind]: _main, ...rest } = raw;
    siblings = rest;
  } else {
    return fail('expected a step name (e.g. answered) or a mapping (e.g. { press: "1" })');
  }

  const spec = STEPS[kind];
  // `record: true` means "record, default path".
  if (kind === 'record' && toBool(value) === true) value = undefined;
  if (kind === 'record' && toBool(value) === false) return fail('"record: false" does nothing; remove the step');
  let fields: Obj;
  if (isObj(value)) fields = { ...siblings, ...value };
  else if (isEmpty(value)) fields = { ...siblings };
  else if (spec.main) fields = { ...siblings, [spec.main]: value };
  else return fail(`"${kind}" takes no value${spec.options.length ? ` (options: ${spec.options.join(', ')})` : ''}`);

  const allowed = spec.main ? [spec.main, ...spec.options] : spec.options;
  for (const key of Object.keys(fields)) {
    if (!allowed.includes(key)) {
      const hint = suggest(key, allowed);
      fail(
        `unknown option "${key}" for "${kind}"${hint ? ` (did you mean "${hint}"?)` : ''}` +
          (allowed.length ? `; allowed: ${allowed.join(', ')}` : '; it takes no options'),
      );
    }
  }
  if (spec.required && spec.main && isEmpty(fields[spec.main]) && kind !== 'play') {
    fail(`"${kind}" needs ${spec.main === 'expected' ? 'an outcome' : `a ${spec.main}`}`);
  }

  const dur = (key: string) => (isEmpty(fields[key]) ? undefined : toDuration(fields[key], key, fail));
  const withinOf = () => dur('within') ?? (spec.waits ? within : undefined);
  const opt = <T extends Obj>(o: T): T => {
    for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
    return o;
  };

  switch (kind) {
    case 'ringing':
    case 'answered':
    case 'hungup':
      return opt({ kind, within: withinOf() });
    case 'outcome': {
      const code = isEmpty(fields.code) ? undefined : toInt(fields.code, 'code', fail);
      if (code !== undefined && (code < 100 || code > 699)) fail(`"code" must be a SIP status (100-699), got ${code}`);
      return opt({ kind, expected: toOutcome(fields.expected, 'outcome', fail), code, within: withinOf() });
    }
    case 'audio':
    case 'silence':
      return opt({ kind, min: dur('min'), within: withinOf() });
    case 'tone': {
      // One frequency, or a pair such as [480, 620] (busy / dial tones).
      const raw = Array.isArray(fields.frequency) ? fields.frequency : [fields.frequency];
      const freqs = raw.map((f) => {
        const n = toNumber(f, 'frequency', fail);
        if (n <= 0 || n > 20_000) fail(`"frequency" must be between 1 and 20000 Hz, got ${n}`);
        return n;
      });
      if (freqs.length === 0) fail('"frequency" needs at least one value');
      return opt({ kind, frequency: freqs.length === 1 ? freqs[0]! : freqs, min: dur('min'), within: withinOf() });
    }
    case 'dtmf-heard':
      return opt({ kind, digits: toDigits(fields.digits, fail), within: withinOf() });
    case 'press':
      return opt({ kind, digits: toDigits(fields.digits, fail), gap: dur('gap') });
    case 'play':
      return { kind, source: toPlaySource(fields, ctx, fail) };
    case 'wait':
      return { kind, ms: toDuration(fields.duration, 'wait', fail) };
    case 'record':
      return opt({ kind, path: isEmpty(fields.path) ? undefined : resolve(ctx.baseDir, toText(fields.path, 'path', fail)) });
    case 'hangup':
      return { kind };
    case 'note':
      return { kind, text: toText(fields.text, 'note', fail) };
  }
}

function toPlaySource(fields: Obj, ctx: Ctx, fail: (m: string) => never): PlaySource {
  const given = (['file', 'tone', 'silence'] as const).filter((k) => !isEmpty(fields[k]));
  if (given.length !== 1) {
    return fail(
      given.length === 0
        ? '"play" needs a file path, { tone: <Hz>, duration: <time> } or { silence: <time> }'
        : `"play" takes one of file, tone or silence, not ${given.join(' and ')}`,
    );
  }
  if (!isEmpty(fields.duration) && given[0] !== 'tone') fail('"duration" only applies to "play: { tone: ... }"');
  if (given[0] === 'file') return resolve(ctx.baseDir, toText(fields.file, 'file', fail));
  if (given[0] === 'silence') return { silence: toDuration(fields.silence, 'silence', fail) };
  const raw = fields.tone;
  const tones = Array.isArray(raw) ? raw.map((t) => toNumber(t, 'tone', fail)) : toNumber(raw, 'tone', fail);
  const src: { tone: number | number[]; duration?: number } = { tone: tones };
  if (!isEmpty(fields.duration)) src.duration = toDuration(fields.duration, 'duration', fail);
  return src;
}

// --- Field converters -------------------------------------------------------------------------

function toText(v: unknown, what: string, fail: (m: string) => never): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return fail(`"${what}" must be text`);
}

function toNumber(v: unknown, what: string, fail: (m: string) => never): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) fail(`"${what}" must be a number, got ${JSON.stringify(v)}`);
  return n;
}

function toInt(v: unknown, what: string, fail: (m: string) => never): number {
  const n = toNumber(v, what, fail);
  if (!Number.isInteger(n)) fail(`"${what}" must be a whole number, got ${n}`);
  return n;
}

function toDuration(v: unknown, what: string, fail: (m: string) => never): number {
  if (typeof v !== 'string' && typeof v !== 'number') return fail(`"${what}" must be a duration like 800ms, 3s or 1m`);
  try {
    const ms = parseDuration(v, 0);
    if (ms < 0) throw new Error('negative');
    return ms;
  } catch {
    return fail(`"${what}": invalid duration ${JSON.stringify(v)} (use e.g. 800ms, 3s, 1m)`);
  }
}

function toBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  if (['true', 'yes', 'on'].includes(s)) return true;
  if (['false', 'no', 'off'].includes(s)) return false;
  return undefined;
}

function toOutcome(v: unknown, what: string, fail: (m: string) => never): CallOutcome {
  const s = toText(v, what, fail).trim();
  if ((CALL_OUTCOMES as readonly string[]).includes(s)) return s as CallOutcome;
  const hint = suggest(s, CALL_OUTCOMES);
  return fail(`unknown outcome "${s}"${hint ? ` (did you mean "${hint}"?)` : ''}; one of ${CALL_OUTCOMES.join(', ')}`);
}

function toRecord(v: unknown, ctx: Ctx, fail: (m: string) => never): boolean | string {
  const b = toBool(v);
  if (b !== undefined) return b;
  return resolve(ctx.baseDir, toText(v, 'record', fail));
}

function toTags(v: unknown, fail: (m: string) => never): string[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : fail('"tags" must be a list');
  return list.map((t) => toText(t, 'tags', fail).trim()).filter(Boolean);
}

function toDigits(v: unknown, fail: (m: string) => never): string {
  const s = toText(v, 'digits', fail).replace(/\s+/g, '');
  if (!/^[0-9A-D*#]+$/i.test(s)) fail(`invalid DTMF digits "${s}" (use 0-9, *, #, A-D)`);
  return s.toUpperCase();
}

// --- Helpers ----------------------------------------------------------------------------------

function isStepName(s: string): s is FlowStepKind {
  return (STEP_NAMES as string[]).includes(s);
}

function unknownStep(name: string): string {
  const hint = suggest(name, STEP_NAMES);
  return `unknown step "${name}"${hint ? ` (did you mean "${hint}"?)` : ''}`;
}

function checkKeys(o: Obj, allowed: readonly string[], what: string, fail: (m: string) => never): void {
  for (const key of Object.keys(o)) {
    if (!allowed.includes(key)) {
      const hint = suggest(key, allowed);
      fail(`unknown ${what} "${key}"${hint ? ` (did you mean "${hint}"?)` : ''}`);
    }
  }
}

/** Expand `${VAR}` in every string of a parsed tree. */
function expandTree(v: unknown, env: Record<string, string | undefined>, fail: (m: string) => never): unknown {
  if (typeof v === 'string') {
    try {
      return expandEnv(v, env);
    } catch (err) {
      return fail(errorText(err));
    }
  }
  if (Array.isArray(v)) return v.map((x) => expandTree(x, env, fail));
  if (isObj(v)) {
    const out: Obj = {};
    for (const [k, x] of Object.entries(v)) out[k] = expandTree(x, env, fail);
    return out;
  }
  return v;
}

/** Closest candidate within a small edit distance, for "did you mean" hints. */
function suggest(input: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = editDistance(input.toLowerCase(), c.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return bestD <= Math.max(1, Math.floor(input.length / 3)) ? best : undefined;
}

/** Edit distance where swapping two neighbouring letters counts as one edit (optimal string alignment). */
function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function firstLine(s: string): string {
  return s.split('\n')[0] ?? s;
}
