import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RegistrationStatus } from 'sipkit-core';
import { Softphone } from '@/softphone';
import { createPhone } from '@/test/utils';
import { isPipSupported } from '@/features/pip/pip-window';

/** A host app that supplies the credentials: no login form, no sign out, no frame. */
const HOST = { showLogin: false, toaster: false, layout: 'embedded' as const };

function setRegistration(phone: ReturnType<typeof createPhone>, status: RegistrationStatus) {
  act(() => (phone as unknown as { setRegistration(s: RegistrationStatus): void }).setRegistration(status));
}

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('host-managed phone (showLogin={false})', () => {
  it('shows a Connect screen, never the login form, when registration fails', async () => {
    const phone = createPhone({ password: 'wrong' });
    render(<Softphone softphone={phone} {...HOST} />);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('403'));
    expect(screen.getByRole('region', { name: 'Connection' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Not connected' })).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Sign in' })).toBeNull();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(screen.queryByLabelText('Number to dial')).toBeNull();
  });

  it('Connect registers again and then shows the phone', async () => {
    const user = userEvent.setup();
    const phone = createPhone({ autoRegister: false });
    render(<Softphone softphone={phone} {...HOST} />);
    await user.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
    expect(screen.getByLabelText('Number to dial')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Connection' })).toBeNull();
  });

  it('shows "Connecting…" while the first registration is in progress', async () => {
    const phone = createPhone({}, { registerDelayMs: 200 });
    render(<Softphone softphone={phone} {...HOST} />);
    expect(await screen.findByRole('heading', { name: 'Connecting…' })).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText('Number to dial')).toBeTruthy());
  });

  it('keeps the phone on screen while an established registration reconnects', async () => {
    const phone = createPhone();
    render(<Softphone softphone={phone} {...HOST} />);
    await waitFor(() => expect(screen.getByLabelText('Number to dial')).toBeTruthy());
    setRegistration(phone, { state: 'connecting' });
    expect(screen.getByLabelText('Number to dial')).toBeTruthy();
    setRegistration(phone, { state: 'failed', reason: 'Transport error' });
    expect(screen.getByRole('region', { name: 'Connection' })).toBeTruthy();
  });

  it('says the phone system cannot be reached when the transport fails', async () => {
    const phone = createPhone({ autoRegister: false });
    render(<Softphone softphone={phone} {...HOST} />);
    await screen.findByRole('button', { name: 'Connect' });
    setRegistration(phone, { state: 'unregistered', reason: 'All WebSocket servers unreachable' });
    expect(screen.getByRole('alert').textContent).toContain('Cannot reach the phone system');
  });

  it('says the phone has no account when the host supplied no username', async () => {
    const phone = createPhone({ username: '', password: '' });
    render(<Softphone softphone={phone} {...HOST} />);
    expect(await screen.findByText(/has no account yet/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it('never hides a live call behind the Connect screen or the login form', async () => {
    for (const showLogin of [false, true]) {
      const phone = createPhone();
      const { unmount } = render(<Softphone softphone={phone} toaster={false} showLogin={showLogin} />);
      await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
      await act(async () => {
        await phone.call('1002');
      });
      await waitFor(() => expect(phone.getSnapshot().calls[0]?.state).toBe('connected'));
      setRegistration(phone, { state: 'failed', reason: 'Transport error' });
      expect(screen.getByRole('button', { name: 'Hang up' })).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Connection' })).toBeNull();
      expect(screen.queryByRole('form', { name: 'Sign in' })).toBeNull();
      unmount();
    }
  });
});

describe("disabledFeatures: 'sign-out'", () => {
  it('hides Sign out and keeps Reconnect', async () => {
    const user = userEvent.setup();
    const phone = createPhone({ disabledFeatures: ['sign-out'] });
    render(<Softphone softphone={phone} {...HOST} />);
    await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(await screen.findByRole('menuitem', { name: 'Reconnect' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Sign out' })).toBeNull();
  });

  it('Sign out is still there by default', async () => {
    const user = userEvent.setup();
    const phone = createPhone();
    render(<Softphone softphone={phone} toaster={false} />);
    await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(await screen.findByRole('menuitem', { name: 'Sign out' })).toBeTruthy();
  });
});

describe("layout='embedded'", () => {
  it('fills its container with no frame, and keeps the compact screens', async () => {
    const phone = createPhone();
    render(<Softphone softphone={phone} {...HOST} />);
    const root = screen.getByRole('region', { name: phone.config.brandName });
    expect(root.dataset.layout).toBe('embedded');
    expect(root.className).toContain('h-full');
    expect(root.className).not.toMatch(/max-w-\[420px\]|rounded-2xl|shadow-xl|\bborder\b/);
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Phone' })).toBeTruthy());
  });
});

describe('saved Settings choices with Settings turned off', () => {
  it('the host config wins: a saved dial prefix and line count do not apply', async () => {
    localStorage.setItem('sipkit:dial-prefs:1001', JSON.stringify({ techPrefix: '77', techPrefixMinDigits: 0 }));
    localStorage.setItem('sipkit:call-prefs:1001', JSON.stringify({ maxLines: 2 }));
    const phone = createPhone({ techPrefix: '9', maxLines: 4, disabledFeatures: ['settings'] });
    render(<Softphone softphone={phone} {...HOST} />);
    await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
    expect(screen.queryByRole('tab', { name: 'Settings' })).toBeNull();
    expect(phone.config.techPrefix).toBe('9');
    expect(phone.config.maxLines).toBe(4);
  });

  it('with Settings shown, the saved choices still win over the host default', async () => {
    localStorage.setItem('sipkit:dial-prefs:1001', JSON.stringify({ techPrefix: '77', techPrefixMinDigits: 0 }));
    const phone = createPhone({ techPrefix: '9' });
    render(<Softphone softphone={phone} toaster={false} />);
    await waitFor(() => expect(phone.config.techPrefix).toBe('77'));
  });
});

describe('floating call window in a frame', () => {
  it('is not offered when the page is inside an iframe', () => {
    vi.stubGlobal('documentPictureInPicture', { requestWindow: vi.fn(), window: null });
    expect(isPipSupported()).toBe(true);
    const top = window.top;
    Object.defineProperty(window, 'top', { configurable: true, get: () => ({}) });
    try {
      expect(isPipSupported()).toBe(false);
    } finally {
      Object.defineProperty(window, 'top', { configurable: true, get: () => top });
    }
  });
});
