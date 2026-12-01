/**
 * End-to-end against a real PBX with the sipkit-test IVR (infra/asterisk, extensions 650-656).
 * Runs only when SIPKIT_TEST_SERVER is set, e.g.:
 *   SIPKIT_TEST_SERVER=wss://localhost:8089/ws SIPKIT_TEST_USER=1001 SIPKIT_TEST_PASSWORD=sipkitdev123 \
 *   SIPKIT_TEST_INSECURE=1 npx vitest run src/pbx.e2e.test.ts
 * Needs the package built (dist/runtime.iife.js) and Chromium (`npx playwright install chromium`).
 */
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callTester } from './node/tester';
import { encodeWav } from './audio/analysis';
import type { CallTester } from './types';

const server = process.env.SIPKIT_TEST_SERVER;

describe.skipIf(!server)('sipkit-test against a real PBX', () => {
  let t: CallTester;
  let out: string;

  beforeAll(async () => {
    out = await mkdtemp(join(tmpdir(), 'sipkit-test-'));
    t = await callTester({
      server: server!,
      username: process.env.SIPKIT_TEST_USER ?? '1001',
      password: process.env.SIPKIT_TEST_PASSWORD ?? '',
      ignoreTlsErrors: Boolean(process.env.SIPKIT_TEST_INSECURE),
      outDir: out,
      concurrency: 3,
    });
  }, 60_000);
  afterAll(async () => t?.close(), 30_000);

  it('menu: prompt, silence, press 1, beep, the PBX hangs up; recorded', async () => {
    const r = await t.call(
      '650',
      async (c) => {
        await c.answered({ within: '10s' });
        await c.hearsTone(440, { within: '3s', min: '1s' }); // the "prompt"
        await c.silence({ min: '500ms', within: '3s' });
        await c.press('1');
        await c.hearsTone(1000, { within: '3s', min: '600ms' });
        await c.hungUp({ within: '5s' });
      },
      { record: true },
    );
    expect(r.error).toBeUndefined();
    expect(r.passed).toBe(true);
    expect(r.outcome).toBe('answered');
    expect(r.endedBy).toBe('remote');
    expect(r.timings.answerMs).toBeGreaterThan(0);
    expect((await stat(r.recording!)).size).toBeGreaterThan(16000); // > 0.5 s of 16 kHz audio
  }, 60_000);

  it('menu: press 2, hears DTMF 123 played back', async () => {
    const r = await t.call('650', async (c) => {
      await c.answered();
      await c.hearsTone(440, { within: '3s', min: '1s' }); // wait for the prompt, then for it to end
      await c.silence({ min: '300ms', within: '3s' });
      await c.press('2');
      await c.hearsDtmf('123', { within: '4s' });
    });
    expect(r.error).toBeUndefined();
  }, 60_000);

  it('menu: no key, the timeout tone plays', async () => {
    const r = await t.call('650', async (c) => {
      await c.answered();
      await c.hearsTone([480, 620], { within: '12s', min: '500ms' });
      await c.hungUp({ within: '5s' });
    });
    expect(r.error).toBeUndefined();
  }, 60_000);

  it('echo: what we play comes back', async () => {
    const wav = join(out, 'tone.wav');
    const samples = new Float32Array(16000);
    for (let i = 0; i < samples.length; i++) samples[i] = 0.3 * Math.sin((2 * Math.PI * 700 * i) / 16000);
    await (await import('node:fs/promises')).writeFile(wav, encodeWav(samples, 16000));
    const r = await t.call('653', async (c) => {
      await c.answered();
      await Promise.all([c.play(wav), c.hearsTone(700, { within: '3s', min: '300ms' })]);
    });
    expect(r.error).toBeUndefined();
    expect(r.quality.audioBothWays).not.toBe(false);
  }, 60_000);

  it('busy, rejected and no-answer outcomes, three calls at once', async () => {
    const [busy, rejected, noAnswer] = await Promise.all([
      t.call('651', (c) => c.outcome('busy', { code: 486 })),
      t.call('652', (c) => c.outcome('rejected', { within: '10s' })),
      t.call('655', async (c) => {
        await c.ringing({ within: '5s' });
        await c.wait('1s');
        await c.hangup();
      }),
    ]);
    expect(busy.error).toBeUndefined();
    expect(rejected.error).toBeUndefined();
    expect(noAnswer.outcome).toBe('cancelled');
    expect(noAnswer.timings.ringingMs).toBeGreaterThan(0);
  }, 60_000);

  it('early media is heard before the answer', async () => {
    const r = await t.call('656', async (c) => {
      await c.hearsTone(440, { within: '3s', min: '500ms' });
      await c.answered({ within: '5s' });
    });
    expect(r.error).toBeUndefined();
  }, 60_000);

  it('a failing check fails the call with a clear message', async () => {
    const r = await t.call('654', (c) => c.hearsTone(1000, { within: '1s' }));
    expect(r.passed).toBe(false);
    expect(r.error).toMatch(/^tone 1000 Hz: no 1000 Hz tone of 200 ms within 1 s/);
    expect(r.steps.at(-1)).toMatchObject({ name: 'tone 1000 Hz', passed: false });
  }, 60_000);
});
