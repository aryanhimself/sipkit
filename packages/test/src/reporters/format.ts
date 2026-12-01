/** Small formatting helpers shared by the reporters. */

import type { CallResult, StepResult } from '../types';

/** 320ms, 1.2s, 1m 05s. */
export function formatMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '–';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

/** First failed step, with its 1-based position. */
export function failedStep(result: CallResult): { step: StepResult; position: number } | undefined {
  const i = result.steps.findIndex((s) => !s.passed);
  return i < 0 ? undefined : { step: result.steps[i]!, position: i + 1 };
}

/** The call's own error, when it adds something to the failed step's. */
export function extraError(result: CallResult): string | undefined {
  const step = failedStep(result)?.step;
  if (!result.error || (step?.error && result.error.includes(step.error))) return undefined;
  return result.error;
}

export interface Totals {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  /** Sum of call durations (not wall clock when calls ran in parallel). */
  ms: number;
}

export function totals(results: readonly CallResult[], skipped = 0): Totals {
  const passed = results.filter((r) => r.passed).length;
  return {
    total: results.length,
    passed,
    failed: results.length - passed,
    skipped,
    ms: results.reduce((sum, r) => sum + (r.timings.totalMs ?? 0), 0),
  };
}
