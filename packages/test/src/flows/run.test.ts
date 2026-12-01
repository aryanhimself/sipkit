import { describe, expect, it } from 'vitest';
import { fakeTester } from './fake-tester';
import { runFlows, selectFlows } from './run';
import { parseFlows, type FlowFile } from './schema';

const file = (text: string, name = 'flows/a.yaml'): FlowFile => parseFlows(text, { file: name, baseDir: '/base', env: {} });

describe('runFlows', () => {
  it('maps every step to the matching TestCall method', async () => {
    const tester = fakeTester();
    const results = await runFlows(tester, [
      file(`
name: Menu
dial: "5000"
expect: answered
timeout: 90s
record: true
steps:
  - ringing
  - { answered: { within: 4s } }
  - { audio: { min: 300ms, within: 3s } }
  - { silence: { min: 800ms } }
  - { tone: { frequency: 440, min: 200ms } }
  - { dtmf-heard: "12" }
  - { press: { digits: "1#", gap: 200ms } }
  - { press: "2" }
  - { play: { tone: 1000, duration: 500ms } }
  - { play: { silence: 1s } }
  - { play: /abs/hi.wav }
  - { wait: 2s }
  - record
  - { record: /abs/r.wav }
  - { note: hi }
  - { outcome: rejected, code: 486 }
  - { hungup: { within: 30s } }
  - hangup
`),
    ]);
    expect(results).toHaveLength(1);
    expect(results[0]!.passed).toBe(true);
    const [log] = tester.log;
    expect(log!.number).toBe('5000');
    expect(log!.options).toEqual({ name: 'Menu', expect: 'answered', timeout: 90_000, record: true });
    expect(log!.calls).toEqual([
      ['ringing', {}],
      ['answered', { within: 4000 }],
      ['hearsAudio', { within: 3000, min: 300 }],
      ['silence', { min: 800 }],
      ['hearsTone', 440, { min: 200 }],
      ['hearsDtmf', '12', {}],
      ['press', '1#', { gap: 200 }],
      ['press', '2', {}],
      ['play', { tone: 1000, duration: 500 }],
      ['play', { silence: 1000 }],
      ['play', '/abs/hi.wav'],
      ['wait', 2000],
      ['record'],
      ['record', '/abs/r.wav'],
      ['note', 'hi'],
      ['outcome', 'rejected', { code: 486 }],
      ['hungUp', { within: 30_000 }],
      ['hangup'],
    ]);
  });

  it('stops a flow at the first failing step and keeps running other flows', async () => {
    const tester = fakeTester({ failOn: 'hearsTone' });
    const results = await runFlows(tester, [
      file(`flows:\n  - { name: A, dial: 1, steps: [answered, { tone: 440 }, hangup] }\n  - { name: B, dial: 2, steps: [answered] }`),
    ]);
    expect(results.map((r) => [r.name, r.passed])).toEqual([
      ['A', false],
      ['B', true],
    ]);
    expect(tester.log[0]!.calls.map((c) => c[0])).toEqual(['answered', 'hearsTone']);
  });

  it('honours the concurrency limit and keeps file order', async () => {
    const flows = Array.from({ length: 7 }, (_, i) => `  - { name: F${i}, dial: ${i} }`).join('\n');
    const f = file(`flows:\n${flows}`);
    const serial = fakeTester({ delayMs: 5 });
    await runFlows(serial, [f]);
    expect(serial.maxActive).toBe(1);

    const parallel = fakeTester({ delayMs: 10 });
    const seen: string[] = [];
    const results = await runFlows(parallel, [f], { concurrency: 3, onResult: (r) => seen.push(r.name) });
    expect(parallel.maxActive).toBe(3);
    expect(results.map((r) => r.name)).toEqual(['F0', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6']);
    expect(seen.sort()).toEqual(results.map((r) => r.name).sort());
  });

  it('filters by tags, grep and skip', async () => {
    const f = file(`
flows:
  - { name: Sales menu, dial: 1, tags: [smoke] }
  - { name: Support menu, dial: 2, tags: [smoke, slow] }
  - { name: Billing, dial: 3, tags: [nightly] }
  - { name: Old menu, dial: 4, tags: [smoke], skip: "retired" }
`);
    const names = async (opts: Parameters<typeof runFlows>[2]) => (await runFlows(fakeTester(), [f], opts)).map((r) => r.name);
    expect(await names({})).toEqual(['Sales menu', 'Support menu', 'Billing']);
    expect(await names({ filterTags: ['smoke'] })).toEqual(['Sales menu', 'Support menu']);
    expect(await names({ filterTags: ['smoke', '!slow'] })).toEqual(['Sales menu']);
    expect(await names({ filterTags: ['!smoke'] })).toEqual(['Billing']);
    expect(await names({ grep: 'MENU$' })).toEqual(['Sales menu', 'Support menu']);
    expect(await names({ grep: /^Bill/ })).toEqual(['Billing']);
    expect(await names({ grep: 'menu (' })).toEqual([]); // invalid regex: plain text match

    const skipped: string[] = [];
    await runFlows(fakeTester(), [f], { filterTags: ['nightly'], onSkip: (fl, reason) => skipped.push(`${fl.name}: ${reason}`) });
    expect(skipped).toEqual(['Sales menu: no tag nightly', 'Support menu: no tag nightly', 'Old menu: skipped: retired']);
  });

  it('turns a throwing tester into a failed result', async () => {
    const tester = fakeTester();
    tester.call = async () => {
      throw new Error('browser crashed');
    };
    const [r] = await runFlows(tester, [file('name: X\ndial: 9')]);
    expect(r).toMatchObject({ name: 'X', number: '9', passed: false, error: 'browser crashed' });
  });

  it('selectFlows works across files', () => {
    const sel = selectFlows([file('name: A\ndial: 1'), file('name: B\ndial: 2\ntags: [x]', 'flows/b.yaml')], { filterTags: ['x'] });
    expect(sel.run.map((f) => [f.name, f.file])).toEqual([['B', 'flows/b.yaml']]);
    expect(sel.skipped.map((s) => s.flow.name)).toEqual(['A']);
  });
});
