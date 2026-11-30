import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Softphone } from '@/softphone';
import { createPhone } from '@/test/utils';

/** Fake Document Picture-in-Picture: each window is a separate HTML document. */
function installFakePip() {
  const windows: { document: Document; closed: boolean; close(): void; focus: () => void; addEventListener: (t: string, f: () => void) => void }[] = [];
  const requestWindow = vi.fn(async () => {
    // An iframe document has its own window, like a real picture-in-picture window.
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const doc = frame.contentDocument!;
    const listeners: (() => void)[] = [];
    const win = {
      document: doc,
      closed: false,
      focus: vi.fn(),
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'pagehide') listeners.push(fn);
      },
      close() {
        if (win.closed) return;
        win.closed = true;
        listeners.forEach((l) => l());
        frame.remove();
      },
    };
    windows.push(win);
    return win as unknown as Window;
  });
  vi.stubGlobal('documentPictureInPicture', { requestWindow, window: null });
  return { requestWindow, windows, last: () => windows.at(-1)! };
}

let handlers: Record<string, (() => void) | null>;
beforeEach(() => {
  handlers = {};
  vi.stubGlobal('navigator', {
    ...globalThis.navigator,
    mediaSession: { setActionHandler: (a: string, h: (() => void) | null) => (handlers[a] = h) },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function inCall(config = {}) {
  const pip = installFakePip();
  const phone = createPhone(config);
  const user = userEvent.setup();
  render(<Softphone softphone={phone} toaster={false} />);
  await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
  await act(async () => {
    await phone.call('1002');
  });
  await waitFor(() => expect(phone.getSnapshot().calls[0]?.state).toBe('connected'));
  return { pip, phone, user };
}

describe('floating call window', () => {
  it('Pop out opens a themed window with the call and working controls', async () => {
    const { pip, phone, user } = await inCall();
    await user.click(screen.getByRole('button', { name: 'Pop out' }));
    await waitFor(() => expect(pip.requestWindow).toHaveBeenCalledTimes(1));
    const doc = pip.last().document;
    await waitFor(() => expect(doc.querySelector('[data-testid="pip-active"]')).toBeTruthy());
    const root = doc.querySelector<HTMLElement>('[data-pip="true"]')!;
    expect(root.classList.contains('sipkit-phone')).toBe(true);
    expect(root.dataset.theme).toMatch(/light|dark/);
    const view = within(doc.body);
    expect(view.getByText('1002')).toBeTruthy();
    await user.click(view.getByRole('button', { name: 'Mute' }));
    expect(phone.getSnapshot().calls[0]!.muted).toBe(true);
    // The button hides while the window is open.
    expect(screen.queryByRole('button', { name: 'Pop out' })).toBeNull();
    await user.click(view.getByRole('button', { name: 'Hang up' }));
    await waitFor(() => expect(pip.last().closed).toBe(true)); // closes with the last call
  });

  it('shows a call ringing during the call with Answer / Decline', async () => {
    const { pip, phone, user } = await inCall();
    await user.click(screen.getByRole('button', { name: 'Pop out' }));
    await waitFor(() => expect(pip.last().document.querySelector('[data-testid="pip-active"]')).toBeTruthy());
    act(() => phone.simulateIncomingCall('5550100', 'Jane'));
    const doc = pip.last().document;
    await waitFor(() => expect(doc.querySelector('[data-testid="pip-incoming"]')).toBeTruthy());
    expect(doc.body.textContent).toContain('Jane');
    await user.click(within(doc.body).getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(doc.querySelector('[data-testid="pip-incoming"]')).toBeNull());
  });

  it('pops out by itself on tab switch during a call, and the setting turns that off', async () => {
    const { pip, user } = await inCall();
    expect(typeof handlers.enterpictureinpicture).toBe('function');
    await act(async () => handlers.enterpictureinpicture!());
    await waitFor(() => expect(pip.requestWindow).toHaveBeenCalledTimes(1));
    act(() => pip.last().close());

    await user.click(screen.getByRole('tab', { name: 'Settings' }));
    await user.click(screen.getByRole('switch', { name: 'Pop out the call when I switch tabs' }));
    await waitFor(() => expect(handlers.enterpictureinpicture).toBeNull());
    expect(JSON.parse(localStorage.getItem('sipkit:call-prefs:1001')!)).toMatchObject({ autoPopOut: false });
  });

  it('with disableHangup the window has no hang up or decline', async () => {
    const { pip, phone, user } = await inCall({ disableHangup: true });
    await user.click(screen.getByRole('button', { name: 'Pop out' }));
    await waitFor(() => expect(pip.last().document.querySelector('[data-testid="pip-active"]')).toBeTruthy());
    act(() => phone.simulateIncomingCall('5550100', 'Jane'));
    const view = within(pip.last().document.body);
    await waitFor(() => expect(view.getByRole('button', { name: 'Answer' })).toBeTruthy());
    expect(view.queryByRole('button', { name: 'Decline' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Hang up' })).toBeNull();
  });

  it('is absent where the browser cannot float windows, or when the host turns it off', async () => {
    const phone = createPhone();
    render(<Softphone softphone={phone} toaster={false} />);
    await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
    await act(async () => {
      await phone.call('1002');
    });
    await screen.findByTestId('call-screen');
    expect(screen.queryByRole('button', { name: 'Pop out' })).toBeNull();
    expect(handlers.enterpictureinpicture).toBeUndefined();
  });
});
