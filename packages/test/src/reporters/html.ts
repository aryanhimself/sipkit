/**
 * HTML report: one self-contained file (inline CSS, no external requests) with a summary table and,
 * per call, its steps, timeline, quality numbers and recording. Light and dark themes.
 */

import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { CallResult } from '../types';
import { extraError, formatMs, totals } from './format';

export interface HtmlOptions {
  /** Page title. Default 'sipkit-test report'. */
  title?: string;
  /** Where the report will be written; recordings are linked relative to it. */
  reportPath?: string;
  /** Folder relative recording paths are taken from. Default `process.cwd()`. */
  cwd?: string;
  /** Flows that were not run. */
  skipped?: ReadonlyArray<{ name: string; reason?: string }>;
  /** Time shown in the header. Default now. */
  generatedAt?: Date;
}

/** Text safe inside HTML elements and quoted attributes. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** URL of a recording relative to the report, e.g. `recordings/menu%201.wav`. */
export function recordingHref(recording: string, options: Pick<HtmlOptions, 'reportPath' | 'cwd'> = {}): string {
  const cwd = options.cwd ?? process.cwd();
  if (/^[a-z][a-z0-9+.-]*:/i.test(recording) && !isAbsolute(recording)) return recording; // already a URL
  const file = resolve(cwd, recording);
  const rel = options.reportPath ? relative(dirname(resolve(cwd, options.reportPath)), file) : recording;
  return rel
    .split(sep)
    .join('/')
    .split('/')
    .map((part) => (part === '..' || part === '.' ? part : encodeURIComponent(part)))
    .join('/');
}

const e = escapeHtml;

/** The report page. */
export function toHtml(results: readonly CallResult[], options: HtmlOptions = {}): string {
  const title = options.title ?? 'sipkit-test report';
  const skipped = options.skipped ?? [];
  const t = totals(results, skipped.length);
  const generated = (options.generatedAt ?? new Date()).toISOString();

  const rows = results
    .map((r, i) => {
      const status = r.passed ? '<span class="pass">✓ pass</span>' : '<span class="fail">✗ fail</span>';
      return `<tr><td>${status}</td><td><a href="#call-${i + 1}">${e(r.name)}</a></td><td>${e(r.number)}</td><td>${e(outcomeText(r))}</td><td class="num">${formatMs(r.timings.ringingMs)}</td><td class="num">${formatMs(r.timings.answerMs)}</td><td class="num">${formatMs(r.timings.totalMs)}</td></tr>`;
    })
    .concat(skipped.map((s) => `<tr class="skipped"><td><span class="skip">– skip</span></td><td>${e(s.name)}</td><td colspan="5">${e(s.reason ?? '')}</td></tr>`))
    .join('\n');

  const calls = results.map((r, i) => callSection(r, i + 1, options)).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)}</title>
<style>${CSS}</style>
</head>
<body>
<header>
<h1>${e(title)}</h1>
<p class="meta">Generated ${e(generated)}</p>
<p class="totals ${t.failed ? 'bad' : 'good'}"><strong>${t.failed ? 'Failed' : 'Passed'}</strong> · ${t.total} call${t.total === 1 ? '' : 's'} · <span class="pass">${t.passed} passed</span> · <span class="${t.failed ? 'fail' : ''}">${t.failed} failed</span>${t.skipped ? ` · <span class="skip">${t.skipped} skipped</span>` : ''} · ${formatMs(t.ms)} of calls</p>
</header>
<main>
<section>
<h2>Summary</h2>
<div class="scroll"><table class="summary">
<thead><tr><th>Result</th><th>Call</th><th>Number</th><th>Outcome</th><th class="num">Ringing</th><th class="num">Answer</th><th class="num">Total</th></tr></thead>
<tbody>
${rows || '<tr><td colspan="7">No calls were run.</td></tr>'}
</tbody>
</table></div>
</section>
${calls}
</main>
</body>
</html>
`;
}

function outcomeText(r: CallResult): string {
  return `${r.outcome ?? 'none'}${r.sipCode !== undefined && r.outcome !== 'answered' ? ` (${r.sipCode})` : ''}`;
}

function callSection(r: CallResult, n: number, options: HtmlOptions): string {
  const steps = r.steps.length
    ? `<table class="steps"><thead><tr><th>#</th><th>Step</th><th>Result</th><th class="num">Time</th><th>Error</th></tr></thead><tbody>${r.steps
        .map(
          (s, i) =>
            `<tr class="${s.passed ? '' : 'failed'}"><td class="num">${i + 1}</td><td>${e(s.name)}</td><td>${s.passed ? '<span class="pass">✓</span>' : '<span class="fail">✗</span>'}</td><td class="num">${formatMs(s.ms)}</td><td>${s.error ? e(s.error) : ''}</td></tr>`,
        )
        .join('')}</tbody></table>`
    : '<p class="muted">No steps.</p>';

  const timeline = r.timeline.length
    ? `<details><summary>Timeline (${r.timeline.length} events)</summary><table class="timeline"><thead><tr><th class="num">t</th><th>Type</th><th>Detail</th></tr></thead><tbody>${r.timeline
        .map((ev) => `<tr class="ev-${e(ev.type)}"><td class="num">${formatMs(ev.t)}</td><td>${e(ev.type)}</td><td>${e(ev.detail)}</td></tr>`)
        .join('')}</tbody></table></details>`
    : '';

  const q = r.quality;
  const quality: [string, string][] = [];
  if (q.minMos !== undefined) quality.push(['Min MOS', q.minMos.toFixed(2)]);
  if (q.avgMos !== undefined) quality.push(['Avg MOS', q.avgMos.toFixed(2)]);
  if (q.maxLossPct !== undefined) quality.push(['Max loss', `${q.maxLossPct.toFixed(1)}%`]);
  if (q.maxJitterMs !== undefined) quality.push(['Max jitter', `${Math.round(q.maxJitterMs)}ms`]);
  if (q.audioBothWays !== undefined) quality.push(['Audio both ways', q.audioBothWays ? 'yes' : 'no']);
  const timings: [string, string][] = [
    ['Ringing', formatMs(r.timings.ringingMs)],
    ['Answer', formatMs(r.timings.answerMs)],
    ['Talk', formatMs(r.timings.talkMs)],
    ['Total', formatMs(r.timings.totalMs)],
  ];
  const dl = (pairs: [string, string][]) => `<dl>${pairs.map(([k, v]) => `<div><dt>${e(k)}</dt><dd>${e(v)}</dd></div>`).join('')}</dl>`;

  const extra = extraError(r);
  const audio = r.recording
    ? `<div class="recording"><h4>Recording</h4><audio controls preload="none" src="${e(recordingHref(r.recording, options))}"></audio><p class="muted">${e(r.recording)}</p></div>`
    : '';

  return `<section class="call ${r.passed ? 'ok' : 'ko'}" id="call-${n}">
<h3>${r.passed ? '<span class="pass">✓</span>' : '<span class="fail">✗</span>'} ${e(r.name)}</h3>
<p class="meta">${e(r.number)} · ${e(outcomeText(r))}${r.endedBy ? ` · ended by ${e(r.endedBy)}` : ''} · started ${e(r.startedAt)}</p>
${extra ? `<p class="error">${e(extra)}</p>` : ''}
<div class="grid"><div><h4>Timings</h4>${dl(timings)}</div>${quality.length ? `<div><h4>Quality</h4>${dl(quality)}</div>` : ''}</div>
<h4>Steps</h4>
<div class="scroll">${steps}</div>
${audio}
${timeline}
</section>`;
}

const CSS = `
:root{--bg:#fafaf9;--fg:#1c1917;--muted:#78716c;--card:#fff;--border:#e7e5e4;--pass:#15803d;--fail:#b91c1c;--skip:#a16207;--fail-bg:#fef2f2;--head:#f5f5f4;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#0c0a09;--fg:#e7e5e4;--muted:#a8a29e;--card:#1c1917;--border:#292524;--pass:#4ade80;--fail:#f87171;--skip:#facc15;--fail-bg:#2a1414;--head:#231f1d;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header,main{max-width:1100px;margin:0 auto;padding:16px}
h1{font-size:22px;margin:8px 0 0}h2{font-size:18px}h3{font-size:16px;margin:0 0 4px}h4{font-size:13px;margin:12px 0 4px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
a{color:inherit}
.meta,.muted{color:var(--muted);margin:2px 0}
.totals{font-size:15px}.pass{color:var(--pass)}.fail{color:var(--fail)}.skip{color:var(--skip)}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;background:var(--card);border:1px solid var(--border)}
th,td{padding:6px 8px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
th{background:var(--head);font-weight:600}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
tr.failed td{background:var(--fail-bg)}
tr.skipped td{color:var(--muted)}
.call{background:var(--card);border:1px solid var(--border);border-left:4px solid var(--pass);border-radius:6px;padding:12px 16px;margin:16px 0}
.call.ko{border-left-color:var(--fail)}
.call table{border:none}
.error{color:var(--fail);background:var(--fail-bg);padding:6px 10px;border-radius:4px;white-space:pre-wrap}
.grid{display:flex;flex-wrap:wrap;gap:8px 32px}
dl{display:flex;flex-wrap:wrap;gap:4px 20px;margin:0}dl div{min-width:80px}dt{color:var(--muted);font-size:12px}dd{margin:0;font-variant-numeric:tabular-nums}
audio{width:100%;max-width:480px}
details{margin-top:12px}summary{cursor:pointer;color:var(--muted)}
td,dd,.error{overflow-wrap:anywhere}
`;
