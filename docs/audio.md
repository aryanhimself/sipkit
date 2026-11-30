# Audio: noise, echo and microphone permission

How sipkit cleans up your microphone before it goes out on a call, and how it handles the
browser's microphone permission without asking more than once.

## Two levels of noise removal

| | Built-in (core) | AI noise removal (`sipkit-noise`) |
|---|---|---|
| What | The browser's own voice processing | RNNoise neural network in an AudioWorklet |
| Good for | Fans, hum, steady background noise, echo | Barking, traffic, keyboards, nearby voices |
| Cost | Nothing extra | ~127 KB gzip on the first call, ~10 ms delay, a little CPU |
| Default | On | Off until installed and switched on |

Start with the built-in level. Add the plugin when users still complain.

## Built-in voice processing

```ts
createSoftphone({
  config: {
    audioProcessing: {
      noiseSuppression: true, // default
      echoCancellation: true, // default
      autoGainControl: true,  // default
      voiceIsolation: false,  // default; Chrome + macOS Voice Isolation, ignored elsewhere
    },
  },
});
```

- Changes apply **live** on calls in progress: `api.updateConfig({ audioProcessing: { noiseSuppression: false } })`
  captures the mic again with the new settings and swaps the track. No re-INVITE, no prompt.
- The same settings apply when the user switches microphone mid-call.
- In sipkit-ui, **Settings → Audio** has switches for each, saved per account in `localStorage`
  (`sipkit:audio-prefs:<username>`). The user's choice wins over the host default on the next start.
- Turn echo cancellation off only for headsets that do their own.

## AI noise removal

```ts
import { noiseSuppression } from 'sipkit-noise';

createSoftphone({ config, plugins: [noiseSuppression()] });
```

- Lazy: the worklet and wasm load on the first call.
- `api.plugin('noise-suppression').setEnabled(false)` switches it off live (crossfade, no renegotiation).
- When installed, sipkit-ui shows an **AI noise removal** switch in Settings → Audio.
- If it cannot run (no AudioWorklet, wasm blocked by CSP), the call uses the raw mic and a warning is logged.
- Built-in suppression keeps running underneath; that is fine.

See [packages/noise/README.md](../packages/noise/README.md) for asset hosting, CSP and Vite notes.

### Writing your own microphone processor

Any plugin can transform the outgoing mic with `hooks.processMicrophone`:

```ts
definePlugin({
  id: 'my-filter',
  setup: () => ({
    hooks: {
      async processMicrophone(input) {
        const ctx = new AudioContext();
        const dest = ctx.createMediaStreamDestination();
        ctx.createMediaStreamSource(input).connect(/* your nodes */ dest);
        return { stream: dest.stream, dispose: () => void ctx.close() };
      },
    },
  }),
});
```

- Runs for every new call and every microphone switch, in plugin order; each hook gets the
  previous hook's output.
- Return `undefined` to pass the mic through. A throwing hook is skipped, so the call keeps audio.
- The engine stops the input tracks itself and calls `dispose()` once when the call stops using the stream.
- Keep `track.enabled` working on the stream you return: mute toggles it.

## Ringtones

```ts
createSoftphone({
  config: {
    ringtoneUrl: '/sounds/ring.wav', // incoming calls; served by your own server
    ringbackUrl: '/sounds/ringback.wav', // what you hear while an outgoing call rings
    ringAllOutputs: true, // also ring on every other speaker
  },
});
```

Web component: `ringtone-url`, `ringback-url`, `ring-all-outputs`.

- Without a URL, or when the file cannot be played (404, unsupported format), sipkit generates
  its own tone with Web Audio: nothing is downloaded, so it works offline. A failed file is
  logged once and not fetched again on that page.
- sipkit never fetches sounds from anywhere but the URLs you give it.
- The URLs can change at runtime (`updateConfig`); the next ring uses the new file.
- The ringtone plays on the ringer device picked in Settings → Audio (ringtones need the
  `ringtonePlugin`, included by default in the web component).

### Ring on every speaker

With `ringAllOutputs`, an incoming call also rings on every other output device: for example
the laptop speakers while the agent wears a headset, so they hear it away from the desk.

- Every `audiooutput` rings except the `default` / `communications` aliases, the device the
  ringtone already plays on, and devices that belong to the same physical device (`groupId`).
- All of them stop the moment the call is answered, declined, cancelled or hung up. With two
  calls ringing, they keep ringing until the last one stops.
- Browsers hide output devices until the page may use the microphone, so sipkit asks for it once
  at start-up when this option is on (only if the browser has not decided yet), never mid-ring.
- Browsers without `setSinkId` (Safari) ring on the default speaker only, without an error.

## What mute sends

The other party hears nothing in every mode; the modes differ in what leaves the browser.

```ts
createSoftphone({ config: { mute: { mode: 'release' } } }); // 'silence' (default) | 'stop' | 'release'
```

| Mode | Audio packets while muted | Microphone | Unmute |
|---|---|---|---|
| `silence` (default) | Yes, silence (~50 per second) | Open | Instant |
| `stop` | None | Open | Instant |
| `release` | None | **Off**: the browser's mic indicator goes out | Opens the mic again, no prompt once allowed |

- Mute stays a browser-side action in every mode: no SIP message, nothing to set up on the PBX.
  `call.muted`, the mute button, window events and the floating window work the same.
- Users pick it in sipkit-ui **Settings → Audio → When muted** (saved per account; works from
  the extension popup and shared tabs). `api.updateConfig({ mute: { mode } })` applies from the
  next mute.
- Switching microphone or voice processing while muted in `stop` / `release` does not start
  sending: the new settings are picked up on unmute.
- The "No audio" warning ignores a muted call that sends nothing.
- In a local conference, `release` keeps the microphone open for the mix and only stops what this
  call sends (like `stop`).
- **Check your PBX:** Asterisk's PJSIP `rtp_timeout` (off by default, often 30–60 s in hardened
  setups) hangs up calls that send no audio for that long. With it on, a long mute in `stop` or
  `release` ends the call: raise it, or keep `silence`.

## Microphone permission

The browser decides whether to show a prompt; sipkit never asks when the answer is already known.

| `snapshot.devices.microphone` | What sipkit does |
|---|---|
| `granted` | Nothing. Calls start without a prompt. |
| `prompt` | Nothing until the first call (the browser asks then), or until the user clicks **Allow microphone** in Settings. |
| `denied` | Never calls `getUserMedia`. sipkit-ui shows "Microphone blocked" with how to unblock it. |
| `unknown` | The browser has no Permissions API for the mic. The first call asks. |

- The state is read with the Permissions API (no prompt) and follows changes the user makes in
  the site settings.
- `api.requestMicrophone()` prompts only in `prompt` / `unknown`, and concurrent callers share one prompt.
- A call that gets media marks the mic `granted`; a call that fails with a mic error re-reads the state.

### Why a browser may still ask every time

These are browser settings, not something a web page can change:

- **Chrome "Allow this time"**: the grant lasts until the tab closes. Pick "Allow on every visit".
- **Safari**: asks on each visit unless Settings → Websites → Microphone is set to **Allow** for the site.
- **Firefox**: tick **Remember this decision** in the prompt.
- **`file://` pages and plain `http://` hosts** other than localhost: grants are not kept. Serve the page over https.
- **Embedded webviews / in-app browsers**: the host app decides; many ask on every capture.
