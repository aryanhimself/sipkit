/**
 * Console reporter: one ✓ / ✗ line per call with outcome and timings, the failed step and error
 * below a failure, and a summary. Colours only when the output is a terminal.
 */

import type { CallResult } from '../types';
import { extraError, failedStep, formatMs, totals } from './format';

export interface ConsoleFormatOptions {
  /** Use ANSI colours. Default: when `stream` is a TTY and NO_COLOR is not set. */
  color?: boolean;
  /** Stream the text goes to, for the colour default. Default `process.stdout`. */
  stream?: { isTTY?: boolean };
  /** Flows that were not run, for the summary. */
  skipped?: number;
  /** Wall-clock time of the run, for the summary. */
  durationMs?: number;
}

const ANSI = { green: 32, red: 31, yellow: 33, dim: 2, bold: 1 } as const;
type Style = keyof typeof ANSI;

/** True when output to `stream` should be coloured. */
export function shouldColor(stream: { isTTY?: boolean } = process.stdout, env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(stream.isTTY) && !env.NO_COLOR;
}

function painter(options: ConsoleFormatOptions): (style: Style, text: string) => string {
  const color = options.color ?? shouldColor(options.stream);
  return (style, text) => (color ? `\x1b[${ANSI[style]}m${text}\x1b[0m` : text);
}

/** The lines for one call. */
export function formatResultLine(result: CallResult, options: ConsoleFormatOptions = {}): string {
  const paint = painter(options);
  const mark = result.passed ? paint('green', '✓') : paint('red', '✗');
  const parts: string[] = [];
  parts.push(result.outcome ?? 'no outcome');
  if (result.sipCode !== undefined && result.outcome !== 'answered') parts[0] += ` (${result.sipCode})`;
  if (result.timings.ringingMs !== undefined) parts.push(`ringing ${formatMs(result.timings.ringingMs)}`);
  if (result.timings.answerMs !== undefined) parts.push(`answer ${formatMs(result.timings.answerMs)}`);
  if (result.timings.totalMs !== undefined) parts.push(`total ${formatMs(result.timings.totalMs)}`);
  const lines = [`${mark} ${paint('bold', result.name)}  ${paint('dim', parts.join(' · '))}`];
  if (!result.passed) {
    const failed = failedStep(result);
    if (failed) {
      const err = failed.step.error ? `: ${failed.step.error}` : '';
      lines.push(`    ${paint('red', `step ${failed.position} "${failed.step.name}" failed`)}${err}`);
    }
    const extra = extraError(result);
    if (extra) lines.push(`    ${paint('red', 'error:')} ${extra}`);
    if (!failed && !extra) lines.push(`    ${paint('red', 'failed')}`);
  }
  if (result.recording) lines.push(`    ${paint('dim', `recording: ${result.recording}`)}`);
  return lines.join('\n');
}

/** Final summary line. */
export function formatSummary(results: readonly CallResult[], options: ConsoleFormatOptions = {}): string {
  const paint = painter(options);
  const t = totals(results, options.skipped ?? 0);
  const parts = [`${t.total} call${t.total === 1 ? '' : 's'}`, paint('green', `${t.passed} passed`)];
  parts.push(t.failed ? paint('red', `${t.failed} failed`) : `${t.failed} failed`);
  if (t.skipped) parts.push(paint('yellow', `${t.skipped} skipped`));
  const time = options.durationMs !== undefined ? ` in ${formatMs(options.durationMs)}` : '';
  return `${paint('bold', t.failed ? 'FAILED' : 'PASSED')}  ${parts.join(', ')}${time}`;
}

/** Every call's lines plus the summary. */
export function formatConsole(results: readonly CallResult[], options: ConsoleFormatOptions = {}): string {
  const lines = results.map((r) => formatResultLine(r, options));
  return [...lines, '', formatSummary(results, options)].join('\n');
}
