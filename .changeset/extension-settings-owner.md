---
"sipkit-ui": patch
---

A page or the popup connected to the browser extension no longer pushes its own saved settings (dial prefix, voice processing, lines, mute mode) when it opens. The extension keeps them for every window; each origin's saved copy could be older and overwrote newer changes made in another window.
