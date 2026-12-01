/**
 * Command-line arguments and config file of `sipkit-test`. Pure parsing, so it can be tested:
 * `parseCliArgs()` returns the run options or a usage error, never exits or prints.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { expandEnv } from '../flows/schema';

export const DEFAULT_OUT_DIR = './sipkit-test-results';
export const CONFIG_FILE_NAMES = ['sipkit-test.config.yaml', 'sipkit-test.config.yml', 'sipkit-test.config.json'] as const;

export const USAGE = `Usage: sipkit-test run <files/globs...> [options]

Places real test calls against a PBX through a headless browser and checks
IVR flows described in YAML / JSON flow files.

Options:
  --server <url>          WebSocket URL of the PBX, e.g. wss://pbx.example.com:8089/ws
  --user <name>           SIP username
  --password <secret>     SIP password (better: env SIPKIT_TEST_PASSWORD)
  --domain <domain>       SIP domain (default: the server's host)
  -c, --concurrency <n>   Calls at the same time (default 1)
  -t, --tags <list>       Only flows with one of these tags, comma-separated; !tag excludes
  -g, --grep <pattern>    Only flows whose name matches (regular expression, case-insensitive)
  -o, --out <dir>         Results folder: recordings and report.html (default ${DEFAULT_OUT_DIR})
  --junit <file>          Also write a JUnit XML report
  --html <file>           Write the HTML report here (default <out>/report.html)
  --headed                Show the browser
  --trace-sip             Log the test browser's SIP traffic
  --insecure              Accept self-signed TLS certificates (dev PBX only)
  --config <file>         Config file (YAML / JSON) with the same keys; command-line options win.
                          Default: sipkit-test.config.{yaml,yml,json} in the current folder
  -h, --help              Show this help
  -v, --version           Show the version

Environment:
  SIPKIT_TEST_PASSWORD    SIP password (keeps it out of the shell history and process list)
  SIPKIT_TEST_SERVER, SIPKIT_TEST_USER, SIPKIT_TEST_DOMAIN
                          Defaults for --server, --user, --domain
  Flow and config files can use \${VAR} and \${VAR:-default} in any value.

Files: paths, folders (every .yaml / .yml / .json inside) or globs like 'flows/**/*.yaml'.

Exit codes: 0 all calls passed, 1 a call failed, 2 usage or config error.

Example:
  SIPKIT_TEST_PASSWORD=secret sipkit-test run 'flows/*.yaml' \\
    --server wss://pbx.example.com:8089/ws --user 1001 --junit results/junit.xml
`;

/** Options of `sipkit-test run`, after merging command line, environment and config file. */
export interface RunCliOptions {
  files: string[];
  server: string;
  user: string;
  password: string;
  domain?: string;
  concurrency: number;
  tags: string[];
  grep?: string;
  out: string;
  junit?: string;
  html?: string;
  headed: boolean;
  traceSip: boolean;
  insecure: boolean;
  /** Config file that was used. */
  config?: string;
  /** Extra tester settings (config file only). */
  displayName?: string;
  techPrefix?: string;
  dtmfMode?: 'auto' | 'rfc4733' | 'info';
  register?: boolean;
  iceServers?: RTCIceServer[];
}

export type CliCommand =
  | { command: 'help' }
  | { command: 'version' }
  | { command: 'run'; options: RunCliOptions }
  | { command: 'error'; message: string };

/** Contents of a config file, keys as in `RunCliOptions` (kebab-case accepted too). */
export type CliConfig = Partial<Omit<RunCliOptions, 'tags' | 'files' | 'config'>> & {
  tags?: string[] | string;
  files?: string[] | string;
};

const CONFIG_KEYS = [
  'files',
  'server',
  'user',
  'username',
  'password',
  'domain',
  'concurrency',
  'tags',
  'grep',
  'out',
  'junit',
  'html',
  'headed',
  'traceSip',
  'insecure',
  'trace-sip',
  'displayName',
  'display-name',
  'techPrefix',
  'tech-prefix',
  'dtmfMode',
  'dtmf-mode',
  'register',
  'iceServers',
  'ice-servers',
];
const CONFIG_ALIASES: Record<string, string> = {
  username: 'user',
  'trace-sip': 'traceSip',
  'display-name': 'displayName',
  'tech-prefix': 'techPrefix',
  'dtmf-mode': 'dtmfMode',
  'ice-servers': 'iceServers',
};
/** Config keys holding paths, resolved against the config file's folder. */
const PATH_KEYS = ['out', 'junit', 'html'] as const;

export class CliUsageError extends Error {
  override readonly name = 'CliUsageError';
}

/**
 * Parse `argv` (without node and script) into a command. `env` supplies SIPKIT_TEST_* defaults;
 * `config` is a loaded config file (command line > environment > config).
 */
export function parseCliArgs(argv: readonly string[], env: Record<string, string | undefined> = {}, config: CliConfig = {}): CliCommand {
  let parsed: ReturnType<typeof parseRaw>;
  try {
    parsed = parseRaw(argv);
  } catch (err) {
    return { command: 'error', message: err instanceof Error ? err.message : String(err) };
  }
  const { values: v, positionals } = parsed;
  if (v.help) return { command: 'help' };
  if (v.version) return { command: 'version' };

  const [command, ...rest] = positionals;
  if (command === undefined) return { command: 'error', message: 'Missing command. Use: sipkit-test run <files...>' };
  if (command === 'help') return { command: 'help' };
  if (command !== 'run') return { command: 'error', message: `Unknown command "${command}". Use: sipkit-test run <files...>` };

  const pick = (cli: string | undefined, envName: string, cfg: string | undefined) => cli ?? nonEmpty(env[envName]) ?? cfg;
  const server = pick(v.server, 'SIPKIT_TEST_SERVER', config.server);
  const user = pick(v.user, 'SIPKIT_TEST_USER', config.user);
  const password = pick(v.password, 'SIPKIT_TEST_PASSWORD', config.password);
  const domain = pick(v.domain, 'SIPKIT_TEST_DOMAIN', config.domain);

  const files = rest.length ? rest : filesOf(config.files);
  const missing: string[] = [];
  if (!files.length) missing.push('flow files (sipkit-test run <files/globs...>)');
  if (!server) missing.push('--server (or SIPKIT_TEST_SERVER)');
  if (!user) missing.push('--user (or SIPKIT_TEST_USER)');
  if (!password) missing.push('a password (env SIPKIT_TEST_PASSWORD, --password or the config file)');
  if (missing.length) return { command: 'error', message: `Missing ${missing.join(', ')}` };
  if (!/^wss?:\/\//i.test(server!)) return { command: 'error', message: `--server must be a ws:// or wss:// URL, got "${server}"` };

  let concurrency = 1;
  const rawConcurrency = v.concurrency ?? (config.concurrency !== undefined ? String(config.concurrency) : undefined);
  if (rawConcurrency !== undefined) {
    concurrency = Number(rawConcurrency);
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      return { command: 'error', message: `--concurrency must be a whole number of at least 1, got "${rawConcurrency}"` };
    }
  }

  const options: RunCliOptions = {
    files,
    server: server!,
    user: user!,
    password: password!,
    concurrency,
    tags: v.tags !== undefined ? listOf(v.tags) : listOf(config.tags),
    out: v.out ?? config.out ?? DEFAULT_OUT_DIR,
    headed: v.headed ?? config.headed ?? false,
    traceSip: v['trace-sip'] ?? config.traceSip ?? false,
    insecure: v.insecure ?? config.insecure ?? false,
  };
  const optional = {
    domain,
    grep: v.grep ?? config.grep,
    junit: v.junit ?? config.junit,
    html: v.html ?? config.html,
    config: v.config,
    displayName: config.displayName,
    techPrefix: config.techPrefix,
    dtmfMode: config.dtmfMode,
    register: config.register,
    iceServers: config.iceServers,
  };
  for (const [k, val] of Object.entries(optional)) if (val !== undefined) (options as unknown as Record<string, unknown>)[k] = val;
  if (options.dtmfMode !== undefined && options.dtmfMode !== 'auto' && options.dtmfMode !== 'rfc4733' && options.dtmfMode !== 'info') {
    return { command: 'error', message: `dtmfMode must be "auto", "rfc4733" or "info", got "${String(options.dtmfMode)}"` };
  }
  return { command: 'run', options };
}

function parseRaw(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      server: { type: 'string' },
      user: { type: 'string' },
      password: { type: 'string' },
      domain: { type: 'string' },
      concurrency: { type: 'string', short: 'c' },
      tags: { type: 'string', short: 't' },
      grep: { type: 'string', short: 'g' },
      out: { type: 'string', short: 'o' },
      junit: { type: 'string' },
      html: { type: 'string' },
      headed: { type: 'boolean' },
      'trace-sip': { type: 'boolean' },
      insecure: { type: 'boolean' },
      config: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
}

/** The `--config` value, if given, without validating the rest. */
export function configFlag(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') break;
    if (a === '--config') return argv[i + 1];
    if (a.startsWith('--config=')) return a.slice('--config='.length);
  }
  return undefined;
}

/** The config file to load: `--config`, else the first default name present in `cwd`. */
export function findConfigFile(argv: readonly string[], cwd: string): string | undefined {
  const explicit = configFlag(argv);
  if (explicit !== undefined) return resolve(cwd, explicit);
  for (const name of CONFIG_FILE_NAMES) {
    const p = resolve(cwd, name);
    if (existsSync(p)) return p;
  }
  return undefined;
}

/** Read and validate a config file. `${VAR}` is expanded; paths resolve against the file's folder. */
export function loadConfigFile(path: string, env: Record<string, string | undefined> = process.env): CliConfig {
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(path, 'utf8'));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const why = code === 'ENOENT' ? 'file not found' : err instanceof Error ? err.message.split('\n')[0] : String(err);
    throw new CliUsageError(`Config ${path}: ${why}`);
  }
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new CliUsageError(`Config ${path}: expected a mapping of options`);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!CONFIG_KEYS.includes(key)) {
      throw new CliUsageError(`Config ${path}: unknown key "${key}" (allowed: ${CONFIG_KEYS.filter((k) => !k.includes('-') && k !== 'username').join(', ')})`);
    }
    let expanded: unknown;
    try {
      expanded = expandDeep(value, env);
    } catch (err) {
      throw new CliUsageError(`Config ${path}: ${key}: ${err instanceof Error ? err.message : String(err)}`);
    }
    out[CONFIG_ALIASES[key] ?? key] = expanded;
  }
  const dir = dirname(resolve(path));
  for (const key of PATH_KEYS) {
    if (out[key] !== undefined) {
      if (typeof out[key] !== 'string') throw new CliUsageError(`Config ${path}: "${key}" must be a path`);
      out[key] = resolve(dir, out[key] as string);
    }
  }
  if (out.files !== undefined) out.files = filesOf(out.files as string | string[]).map((f) => resolve(dir, f));
  for (const key of ['server', 'user', 'password', 'domain', 'grep', 'displayName', 'techPrefix', 'dtmfMode'] as const) {
    if (out[key] !== undefined && typeof out[key] !== 'string' && typeof out[key] !== 'number') {
      throw new CliUsageError(`Config ${path}: "${key}" must be text`);
    }
    if (typeof out[key] === 'number') out[key] = String(out[key]);
  }
  for (const key of ['headed', 'traceSip', 'register', 'insecure'] as const) {
    if (out[key] !== undefined && typeof out[key] !== 'boolean') throw new CliUsageError(`Config ${path}: "${key}" must be true or false`);
  }
  if (out.iceServers !== undefined && !Array.isArray(out.iceServers)) throw new CliUsageError(`Config ${path}: "iceServers" must be a list`);
  return out as CliConfig;
}

function expandDeep(v: unknown, env: Record<string, string | undefined>): unknown {
  if (typeof v === 'string') return expandEnv(v, env);
  if (Array.isArray(v)) return v.map((x) => expandDeep(x, env));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expandDeep(x, env)]));
  return v;
}

function listOf(v: string | readonly string[] | undefined): string[] {
  if (v === undefined) return [];
  const list = typeof v === 'string' ? v.split(',') : v.map(String);
  return list.map((s) => s.trim()).filter(Boolean);
}

/** File patterns: a single string is one pattern (globs may contain commas, e.g. {a,b}). */
function filesOf(v: string | readonly string[] | undefined): string[] {
  if (v === undefined) return [];
  return (typeof v === 'string' ? [v] : v.map(String)).map((s) => s.trim()).filter(Boolean);
}

function nonEmpty(s: string | undefined): string | undefined {
  return s === undefined || s === '' ? undefined : s;
}
