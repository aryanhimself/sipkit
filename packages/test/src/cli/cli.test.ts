import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeTester } from '../flows/fake-tester';
import type { TesterOptions } from '../types';
import { findConfigFile, loadConfigFile, parseCliArgs, USAGE, type RunCliOptions } from './args';
import { expandPatterns, globToRegExp } from './glob';
import { main } from './main';

const BASE = ['run', 'flows/*.yaml', '--server', 'wss://pbx.example.com/ws', '--user', '1001'];
const ENV = { SIPKIT_TEST_PASSWORD: 's3cret!' };

function run(argv: string[], env: Record<string, string> = ENV, config = {}): RunCliOptions {
  const cmd = parseCliArgs(argv, env, config);
  if (cmd.command !== 'run') throw new Error(`expected run, got ${JSON.stringify(cmd)}`);
  return cmd.options;
}
function usageError(argv: string[], env: Record<string, string> = ENV, config = {}): string {
  const cmd = parseCliArgs(argv, env, config);
  if (cmd.command !== 'error') throw new Error(`expected an error, got ${cmd.command}`);
  return cmd.message;
}

describe('parseCliArgs', () => {
  it('parses run with defaults', () => {
    expect(run(BASE)).toEqual({
      files: ['flows/*.yaml'],
      server: 'wss://pbx.example.com/ws',
      user: '1001',
      password: 's3cret!',
      concurrency: 1,
      tags: [],
      out: './sipkit-test-results',
      headed: false,
      traceSip: false,
      insecure: false,
    });
  });

  it('parses every option', () => {
    const o = run([
      ...BASE,
      'more.yaml',
      '--password',
      'cli-pass',
      '--domain',
      'pbx.local',
      '-c',
      '4',
      '--tags',
      'smoke, !slow',
      '--grep',
      'menu',
      '--out',
      'out',
      '--junit',
      'out/junit.xml',
      '--html',
      'out/r.html',
      '--headed',
      '--trace-sip',
      '--insecure',
      '--config',
      'c.yaml',
    ]);
    expect(o).toEqual({
      files: ['flows/*.yaml', 'more.yaml'],
      server: 'wss://pbx.example.com/ws',
      user: '1001',
      password: 'cli-pass',
      domain: 'pbx.local',
      concurrency: 4,
      tags: ['smoke', '!slow'],
      grep: 'menu',
      out: 'out',
      junit: 'out/junit.xml',
      html: 'out/r.html',
      headed: true,
      traceSip: true,
      insecure: true,
      config: 'c.yaml',
    });
  });

  it('takes server, user, password and domain from the environment', () => {
    const o = run(['run', 'a.yaml'], { SIPKIT_TEST_SERVER: 'ws://h/ws', SIPKIT_TEST_USER: 'u', SIPKIT_TEST_PASSWORD: 'p', SIPKIT_TEST_DOMAIN: 'd' });
    expect(o).toMatchObject({ server: 'ws://h/ws', user: 'u', password: 'p', domain: 'd' });
  });

  it('merges a config file: command line > environment > config', () => {
    const config = { server: 'wss://cfg/ws', user: 'cfg', password: 'cfgpass', concurrency: 2, tags: ['a'], headed: true, files: ['cfg/*.yaml'], techPrefix: '9' };
    expect(run(['run'], {}, config)).toMatchObject({ server: 'wss://cfg/ws', user: 'cfg', password: 'cfgpass', concurrency: 2, tags: ['a'], headed: true, files: ['cfg/*.yaml'], techPrefix: '9' });
    expect(run(['run', 'x.yaml', '--user', 'cli', '-c', '1', '-t', 'b'], { SIPKIT_TEST_PASSWORD: 'envpass' }, config)).toMatchObject({
      user: 'cli',
      password: 'envpass',
      concurrency: 1,
      tags: ['b'],
      files: ['x.yaml'],
    });
  });

  it('handles help and version', () => {
    expect(parseCliArgs(['--help'])).toEqual({ command: 'help' });
    expect(parseCliArgs(['-h'])).toEqual({ command: 'help' });
    expect(parseCliArgs(['run', '--help'])).toEqual({ command: 'help' });
    expect(parseCliArgs(['help'])).toEqual({ command: 'help' });
    expect(parseCliArgs(['--version'])).toEqual({ command: 'version' });
    expect(parseCliArgs(['-v'])).toEqual({ command: 'version' });
    expect(USAGE).toContain('sipkit-test run <files/globs...>');
  });

  it('reports usage errors', () => {
    expect(usageError([])).toMatch(/Missing command/);
    expect(usageError(['start'])).toMatch(/Unknown command "start"/);
    expect(usageError(['run', '--bogus'])).toMatch(/--bogus/);
    expect(usageError(['run', '--server', 'wss://x/ws', '--user', 'u'])).toBe('Missing flow files (sipkit-test run <files/globs...>)');
    expect(usageError(['run', 'a.yaml'], {})).toMatch(/Missing --server .*--user .*a password/);
    expect(usageError([...BASE, '-c', '0'])).toMatch(/--concurrency must be a whole number/);
    expect(usageError([...BASE, '-c', 'two'])).toMatch(/--concurrency/);
    expect(usageError(['run', 'a.yaml', '--server', 'https://x', '--user', 'u'])).toMatch(/ws:\/\/ or wss:\/\//);
  });

  it('never puts the password in an error message', () => {
    const msg = usageError(['run', 'a.yaml', '--server', 'http://x', '--user', 'u', '--password', 'hunter22']);
    expect(msg).not.toContain('hunter22');
  });
});

describe('config files', () => {
  it('loads YAML with env expansion and paths relative to the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sipkit-cfg-'));
    const path = join(dir, 'sipkit-test.config.yaml');
    writeFileSync(path, 'server: wss://pbx/ws\nusername: 1001\npassword: ${PBX_PASS}\nout: results\ntrace-sip: true\nfiles: flows/*.yaml\n');
    expect(findConfigFile([], dir)).toBe(path);
    expect(findConfigFile(['--config', 'other.json'], dir)).toBe(join(dir, 'other.json'));
    expect(loadConfigFile(path, { PBX_PASS: 'pw' })).toEqual({
      server: 'wss://pbx/ws',
      user: '1001',
      password: 'pw',
      out: join(dir, 'results'),
      traceSip: true,
      files: [join(dir, 'flows/*.yaml')],
    });
  });

  it('rejects unknown keys and bad values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sipkit-cfg-'));
    const bad = join(dir, 'c.json');
    writeFileSync(bad, '{"sever": "x"}');
    expect(() => loadConfigFile(bad, {})).toThrow(/unknown key "sever"/);
    writeFileSync(bad, '{"headed": "yes"}');
    expect(() => loadConfigFile(bad, {})).toThrow(/"headed" must be true or false/);
    expect(() => loadConfigFile(join(dir, 'missing.yaml'), {})).toThrow(/file not found/);
  });
});

describe('globs', () => {
  it('converts globs to regular expressions', () => {
    expect(globToRegExp('*.yaml').test('a.yaml')).toBe(true);
    expect(globToRegExp('*.yaml').test('x/a.yaml')).toBe(false);
    expect(globToRegExp('**/*.yaml').test('a.yaml')).toBe(true);
    expect(globToRegExp('**/*.yaml').test('x/y/a.yaml')).toBe(true);
    expect(globToRegExp('*.{yaml,yml}').test('a.yml')).toBe(true);
    expect(globToRegExp('a?.json').test('ab.json')).toBe(true);
    expect(globToRegExp('a.json').test('abjson')).toBe(false);
  });

  it('expands paths, folders and globs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sipkit-glob-'));
    mkdirSync(join(dir, 'flows/sub'), { recursive: true });
    mkdirSync(join(dir, 'flows/node_modules'), { recursive: true });
    for (const f of ['flows/a.yaml', 'flows/b.yml', 'flows/c.txt', 'flows/sub/d.json', 'flows/node_modules/e.yaml']) writeFileSync(join(dir, f), '');
    expect(expandPatterns(['flows/*.yaml'], dir)).toEqual(['flows/a.yaml']);
    expect(expandPatterns(['flows/**/*.{yaml,yml,json}'], dir)).toEqual(['flows/a.yaml', 'flows/b.yml', 'flows/sub/d.json']);
    expect(expandPatterns(['flows/sub'], dir)).toEqual(['flows/sub/d.json']);
    expect(expandPatterns(['flows/a.yaml', 'flows/*.yaml'], dir)).toEqual(['flows/a.yaml']);
    expect(expandPatterns([join(dir, 'flows/*.yml')], dir)).toEqual(['flows/b.yml']);
    expect(() => expandPatterns(['flows/*.xml'], dir)).toThrow('No files match "flows/*.xml"');
    expect(() => expandPatterns(['nope.yaml'], dir)).toThrow('File not found: nope.yaml');
  });
});

describe('main', () => {
  const sink = () => {
    let text = '';
    return { write: (s: string) => (text += s), get text() { return text; }, isTTY: false };
  };

  function project() {
    const dir = mkdtempSync(join(tmpdir(), 'sipkit-main-'));
    mkdirSync(join(dir, 'flows'));
    writeFileSync(
      join(dir, 'flows/menu.yaml'),
      'flows:\n  - name: Sales\n    dial: ${SALES}\n    steps: [answered, { press: "1" }]\n  - name: Support\n    dial: "200"\n    tags: [slow]\n    steps: [answered, { tone: 440 }]\n',
    );
    return dir;
  }

  it('runs flows, prints results, writes reports and returns 1 on failure', async () => {
    const dir = project();
    const stdout = sink();
    const stderr = sink();
    const tester = fakeTester({ failOn: 'hearsTone' });
    let opts: TesterOptions | undefined;
    const code = await main(['run', 'flows/*.yaml', '--server', 'wss://pbx/ws', '--user', '1001', '--junit', 'out/junit.xml', '-o', 'out'], {
      cwd: dir,
      env: { SIPKIT_TEST_PASSWORD: 'topsecret', SALES: '100' },
      stdout,
      stderr,
      createTester: async (o) => {
        opts = o;
        return tester;
      },
    });
    expect(code).toBe(1);
    expect(opts).toEqual({ server: 'wss://pbx/ws', username: '1001', password: 'topsecret', headless: true, outDir: join(dir, 'out'), traceSip: false, ignoreTlsErrors: false });
    expect(tester.log.map((l) => l.number)).toEqual(['100', '200']);
    expect(stdout.text).toContain('✓ Sales');
    expect(stdout.text).toContain('✗ Support');
    expect(stdout.text).toContain('FAILED  2 calls, 1 passed, 1 failed');
    expect(stdout.text + stderr.text).not.toContain('topsecret');
    expect(existsSync(join(dir, 'out/report.html'))).toBe(true);
    expect(readFileSync(join(dir, 'out/junit.xml'), 'utf8')).toContain('<testsuite name="flows/menu.yaml" tests="2" failures="1"');
  });

  it('returns 0 when all pass (with tag filter) and reads the config file', async () => {
    const dir = project();
    writeFileSync(join(dir, 'sipkit-test.config.yaml'), 'server: wss://pbx/ws\nuser: "1001"\ntags: "!slow"\nfiles: flows\n');
    const stdout = sink();
    const code = await main(['run'], { cwd: dir, env: { SIPKIT_TEST_PASSWORD: 'pw', SALES: '1' }, stdout, stderr: sink(), createTester: async () => fakeTester() });
    expect(code).toBe(0);
    expect(stdout.text).toContain('PASSED  1 call, 1 passed, 0 failed, 1 skipped');
  });

  it('returns 2 for usage and flow file errors', async () => {
    const dir = project();
    const stderr = sink();
    const ctx = { cwd: dir, env: { SIPKIT_TEST_PASSWORD: 'pw' }, stdout: sink(), stderr, createTester: async () => fakeTester() };
    expect(await main(['run', 'flows/*.yaml', '--server', 'wss://p/ws', '--user', 'u'], ctx)).toBe(2);
    expect(stderr.text).toContain('flows/menu.yaml: flow "Sales": environment variable "SALES" is not set');
    expect(await main(['run', 'missing/*.yaml', '--server', 'wss://p/ws', '--user', 'u'], ctx)).toBe(2);
    expect(await main(['bogus'], ctx)).toBe(2);
    const help = sink();
    expect(await main(['--help'], { ...ctx, stdout: help })).toBe(0);
    expect(help.text).toBe(USAGE);
    const version = sink();
    expect(await main(['--version'], { ...ctx, stdout: version, version: '1.2.3' })).toBe(0);
    expect(version.text).toBe('1.2.3\n');
  });

  it('redacts the password from tester start-up errors', async () => {
    const dir = project();
    const stderr = sink();
    const code = await main(['run', 'flows/*.yaml', '--server', 'wss://p/ws', '--user', 'u'], {
      cwd: dir,
      env: { SIPKIT_TEST_PASSWORD: 'pa55word', SALES: '1' },
      stdout: sink(),
      stderr,
      createTester: async (o) => {
        throw new Error(`Registration failed for u:${o.password}`);
      },
    });
    expect(code).toBe(1);
    expect(stderr.text).toContain('could not start the tester: Registration failed for u:***');
    expect(stderr.text).not.toContain('pa55word');
  });
});
