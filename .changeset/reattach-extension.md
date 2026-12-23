---
"sipkit-core": patch
---

Pages recover by themselves when the browser extension is reloaded, updated, or turned off and on. Before, an open page kept showing "registered" and the old calls while every command failed with `HOST_UNAVAILABLE` until it was reloaded. Now it ends those calls, shows `connecting`, attaches to the new extension instance and signs it in again with the credentials the page gave it. If the extension stays away the registration becomes `failed`. Needs extension 0.7.1 or later to attach without a page reload.
