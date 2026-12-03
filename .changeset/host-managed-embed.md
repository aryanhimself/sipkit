---
"sipkit-ui": minor
---

Phones that a host app signs in (CRM and contact-center embeds).

- `layout="embedded"`: the compact screens with no frame, filling the container edge to edge (an iframe or a side panel). `compact` and `full` are unchanged.
- `showLogin={false}` (web component: `show-login="false"`) now shows a Connect screen instead of the dialpad while offline: the connection state, the failure reason and a Connect button. It never asks for a username or password. While an established registration reconnects, the phone stays on screen.
- A live call is never hidden behind the login form or the Connect screen when the transport drops.
- `disabledFeatures: ['sign-out']` hides Sign out in the account menu. Reconnect stays.
- With `settings` disabled, choices saved earlier in Settings (dial prefix, line count, audio processing, mute mode) no longer apply over the host config.
- The floating call window is not offered inside an iframe, where browsers refuse to open it.
