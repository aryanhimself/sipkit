# sipkit

**An embeddable SIP softphone for the web.** Drop a full phone (calls, transfers, conferences,
voicemail, presence, chat, video) into any web app: as a React component, as a
`<sipkit-phone>` web component with one script tag, or headless through a typed TypeScript API.
Built on [SIP.js](https://sipjs.com) and WebRTC. MIT licensed.

[![npm](https://img.shields.io/npm/v/sipkit-core?label=sipkit-core)](https://www.npmjs.com/package/sipkit-core)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/aryanhimself/sipkit?style=social)](https://github.com/aryanhimself/sipkit)

⭐ **If sipkit is useful to you, please [star it on GitHub](https://github.com/aryanhimself/sipkit).** It helps others find it.

- **Core:** TypeScript, framework-agnostic orchestrator with typed state, events and plugins.
- **UI:** React + Tailwind + shadcn/ui widget, themeable with CSS variables, localised (English, Nepali), also shipped as a `<sipkit-phone>` web component.
- **Transports:** WebRTC straight to a WebRTC-enabled PBX such as Asterisk (`wss://…/ws`), or through a WebRTC↔SIP gateway for plain-SIP PBXs. A native (baresip) engine covers desktop apps.
- **For your app:** `on…` callbacks and `usePhoneStatus()` in React, `sipkit:*` window events for any framework, several calls at once.
- **Calls that feel native:** system call alerts with Answer / Decline, a floating call window (picture-in-picture), browser and AI noise removal, a choice of what mute sends.
- **No hidden third parties:** no vendor services, no telemetry. You bring the PBX.

> Status: **0.x, under active development.** APIs may change between minor versions until 1.0.
> See the [roadmap](docs/roadmap.md).

## Packages

| Package | What it is | Use it when |
|---|---|---|
| [`sipkit-core`](packages/core) | Engine-agnostic orchestrator: config (zod), call/line state, snapshot + typed events, plugins, SIP.js WebRTC engine, test utilities (`sipkit-core/testing`) | You need the phone without our UI, or are building integrations |
| [`sipkit-react`](packages/react) | `SoftphoneProvider` + hooks (`useSoftphoneEvents`, `usePhoneStatus`, `useCall`, `useCalls`, `useDevices`, …) | You build your own React UI |
| [`sipkit-ui`](packages/ui) | Ready-made widget (`Softphone` component), extension points, `<sipkit-phone>` web component, push service worker | You want a finished softphone |
| [`sipkit-noise`](packages/noise) | AI noise removal (RNNoise in an AudioWorklet) for the outgoing microphone, as a plugin | Users call from noisy places |
| [`sipkit-test`](packages/test) | Test calls and IVR flows against a real PBX: scripted calls in headless Chromium, prompt / silence / tone / DTMF checks, flow files, CLI, JUnit and HTML reports | Testing your IVR, dial plan and PBX in CI |
| [`sipkit-engine-native`](packages/engine-native) | Native SIP engine (baresip sidecar over IPC): plain SIP over UDP/TCP/TLS | Desktop shells (Electron) and Node |

## Install

```sh
npm install sipkit-core sipkit-react sipkit-ui react react-dom
```

## Usage

**React component**

```tsx
import { createSoftphone } from 'sipkit-core';
import { Softphone } from 'sipkit-ui';
import 'sipkit-ui/styles.css';

const softphone = createSoftphone({
  config: {
    websocketUrls: ['wss://pbx.example.com:8089/ws'],
    username: '1001',
    password: await getSipCredential(), // from your backend; never from a DOM input
  },
});

export const Phone = () => (
  <Softphone
    softphone={softphone}
    layout="compact"
    onIncomingCall={(call) => showBanner(call)}
    onCallEnded={(call) => closeBanner(call.id)}
  />
);
```

**React: events and status for your own UI**

```tsx
import { useSoftphoneEvents, usePhoneStatus, useCall } from 'sipkit-react';

useSoftphoneEvents({
  onIncomingCall: (call) => showBanner(call),
  onAnswered: (call) => openTicket(call.remoteNumber),
  onCallEnded: (call, { status }) => status.calls.length === 0 && closeBanner(),
});

const { state, ringing, activeCall, lines } = usePhoneStatus(); // 'available' | 'ringing' | 'on-call' | …
const { call, toggleHold, hangup } = useCall(callId);           // one call of several
```

**Web component (any page, one script tag)**

```html
<script src="https://cdn.jsdelivr.net/npm/sipkit-ui@0.5.0/dist/sipkit.iife.js"></script>
<sipkit-phone ws-url="wss://pbx.example.com:8089/ws" username="1001" brand-name="Acme Phone" window-events></sipkit-phone>
<script>
  const el = document.querySelector('sipkit-phone');
  el.config = { password: sipCredentialFromBackend }; // property, not an attribute
  el.addEventListener('sipkit:call', (e) => console.log('call', e.detail));
  // With window-events, every event is also on window:
  window.addEventListener('sipkit:call:incoming', (e) => console.log('ringing', e.detail.call));
</script>
```

Self-host the bundle (`node_modules/sipkit-ui/dist/sipkit.iife.js`) under a versioned path in
production. ESM hosts can `import 'sipkit-ui/embed'` instead to reuse their own React.

**Any page: window events**

```js
// createSoftphone({ config: { windowEvents: true } }), <Softphone windowEvents /> or <sipkit-phone window-events>
window.addEventListener('sipkit:call:incoming', (e) => showBanner(e.detail.call));
window.addEventListener('sipkit:call:answered', (e) => openTicket(e.detail.call.remoteNumber));
window.addEventListener('sipkit:call:ended', (e) => closeBanner(e.detail.call.id));
window.addEventListener('sipkit:status:changed', (e) => setLight(e.detail.status.state)); // 'available' | 'ringing' | 'on-call' | …
```

All events, callbacks and status fields: [docs/events.md](docs/events.md).

**Headless**

```ts
import { createSoftphone } from 'sipkit-core';

const softphone = createSoftphone({ config: { websocketUrls: ['wss://pbx.example.com:8089/ws'], username: '1001', password } });
softphone.on('call:created', ({ call }) => console.log(call.remoteNumber));
await softphone.start();
await softphone.call('1002');
```

## Develop

Requirements: Node ≥ 22, pnpm (version pinned in `package.json` → `corepack enable`), Docker
(only for the dev PBX).

```bash
pnpm i                      # install the workspace
pnpm dev                    # playground at http://localhost:5173 (mock mode works without a PBX)

# optional: a real Asterisk to register against
cd infra/asterisk
./scripts/gen-certs.sh      # dev TLS certs for WSS
docker compose up -d --build
# trust the dev cert (infra/asterisk/README.md), then in the playground use:
#   wss://localhost:8089/ws   user 1001 / sipkitdev123   → dial 600 for the echo test
```

Other scripts: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm check` (all four).

| Folder | What it is |
|---|---|
| [`apps/playground`](apps/playground) | Dev/demo app, mock mode for e2e |
| [`apps/desktop`](apps/desktop) | Electron desktop app around the widget ([docs](docs/desktop.md)) |
| [`apps/extension`](apps/extension) | Chrome/Firefox extension hosting one softphone for all tabs ([docs](docs/browser-extension.md)) |
| [`services/push`](services/push) | Self-hosted Web Push (VAPID) service for incoming calls ([docs](docs/push.md)) |
| [`services/voicemail-api`](services/voicemail-api) | Voicemail list/playback API over the Asterisk spool ([docs](docs/voicemail.md)) |
| [`infra/asterisk`](infra/asterisk) | Docker dev PBX (WebRTC + UDP endpoints), gateway profile, coturn |

## Documentation

| Doc | Contents |
|---|---|
| [docs/architecture.md](docs/architecture.md) | Package diagram, engines and transport modes, state flow, plugins, security model |
| [docs/adding-a-feature.md](docs/adding-a-feature.md) | Step-by-step guide with an example plugin (CRM caller lookup) and an example engine |
| [docs/theming.md](docs/theming.md) | Design tokens, dark mode, CSS variables (`--sipkit-*`) |
| [docs/i18n.md](docs/i18n.md) | Message catalogue, locales (English, Nepali), adding a language, RTL |
| [docs/events.md](docs/events.md) | React `on…` callbacks, `usePhoneStatus`, `useCall`, `sipkit:*` window events |
| [docs/audio.md](docs/audio.md) | Noise and echo, AI noise removal, what mute sends, microphone permission |
| [docs/call-alerts.md](docs/call-alerts.md) | System call alerts with Answer / Decline, floating call window |
| [docs/dialing.md](docs/dialing.md) | Dial prefix, number rules, dialer autocomplete |
| Feature guides | [browser extension](docs/browser-extension.md), [presence](docs/presence.md), [chat](docs/chat.md), [video](docs/video.md), [call quality](docs/call-quality.md), [voicemail](docs/voicemail.md), [push](docs/push.md), [server features](docs/server-features.md), [reload-safe calls](docs/resume.md), [shared instance](docs/shared-instance.md), [native engine](docs/native-engine.md) |
| [docs/roadmap.md](docs/roadmap.md) | v1/v2 task breakdown, test strategy |
| [docs/adr/](docs/adr) | Architecture decision records |
| [infra/asterisk/README.md](infra/asterisk/README.md) | Dev PBX, gateway mode, TURN, production Asterisk checklist |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Conventions, tests, releasing |

## Support the project

⭐ [Star sipkit on GitHub](https://github.com/aryanhimself/sipkit) · [Report a bug or ask for a feature](https://github.com/aryanhimself/sipkit/issues) · Pull requests welcome ([CONTRIBUTING.md](CONTRIBUTING.md))

## License

[MIT](LICENSE) © 2026 sipkit contributors
