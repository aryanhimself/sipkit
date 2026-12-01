---
"sipkit-core": minor
---

- DTMF in `'auto'` mode now uses SIP INFO when the PBX cannot receive RFC 4733 events at the audio codec's clock rate. Asterisk with Opus offers only `telephone-event/8000`, so key presses in IVRs never reached it.
- `getAudioStreams(callId?)`: the local (sent) and remote (heard) audio MediaStreams of a call, for recording and analysis.
