import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RemoteSoftphone, createLoopbackPair, serveSoftphone } from 'sipkit-core/remote';
import { Softphone } from '@/softphone';
import { settingsOwner } from '@/lib/prefs-owner';
import { createPhone } from '@/test/utils';

afterEach(() => localStorage.clear());

/** A page / popup connected to a softphone that runs elsewhere (extension or leader tab). */
async function connected(kind: 'extension' | 'local') {
  const host = createPhone({ audioProcessing: { noiseSuppression: true }, techPrefix: '' });
  await host.start();
  await waitFor(() => expect(host.getSnapshot().registration.state).toBe('registered'));
  const [clientEnd, hostEnd] = createLoopbackPair();
  serveSoftphone(host, hostEnd, { host: { kind, engine: 'mock' } });
  const remote = new RemoteSoftphone();
  await remote.connect(clientEnd);
  return { host, remote };
}

describe('saved settings and the browser extension', () => {
  it('a window connected to the extension does not push its older saved copy', async () => {
    // This window saved "noise off, prefix 9" some time ago; the extension has newer settings since.
    localStorage.setItem('sipkit:audio-prefs:1001', JSON.stringify({ noiseSuppression: false }));
    localStorage.setItem('sipkit:dial-prefs:1001', JSON.stringify({ techPrefix: '9', techPrefixMinDigits: 0 }));
    const { host, remote } = await connected('extension');
    expect(settingsOwner(remote)).toBe('extension');
    render(<Softphone softphone={remote} toaster={false} />);
    await screen.findByTestId('registration-pill');
    await new Promise((r) => setTimeout(r, 50));
    expect(host.config.audioProcessing.noiseSuppression).toBe(true);
    expect(host.config.techPrefix).toBe('');
  });

  it('a window that keeps its own settings still applies its saved copy', async () => {
    localStorage.setItem('sipkit:audio-prefs:1001', JSON.stringify({ noiseSuppression: false }));
    const { host, remote } = await connected('local');
    expect(settingsOwner(remote)).toBe('here');
    render(<Softphone softphone={remote} toaster={false} />);
    await waitFor(() => expect(host.config.audioProcessing.noiseSuppression).toBe(false));
  });

  it('waits for the connection before deciding', async () => {
    const remote = new RemoteSoftphone();
    expect(settingsOwner(remote)).toBe('unknown');
    expect(settingsOwner(createPhone())).toBe('here');
  });
});
