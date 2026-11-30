# Events and status

Three ways to react to the phone, all built on the same events:

- **React**: `useSoftphoneEvents({ onIncomingCall, onAnswered, … })`, `<Softphone onIncomingCall={…}>`,
  `usePhoneStatus()`, `useCall(id)` (below).
- **Window events**: `sipkit:*` `CustomEvent`s on `window`, for any framework or plain JS.
- **Core**: `softphone.on(...)`, `subscribeFriendlyEvents(api, cb)`, `getPhoneStatus(api)`.

## React

```tsx
import { useSoftphoneEvents, usePhoneStatus, useCall } from 'sipkit-react';

useSoftphoneEvents({
  onIncomingCall: (call) => showBanner(call),
  onAnswered: (call) => openTicket(call.remoteNumber),
  onCallEnded: (call, { status }) => status.calls.length === 0 && closeBanner(),
  onStatusChange: (status) => setPresence(status.state),
});

// Or straight on the widget:
<Softphone onIncomingCall={(call) => showBanner(call)} onCallEnded={(call) => closeBanner(call.id)} />;
```

| Callback | Arguments |
|---|---|
| `onRegistered` / `onUnregistered` / `onRegistrationFailed` | `registration` (`state`, `reason`, `code`) |
| `onIncomingCall`, `onOutgoingCall`, `onRinging`, `onAnswered` | `call`, `{ status }` |
| `onHold`, `onResume`, `onMute`, `onUnmute` | `call`, `{ status }` |
| `onMissedCall`, `onCallEnded` | `call`, `{ status }` |
| `onCallsChanged` | `calls` (all live calls), `{ status }` |
| `onStatusChange` | `status` |
| `onCdr`, `onNotification`, `onMessage`, `onDtmf` | call record / notification / chat message / digit |

Handlers can change on every render; the hook never resubscribes. Every call handler gets the
call it is about (`call.id`, `call.line`) and the whole phone at that moment, so several calls at
once are easy to tell apart.

### Current status

```tsx
const { state, registered, ringing, connected, held, activeCall, muted, lines } = usePhoneStatus();
// state: 'offline' | 'connecting' | 'available' | 'dnd' | 'ringing' | 'dialing' | 'on-call' | 'on-hold'
```

| Field | Meaning |
|---|---|
| `state` | One word for a status light. Ringing (an incoming call waits) wins over on-call; `on-hold` when every call is held |
| `calls` | All live calls, by line |
| `ringing` / `dialing` / `connected` / `held` | The calls in each state |
| `activeCall`, `activeCallId` | The call the user works with |
| `onCall`, `muted`, `dnd`, `inConference` | Flags |
| `lines` | `{ used, max, free }` |

It re-renders only when one of these changes. Outside React: `getPhoneStatus(api)`, or the
`sipkit:status:changed` window event.

### Several calls

```tsx
function CallRows() {
  const { calls } = usePhoneStatus();
  return calls.map((c) => <CallRow key={c.id} id={c.id} />);
}

function CallRow({ id }: { id: string }) {
  const { call, isActive, activate, answer, decline, toggleHold, toggleMute, hangup, transfer, sendDtmf } = useCall(id);
  if (!call) return null;
  …
}
```

Other hooks: `useCalls()`, `useIncomingCalls()`, `useActiveCall()`, `useRegistration()`,
`useConference()`, `useCallTimer(call)`, `useSoftphoneEvent(name, handler)` (one core event).

# Window events

Every softphone event can be dispatched on `window` as a DOM `CustomEvent`, so any part of the
page (a CRM header, a status light, an analytics script, another framework) can react without
holding a reference to the softphone.

```js
window.addEventListener('sipkit:call:incoming', (e) => showBanner(e.detail.call));
window.addEventListener('sipkit:call:answered', (e) => openTicket(e.detail.call.remoteNumber));
window.addEventListener('sipkit:call:ended', (e) => closeBanner(e.detail.call.id));
window.addEventListener('sipkit:registered', () => setStatus('online'));
```

## Turning it on

| Where | How |
|---|---|
| sipkit-core | `createSoftphone({ config: { windowEvents: true } })` (can be switched with `updateConfig`) |
| sipkit-ui | `<Softphone windowEvents />` (works with any softphone: local, shared tab, extension, mock) |
| Web component | `<sipkit-phone window-events>` |
| Anything else | `bridgeEventsToWindow(api, options)` → returns a function that stops it |

Turning it on in several places is fine: each event is dispatched once, and it keeps going until
every place has turned it off.

## Friendly events

The moments most UIs are built around.

| Event | `detail` | When |
|---|---|---|
| `sipkit:registered` | `{ registration }` | Signed in: calls can be made and received |
| `sipkit:unregistered` | `{ registration, reason? }` | Signed out, stopped, connection lost |
| `sipkit:registration:failed` | `{ registration, reason? }` | Wrong password, server unreachable |
| `sipkit:call:incoming` | `{ call }` | A call is ringing for you |
| `sipkit:call:outgoing` | `{ call }` | You started a call |
| `sipkit:call:ringing` | `{ call }` | The other phone is ringing (outgoing) |
| `sipkit:call:answered` | `{ call }` | The call connected (once; not after hold) |
| `sipkit:call:held` / `sipkit:call:unheld` | `{ call }` | Put on / taken off hold |
| `sipkit:call:muted` / `sipkit:call:unmuted` | `{ call }` | Mic muted / unmuted |
| `sipkit:call:missed` | `{ call }` | An incoming call ended without being answered here |
| `sipkit:call:ended` | `{ call }` | Any call ended (`call.disconnectReason`, `call.disconnectCode`) |
| `sipkit:calls:changed` | `{ calls, activeCallId }` | The number of live calls changed (show / hide "on a call") |
| `sipkit:status:changed` | `{ status }` | Anything in the phone status changed (see Current status) |

## All core events

Every event of `softphone.on(...)` is forwarded under the same name with the `sipkit:` prefix:
`app:state`, `registration:state`, `registration:resuming`, `call:created`, `call:updated`
(`{ call, previous }`), `call:ended`, `call:resumed` (after a page reload), `call:dtmf-received`,
`call:quality`, `call:video`, `cdr` (call record), `notification`, `voicemail:updated`,
`voicemail:list`, `dnd:changed`, `presence:changed`, `message:received`, `message:status`,
`conversation:read`, `push:changed`, `push:action`.

`log` and `state:changed` fire very often and are off unless asked for:

```ts
bridgeEventsToWindow(api, { include: ['state:changed'] });
```

## Options

```ts
bridgeEventsToWindow(api, {
  target: document.getElementById('crm')!, // default: window
  prefix: 'pbx:',                          // default: 'sipkit:'
  include: ['log', 'state:changed'],       // opt-in noisy events
  exclude: ['call:quality'],               // skip events you never use
});
```

## Notes

- `detail` is a plain JSON copy. Keep it, change it or send it to a server: the softphone's own
  state is not affected.
- A listener that throws does not break the softphone or the other listeners.
- TypeScript: with `sipkit-core` imported, `window.addEventListener('sipkit:call:incoming', (e) => …)`
  types `e.detail` (`SipkitWindowEventMap`).
- The web component also dispatches its own element events (`sipkit:ready`, `sipkit:registration`,
  `sipkit:call`, `sipkit:cdr`, `sipkit:notification`, `sipkit:error`) on the element; those bubble
  and are unchanged.
