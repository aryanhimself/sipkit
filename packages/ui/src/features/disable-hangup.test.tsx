import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Softphone } from '@/softphone';
import { createPhone } from '@/test/utils';

async function renderPhone(config = {}) {
  const phone = createPhone({ maxLines: 4, ...config });
  const user = userEvent.setup();
  render(<Softphone softphone={phone} toaster={false} />);
  await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
  return { phone, user };
}

describe('disableHangup', () => {
  it('shows no decline on a ringing call, and Esc does nothing', async () => {
    const { phone, user } = await renderPhone({ disableHangup: true });
    act(() => phone.simulateIncomingCall('5550100', 'Jane'));
    await screen.findByRole('button', { name: 'Answer' });
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(phone.getSnapshot().calls[0]?.state).toBe('ringing');
    await user.click(screen.getByRole('button', { name: 'Answer' }));
    await waitFor(() => expect(phone.getSnapshot().calls[0]?.state).toBe('connected'));
  });

  it('shows no hang up in a call but keeps hold, keypad and transfer; the app and the far end can still end it', async () => {
    const { phone, user } = await renderPhone({ disableHangup: true });
    const call = await act(() => phone.call('1002'));
    await waitFor(() => expect(phone.getSnapshot().calls[0]?.state).toBe('connected'));
    const screenEl = await screen.findByTestId('call-screen');
    expect(within(screenEl).queryByRole('button', { name: 'Hang up' })).toBeNull();
    for (const name of ['Hold', 'Keypad', 'Transfer', 'Mute']) expect(within(screenEl).getByRole('button', { name })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(phone.getSnapshot().calls[0]?.state).toBe('connected');

    // A second call, a remote hang-up, and the host app's own hangup() still work.
    act(() => phone.simulateRemoteHangup(call.id));
    await waitFor(() => expect(phone.getSnapshot().calls).toHaveLength(0));
    const next = await act(() => phone.call('1003'));
    await waitFor(() => expect(phone.getSnapshot().calls[0]?.state).toBe('connected'));
    await act(() => phone.hangup(next.id));
    await waitFor(() => expect(phone.getSnapshot().calls).toHaveLength(0));
  });

  it('hides conference End and per-party hang up', async () => {
    const { phone, user } = await renderPhone({ disableHangup: true });
    for (const n of ['1002', '1003']) {
      await act(async () => {
        await phone.call(n);
      });
      await waitFor(() => expect(phone.getSnapshot().calls.find((c) => c.remoteNumber === n)?.state).toBe('connected'));
    }
    await user.click(screen.getByRole('button', { name: 'Merge' }));
    const panel = await screen.findByRole('region', { name: 'Conference' });
    expect(within(panel).queryByTestId('conference-end')).toBeNull();
    expect(within(panel).queryByRole('button', { name: /^Hang up / })).toBeNull();
    expect(within(panel).getByTestId('conference-split')).toBeTruthy();
  });

  it('follows config changes at runtime', async () => {
    const { phone } = await renderPhone();
    await act(() => phone.call('1002'));
    await waitFor(() => expect(phone.getSnapshot().calls[0]?.state).toBe('connected'));
    expect(screen.getByRole('button', { name: 'Hang up' })).toBeTruthy();
    await act(() => phone.updateConfig({ disableHangup: true }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Hang up' })).toBeNull());
  });
});
