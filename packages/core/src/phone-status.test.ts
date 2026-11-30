import { describe, expect, it } from 'vitest';
import { createTestSoftphone } from './testing';
import { getPhoneStatus } from './phone-status';
import { subscribeFriendlyEvents } from './friendly-events';

describe('phone status', () => {
  it('summarises registration, multiple calls, hold and mute', async () => {
    const { softphone, engine } = await createTestSoftphone();
    expect(getPhoneStatus(softphone)).toMatchObject({ state: 'available', registered: true, onCall: false, lines: { used: 0, max: 4, free: 4 } });

    const a = await softphone.call('1002');
    expect(getPhoneStatus(softphone)).toMatchObject({ state: 'dialing', dialing: [{ id: a.id }] });
    engine.simulateRemoteAnswer(a.id);
    expect(getPhoneStatus(softphone)).toMatchObject({ state: 'on-call', onCall: true, activeCallId: a.id });

    engine.simulateIncomingCall({ remoteNumber: '5550100' });
    const ringing = getPhoneStatus(softphone);
    expect(ringing.state).toBe('ringing'); // an incoming call wins over on-call
    expect(ringing.ringing.map((c) => c.remoteNumber)).toEqual(['5550100']);
    expect(ringing.lines).toEqual({ used: 2, max: 4, free: 2 });

    await softphone.answer(ringing.ringing[0]!.id); // auto-holds the first call
    const two = getPhoneStatus(softphone);
    expect(two.state).toBe('on-call');
    expect(two.held.map((c) => c.id)).toEqual([a.id]);
    expect(two.connected.map((c) => c.remoteNumber)).toEqual(['5550100']);
    softphone.mute(true);
    expect(getPhoneStatus(softphone).muted).toBe(true);

    await softphone.hangup(two.connected[0]!.id);
    expect(getPhoneStatus(softphone).state).toBe('on-hold'); // only the held call is left
    await softphone.destroy();
  });

  it('is offline before registering and dnd when do-not-disturb is on', async () => {
    const { softphone } = await createTestSoftphone({ start: false });
    expect(getPhoneStatus(softphone).state).toBe('offline');
    await softphone.start();
    await softphone.setDnd(true);
    expect(getPhoneStatus(softphone).state).toBe('dnd');
    await softphone.destroy();
  });

  it('status:changed fires once per real change', async () => {
    const { softphone, engine } = await createTestSoftphone();
    const states: string[] = [];
    const off = subscribeFriendlyEvents(softphone, (name, detail) => {
      if (name === 'status:changed') states.push((detail as { status: { state: string } }).status.state);
    });
    const call = await softphone.call('1002');
    engine.simulateRemoteAnswer(call.id);
    softphone.mute(true);
    await softphone.hangup(call.id);
    expect(states[0]).toBe('dialing');
    expect(states).toContain('on-call');
    expect(states.at(-1)).toBe('available');
    const before = states.length;
    softphone.getSnapshot(); // reading does not emit
    expect(states).toHaveLength(before);
    off();
    await softphone.destroy();
  });
});
