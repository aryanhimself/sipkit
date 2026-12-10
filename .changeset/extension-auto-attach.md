---
"sipkit-core": minor
"sipkit-ui": minor
---

The browser extension now takes over the phone without opt-in.

- `instance.mode` has a new default, `'auto'`: `createSharedSoftphone()` and the `<sipkit-phone>` web component attach to the sipkit extension's instance when the extension runs on the page, so a reload or navigation keeps calls, registration, mute and DND. Without the extension the page runs its own instance, as before, with no handshake wait (the content script marks `<html data-sipkit-extension>`). `'shared'` (extension, else a leader tab) and `'local'` (always this page) are unchanged.
- When the extension is installed but does not take over (site not allowed, no answer), the page logs a `[sipkit]` console warning with the reason. `createSharedSoftphone({ onExtensionFallback })` receives it too.
- `connectExtension({ onUnavailable })` reports why no extension connected; `isExtensionPresent()` and `EXTENSION_PRESENCE_ATTRIBUTE` are exported.
