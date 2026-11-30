---
"sipkit-core": minor
"sipkit-ui": minor
---

Incoming-call notifications with Answer and Decline buttons, shown while you are in another app.

- core: `browserNotificationsPlugin` notifies when the window has no focus as well as when the tab is hidden (new `when: 'hidden' | 'unfocused' | 'always'`, default `'unfocused'`; `onlyWhenHidden` still works). With a service worker it shows Answer / Decline buttons (`labels`) that answer the call (and focus the window) or reject it (486) without switching to the browser. Without a worker it falls back to the plain notification. The notification closes when the call is answered elsewhere, stops ringing or ends. New options `serviceWorker`, `serviceWorkerUrl`, `serviceWorkerScope`, and new API `actionsSupported`, `ready()` and `test()` (for a "Send test alert" button).
- ui: `sipkit-push-sw.js` handles clicks on these notifications. It focuses the tab that showed the notification and passes the action to it, or opens the softphone when that tab was closed. Push notifications work as before.

See docs/call-alerts.md.
