import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeStep, expandEnv, FlowError, loadFlowFile, parseFlows } from './schema';

const BASE = resolve('/work/flows');
const parse = (text: string, env: Record<string, string> = {}) => parseFlows(text, { file: 'flows/menu.yaml', baseDir: BASE, env });

describe('parseFlows: file shapes', () => {
  it('reads a single flow', () => {
    const { flows, file } = parse(`
name: Main menu
dial: 5000
expect: answered
steps:
  - answered
`);
    expect(file).toBe('flows/menu.yaml');
    expect(flows).toHaveLength(1);
    expect(flows[0]).toMatchObject({ name: 'Main menu', dial: '5000', expect: 'answered', skip: false, tags: [], index: 0 });
    expect(flows[0]!.steps).toEqual([{ kind: 'answered' }]);
  });

  it('reads { flows: [...] } with defaults', () => {
    const { flows } = parse(`
defaults:
  within: 5s
  expect: answered
  record: true
  timeout: 1m
  tags: [ivr]
flows:
  - name: A
    dial: "100"
    steps: [answered, { press: { digits: "1", gap: 0 } }]
  - name: B
    dial: "200"
    expect: busy
    record: false
    within: 2s
    tags: smoke, nightly
    steps:
      - ringing
      - { audio: { within: 9s } }
`);
    expect(flows[0]).toMatchObject({ expect: 'answered', record: true, timeout: 60_000, tags: ['ivr'] });
    expect(flows[0]!.steps).toEqual([{ kind: 'answered', within: 5000 }, { kind: 'press', digits: '1', gap: 0 }]);
    expect(flows[1]).toMatchObject({ expect: 'busy', tags: ['ivr', 'smoke', 'nightly'], index: 1 });
    expect(flows[1]!.record).toBeUndefined();
    expect(flows[1]!.steps).toEqual([{ kind: 'ringing', within: 2000 }, { kind: 'audio', within: 9000 }]);
  });

  it('reads JSON', () => {
    const { flows } = parseFlows(
      JSON.stringify({ flows: [{ name: 'J', dial: 42, skip: true, steps: [{ wait: 1500 }, { tone: 440 }] }] }),
      { file: 'x.json', env: {} },
    );
    expect(flows[0]).toMatchObject({ name: 'J', dial: '42', skip: true });
    expect(flows[0]!.steps).toEqual([{ kind: 'wait', ms: 1500 }, { kind: 'tone', frequency: 440 }]);
  });

  it('keeps leading zeros and # in numbers and digits', () => {
    const { flows } = parse(`name: Z\ndial: 0044123\nsteps:\n  - press: 0123#\n  - dtmf-heard: 007`);
    expect(flows[0]!.dial).toBe('0044123');
    expect(flows[0]!.steps).toEqual([{ kind: 'press', digits: '0123#' }, { kind: 'dtmf-heard', digits: '007' }]);
  });

  it('takes a skip reason', () => {
    const { flows } = parse(`name: S\ndial: 1\nskip: PBX maintenance`);
    expect(flows[0]).toMatchObject({ skip: true, skipReason: 'PBX maintenance' });
  });
});

describe('parseFlows: every step form', () => {
  const steps = parse(`
name: All steps
dial: 1
steps:
  - ringing
  - { ringing: { within: 3s } }
  - answered
  - outcome: busy
  - { outcome: rejected, code: 486 }
  - { outcome: { expected: no-answer, within: 40s } }
  - audio
  - { audio: { min: 300ms, within: 3s } }
  - silence
  - { silence: { min: 800ms } }
  - { tone: 440 }
  - { tone: { frequency: 1000, min: 200ms, within: 5s } }
  - { dtmf-heard: "123" }
  - { press: "1" }
  - { press: { digits: "1234#", gap: 200ms } }
  - { play: prompts/hello.wav }
  - { play: { file: /abs/a.wav } }
  - { play: { tone: 1000, duration: 500ms } }
  - { play: { tone: [350, 440] } }
  - { play: { silence: 1s } }
  - { wait: 2s }
  - record
  - { record: out/call.wav }
  - { record: true }
  - hangup
  - hungup
  - { hungup: { within: 30s } }
  - { note: "Pressed 1 for sales" }
  - { tone: 440, within: 1s }
`).flows[0]!.steps;

  it('maps each form to a typed step', () => {
    expect(steps).toEqual([
      { kind: 'ringing' },
      { kind: 'ringing', within: 3000 },
      { kind: 'answered' },
      { kind: 'outcome', expected: 'busy' },
      { kind: 'outcome', expected: 'rejected', code: 486 },
      { kind: 'outcome', expected: 'no-answer', within: 40_000 },
      { kind: 'audio' },
      { kind: 'audio', min: 300, within: 3000 },
      { kind: 'silence' },
      { kind: 'silence', min: 800 },
      { kind: 'tone', frequency: 440 },
      { kind: 'tone', frequency: 1000, min: 200, within: 5000 },
      { kind: 'dtmf-heard', digits: '123' },
      { kind: 'press', digits: '1' },
      { kind: 'press', digits: '1234#', gap: 200 },
      { kind: 'play', source: join(BASE, 'prompts/hello.wav') },
      { kind: 'play', source: resolve('/abs/a.wav') },
      { kind: 'play', source: { tone: 1000, duration: 500 } },
      { kind: 'play', source: { tone: [350, 440] } },
      { kind: 'play', source: { silence: 1000 } },
      { kind: 'wait', ms: 2000 },
      { kind: 'record' },
      { kind: 'record', path: join(BASE, 'out/call.wav') },
      { kind: 'record' },
      { kind: 'hangup' },
      { kind: 'hungup' },
      { kind: 'hungup', within: 30_000 },
      { kind: 'note', text: 'Pressed 1 for sales' },
      { kind: 'tone', frequency: 440, within: 1000 },
    ]);
  });

  it('describes steps', () => {
    expect(describeStep({ kind: 'press', digits: '12#' })).toBe('press 12#');
    expect(describeStep({ kind: 'outcome', expected: 'rejected', code: 486 })).toBe('outcome rejected (486)');
    expect(describeStep({ kind: 'play', source: { tone: [350, 440] } })).toBe('play tone 350+440 Hz');
  });

  it('resolves a flow-level record path against the file folder', () => {
    const { flows } = parse(`name: R\ndial: 1\nrecord: rec/r.wav`);
    expect(flows[0]!.record).toBe(join(BASE, 'rec/r.wav'));
  });
});

describe('parseFlows: environment variables', () => {
  it('expands ${VAR} in any string, with defaults', () => {
    const { flows } = parse(
      `
name: \${NAME} menu
dial: \${NUMBER}
tags: ["\${TAG:-smoke}"]
steps:
  - { press: "\${PIN}#" }
  - { note: "cost $\${PRICE}" }
`,
      { NAME: 'Sales', NUMBER: '+15550100', PIN: '4321' },
    );
    expect(flows[0]).toMatchObject({ name: 'Sales menu', dial: '+15550100', tags: ['smoke'] });
    expect(flows[0]!.steps).toEqual([{ kind: 'press', digits: '4321#' }, { kind: 'note', text: 'cost ${PRICE}' }]);
  });

  it('names the missing variable and where it is used', () => {
    expect(() => parse(`name: X\ndial: \${PBX_NUMBER}`)).toThrow('flows/menu.yaml: flow "X": environment variable "PBX_NUMBER" is not set');
    expect(() => parse(`name: X\ndial: 1\nsteps:\n  - answered\n  - press: \${PIN}`)).toThrow(
      'flows/menu.yaml: flow "X", step 2: environment variable "PIN" is not set',
    );
  });

  it('expandEnv treats empty as unset', () => {
    expect(expandEnv('a${X:-b}c', { X: '' })).toBe('abc');
    expect(() => expandEnv('${X}', {})).toThrow('"X"');
  });
});

describe('parseFlows: errors', () => {
  const err = (text: string) => {
    try {
      parse(text);
    } catch (e) {
      expect(e).toBeInstanceOf(FlowError);
      return (e as Error).message;
    }
    throw new Error('expected an error');
  };
  const flow = (steps: string) => `name: Support menu\ndial: 1\nsteps:\n${steps}`;

  it('names the file, flow and step', () => {
    expect(err(flow('  - answered\n  - audio\n  - prss: "1"'))).toBe(
      'flows/menu.yaml: flow "Support menu", step 3: unknown step "prss" (did you mean "press"?)',
    );
    expect(err(flow('  - anwsered'))).toBe('flows/menu.yaml: flow "Support menu", step 1: unknown step "anwsered" (did you mean "answered"?)');
  });

  it('rejects bad step values', () => {
    expect(err(flow('  - outcome: bussy'))).toMatch(/step 1: unknown outcome "bussy" \(did you mean "busy"\?\)/);
    expect(err(flow('  - { outcome: rejected, code: 99 }'))).toMatch(/step 1: "code" must be a SIP status/);
    expect(err(flow('  - { press: "12x" }'))).toMatch(/step 1: invalid DTMF digits "12x"/);
    expect(err(flow('  - press'))).toMatch(/step 1: "press" needs a digits/);
    expect(err(flow('  - { wait: soon }'))).toMatch(/step 1: "wait": invalid duration "soon"/);
    expect(err(flow('  - { tone: abc }'))).toMatch(/step 1: "frequency" must be a number/);
    expect(err(flow('  - { audio: { mn: 3s } }'))).toMatch(/step 1: unknown option "mn" for "audio" \(did you mean "min"\?\)/);
    expect(err(flow('  - { hangup: now }'))).toMatch(/step 1: "hangup" takes no value/);
    expect(err(flow('  - { press: "1", wait: 2s }'))).toMatch(/step 1: more than one action in a step \(press, wait\)/);
    expect(err(flow('  - { play: { tone: 400, silence: 1s } }'))).toMatch(/step 1: "play" takes one of file, tone or silence/);
    expect(err(flow('  - { play: {} }'))).toMatch(/step 1: "play" needs a file path/);
    expect(err(flow('  - 42'))).toMatch(/step 1: unknown step "42"/);
  });

  it('rejects bad flows and files', () => {
    expect(err('dial: 1')).toBe('flows/menu.yaml: flow #1: missing "name"');
    expect(err('name: A')).toBe('flows/menu.yaml: flow "A": missing "dial" (number to call)');
    expect(err('name: A\ndial: 1\nstesp: []')).toBe('flows/menu.yaml: flow "A": unknown key "stesp" (did you mean "steps"?)');
    expect(err('name: A\ndial: 1\nexpect: ok')).toMatch(/flow "A": unknown outcome "ok"/);
    expect(err('name: A\ndial: 1\nsteps: answered')).toBe('flows/menu.yaml: flow "A": "steps" must be a list');
    expect(err('flows: {}')).toBe('flows/menu.yaml: "flows" must be a list');
    expect(err('flows: []\nextra: 1')).toBe('flows/menu.yaml: unknown top-level key "extra"');
    expect(err('flows:\n  - name: ok\n    dial: 1\n  - dial: 2')).toBe('flows/menu.yaml: flow #2: missing "name"');
    expect(err('defaults: { within: forever }\nflows: []')).toMatch(/flows\/menu.yaml: defaults: "within": invalid duration/);
    expect(err('- a\n- b')).toMatch(/flows\/menu.yaml: expected a flow/);
    expect(err('name: [unclosed')).toMatch(/flows\/menu.yaml: invalid YAML/);
  });
});

describe('loadFlowFile', () => {
  it('reads a file and resolves paths against its folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sipkit-flows-'));
    const path = join(dir, 'menu.yaml');
    writeFileSync(path, 'name: F\ndial: 1\nsteps:\n  - play: hello.wav\n');
    const file = await loadFlowFile(path, { env: {} });
    expect(file.file).toBe(path);
    expect(file.flows[0]!.steps).toEqual([{ kind: 'play', source: join(dir, 'hello.wav') }]);
  });

  it('reports a missing file', async () => {
    await expect(loadFlowFile('/nonexistent/flows.yaml')).rejects.toThrow('/nonexistent/flows.yaml: file not found');
  });
});
