---
"sipkit-core": minor
"sipkit-ui": minor
---

Mute modes: config `mute.mode` chooses what leaves the browser while a call is muted. `'silence'` (default, as before) sends silent audio; `'stop'` sends no audio packets at all; `'release'` also turns the microphone off (the browser's mic indicator goes out) and turns it back on at unmute. Settings → Audio → **When muted**, saved per account and allowed from remote clients. The "No audio" warning ignores muted calls.
