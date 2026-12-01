/**
 * `sipkit-test` command: loads flow files, places the calls, prints results and writes reports.
 * Returns the exit code: 0 all passed, 1 a call failed, 2 usage or config error.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runFlows, selectFlows } from '../flows/run';
import { parseFlows, type Flow, type FlowFile } from '../flows/schema';
import { formatResultLine, formatSummary } from '../reporters/console';
import { toHtml } from '../reporters/html';
import { toJUnit, type JUnitSuite } from '../reporters/junit';
import type { CallResult, CallTester, TesterOptions } from '../types';
import { USAGE, findConfigFile, loadConfigFile, parseCliArgs, type CliConfig, type RunCliOptions } from './args';
import { expandPatterns } from './glob';

export interface MainContext {
  env?: Record<string, string | undefined>;
  cwd?: string;
  stdout?: { write(s: string): unknown; isTTY?: boolean };
  stderr?: { write(s: string): unknown; isTTY?: boolean };
  version?: string;
  /** Creates the tester. Default: `callTester()` from the package (loaded on demand). */
  createTester?: (options: TesterOptions) => Promise<CallTester>;
}

export async function main(argv: readonly string[], ctx: MainContext = {}): Promise<number> {
  const env = ctx.env ?? process.env;
  const cwd = ctx.cwd ?? process.cwd();
  const stdout = ctx.stdout ?? process.stdout;
  const stderr = ctx.stderr ?? process.stderr;
  const out = (s: string) => stdout.write(`${s}\n`);
  const err = (s: string) => stderr.write(`${s}\n`);
  const usageError = (message: string) => {
    err(`sipkit-test: ${message}`);
    err('Run "sipkit-test --help" for usage.');
    return 2;
  };

  // Config file first (its values are defaults for the command line).
  let config: CliConfig = {};
  const wantsInfo = argv.some((a) => a === '-h' || a === '--help' || a === '-v' || a === '--version');
  const configPath = wantsInfo ? undefined : findConfigFile(argv, cwd);
  if (configPath) {
    try {
      config = loadConfigFile(configPath, env);
    } catch (e) {
      return usageError(e instanceof Error ? e.message : String(e));
    }
  }

  const cmd = parseCliArgs(argv, env, config);
  if (cmd.command === 'help') {
    stdout.write(USAGE);
    return 0;
  }
  if (cmd.command === 'version') {
    out(ctx.version ?? 'unknown');
    return 0;
  }
  if (cmd.command === 'error') return usageError(cmd.message);
  const options = { ...cmd.options, ...(configPath ? { config: configPath } : {}) };

  // Flow files.
  let files: FlowFile[];
  try {
    const paths = expandPatterns(options.files, cwd);
    files = paths.map((p) => {
      const abs = resolve(cwd, p);
      return parseFlows(readFileSync(abs, 'utf8'), { file: p, baseDir: dirname(abs), env });
    });
  } catch (e) {
    return usageError(e instanceof Error ? e.message : String(e));
  }
  const selection = selectFlows(files, { filterTags: options.tags, grep: options.grep });
  if (!selection.run.length) {
    const total = files.reduce((n, f) => n + f.flows.length, 0);
    return usageError(total ? `No flows to run (${total} found, all skipped or filtered out)` : 'No flows found in the given files');
  }

  // Tester.
  const outDir = resolve(cwd, options.out);
  let tester: CallTester;
  try {
    const create = ctx.createTester ?? (await import('../node/tester')).callTester;
    tester = await create(testerOptions(options, outDir));
  } catch (e) {
    err(`sipkit-test: could not start the tester: ${redact(e instanceof Error ? e.message : String(e), options.password)}`);
    return 1;
  }

  const color = { stream: stdout };
  out(`Running ${selection.run.length} flow${selection.run.length === 1 ? '' : 's'} from ${files.length} file${files.length === 1 ? '' : 's'} against ${options.server} as ${options.user}${options.concurrency > 1 ? ` (${options.concurrency} at a time)` : ''}\n`);
  const started = Date.now();
  const fileOf = new Map<CallResult, Flow>();
  let results: CallResult[] = [];
  let interrupted = false;
  const onSigint = () => {
    if (interrupted) process.exit(130);
    interrupted = true;
    err('\nInterrupted: closing the tester (Ctrl-C again to force)');
    void tester.close().finally(() => process.exit(130));
  };
  process.once('SIGINT', onSigint);
  try {
    results = await runFlows(tester, files, {
      concurrency: options.concurrency,
      filterTags: options.tags,
      ...(options.grep !== undefined ? { grep: options.grep } : {}),
      onResult: (result, flow) => {
        fileOf.set(result, flow);
        out(redact(formatResultLine(result, color), options.password));
      },
    });
  } finally {
    process.removeListener('SIGINT', onSigint);
    await tester.close().catch(() => undefined);
  }
  const durationMs = Date.now() - started;

  // Reports.
  const skipped = selection.skipped.map((s) => ({ name: s.flow.name, reason: s.reason, file: s.flow.file }));
  try {
    const htmlPath = resolve(cwd, options.html ?? join(outDir, 'report.html'));
    writeText(htmlPath, toHtml(results, { reportPath: htmlPath, cwd, skipped }));
    out(`\nHTML report: ${htmlPath}`);
    if (options.junit) {
      const junitPath = resolve(cwd, options.junit);
      const suites: JUnitSuite[] = files.map((f) => ({
        name: f.file,
        results: results.filter((r) => fileOf.get(r)?.file === f.file),
        skipped: skipped.filter((s) => s.file === f.file),
      }));
      writeText(junitPath, toJUnit(suites));
      out(`JUnit report: ${junitPath}`);
    }
  } catch (e) {
    err(`sipkit-test: could not write a report: ${e instanceof Error ? e.message : String(e)}`);
  }

  out(`\n${formatSummary(results, { ...color, skipped: skipped.length, durationMs })}`);
  return results.every((r) => r.passed) ? 0 : 1;
}

/** Tester settings from CLI options. */
export function testerOptions(options: RunCliOptions, outDir: string): TesterOptions {
  const t: TesterOptions = {
    server: options.server,
    username: options.user,
    password: options.password,
    headless: !options.headed,
    outDir,
    traceSip: options.traceSip,
    ignoreTlsErrors: options.insecure,
  };
  if (options.domain !== undefined) t.domain = options.domain;
  if (options.displayName !== undefined) t.displayName = options.displayName;
  if (options.techPrefix !== undefined) t.techPrefix = options.techPrefix;
  if (options.dtmfMode !== undefined) t.dtmfMode = options.dtmfMode;
  if (options.register !== undefined) t.register = options.register;
  if (options.iceServers !== undefined) t.iceServers = options.iceServers;
  return t;
}

/** Never let the password reach the console. */
function redact(text: string, secret: string): string {
  return secret.length >= 3 ? text.split(secret).join('***') : text;
}

function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
