# sipkit-react

## 0.7.2

### Patch Changes

- Updated dependencies [a83904c]
  - sipkit-core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies
  - sipkit-core@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [bf3647e]
  - sipkit-core@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies [c86ce65]
  - sipkit-core@0.6.0

## 0.5.0

### Patch Changes

- a6f8f31: Docs: the READMEs now document events in full: every core event, the friendly events, window events and `getPhoneStatus` (sipkit-core); `useSoftphoneEvents` callbacks, `usePhoneStatus` fields and `useCall` for several calls (sipkit-react); the `on…` props and `window-events` attribute (sipkit-ui).
- Updated dependencies [a6f8f31]
- Updated dependencies [a6f8f31]
  - sipkit-core@0.5.0

## 0.4.1

### Patch Changes

- a8bd41e: Docs: READMEs cover window events, React `on…` callbacks, `usePhoneStatus`, `useCall`, call alerts, the floating call window, noise removal and mute modes; links to the GitHub repository.
- Updated dependencies [a8bd41e]
  - sipkit-core@0.4.1

## 0.4.0

### Minor Changes

- 2a417f5: Events and status for apps.

  - react: `useSoftphoneEvents({ onIncomingCall, onOutgoingCall, onRinging, onAnswered, onHold, onResume, onMute, onUnmute, onMissedCall, onCallEnded, onCallsChanged, onStatusChange, onRegistered, onUnregistered, onRegistrationFailed, onCdr, onNotification, onMessage, onDtmf })`; every call handler gets the call and the full phone status.
  - react: `usePhoneStatus()` (state 'offline' | 'connecting' | 'available' | 'dnd' | 'ringing' | 'dialing' | 'on-call' | 'on-hold', all live calls by state, active call, mute, lines) and `useCall(id)` (one call's controls, for several calls at once).
  - ui: the same `on…` callbacks as `<Softphone>` props.
  - core: `getPhoneStatus(api)`, `phoneStatusOf(snapshot, maxLines)`, `subscribeFriendlyEvents(api, cb)`, and the `sipkit:status:changed` window event.

- 2a417f5: Window events: every softphone event as a `CustomEvent` on `window` (`sipkit:<event>`), plus friendly events for building UI: `sipkit:registered`, `sipkit:unregistered`, `sipkit:registration:failed`, `sipkit:call:incoming`, `sipkit:call:outgoing`, `sipkit:call:ringing`, `sipkit:call:answered`, `sipkit:call:held` / `unheld`, `sipkit:call:muted` / `unmuted`, `sipkit:call:missed`, `sipkit:calls:changed`. Turn on with core config `windowEvents: true`, `<Softphone windowEvents>`, `<sipkit-phone window-events>` or `bridgeEventsToWindow(api)`. `detail` is a plain copy; typed via `SipkitWindowEventMap`. See docs/events.md.

### Patch Changes

- Updated dependencies [cbb6f6c]
- Updated dependencies [cbb6f6c]
- Updated dependencies [2a417f5]
- Updated dependencies [2a417f5]
- Updated dependencies [07f2ca1]
- Updated dependencies [2a417f5]
  - sipkit-core@0.4.0

## 0.3.0

### Minor Changes

- 13e9b61: Noise and echo controls, and no repeated microphone prompts.

  - core: `audioProcessing` config (noise suppression, echo cancellation, automatic gain, voice isolation), applied live to calls in progress and on microphone switches.
  - core: `hooks.processMicrophone` plugin hook to transform the outgoing mic (used by `sipkit-noise`).
  - core: microphone permission is read without prompting (`snapshot.devices.microphone`); `requestMicrophone()` asks only when the browser has not decided, and never calls getUserMedia when the mic is blocked.
  - react: `useDevices()` returns `microphone` and `requestMicrophone`; `MockSoftphone` simulates permission.
  - ui: Settings → Audio gets switches for each filter (saved per account), an AI noise removal switch when `sipkit-noise` is installed, a microphone status row, and a "Microphone blocked" banner with how to unblock instead of another prompt.

### Patch Changes

- Updated dependencies [13e9b61]
  - sipkit-core@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies [d479d8b]
  - sipkit-core@0.2.1

## 0.2.0

### Minor Changes

- 136def4: Dial prefix, dialer autocomplete and an accessibility pass.

  - core: new `techPrefixMinDigits` to skip the dial prefix for short internal extensions.
  - core: the prefix is now added even when the number already starts with it (prefix `9` + `98…` mobiles were dialled without it).
  - core: an outgoing call that fails to get the microphone now ends with reason `media-error` instead of `failed`.
  - react: `MockSoftphone.simulateCallFailure(reason, code?)` for tests and demos.
  - ui: Settings → Dialing sets the prefix, saved per account; the dialer shows "Dials as …".
  - ui: the dialer suggests numbers from call history and contacts (ARIA combobox).
  - ui: failed calls explain why ("Number not reachable (404)", "Microphone blocked") with Call again; history rows show the reason.
  - ui: screen-reader announcements for call and registration changes, focus management for dialogs and incoming calls, keyboard patterns for tabs and radios, reduced-motion support, larger touch targets, and decorative icons hidden from assistive tech.
  - ui: toasts moved to the bottom so they no longer cover the number field.

### Patch Changes

- Updated dependencies [136def4]
  - sipkit-core@0.2.0
