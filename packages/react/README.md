# sipkit-react

React bindings for [`sipkit-core`](https://www.npmjs.com/package/sipkit-core), the embeddable
SIP/WebRTC softphone: a provider plus hooks built on `useSyncExternalStore`. Use it to build your
own phone UI. For a finished widget, see [`sipkit-ui`](https://www.npmjs.com/package/sipkit-ui).

[![GitHub stars](https://img.shields.io/github/stars/aryanhimself/sipkit?style=social)](https://github.com/aryanhimself/sipkit)

⭐ **If sipkit is useful to you, please [star it on GitHub](https://github.com/aryanhimself/sipkit).** It helps others find it.

## Install

```sh
npm install sipkit-react sipkit-core react
```

`react` 18 or 19 is a peer dependency. ESM only.

## Quick start

```tsx
import { createSoftphone } from 'sipkit-core';
import { SoftphoneProvider, useRegistration, useActiveCall, useSoftphone } from 'sipkit-react';

const softphone = createSoftphone({
  config: { websocketUrls: ['wss://pbx.example.com:8089/ws'], username: '1001', password: '…' },
});

function Phone() {
  const api = useSoftphone();
  const { state, isRegistered } = useRegistration();
  const call = useActiveCall();
  return (
    <div>
      <p>Registration: {state}</p>
      {call ? (
        <button onClick={() => api.hangup(call.id)}>Hang up {call.remoteNumber}</button>
      ) : (
        <button disabled={!isRegistered} onClick={() => api.call('1002')}>Call 1002</button>
      )}
    </div>
  );
}

export const App = () => (
  <SoftphoneProvider softphone={softphone}>
    <Phone />
  </SoftphoneProvider>
);
```

`SoftphoneProvider` takes either an existing `softphone` (you own its lifecycle) or
`config` + `factory` (for example `factory={createSoftphone}`; the provider creates, starts and
stops it).

## Hooks

| Hook | Returns |
| --- | --- |
| `useSoftphone()` / `useOptionalSoftphone()` | The `SoftphoneApi` from the provider |
| `useSoftphoneSnapshot(selector, equal?)` | Any slice of the snapshot, re-rendering only when it changes |
| `useRegistration()` | Registration status + `isRegistered` / `isPending` |
| `useCalls()`, `useIncomingCalls()`, `useActiveCall()`, `useCallTimer()` | Calls and timers |
| `useDevices()` | Audio/video devices and selection |
| `useDnd()`, `useVoicemail()`, `useVoicemailList()`, `useVoicemailPlayer()` | DND, MWI, voicemail list and playback |
| `usePresence()`, `usePresenceOf()`, `useChat()`, `useConversation()` | Presence / BLF and SIP MESSAGE chat |
| `useConference()`, `useCallQuality()`, `useCallVideo()`, `usePush()` | Conferences, MOS quality, video streams, Web Push |
| `useSoftphoneEvents({ onIncomingCall, onAnswered, onCallEnded, … })` | Plain callbacks for every call moment; each gets the call and the full status ([docs](https://github.com/aryanhimself/sipkit/blob/main/docs/events.md)) |
| `usePhoneStatus()` | What the phone is doing now: `state` ('available' \| 'ringing' \| 'on-call' \| …), calls by state, active call, mute, lines |
| `useCall(id)` | One call and its controls (answer, decline, hold, mute, DTMF, transfer, hang up), for several calls at once |
| `useSoftphoneEvent(name, handler)`, `usePlugin(id)` | One typed core event, plugin APIs |

## Testing utilities

`sipkit-react/testing` exports **`MockSoftphone` / `createMockSoftphone()`**, a scripted, in-memory
`SoftphoneApi` for demos, Storybook and tests (no PBX, no WebRTC). It is not meant for production
code.

```tsx
import { createMockSoftphone } from 'sipkit-react/testing';

const mock = createMockSoftphone({ username: '1001' });
await mock.start();                 // "registers" in memory
mock.simulateIncomingCall('1002', 'Jane Doe');
```

## Links

- Source, docs and issues: [github.com/aryanhimself/sipkit](https://github.com/aryanhimself/sipkit)
- ⭐ [Star sipkit on GitHub](https://github.com/aryanhimself/sipkit) if it helps you

## License

MIT
