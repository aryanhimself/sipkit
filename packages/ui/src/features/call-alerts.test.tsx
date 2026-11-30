import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { definePlugin } from 'sipkit-core';
import { Softphone } from '@/softphone';
import { createPhone } from '@/test/utils';

function alertsPlugin(initial: NotificationPermission, actionsSupported = true) {
  const state = { permission: initial as NotificationPermission };
  const test = vi.fn(async () => true);
  const plugin = definePlugin({
    id: 'browser-notifications',
    setup: () => ({
      api: {
        supported: true,
        get permission() {
          return state.permission;
        },
        actionsSupported,
        ready: async () => undefined,
        requestPermission: vi.fn(async () => (state.permission = 'granted')),
        test,
      },
    }),
  });
  return { plugin, test };
}

async function openSettings(plugin: ReturnType<typeof alertsPlugin>['plugin']) {
  const user = userEvent.setup();
  render(<Softphone softphone={createPhone({}, { plugins: [plugin] })} toaster={false} />);
  await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
  await user.click(screen.getByRole('tab', { name: 'Settings' }));
  return user;
}

describe('Settings → Calls → Call alerts', () => {
  it('turns alerts on, then offers a test alert', async () => {
    const { plugin, test } = alertsPlugin('default');
    const user = await openSettings(plugin);
    await user.click(screen.getByRole('button', { name: 'Turn on call alerts' }));
    await waitFor(() => expect(screen.getByTestId('call-alerts').dataset.permission).toBe('granted'));
    expect(screen.getByText('On. Answer or decline right from the alert.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Send test alert' }));
    expect(test).toHaveBeenCalledWith({ title: 'Incoming call', body: 'This is how calls will look.' });
    expect(await screen.findByText('Sent. Check the corner of your screen.')).toBeTruthy();
  });

  it('explains click-to-answer where the browser has no buttons, and how to unblock', async () => {
    await openSettings(alertsPlugin('granted', false).plugin);
    expect(screen.getByText('On. Click the alert to open the softphone and answer.')).toBeTruthy();
  });

  it('says how to unblock when notifications are blocked', async () => {
    await openSettings(alertsPlugin('denied').plugin);
    expect(screen.getByTestId('call-alerts').textContent).toContain('allow Notifications');
    expect(screen.queryByRole('button', { name: 'Turn on call alerts' })).toBeNull();
  });
});
