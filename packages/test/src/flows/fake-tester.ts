/** A fake `CallTester` for unit tests: records every TestCall method call, never dials. */

import type { CallOptions, CallResult, CallTester, TestCall } from '../types';

export interface FakeCallLog {
  number: string;
  options: CallOptions | undefined;
  calls: [method: string, ...args: unknown[]][];
}

export interface FakeTester extends CallTester {
  log: FakeCallLog[];
  /** Most calls up at the same time. */
  maxActive: number;
}

/** `failOn`: method name whose call throws (the call then fails). `delayMs`: time each call takes. */
export function fakeTester(opts: { failOn?: string; delayMs?: number } = {}): FakeTester {
  const results: CallResult[] = [];
  let active = 0;
  const tester: FakeTester = {
    log: [],
    maxActive: 0,
    results,
    async call(number, script, options) {
      const entry: FakeCallLog = { number, options, calls: [] };
      tester.log.push(entry);
      active++;
      tester.maxActive = Math.max(tester.maxActive, active);
      const steps: CallResult['steps'] = [];
      const record = (method: string) =>
        (...args: unknown[]) => {
          entry.calls.push([method, ...args]);
          if (method === opts.failOn) {
            steps.push({ name: method, passed: false, ms: 1, error: `${method} timed out` });
            throw new Error(`${method} timed out`);
          }
          steps.push({ name: method, passed: true, ms: 1 });
          return ['record', 'note'].includes(method) ? undefined : Promise.resolve();
        };
      const call = new Proxy({ id: 'c1', number } as TestCall, {
        get: (target, prop) => (prop in target ? target[prop as keyof TestCall] : record(String(prop))),
      });
      let error: string | undefined;
      try {
        await new Promise((r) => setTimeout(r, opts.delayMs ?? 0));
        await script?.(call);
      } catch (e) {
        error = (e as Error).message;
      }
      active--;
      const result: CallResult = {
        name: options?.name ?? `Call ${number}`,
        number,
        passed: !error,
        outcome: 'answered',
        timings: { ringingMs: 300, answerMs: 1200, totalMs: 5000 },
        quality: {},
        steps,
        timeline: [],
        startedAt: new Date(0).toISOString(),
        ...(error ? { error } : {}),
      };
      results.push(result);
      return result;
    },
    async close() {},
  };
  return tester;
}
