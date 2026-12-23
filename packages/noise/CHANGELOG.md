# sipkit-noise

## 0.7.2

## 0.7.1

## 0.7.0

## 0.6.0

## 0.5.0

### Patch Changes

- a6f8f31: Docs: the READMEs now document events in full: every core event, the friendly events, window events and `getPhoneStatus` (sipkit-core); `useSoftphoneEvents` callbacks, `usePhoneStatus` fields and `useCall` for several calls (sipkit-react); the `on…` props and `window-events` attribute (sipkit-ui).

## 0.4.1

### Patch Changes

- a8bd41e: Docs: READMEs cover window events, React `on…` callbacks, `usePhoneStatus`, `useCall`, call alerts, the floating call window, noise removal and mute modes; links to the GitHub repository.

## 0.4.0

## 0.3.0

### Minor Changes

- 13e9b61: New package `sipkit-noise`: AI noise removal for the outgoing microphone in the browser. `noiseSuppression()` is a plugin that routes the microphone through RNNoise (or Speex) in an AudioWorklet via the `processMicrophone` hook, with a live on/off switch for calls in progress (`softphone.plugin('noise-suppression').setEnabled()`), lazy loading of the model on the first call, and automatic fallback to the raw microphone when the browser cannot run it.
