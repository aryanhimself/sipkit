/**
 * JUnit XML: a testsuite per file (or one for all), a testcase per call, failures with the
 * message and the call timeline in system-out. Readable by CI servers.
 */

import type { CallResult } from '../types';
import { extraError, failedStep, formatMs } from './format';

export interface JUnitSuite {
  name: string;
  results: readonly CallResult[];
  /** Flows that were not run. */
  skipped?: ReadonlyArray<{ name: string; reason?: string }>;
}

export interface JUnitOptions {
  /** Name of the `<testsuites>` element, and of the single suite when given plain results. Default 'sipkit-test'. */
  name?: string;
}

/** XML text with markup characters escaped and characters XML 1.0 forbids removed. */
export function escapeXml(text: string): string {
  return text
    .replace(/[^\t\n\r\x20-퟿-�\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const seconds = (ms: number | undefined) => ((ms ?? 0) / 1000).toFixed(3);

/** JUnit XML for plain results (one suite) or for suites (e.g. one per flow file). */
export function toJUnit(input: readonly CallResult[] | readonly JUnitSuite[], options: JUnitOptions = {}): string {
  const name = options.name ?? 'sipkit-test';
  const suites: readonly JUnitSuite[] = isSuites(input) ? input : [{ name, results: input as readonly CallResult[] }];
  let tests = 0;
  let failures = 0;
  let skipped = 0;
  let ms = 0;
  const body: string[] = [];
  for (const suite of suites) {
    const sFailures = suite.results.filter((r) => !r.passed).length;
    const sSkipped = suite.skipped?.length ?? 0;
    const sMs = suite.results.reduce((sum, r) => sum + (r.timings.totalMs ?? 0), 0);
    tests += suite.results.length + sSkipped;
    failures += sFailures;
    skipped += sSkipped;
    ms += sMs;
    const timestamp = suite.results[0]?.startedAt;
    body.push(
      `  <testsuite name="${escapeXml(suite.name)}" tests="${suite.results.length + sSkipped}" failures="${sFailures}" errors="0" skipped="${sSkipped}" time="${seconds(sMs)}"${timestamp ? ` timestamp="${escapeXml(timestamp)}"` : ''}>`,
    );
    for (const r of suite.results) body.push(testcase(r, suite.name));
    for (const s of suite.skipped ?? []) {
      body.push(`    <testcase name="${escapeXml(s.name)}" classname="${escapeXml(suite.name)}" time="0.000">`);
      body.push(`      <skipped${s.reason ? ` message="${escapeXml(s.reason)}"` : ''}/>`);
      body.push('    </testcase>');
    }
    body.push('  </testsuite>');
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${escapeXml(name)}" tests="${tests}" failures="${failures}" errors="0" skipped="${skipped}" time="${seconds(ms)}">`,
    ...body,
    '</testsuites>',
    '',
  ].join('\n');
}

function testcase(r: CallResult, classname: string): string {
  const lines = [`    <testcase name="${escapeXml(r.name)}" classname="${escapeXml(classname)}" time="${seconds(r.timings.totalMs)}">`];
  if (!r.passed) {
    const failed = failedStep(r);
    const extra = extraError(r);
    const message = failed
      ? `Step ${failed.position} "${failed.step.name}" failed${failed.step.error ? `: ${failed.step.error}` : ''}`
      : (r.error ?? 'Call failed');
    const details = [
      `Number: ${r.number}`,
      `Outcome: ${r.outcome ?? 'none'}${r.sipCode !== undefined ? ` (SIP ${r.sipCode})` : ''}`,
      ...r.steps.map((s, i) => `${s.passed ? 'PASS' : 'FAIL'} ${i + 1}. ${s.name} (${formatMs(s.ms)})${s.error ? `: ${s.error}` : ''}`),
      ...(extra ? [`Error: ${extra}`] : []),
    ];
    lines.push(`      <failure message="${escapeXml(message)}" type="CallFailed">${escapeXml(details.join('\n'))}</failure>`);
  }
  const out = [
    `Number: ${r.number}`,
    `Started: ${r.startedAt}`,
    `Timings: ringing ${formatMs(r.timings.ringingMs)}, answer ${formatMs(r.timings.answerMs)}, talk ${formatMs(r.timings.talkMs)}, total ${formatMs(r.timings.totalMs)}`,
    ...(r.recording ? [`Recording: ${r.recording}`] : []),
    'Timeline:',
    ...r.timeline.map((e) => `  ${formatMs(e.t).padStart(7)}  ${e.type.padEnd(10)} ${e.detail}`),
  ];
  lines.push(`      <system-out>${escapeXml(out.join('\n'))}</system-out>`);
  lines.push('    </testcase>');
  return lines.join('\n');
}

function isSuites(input: readonly CallResult[] | readonly JUnitSuite[]): input is readonly JUnitSuite[] {
  const first = input[0] as Partial<JUnitSuite> | undefined;
  return first !== undefined && Array.isArray(first.results);
}
