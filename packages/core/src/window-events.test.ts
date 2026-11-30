import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestSoftphone } from './testing';
import { bridgeEventsToWindow } from './window-events';

const NAMES = [
  'call:created', 'call:updated', 'call:ended', 'call:outgoing', 'call:incoming', 'call:ringing', 'call:answered',
  'call:held', 'call:unheld', 'call:muted', 'call:unmuted', 'call:missed', 'calls:changed', 'cdr', 'log',
  'state:changed', 'registered', 'unregistered', 'registration:failed', 'registration:state',
];

/** Records every sipkit:* event dispatched on a target, in order. */
function recorder(target: EventTarget = new EventTarget(), prefix = 'sipkit:') {
  const seen: { type: string; detail: unknown }[] = [];
  for (const n of NAMES) target.addEventListener(prefix + n, (e) => seen.push({ type: e.type, detail: (e as CustomEvent).detail }));
  const types = () => seen.map((s) => s.type);
  return { target, seen, types };
}

afterEach(() => vi.restoreAllMocks());

describe('window events', () => {
  it('dispatches core and friendly events through a call', async () => {
    const { softphone, engine } = await createTestSoftphone();
    const rec = recorder();
    bridgeEventsToWindow(softphone, { target: rec.target });

    const call = await softphone.call('1002');
    engine.simulateRinging(call.id);
    engine.simulateRemoteAnswer(call.id);
    await softphone.hold(true, call.id);
    await softphone.hold(false, call.id);
    softphone.mute(true, call.id);
    await softphone.hangup(call.id);

    const types = rec.types();
    for (const t of [
      'sipkit:call:created',
      'sipkit:call:outgoing',
      'sipkit:call:ringing',
      'sipkit:call:answered',
      'sipkit:call:held',
      'sipkit:call:unheld',
      'sipkit:call:muted',
      'sipkit:call:ended',
      'sipkit:cdr',
      'sipkit:calls:changed',
    ]) {
      expect(types).toContain(t);
    }
    expect(types.indexOf('sipkit:call:outgoing')).toBeLessThan(types.indexOf('sipkit:call:answered'));
    expect(types.filter((t) => t === 'sipkit:call:answered')).toHaveLength(1); // not again after hold
    expect(types).not.toContain('sipkit:log');
    expect(types).not.toContain('sipkit:state:changed');
    const answered = rec.seen.find((s) => s.type === 'sipkit:call:answered')!.detail as { call: { remoteNumber: string } };
    expect(answered.call.remoteNumber).toBe('1002');
    await softphone.destroy();
  });

  it('flags incoming and missed calls, and registration changes', async () => {
    const { softphone, engine } = await createTestSoftphone({ start: false });
    const rec = recorder();
    bridgeEventsToWindow(softphone, { target: rec.target });
    await softphone.start();
    engine.simulateIncomingCall({ remoteNumber: '5550100' });
    const id = softphone.getSnapshot().calls[0]!.id;
    await softphone.reject(id);
    await softphone.unregister();
    const types = rec.types();
    expect(types).toContain('sipkit:registered');
    expect(types).toContain('sipkit:call:incoming');
    expect(types).toContain('sipkit:call:missed');
    expect(types).toContain('sipkit:unregistered');
    await softphone.destroy();
  });

  it('detail is a copy: changing it never touches softphone state', async () => {
    const { softphone } = await createTestSoftphone();
    const rec = recorder();
    bridgeEventsToWindow(softphone, { target: rec.target });
    rec.target.addEventListener('sipkit:call:outgoing', (e) => {
      (e as CustomEvent<{ call: { remoteNumber: string } }>).detail.call.remoteNumber = 'hacked';
    });
    const call = await softphone.call('1002');
    expect(softphone.getCall(call.id)?.remoteNumber).toBe('1002');
    await softphone.destroy();
  });

  it('dispatches once however many callers turn it on, and stops when all are gone', async () => {
    const { softphone } = await createTestSoftphone();
    const rec = recorder();
    const a = bridgeEventsToWindow(softphone, { target: rec.target });
    const b = bridgeEventsToWindow(softphone, { target: rec.target });
    await softphone.call('1002');
    expect(rec.types().filter((t) => t === 'sipkit:call:outgoing')).toHaveLength(1);
    a();
    a(); // idempotent
    await softphone.call('1003');
    expect(rec.types().filter((t) => t === 'sipkit:call:outgoing')).toHaveLength(2);
    b();
    await softphone.call('1004');
    expect(rec.types().filter((t) => t === 'sipkit:call:outgoing')).toHaveLength(2);
    await softphone.destroy();
  });

  it('honours prefix, include, exclude, and a throwing listener does not break the softphone', async () => {
    const { softphone } = await createTestSoftphone();
    const target = new EventTarget();
    const rec = recorder(target, 'pbx:');
    const sipkit = recorder(target);
    target.addEventListener('pbx:call:outgoing', () => {
      throw new Error('listener bug');
    });
    bridgeEventsToWindow(softphone, { target, prefix: 'pbx:', include: ['state:changed'], exclude: ['cdr'] });
    const call = await softphone.call('1002');
    await softphone.hangup(call.id);
    expect(rec.types()).toContain('pbx:call:outgoing');
    expect(rec.types()).toContain('pbx:state:changed');
    expect(rec.types()).toContain('pbx:call:ended'); // still running after the throwing listener
    expect(rec.types()).not.toContain('pbx:cdr');
    expect(sipkit.types()).toEqual([]);
    await softphone.destroy();
  });

  it('config windowEvents dispatches on window and can be switched off', async () => {
    const seen: string[] = [];
    const onEvent = (e: Event) => seen.push(e.type);
    window.addEventListener('sipkit:call:outgoing', onEvent);
    try {
      const { softphone } = await createTestSoftphone({ config: { windowEvents: true } });
      await softphone.call('1002');
      expect(seen).toEqual(['sipkit:call:outgoing']);
      await softphone.updateConfig({ windowEvents: false });
      await softphone.call('1003');
      expect(seen).toHaveLength(1);
      await softphone.destroy();
    } finally {
      window.removeEventListener('sipkit:call:outgoing', onEvent);
    }
  });
});
