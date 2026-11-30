---
"sipkit-core": minor
"sipkit-react": minor
"sipkit-ui": minor
---

Events and status for apps.

- react: `useSoftphoneEvents({ onIncomingCall, onOutgoingCall, onRinging, onAnswered, onHold, onResume, onMute, onUnmute, onMissedCall, onCallEnded, onCallsChanged, onStatusChange, onRegistered, onUnregistered, onRegistrationFailed, onCdr, onNotification, onMessage, onDtmf })`; every call handler gets the call and the full phone status.
- react: `usePhoneStatus()` (state 'offline' | 'connecting' | 'available' | 'dnd' | 'ringing' | 'dialing' | 'on-call' | 'on-hold', all live calls by state, active call, mute, lines) and `useCall(id)` (one call's controls, for several calls at once).
- ui: the same `on…` callbacks as `<Softphone>` props.
- core: `getPhoneStatus(api)`, `phoneStatusOf(snapshot, maxLines)`, `subscribeFriendlyEvents(api, cb)`, and the `sipkit:status:changed` window event.
