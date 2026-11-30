# sipkit-core

Framework-agnostic, embeddable SIP softphone for the browser. It speaks SIP over WebSocket
(WSS) with WebRTC media through [SIP.js](https://sipjs.com), and gives you a typed API, an
immutable state snapshot, typed events and a plugin system. No UI and no React: use it on its
own, with [`sipkit-react`](https://www.npmjs.com/package/sipkit-react) hooks, or with the
ready-made [`sipkit-ui`](https://www.npmjs.com/package/sipkit-ui) widget.

[![GitHub stars](https://img.shields.io/github/stars/aryanhimself/sipkit?style=social)](https://github.com/aryanhimself/sipkit)

⭐ **If sipkit is useful to you, please [star it on GitHub](https://github.com/aryanhimself/sipkit).** It helps others find it.

## Install

```sh
npm install sipkit-core
```

ESM only. Runs in modern browsers (WebRTC, WebSocket); the `testing` utilities also run in Node.

## Quick start

```ts
import { createSoftphone } from 'sipkit-core';

const softphone = createSoftphone({
  config: {
    websocketUrls: ['wss://pbx.example.com:8089/ws'],
    username: '1001',
    password: await getSipCredential(), // from your backend, never from a DOM input
  },
});

softphone.on('registration:state', (s) => console.log('registration', s.state));
softphone.on('call:created', ({ call }) => console.log('call', call.direction, call.remoteNumber));
softphone.on('cdr', (cdr) => saveCdr(cdr));

await softphone.start();             // registers (autoRegister defaults to true)
const call = await softphone.call('1002');
// later: softphone.hold(true, call.id), softphone.sendDtmf('1', call.id), softphone.hangup(call.id)

const snapshot = softphone.getSnapshot(); // registration, calls, devices, dnd, …
```

Every config field has a safe default. The config is validated with zod; see `configSchema`
and the doc comments in `config.ts` (shipped in the type declarations).

## What's inside

- **Calls:** outgoing / incoming, early media, hold, mute, DTMF (RFC 4733 / INFO), blind and
  attended transfer, multi-line, local or server (ConfBridge) conferences, forward, DND.
- **Transports:** `webrtc` (WSS straight to a WebRTC-enabled PBX such as Asterisk) or
  `sip-gateway` (WSS to a WebRTC↔SIP gateway in front of a plain-SIP PBX), with failover across
  several `websocketUrls` and explicit `iceServers`.
- **Opt-in features:** presence / BLF, MWI and voicemail list, SIP MESSAGE chat, video, call
  quality (MOS) sampling, Web Push for incoming calls, reload-safe calls, one shared instance
  across tabs.
- **Plugins:** `definePlugin()` with `beforeDial` / `onIncomingCall` / `processMicrophone` hooks
  and a typed API. Built in: call history, contacts, ringtones, call alerts (system notifications
  with Answer / Decline).
- **For your app:** `getPhoneStatus(api)` (one-word state, calls by state, active call, lines),
  friendly events (`call:incoming`, `call:answered`, `registered`, `status:changed`, …) and
  `sipkit:*` window events (`windowEvents: true`).
- **Audio:** browser noise suppression / echo cancellation / voice isolation (`audioProcessing`,
  live), `mute.mode` ('silence' | 'stop' | 'release'), microphone permission without repeated prompts.
  AI noise removal: [`sipkit-noise`](https://www.npmjs.com/package/sipkit-noise).
- **Ringing:** `ringtoneUrl` / `ringbackUrl` with a built-in tone as fallback (offline-safe),
  `ringAllOutputs` to ring on every speaker.
- **Policies:** `disableHangup` hides every way to end or decline a call in the UI while
  `hangup()` keeps working for the host app.
- **Engines:** the orchestrator owns all state; engines only do signalling and media. The SIP.js
  engine is the default; [`sipkit-engine-native`](https://www.npmjs.com/package/sipkit-engine-native)
  adds a native (baresip) engine for desktop shells.

## Events

```ts
softphone.on('call:created', ({ call }) => console.log(call.direction, call.remoteNumber));
softphone.on('call:ended', ({ call }) => console.log(call.disconnectReason, call.disconnectCode));
softphone.on('registration:state', ({ state, reason }) => console.log(state, reason));
const status = softphone.getSnapshot(); // or getPhoneStatus(softphone), below
```

`on()` returns a function that unsubscribes. Every event:

| Event | Payload |
| --- | --- |
| `app:state` | `{ state }`: `loading` \| `ready` \| `started` \| `stopped` \| `error` |
| `registration:state` | `{ state, reason?, code? }`: `idle` \| `connecting` \| `registering` \| `registered` \| `unregistered` \| `failed` |
| `registration:resuming` | `{ calls }`: back after a page reload, rejoining calls |
| `call:created` | `{ call }` |
| `call:updated` | `{ call, previous }`: any change (state, hold, mute, quality…) |
| `call:ended` | `{ call }` |
| `call:resumed` | `{ call }`: a call restored after a page reload |
| `call:dtmf-received` | `{ callId, digit }` |
| `call:quality` | `{ callId, quality }`: MOS, loss, jitter, level |
| `call:video` | `{ callId, hasVideo, cameraOn, remoteVideo }` |
| `cdr` | Call record: direction, number, duration, reason, SIP code, quality |
| `notification` | `{ level, code, title, message?, params? }`: a message for the user |
| `voicemail:updated`, `voicemail:list` | Voicemail counts / list |
| `dnd:changed` | `{ dnd }` |
| `presence:changed` | `{ target, presence?, previous? }` |
| `message:received`, `message:status`, `conversation:read` | Chat |
| `push:changed`, `push:action` | Web Push |
| `log`, `state:changed` | Log lines / every snapshot change (frequent) |

### Friendly events

The moments most UIs are built around, derived from the events above. Use them through
`subscribeFriendlyEvents`, window events, or `useSoftphoneEvents` in `sipkit-react`:

```ts
import { subscribeFriendlyEvents } from 'sipkit-core';

const off = subscribeFriendlyEvents(softphone, (name, detail) => {
  if (name === 'call:incoming') showBanner(detail.call);
});
```

| Event | Payload | When |
| --- | --- | --- |
| `registered` | `{ registration }` | Signed in: calls can be made and received |
| `unregistered` | `{ registration, reason? }` | Signed out, stopped, connection lost |
| `registration:failed` | `{ registration, reason? }` | Wrong password, server unreachable |
| `call:incoming` | `{ call }` | A call is ringing for you |
| `call:outgoing` | `{ call }` | You started a call |
| `call:ringing` | `{ call }` | The other phone is ringing (outgoing) |
| `call:answered` | `{ call }` | The call connected (once; not after hold) |
| `call:held` / `call:unheld` | `{ call }` | Put on / taken off hold |
| `call:muted` / `call:unmuted` | `{ call }` | Mic muted / unmuted |
| `call:missed` | `{ call }` | An incoming call ended without being answered here |
| `call:ended` | `{ call }` | Any call ended (`call.disconnectReason`, `call.disconnectCode`) |
| `calls:changed` | `{ calls, activeCallId }` | The number of live calls changed |
| `status:changed` | `{ status }` | Anything in the phone status changed (see `getPhoneStatus`) |

### Window events

Dispatch every event (core and friendly) on `window` as a `CustomEvent` named `sipkit:<event>`,
so any script or framework can react without a reference to the softphone:

```ts
createSoftphone({ config: { windowEvents: true, /* … */ } });
// or: const off = bridgeEventsToWindow(softphone, { target, prefix, include, exclude });

window.addEventListener('sipkit:call:incoming', (e) => showBanner(e.detail.call));
window.addEventListener('sipkit:call:answered', (e) => openTicket(e.detail.call.remoteNumber));
window.addEventListener('sipkit:call:ended', (e) => closeBanner(e.detail.call.id));
window.addEventListener('sipkit:registered', () => setOnline(true));
window.addEventListener('sipkit:status:changed', (e) => setLight(e.detail.status.state));
```

- `detail` is a plain JSON copy: changing it never touches the softphone.
- `log` and `state:changed` are off unless listed in `include`.
- Turned on in several places, each event still fires once.
- A throwing listener does not break the softphone.
- TypeScript types `e.detail` (`SipkitWindowEventMap`).

### Phone status

```ts
import { getPhoneStatus } from 'sipkit-core';

const { state, ringing, connected, held, activeCall, lines } = getPhoneStatus(softphone);
```

| Field | Meaning |
| --- | --- |
| `state` | `'offline'` \| `'connecting'` \| `'available'` \| `'dnd'` \| `'ringing'` \| `'dialing'` \| `'on-call'` \| `'on-hold'`. An incoming call shows as `ringing` even during another call; `on-hold` when every call is held |
| `registration`, `registered` | Registration state |
| `calls` | All live calls, by line |
| `ringing`, `dialing`, `connected`, `held` | The calls in each state |
| `activeCall`, `activeCallId` | The call the user is working with |
| `onCall`, `muted`, `dnd`, `inConference` | Flags (`muted` is the active call's) |
| `lines` | `{ used, max, free }` |

`phoneStatusOf(snapshot, maxLines)` does the same from a snapshot.

## Entry points

| Import | What it is |
| --- | --- |
| `sipkit-core` | `createSoftphone`, `Softphone`, config schema, types, plugins, SIP.js engine |
| `sipkit-core/remote` | `RemoteSoftphone`, `serveSoftphone()`, `createSharedSoftphone()`: one instance shared across tabs or hosted by a browser extension |
| `sipkit-core/testing` | **Test utilities** (not for production code): `FakeEngine`, `createTestSoftphone()`, the shared engine contract suite (`runEngineContract`), loopback engine, fake push platform, mock voicemail backend |

```ts
import { createTestSoftphone } from 'sipkit-core/testing';

const { softphone, engine } = await createTestSoftphone();
engine.simulateIncomingCall({ remoteNumber: '1002' });
```

## Documentation

Architecture, feature guides and the Asterisk dev setup live in the
[`docs/` folder](https://github.com/aryanhimself/sipkit/tree/main/docs): [events and status](https://github.com/aryanhimself/sipkit/blob/main/docs/events.md),
[audio](https://github.com/aryanhimself/sipkit/blob/main/docs/audio.md), [call alerts](https://github.com/aryanhimself/sipkit/blob/main/docs/call-alerts.md),
[dialing](https://github.com/aryanhimself/sipkit/blob/main/docs/dialing.md), presence, chat, video, push, voicemail, resume, theming…

## Links

- Source, docs and issues: [github.com/aryanhimself/sipkit](https://github.com/aryanhimself/sipkit)
- ⭐ [Star sipkit on GitHub](https://github.com/aryanhimself/sipkit) if it helps you

## License

MIT
