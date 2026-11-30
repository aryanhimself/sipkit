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

## Events and status

### `useSoftphoneEvents`

```tsx
import { useSoftphoneEvents } from 'sipkit-react';

function CallBanner() {
  const [ringing, setRinging] = useState<Call | null>(null);
  useSoftphoneEvents({
    onIncomingCall: (call) => setRinging(call),
    onAnswered: (call) => openTicket(call.remoteNumber),
    onCallEnded: (call, { status }) => {
      if (status.ringing.length === 0) setRinging(null);
      logCall(call);
    },
    onRegistrationFailed: (reg) => toast(`Sign-in failed: ${reg.reason}`),
  });
  …
}
```

| Callback | Arguments | When |
| --- | --- | --- |
| `onRegistered` | `registration` | Signed in |
| `onUnregistered` | `registration` | Signed out, stopped, connection lost |
| `onRegistrationFailed` | `registration` (`reason`, `code`) | Wrong password, server unreachable |
| `onIncomingCall` | `call, { status }` | A call is ringing for you |
| `onOutgoingCall` | `call, { status }` | You started a call |
| `onRinging` | `call, { status }` | The other phone is ringing |
| `onAnswered` | `call, { status }` | The call connected (once; not after hold) |
| `onHold` / `onResume` | `call, { status }` | Put on / taken off hold |
| `onMute` / `onUnmute` | `call, { status }` | Mic muted / unmuted |
| `onMissedCall` | `call, { status }` | An incoming call ended unanswered |
| `onCallEnded` | `call, { status }` | Any call ended (`call.disconnectReason`, `call.disconnectCode`) |
| `onCallsChanged` | `calls, { status }` | The number of live calls changed |
| `onStatusChange` | `status` | Anything in the status changed |
| `onCdr` | `cdr` | A finished call record |
| `onNotification` | `notification` | A message for the user |
| `onMessage` | `message, conversation` | A chat message arrived |
| `onDtmf` | `digit, callId` | A DTMF digit arrived |

- Handlers may change on every render; the hook never resubscribes.
- Every call handler gets the call it is about (`call.id`, `call.line`) and the whole phone
  status, so several calls at once are easy to tell apart.
- For a single core event, `useSoftphoneEvent('call:quality', handler)`.

### `usePhoneStatus`

```tsx
function StatusLight() {
  const { state, ringing, activeCall, muted, lines } = usePhoneStatus();
  return <span data-state={state}>{state} · {lines.used}/{lines.max} lines</span>;
}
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

It re-renders only when one of these changes.

### `useCall`: several calls at once

```tsx
function Calls() {
  const { calls } = usePhoneStatus();
  return calls.map((c) => <CallRow key={c.id} id={c.id} />);
}

function CallRow({ id }: { id: string }) {
  const { call, isActive, activate, answer, decline, toggleHold, toggleMute, hangup, transfer, sendDtmf } = useCall(id);
  if (!call) return null;
  return (
    <div data-active={isActive}>
      Line {call.line}: {call.remoteDisplayName ?? call.remoteNumber} ({call.state})
      {call.state === 'ringing' ? <button onClick={() => answer()}>Answer</button> : <button onClick={toggleHold}>Hold</button>}
      <button onClick={hangup}>Hang up</button>
    </div>
  );
}
```

`useCall(id)` returns `call` (null once it ended), `isActive`, `activate()`, `answer(options?)`,
`decline(statusCode?)`, `hangup()`, `hold(on)`, `toggleHold()`, `mute(on)`, `toggleMute()`,
`sendDtmf(tones)`, `transfer(target)`.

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
