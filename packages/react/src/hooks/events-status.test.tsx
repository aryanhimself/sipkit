import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useSoftphoneEvents } from './use-softphone-events';
import { usePhoneStatus } from './use-phone-status';
import { useCall } from './use-call';
import { createPhone, wrapperFor } from '../test-utils';

async function registered() {
  const phone = createPhone();
  await act(async () => {
    await phone.start();
  });
  await waitFor(() => expect(phone.getSnapshot().registration.state).toBe('registered'));
  return phone;
}

describe('useSoftphoneEvents', () => {
  it('calls the handlers through two calls at once, with the full status', async () => {
    const phone = createPhone();
    const h = {
      onRegistered: vi.fn(),
      onOutgoingCall: vi.fn(),
      onIncomingCall: vi.fn(),
      onAnswered: vi.fn(),
      onHold: vi.fn(),
      onResume: vi.fn(),
      onMute: vi.fn(),
      onCallEnded: vi.fn(),
      onMissedCall: vi.fn(),
      onCallsChanged: vi.fn(),
      onStatusChange: vi.fn(),
      onCdr: vi.fn(),
    };
    renderHook(() => useSoftphoneEvents(h), { wrapper: wrapperFor(phone) });
    await act(async () => {
      await phone.start();
    });
    await waitFor(() => expect(h.onRegistered).toHaveBeenCalled());

    const first = await act(() => phone.call('1002'));
    await waitFor(() => expect(h.onAnswered).toHaveBeenCalledTimes(1));
    expect(h.onOutgoingCall.mock.calls[0]![0]).toMatchObject({ id: first.id, line: 1 });

    act(() => phone.simulateIncomingCall('5550100', 'Jane'));
    await waitFor(() => expect(h.onIncomingCall).toHaveBeenCalledTimes(1));
    const [incoming, ctx] = h.onIncomingCall.mock.calls[0]!;
    expect(incoming).toMatchObject({ remoteNumber: '5550100', line: 2 });
    expect(ctx.status).toMatchObject({ state: 'ringing', lines: { used: 2 } });
    expect(ctx.status.calls.map((c: { line: number }) => c.line)).toEqual([1, 2]);

    await act(() => phone.answer(incoming.id)); // holds the first call
    await waitFor(() => expect(h.onHold.mock.calls.some(([c]) => c.id === first.id)).toBe(true));
    act(() => phone.mute(true, incoming.id));
    expect(h.onMute.mock.calls[0]![0].id).toBe(incoming.id);

    await act(() => phone.hangup(incoming.id));
    await act(() => phone.hold(false, first.id));
    expect(h.onResume.mock.calls.at(-1)![0].id).toBe(first.id);
    await act(() => phone.hangup(first.id));
    await waitFor(() => expect(h.onCallEnded).toHaveBeenCalledTimes(2));
    expect(h.onCallEnded.mock.calls.at(-1)![1].status.calls).toEqual([]);
    expect(h.onCdr).toHaveBeenCalledTimes(2);
    expect(h.onMissedCall).not.toHaveBeenCalled();
    expect(h.onCallsChanged.mock.calls.map(([calls]) => calls.length)).toEqual([1, 2, 1, 0]);
    expect(h.onStatusChange.mock.calls.at(-1)![0].state).toBe('available');
  });

  it('uses the latest handlers without resubscribing, and reports missed calls', async () => {
    const phone = await registered();
    const first = vi.fn();
    const second = vi.fn();
    const missed = vi.fn();
    const { rerender } = renderHook(({ fn }) => useSoftphoneEvents({ onIncomingCall: fn, onMissedCall: missed }), {
      wrapper: wrapperFor(phone),
      initialProps: { fn: first },
    });
    rerender({ fn: second });
    act(() => phone.simulateIncomingCall('5550100'));
    await waitFor(() => expect(second).toHaveBeenCalled());
    expect(first).not.toHaveBeenCalled();
    await act(() => phone.reject(phone.getSnapshot().calls[0]!.id));
    await waitFor(() => expect(missed).toHaveBeenCalledTimes(1));
  });
});

describe('usePhoneStatus', () => {
  it('reads the current status and updates with calls', async () => {
    const phone = await registered();
    const { result } = renderHook(() => usePhoneStatus(), { wrapper: wrapperFor(phone) });
    expect(result.current).toMatchObject({ state: 'available', registered: true, onCall: false });
    const before = result.current;
    act(() => phone.setVolume('speaker', 0.5)); // unrelated change: same object
    expect(result.current).toBe(before);
    await act(() => phone.call('1002'));
    await waitFor(() => expect(result.current.state).toBe('on-call'));
    expect(result.current.activeCall?.remoteNumber).toBe('1002');
    act(() => phone.mute(true));
    expect(result.current.muted).toBe(true);
  });
});

describe('useCall', () => {
  it('controls one call of several by id', async () => {
    const phone = await registered();
    const a = await act(() => phone.call('1002'));
    await waitFor(() => expect(phone.getSnapshot().calls[0]?.state).toBe('connected'));
    const b = await act(() => phone.call('1003'));
    await waitFor(() => expect(phone.getSnapshot().calls.find((c) => c.id === b.id)?.state).toBe('connected'));
    const { result } = renderHook(() => ({ a: useCall(a.id), b: useCall(b.id) }), { wrapper: wrapperFor(phone) });
    expect(result.current.a.call?.state).toBe('held');
    expect(result.current.b.isActive).toBe(true);
    act(() => result.current.b.toggleMute());
    expect(result.current.b.call?.muted).toBe(true);
    expect(result.current.a.call?.muted).toBe(false);
    await act(() => result.current.a.toggleHold());
    await waitFor(() => expect(result.current.a.call?.state).toBe('connected'));
    await act(() => result.current.b.hangup());
    await waitFor(() => expect(result.current.b.call).toBeNull());
    expect(result.current.a.call?.state).toBe('connected');
  });
});
