---
"sipkit-core": minor
"sipkit-react": minor
"sipkit-ui": minor
---

Window events: every softphone event as a `CustomEvent` on `window` (`sipkit:<event>`), plus friendly events for building UI: `sipkit:registered`, `sipkit:unregistered`, `sipkit:registration:failed`, `sipkit:call:incoming`, `sipkit:call:outgoing`, `sipkit:call:ringing`, `sipkit:call:answered`, `sipkit:call:held` / `unheld`, `sipkit:call:muted` / `unmuted`, `sipkit:call:missed`, `sipkit:calls:changed`. Turn on with core config `windowEvents: true`, `<Softphone windowEvents>`, `<sipkit-phone window-events>` or `bridgeEventsToWindow(api)`. `detail` is a plain copy; typed via `SipkitWindowEventMap`. See docs/events.md.
