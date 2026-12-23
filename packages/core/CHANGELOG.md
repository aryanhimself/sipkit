# sipkit-core

## 0.7.2

### Patch Changes

- a83904c: Pages recover by themselves when the browser extension is reloaded, updated, or turned off and on. Before, an open page kept showing "registered" and the old calls while every command failed with `HOST_UNAVAILABLE` until it was reloaded. Now it ends those calls, shows `connecting`, attaches to the new extension instance and signs it in again with the credentials the page gave it. If the extension stays away the registration becomes `failed`. Needs extension 0.7.1 or later to attach without a page reload.

## 0.7.1

### Patch Changes

- No code changes since 0.7.0. All six packages are released as 0.7.1 because npm was slow to list the 0.7.0 versions and they were thought not to have been published; 0.7.0 and 0.7.1 of each package are identical. (The note shipped inside the 0.7.1 packages wrongly says 0.7.0 of the other packages was never released.)

## 0.7.0

### Minor Changes

- bf3647e: The browser extension now takes over the phone without opt-in.

  - `instance.mode` has a new default, `'auto'`: `createSharedSoftphone()` and the `<sipkit-phone>` web component attach to the sipkit extension's instance when the extension runs on the page, so a reload or navigation keeps calls, registration, mute and DND. Without the extension the page runs its own instance, as before, with no handshake wait (the content script marks `<html data-sipkit-extension>`). `'shared'` (extension, else a leader tab) and `'local'` (always this page) are unchanged.
  - When the extension is installed but does not take over (site not allowed, no answer), the page logs a `[sipkit]` console warning with the reason. `createSharedSoftphone({ onExtensionFallback })` receives it too.
  - `connectExtension({ onUnavailable })` reports why no extension connected; `isExtensionPresent()` and `EXTENSION_PRESENCE_ATTRIBUTE` are exported.

## 0.6.0

### Minor Changes

- c86ce65: - DTMF in `'auto'` mode now uses SIP INFO when the PBX cannot receive RFC 4733 events at the audio codec's clock rate. Asterisk with Opus offers only `telephone-event/8000`, so key presses in IVRs never reached it.
  - `getAudioStreams(callId?)`: the local (sent) and remote (heard) audio MediaStreams of a call, for recording and analysis.

## 0.5.0

### Minor Changes

- a6f8f31: Agent policies and ringing.

  - `disableHangup` (attribute `disable-hangup`): the UI shows no way to end or decline a call (incoming card, call screen, conference, floating window, Esc key, Decline on call alerts). `hangup()` / `reject()` still work for the host app; remote hang-ups still end calls.
  - `ringAllOutputs` (attribute `ring-all-outputs`): an incoming call also rings on every other speaker, skipping the default / communications aliases and the default device's group; stops on all of them when the last ringing call stops; asks for the microphone once at start-up so devices are visible; skipped quietly without `setSinkId`.
  - `ringtoneUrl` / `ringbackUrl` (attributes `ringtone-url`, `ringback-url`): fall back to the built-in generated tone when empty or when the file cannot be played (logged once per page); follow config changes at runtime.

### Patch Changes

- a6f8f31: Docs: the READMEs now document events in full: every core event, the friendly events, window events and `getPhoneStatus` (sipkit-core); `useSoftphoneEvents` callbacks, `usePhoneStatus` fields and `useCall` for several calls (sipkit-react); the `on…` props and `window-events` attribute (sipkit-ui).

## 0.4.1

### Patch Changes

- a8bd41e: Docs: READMEs cover window events, React `on…` callbacks, `usePhoneStatus`, `useCall`, call alerts, the floating call window, noise removal and mute modes; links to the GitHub repository.

## 0.4.0

### Minor Changes

- cbb6f6c: Incoming-call notifications with Answer and Decline buttons, shown while you are in another app.

  - core: `browserNotificationsPlugin` notifies when the window has no focus as well as when the tab is hidden (new `when: 'hidden' | 'unfocused' | 'always'`, default `'unfocused'`; `onlyWhenHidden` still works). With a service worker it shows Answer / Decline buttons (`labels`) that answer the call (and focus the window) or reject it (486) without switching to the browser. Without a worker it falls back to the plain notification. The notification closes when the call is answered elsewhere, stops ringing or ends. New options `serviceWorker`, `serviceWorkerUrl`, `serviceWorkerScope`, and new API `actionsSupported`, `ready()` and `test()` (for a "Send test alert" button).
  - ui: `sipkit-push-sw.js` handles clicks on these notifications. It focuses the tab that showed the notification and passes the action to it, or opens the softphone when that tab was closed. Push notifications work as before.

  See docs/call-alerts.md.

- cbb6f6c: More lines by default, a Lines setting, and a collapsible conference list.

  - core: `maxLines` defaults to 4 (was 2), so you can add up to three more calls and local conferences can hold 4 parties. Remote clients may change it as a preference.
  - ui: Settings → Calls → **Lines** (1–8) and **Conference participants** (Auto: hidden above 3 parties, Always show, Hidden until I open it), saved per account. The conference panel gets a Show / Hide participants button.

- 2a417f5: Mute modes: config `mute.mode` chooses what leaves the browser while a call is muted. `'silence'` (default, as before) sends silent audio; `'stop'` sends no audio packets at all; `'release'` also turns the microphone off (the browser's mic indicator goes out) and turns it back on at unmute. Settings → Audio → **When muted**, saved per account and allowed from remote clients. The "No audio" warning ignores muted calls.
- 2a417f5: Events and status for apps.

  - react: `useSoftphoneEvents({ onIncomingCall, onOutgoingCall, onRinging, onAnswered, onHold, onResume, onMute, onUnmute, onMissedCall, onCallEnded, onCallsChanged, onStatusChange, onRegistered, onUnregistered, onRegistrationFailed, onCdr, onNotification, onMessage, onDtmf })`; every call handler gets the call and the full phone status.
  - react: `usePhoneStatus()` (state 'offline' | 'connecting' | 'available' | 'dnd' | 'ringing' | 'dialing' | 'on-call' | 'on-hold', all live calls by state, active call, mute, lines) and `useCall(id)` (one call's controls, for several calls at once).
  - ui: the same `on…` callbacks as `<Softphone>` props.
  - core: `getPhoneStatus(api)`, `phoneStatusOf(snapshot, maxLines)`, `subscribeFriendlyEvents(api, cb)`, and the `sipkit:status:changed` window event.

- 2a417f5: Window events: every softphone event as a `CustomEvent` on `window` (`sipkit:<event>`), plus friendly events for building UI: `sipkit:registered`, `sipkit:unregistered`, `sipkit:registration:failed`, `sipkit:call:incoming`, `sipkit:call:outgoing`, `sipkit:call:ringing`, `sipkit:call:answered`, `sipkit:call:held` / `unheld`, `sipkit:call:muted` / `unmuted`, `sipkit:call:missed`, `sipkit:calls:changed`. Turn on with core config `windowEvents: true`, `<Softphone windowEvents>`, `<sipkit-phone window-events>` or `bridgeEventsToWindow(api)`. `detail` is a plain copy; typed via `SipkitWindowEventMap`. See docs/events.md.

### Patch Changes

- 07f2ca1: Settings changes now work when the phone runs elsewhere (browser extension, shared leader tab).

  - core: remote clients can change preferences (`audioProcessing`, `techPrefix`, `techPrefixMinDigits`); before, the host dropped everything except login keys, so these switches did nothing from the extension popup or a follower tab. New `pickPreferences()` and `serveSoftphone({ onPreferences })`. A partial `audioProcessing` change keeps the other switches.
  - ui: `<Softphone microphoneHelp={{ blocked, onAllow }}>` for apps where mic access is granted somewhere else (the extension popup opens Options). `MicrophoneAccess` and `VoiceProcessingSettings` are exported.

## 0.3.0

### Minor Changes

- 13e9b61: Noise and echo controls, and no repeated microphone prompts.

  - core: `audioProcessing` config (noise suppression, echo cancellation, automatic gain, voice isolation), applied live to calls in progress and on microphone switches.
  - core: `hooks.processMicrophone` plugin hook to transform the outgoing mic (used by `sipkit-noise`).
  - core: microphone permission is read without prompting (`snapshot.devices.microphone`); `requestMicrophone()` asks only when the browser has not decided, and never calls getUserMedia when the mic is blocked.
  - react: `useDevices()` returns `microphone` and `requestMicrophone`; `MockSoftphone` simulates permission.
  - ui: Settings → Audio gets switches for each filter (saved per account), an AI noise removal switch when `sipkit-noise` is installed, a microphone status row, and a "Microphone blocked" banner with how to unblock instead of another prompt.

## 0.2.1

### Patch Changes

- d479d8b: Detect calls that carry no audio. Quality samples with no RTP packets now report `noAudio`, `mos: 1` and level `poor` (they previously looked "good, MOS 4.4"), the softphone warns once per call with notification `callNoAudio`, and the UI quality indicator shows "No audio".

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
