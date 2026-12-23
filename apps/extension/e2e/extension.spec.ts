/**
 * The unpacked Chrome extension hosts the one (mock-engine) softphone in its
 * offscreen document; the playground page and the popup are remote clients.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test as base, type BrowserContext, type Page, type Worker } from '@playwright/test';

const EXT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'chrome');
const SHARED = '/?instance=shared';

interface Fixtures {
  ext: { context: BrowserContext; sw: Worker; id: string };
}

const test = base.extend<Fixtures>({
  ext: async ({ baseURL }, use) => {
    const profile = mkdtempSync(join(tmpdir(), 'sipkit-ext-'));
    // channel 'chromium' = new headless mode, which supports extensions.
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${EXT_DIR}`, `--load-extension=${EXT_DIR}`],
    });
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const id = new URL(sw.url()).host;
    const origin = new URL(baseURL!).origin;
    // Mock engine, signed in as 1001, playground origin allowed + approved, click-to-call on.
    await sw.evaluate(async (pageOrigin) => {
      await chrome.storage.local.set({
        settings: {
          engine: 'mock',
          account: { websocketUrls: [], username: '1001', domain: 'demo.sipkit.local', displayName: '', authUsername: '' },
          allowedOrigins: ['http://localhost/*'],
          approvedOrigins: [pageOrigin],
          softphoneUrl: `${pageOrigin}/?instance=shared`,
          clickToCall: true,
          notifications: true,
          brandName: 'SipKit',
        },
      });
      await chrome.storage.session.set({ secrets: { password: 'secret', registerHeaders: [] } });
      await (globalThis as unknown as { __sipkitEnsureHost: () => Promise<void> }).__sipkitEnsureHost();
    }, origin);
    await use({ context, sw, id });
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  },
});

const badge = (sw: Worker) => sw.evaluate(() => chrome.action.getBadgeText({}));
const callOf = (p: Page) =>
  p.evaluate(() => {
    const c = window.__softphone?.getSnapshot().calls[0];
    return c ? { id: c.id, state: c.state, connectedAt: c.connectedAt } : null;
  });

async function openAttached(context: BrowserContext, path = SHARED): Promise<Page> {
  const page = await context.newPage();
  await page.goto(path);
  await expect(page.getByTestId('instance-role')).toHaveAttribute('data-role', 'extension');
  return page;
}

test.describe('browser extension hosts the softphone (mock engine)', () => {
  test('page attaches, call survives reload and navigation, tabs and popup mirror it', async ({ ext }) => {
    const { context, sw, id } = ext;
    const page = await openAttached(context);
    await expect(page.getByTestId('registration-pill')).toHaveAttribute('data-state', 'registered');
    // The page did not create its own instance.
    expect(await page.evaluate(() => window.__sipkitInstancesCreated ?? 0)).toBe(0);

    // The popup is another client and mirrors registration.
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await expect(popup.getByTestId('ext-status')).toHaveAttribute('data-status', 'connected');
    await expect(popup.getByTestId('registration-pill')).toHaveAttribute('data-state', 'registered');

    // Incoming call (mock helper on the extension's instance): page, popup and badge show it.
    await page.getByTestId('simulate-incoming').click();
    await expect(page.getByTestId('incoming-call')).toContainText('Jane Customer');
    await expect(popup.getByTestId('incoming-call')).toContainText('Jane Customer');
    await expect.poll(() => badge(sw)).toBe('RING');

    // Answered from the page.
    await page.getByTestId('incoming-call').getByRole('button', { name: 'Answer' }).click();
    await expect(page.getByTestId('call-screen')).toHaveAttribute('data-call-state', 'connected');
    await expect(popup.getByTestId('call-screen')).toHaveAttribute('data-call-state', 'connected');
    await expect.poll(() => badge(sw)).toBe('CALL');
    const before = await callOf(page);
    expect(before?.state).toBe('connected');

    // Reload during the call: same call id, still connected, timer keeps counting.
    await page.waitForTimeout(1200);
    await page.reload();
    await expect(page.getByTestId('instance-role')).toHaveAttribute('data-role', 'extension');
    await expect(page.getByTestId('call-screen')).toHaveAttribute('data-call-state', 'connected');
    expect(await callOf(page)).toEqual(before);
    await expect(page.getByTestId('call-status')).toHaveText(/^0:0[1-9]|^\d+:\d[0-9]$/);
    const t1 = await page.getByTestId('call-status').textContent();
    await expect.poll(() => page.getByTestId('call-status').textContent()).not.toBe(t1);

    // Navigate away and back: unchanged.
    await page.goto('/click-to-call-demo.html');
    await page.goto(SHARED);
    await expect(page.getByTestId('call-screen')).toHaveAttribute('data-call-state', 'connected');
    expect(await callOf(page)).toEqual(before);

    // A second tab mirrors the same state; mute there shows everywhere.
    const second = await openAttached(context);
    await expect(second.getByTestId('call-screen')).toHaveAttribute('data-call-state', 'connected');
    expect(await callOf(second)).toEqual(before);
    await second.getByRole('button', { name: 'Mute' }).click();
    await expect(page.getByRole('button', { name: 'Unmute' })).toHaveAttribute('aria-pressed', 'true');
    await expect(popup.getByRole('button', { name: 'Unmute' })).toHaveAttribute('aria-pressed', 'true');

    // Hang up in the popup ends it everywhere; the badge clears.
    await popup.getByRole('button', { name: 'Hang up' }).click();
    await expect(page.getByTestId('call-screen')).toBeHidden();
    await expect(second.getByTestId('call-screen')).toBeHidden();
    await expect.poll(() => badge(sw)).toBe('');

    // And the other way round: a call answered in the popup, hung up on the page.
    await page.getByTestId('simulate-incoming').click();
    await popup.getByTestId('incoming-call').getByRole('button', { name: 'Answer' }).click();
    await expect(page.getByTestId('call-screen')).toHaveAttribute('data-call-state', 'connected');
    await page.getByRole('button', { name: 'Hang up' }).click();
    await expect(popup.getByTestId('call-screen')).toBeHidden();
  });

  test('a tel: link on another page dials on the extension instance', async ({ ext }) => {
    const { context } = ext;
    const page = await openAttached(context);
    await expect(page.getByTestId('registration-pill')).toHaveAttribute('data-state', 'registered');
    const other = await context.newPage();
    await other.goto('/click-to-call-demo.html');
    await other.getByTestId('tel-link').click();
    await expect(page.getByTestId('call-screen')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__softphone?.getSnapshot().calls[0]?.remoteNumber)).toBe('+15550100');
    // The demo page did not navigate to tel:.
    expect(other.url()).toContain('/click-to-call-demo.html');
    await page.getByRole('button', { name: 'Hang up' }).click();
  });
});

test('a <sipkit-phone> in an iframe of another site attaches by default (instance mode auto)', async ({ ext, baseURL }) => {
  const { context } = ext;
  const port = new URL(baseURL!).port;
  // Top page on 127.0.0.1 (not an allowed site in the settings); the phone page inside it on localhost (allowed).
  const top = `http://127.0.0.1:${port}/__crm-shell.html`;
  const frameUrl = `http://localhost:${port}/__phone-embed.html`;
  await context.route(top, (route) =>
    route.fulfill({ contentType: 'text/html', body: `<!doctype html><h1>CRM shell</h1><iframe src="${frameUrl}" width="420" height="640"></iframe>` }),
  );
  // No instance config and no factory: the default web component factory, default mode 'auto'.
  await context.route(frameUrl, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body><sipkit-phone id="phone" layout="embedded"></sipkit-phone><script src="/sipkit.iife.js"></script></body></html>',
    }),
  );
  const page = await context.newPage();
  await page.goto(top);
  const frame = page.frameLocator('iframe');
  await expect.poll(() => page.frame({ url: frameUrl }) !== null).toBe(true);
  const embedded = page.frame({ url: frameUrl })!;
  await expect.poll(() => embedded.evaluate(() => document.documentElement.hasAttribute('data-sipkit-extension'))).toBe(true);
  await expect
    .poll(() => embedded.evaluate(() => (document.getElementById('phone') as unknown as { softphone?: { role?: string } }).softphone?.role))
    .toBe('extension');
  // Signed in through the extension's account: no login form, the shared instance is registered.
  await expect
    .poll(() =>
      embedded.evaluate(
        () => (document.getElementById('phone') as unknown as { softphone?: { getSnapshot(): { registration: { state: string } } } }).softphone?.getSnapshot().registration.state,
      ),
    )
    .toBe('registered');
  await expect(frame.locator('sipkit-phone')).toBeVisible();
});

base('without the extension the page falls back to its own instance', async ({ page }) => {
  await page.goto(SHARED);
  // No extension answered: this tab leads the web host and runs a local instance.
  await expect(page.getByTestId('instance-role')).toHaveAttribute('data-role', 'leader');
  expect(await page.evaluate(() => window.__sipkitInstancesCreated ?? 0)).toBe(1);
  await page.getByLabel('Extension / username').fill('1001');
  await page.getByLabel('Password').fill('secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('registration-pill')).toHaveAttribute('data-state', 'registered');
});

test('an open page attaches again by itself after the extension is reloaded, or turned off and on', async ({ ext }) => {
  const { context, id } = ext;
  const page = await openAttached(context);
  await expect(page.getByTestId('registration-pill')).toHaveAttribute('data-state', 'registered');
  // Sign in from the page, as a CRM does: the reload clears the extension's own copy of the password.
  await page.evaluate(() => window.__softphone!.updateConfig({ username: '1001', password: 'secret' }));
  await page.getByTestId('simulate-incoming').click();
  await page.getByTestId('incoming-call').getByRole('button', { name: 'Answer' }).click();
  await expect(page.getByTestId('call-screen')).toHaveAttribute('data-call-state', 'connected');
  await page.evaluate(() => {
    const w = window as unknown as { __loadedOnce: boolean; __states: string[] };
    w.__loadedOnce = true;
    w.__states = [];
    window.__softphone!.on('registration:state', (r) => w.__states.push(r.state));
  });
  const states = () => page.evaluate(() => (window as unknown as { __states: string[] }).__states);

  // chrome://extensions can really restart the extension (chrome.runtime.reload() does not bring it back here).
  const manager = await context.newPage();
  await manager.goto('chrome://extensions');
  await manager.evaluate(async (extId) => {
    const api = (chrome as unknown as { developerPrivate: { updateProfileConfiguration(c: object): Promise<void>; reload(id: string, o: object): Promise<void> } }).developerPrivate;
    await api.updateProfileConfiguration({ inDeveloperMode: true });
    await api.reload(extId, { failQuietly: true });
  }, id);
  await expect.poll(states).toContain('connecting');
  // The call ended with the old extension; the page is signed in on the new one and can call.
  await expect(page.getByTestId('registration-pill')).toHaveAttribute('data-state', 'registered');
  await expect(page.getByTestId('call-screen')).toBeHidden();
  await page.evaluate(() => window.__softphone!.call('5550100').then(() => undefined));
  await expect(page.getByTestId('call-screen')).toBeVisible();

  const setEnabled = (on: boolean) =>
    manager.evaluate(
      ([extId, enabled]) => (chrome as unknown as { management: { setEnabled(id: string, on: boolean): Promise<void> } }).management.setEnabled(extId as string, enabled as boolean),
      [id, on] as const,
    );
  await setEnabled(false);
  await expect(page.getByTestId('call-screen')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__softphone!.getSnapshot().registration.state)).not.toBe('registered');
  await setEnabled(true);
  await expect(page.getByTestId('registration-pill')).toHaveAttribute('data-state', 'registered');
  // Never reloaded, never ran a phone of its own.
  expect(await page.evaluate(() => (window as unknown as { __loadedOnce?: boolean }).__loadedOnce)).toBe(true);
  expect(await page.evaluate(() => window.__sipkitInstancesCreated ?? 0)).toBe(0);
});

test('AI noise removal assets load and the wasm compiles under the extension CSP', async ({ ext }) => {
  const page = await ext.context.newPage();
  await page.goto(`chrome-extension://${ext.id}/options.html`);
  const result = await page.evaluate(async () => {
    const ctx = new AudioContext({ sampleRate: 48000 });
    await ctx.audioWorklet.addModule(chrome.runtime.getURL('noise/rnnoise-worklet.js'));
    const bytes = await (await fetch(chrome.runtime.getURL('noise/rnnoise_simd.wasm'))).arrayBuffer();
    await WebAssembly.compile(bytes);
    await ctx.close();
    return { wasmBytes: bytes.byteLength };
  });
  expect(result.wasmBytes).toBeGreaterThan(100_000);
  // The Options page offers the switch.
  await expect(page.locator('input[name="noiseRemoval"]')).toBeVisible();
});

test("a page's older saved settings do not overwrite the extension's", async ({ ext }) => {
  // The page saved "noise suppression off" earlier (its own origin's copy)…
  const page = await openAttached(ext.context);
  await page.evaluate(() => localStorage.setItem('sipkit:audio-prefs:1001', JSON.stringify({ noiseSuppression: false })));
  // …and on reload it must not push that copy to the extension, which keeps the settings.
  await page.reload();
  await expect(page.getByTestId('instance-role')).toHaveAttribute('data-role', 'extension');
  await expect(page.getByTestId('registration-pill')).toHaveAttribute('data-state', 'registered');
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__softphone?.config.audioProcessing?.noiseSuppression)).toBe(true);
  const stored = await ext.sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings?.preferences);
  expect(stored?.audioProcessing?.noiseSuppression).not.toBe(false);
});
