---
"sipkit-ui": minor
---

Floating call window and call alerts settings.

- Floating call window (Document Picture-in-Picture, Chrome / Edge): Pop out button on the call screen, opens by itself when you switch tabs during a call (Settings → Calls toggle), shows caller, timer, quality, mute / hold / keypad / hang up and the remote video; a second ringing call shows Answer / Decline. `<Softphone pictureInPicture={false}>` turns it off; `CallPipProvider`, `useCallPip`, `PipCallView` exported.
- Settings → Calls → Call alerts: turn on system notifications for incoming calls, send a test alert, and see whether the alert has Answer / Decline buttons.
