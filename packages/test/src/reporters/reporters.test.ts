import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CallResult } from '../types';
import { formatConsole, formatResultLine, shouldColor } from './console';
import { recordingHref, toHtml } from './html';
import { escapeXml, toJUnit } from './junit';

const passed: CallResult = {
  name: 'Sales menu',
  number: '5000',
  passed: true,
  outcome: 'answered',
  timings: { ringingMs: 320, answerMs: 1200, talkMs: 7000, totalMs: 8400 },
  quality: { minMos: 4.21, avgMos: 4.35, maxLossPct: 0.4, maxJitterMs: 12, audioBothWays: true },
  steps: [
    { name: 'answered', passed: true, ms: 1200 },
    { name: 'press 1', passed: true, ms: 160 },
  ],
  timeline: [
    { t: 0, type: 'state', detail: 'dialling' },
    { t: 1200, type: 'state', detail: 'answered' },
  ],
  recording: 'results/rec/sales menu.wav',
  startedAt: '2026-12-01T10:00:00.000Z',
};

const failed: CallResult = {
  name: 'Support <menu> & "more"',
  number: '5001',
  passed: false,
  outcome: 'busy',
  sipCode: 486,
  timings: { ringingMs: 300, totalMs: 2100 },
  quality: {},
  steps: [
    { name: 'ringing', passed: true, ms: 300 },
    { name: 'audio', passed: false, ms: 3000, error: 'No audio within 3s <timeout>' },
  ],
  timeline: [{ t: 2100, type: 'error', detail: 'call ended: 486 Busy & <gone>\u0007' }],
  error: 'Expected outcome answered, got busy',
  startedAt: '2026-12-01T10:01:00.000Z',
};

/** Minimal well-formedness check: tags balance, attributes are quoted, no stray & or <. */
function assertWellFormedXml(xml: string): void {
  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
  const body = xml.replace(/^<\?xml[^>]*\?>/, '');
  const stack: string[] = [];
  const tag = /<(\/?)([A-Za-z][\w-]*)((?:\s+[\w-]+="[^"<]*")*)\s*(\/?)>/g;
  let last = 0;
  for (let m = tag.exec(body); m; m = tag.exec(body)) {
    const text = body.slice(last, m.index);
    expect(text).not.toMatch(/[<>]/);
    expect(text).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;)/);
    last = tag.lastIndex;
    const [, close, name, attrs, selfClose] = m;
    expect(attrs ?? '').not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;)/);
    if (close) expect(stack.pop()).toBe(name);
    else if (!selfClose) stack.push(name!);
  }
  expect(body.slice(last).trim()).toBe('');
  expect(stack).toEqual([]);
  // eslint-disable-next-line no-control-regex
  expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
}

describe('JUnit', () => {
  it('is well-formed with one suite and escapes text', () => {
    const xml = toJUnit([passed, failed]);
    assertWellFormedXml(xml);
    expect(xml).toContain('<testsuites name="sipkit-test" tests="2" failures="1" errors="0" skipped="0" time="10.500">');
    expect(xml).toContain('<testcase name="Sales menu" classname="sipkit-test" time="8.400">');
    expect(xml).toContain('name="Support &lt;menu&gt; &amp; &quot;more&quot;"');
    expect(xml).toContain('<failure message="Step 2 &quot;audio&quot; failed: No audio within 3s &lt;timeout&gt;" type="CallFailed">');
    expect(xml).toContain('Error: Expected outcome answered, got busy');
    expect(xml).toContain('call ended: 486 Busy &amp; &lt;gone&gt;');
    expect(xml).toMatch(/<system-out>Number: 5000[\s\S]*Timeline:[\s\S]*dialling/);
  });

  it('writes one suite per file with skipped flows', () => {
    const xml = toJUnit([
      { name: 'flows/a.yaml', results: [passed] },
      { name: 'flows/b.yaml', results: [failed], skipped: [{ name: 'Old', reason: 'retired <now>' }] },
    ]);
    assertWellFormedXml(xml);
    expect(xml).toContain('tests="3" failures="1" errors="0" skipped="1"');
    expect(xml).toContain('<testsuite name="flows/a.yaml" tests="1" failures="0"');
    expect(xml).toContain('<testsuite name="flows/b.yaml" tests="2" failures="1" errors="0" skipped="1"');
    expect(xml).toContain('<skipped message="retired &lt;now&gt;"/>');
  });

  it('handles no results', () => {
    assertWellFormedXml(toJUnit([]));
  });

  it('escapes all markup characters', () => {
    expect(escapeXml(`<a href='x'>&"</a>\u0000`)).toBe('&lt;a href=&apos;x&apos;&gt;&amp;&quot;&lt;/a&gt;');
  });
});

describe('HTML', () => {
  const html = toHtml([passed, failed], {
    reportPath: '/work/out/report.html',
    cwd: '/work',
    skipped: [{ name: 'Old <flow>', reason: 'retired' }],
    generatedAt: new Date('2026-12-01T12:00:00Z'),
  });

  it('is a self-contained page', () => {
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<style>');
    expect(html).toContain('prefers-color-scheme:dark');
    expect(html).not.toMatch(/<(script|link)\b/);
    expect(html).not.toMatch(/(src|href)="(https?:)?\/\//);
  });

  it('escapes all text', () => {
    expect(html).toContain('Support &lt;menu&gt; &amp; &quot;more&quot;');
    expect(html).toContain('No audio within 3s &lt;timeout&gt;');
    expect(html).toContain('Old &lt;flow&gt;');
    expect(html).not.toContain('<menu>');
    expect(html).not.toContain('<timeout>');
  });

  it('shows steps, timeline, quality and a relative recording', () => {
    expect(html).toContain('<audio controls preload="none" src="../results/rec/sales%20menu.wav"></audio>');
    expect(html).toContain('4.21');
    expect(html).toContain('Max jitter');
    expect(html).toContain('press 1');
    expect(html).toContain('Timeline (2 events)');
    expect(html).toContain('2 calls');
    expect(html).toContain('1 skipped');
  });

  it('computes recording links', () => {
    expect(recordingHref('/work/out/rec/a.wav', { reportPath: '/work/out/report.html' })).toBe('rec/a.wav');
    expect(recordingHref(resolve('/tmp/x y/#1.wav'), { reportPath: '/tmp/r/report.html' })).toBe('../x%20y/%231.wav');
    expect(recordingHref('rec/a.wav')).toBe('rec/a.wav');
  });
});

describe('console', () => {
  it('prints no colour when not a TTY', () => {
    const text = formatConsole([passed, failed], { stream: { isTTY: false }, skipped: 1, durationMs: 11_000 });
    expect(text).not.toContain('\x1b[');
    expect(text).toContain('✓ Sales menu  answered · ringing 320ms · answer 1.2s · total 8.4s');
    expect(text).toContain('✗ Support <menu> & "more"  busy (486) · ringing 300ms · total 2.1s');
    expect(text).toContain('    step 2 "audio" failed: No audio within 3s <timeout>');
    expect(text).toContain('    error: Expected outcome answered, got busy');
    expect(text).toContain('FAILED  2 calls, 1 passed, 1 failed, 1 skipped in 11s');
    expect(shouldColor({ isTTY: false }, {})).toBe(false);
  });

  it('colours on a TTY unless NO_COLOR', () => {
    expect(formatResultLine(passed, { stream: { isTTY: true } }).includes('\x1b[32m✓')).toBe(shouldColor({ isTTY: true }));
    expect(formatResultLine(passed, { color: true })).toContain('\x1b[32m✓\x1b[0m');
    expect(shouldColor({ isTTY: true }, { NO_COLOR: '1' })).toBe(false);
    expect(shouldColor({ isTTY: true }, {})).toBe(true);
  });

  it('summarises a clean run', () => {
    expect(formatConsole([passed], { color: false })).toMatch(/PASSED {2}1 call, 1 passed, 0 failed$/);
  });
});
