import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Softphone } from '@/softphone';
import { createPhone } from '@/test/utils';

describe('<Softphone windowEvents>', () => {
  it('dispatches call events on window while mounted', async () => {
    const seen: string[] = [];
    const record = (e: Event) => seen.push(e.type);
    const names = ['sipkit:call:outgoing', 'sipkit:call:answered', 'sipkit:call:ended', 'sipkit:calls:changed'];
    names.forEach((n) => window.addEventListener(n, record));
    try {
      const phone = createPhone();
      const view = render(<Softphone softphone={phone} toaster={false} windowEvents />);
      await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
      const call = await act(() => phone.call('1002'));
      await waitFor(() => expect(seen).toContain('sipkit:call:answered'));
      await act(() => phone.hangup(call.id));
      await waitFor(() => expect(seen).toContain('sipkit:call:ended'));
      expect(seen[0]).toBe('sipkit:call:outgoing');
      view.unmount();
      const before = seen.length;
      await act(async () => {
        await phone.call('1003');
      });
      expect(seen).toHaveLength(before); // stopped with the widget
    } finally {
      names.forEach((n) => window.removeEventListener(n, record));
    }
  });
});

describe('<Softphone on… callbacks>', () => {
  it('calls onIncomingCall, onAnswered, onCallEnded and onStatusChange', async () => {
    const onIncomingCall = vi.fn();
    const onAnswered = vi.fn();
    const onCallEnded = vi.fn();
    const onStatusChange = vi.fn();
    const phone = createPhone();
    render(
      <Softphone softphone={phone} toaster={false} onIncomingCall={onIncomingCall} onAnswered={onAnswered} onCallEnded={onCallEnded} onStatusChange={onStatusChange} />,
    );
    await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
    act(() => phone.simulateIncomingCall('5550100', 'Jane'));
    await waitFor(() => expect(onIncomingCall).toHaveBeenCalledTimes(1));
    expect(onIncomingCall.mock.calls[0]![0]).toMatchObject({ remoteNumber: '5550100' });
    const id = onIncomingCall.mock.calls[0]![0].id;
    await act(() => phone.answer(id));
    await waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
    await act(() => phone.hangup(id));
    await waitFor(() => expect(onCallEnded).toHaveBeenCalledTimes(1));
    expect(onStatusChange.mock.calls.map(([s]) => s.state)).toEqual(expect.arrayContaining(['ringing', 'on-call', 'available']));
  });
});
