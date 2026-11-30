---
"sipkit-core": minor
"sipkit-ui": minor
---

Agent policies and ringing.

- `disableHangup` (attribute `disable-hangup`): the UI shows no way to end or decline a call (incoming card, call screen, conference, floating window, Esc key, Decline on call alerts). `hangup()` / `reject()` still work for the host app; remote hang-ups still end calls.
- `ringAllOutputs` (attribute `ring-all-outputs`): an incoming call also rings on every other speaker, skipping the default / communications aliases and the default device's group; stops on all of them when the last ringing call stops; asks for the microphone once at start-up so devices are visible; skipped quietly without `setSinkId`.
- `ringtoneUrl` / `ringbackUrl` (attributes `ringtone-url`, `ringback-url`): fall back to the built-in generated tone when empty or when the file cannot be played (logged once per page); follow config changes at runtime.
