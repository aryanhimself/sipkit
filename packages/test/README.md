# sipkit-test

Test calls and IVR flows against a real PBX. `sipkit-test` places real calls through
[`sipkit-core`](https://www.npmjs.com/package/sipkit-core) in headless Chromium, so it uses the
same path as your agents' softphone. It listens to the far end (prompts, silence, tones, DTMF),
talks back (key presses, WAV files, tones), records the call, measures timings and quality, and
writes console, JUnit and HTML reports. Use it from code, from flow files, or in CI.

[![GitHub stars](https://img.shields.io/github/stars/aryanhimself/sipkit?style=social)](https://github.com/aryanhimself/sipkit)

⭐ **If sipkit is useful to you, please [star it on GitHub](https://github.com/aryanhimself/sipkit).** It helps others find it.

## Install

```sh
npm install --save-dev sipkit-test
npx playwright install chromium   # once: the browser the calls run in
```

The PBX needs a WebRTC endpoint (SIP over WSS), the same as for the sipkit softphone.

## Flow files

```yaml
# flows/support.yaml
defaults:
  within: 5s
flows:
  - name: Support menu, option 1
    dial: "700"
    record: true
    steps:
      - answered
      - { audio: { min: 1s } }              # the welcome prompt plays…
      - { silence: { min: 800ms } }         # …and ends
      - { press: "1" }
      - { tone: { frequency: 440, min: 200ms } }
      - { play: prompts/my-account.wav }    # speak into the IVR (relative to this file)
      - { press: { digits: "1234#", gap: 200ms } }
      - { dtmf-heard: "1234" }              # the IVR reads it back as tones
      - hungup                               # the IVR ends the call

  - name: Closed line is busy
    dial: "799"
    steps:
      - { outcome: busy, code: 486 }
```

```sh
SIPKIT_TEST_PASSWORD=… npx sipkit-test run 'flows/**/*.yaml' \
  --server wss://pbx.example.com:8089/ws --user 9001 \
  --junit results/junit.xml --concurrency 2
```

```
✓ Support menu, option 1   answered · answer 182ms · total 9.3s
✓ Closed line is busy       busy (486) · total 171ms

PASSED  2 calls, 2 passed, 0 failed
```

### Steps

| Step | Waits for / does |
| --- | --- |
| `ringing` | 180 / 183 from the far end |
| `answered` | The call is answered |
| `{ outcome: busy, code: 486 }` | The call ends with this outcome (`answered`, `busy`, `rejected`, `no-answer`, `unavailable`, `failed`, `cancelled`) and SIP code |
| `audio` / `{ audio: { min: 1s } }` | Audio is heard for at least `min` (default 300 ms) |
| `silence` / `{ silence: { min: 800ms } }` | The line is quiet for at least `min` (default 800 ms) |
| `{ tone: 440 }` / `{ tone: { frequency: [480, 620], min: 500ms } }` | A steady tone (or tone pair) for at least `min` (default 200 ms) |
| `{ dtmf-heard: "123" }` | These DTMF digits are heard as tones on the line |
| `{ press: "1" }` / `{ press: { digits: "1234#", gap: 200ms } }` | Send DTMF |
| `{ play: file.wav }` / `{ play: { tone: 1000, duration: 500ms } }` / `{ play: { silence: 1s } }` | Speak into the call; waits until it finished |
| `{ wait: 2s }` | Pause |
| `record` / `{ record: path.wav }` | Save what the far end said (16 kHz WAV) |
| `hangup` | Hang up |
| `hungup` / `{ hungup: { within: 30s } }` | The far end hangs up |
| `{ note: "…" }` | A line in the timeline and report |

Every waiting step takes `within` (default 10 s, or the file's `defaults.within`). Flows take
`name`, `dial`, `steps`, and optionally `expect`, `timeout`, `record`, `tags`, `skip`, `within`.
`${VAR}` in any value is read from the environment (numbers, credentials from CI secrets).

### CLI

```
sipkit-test run <files/globs...> [options]
  --server <url>          WebSocket URL of the PBX
  --user <name>           SIP username
  --password <secret>     SIP password (better: env SIPKIT_TEST_PASSWORD)
  --domain <domain>       SIP domain (default: the server's host)
  -c, --concurrency <n>   Calls at the same time (default 1)
  -t, --tags <list>       Only flows with one of these tags; !tag excludes
  -g, --grep <pattern>    Only flows whose name matches
  -o, --out <dir>         Results folder (default ./sipkit-test-results)
  --junit <file>          Also write a JUnit XML report
  --html <file>           HTML report path (default <out>/report.html)
  --headed                Show the browser
  --trace-sip             Log the test browser's SIP traffic
  --insecure              Accept self-signed TLS certificates (dev PBX only)
  --config <file>         YAML/JSON config (default sipkit-test.config.{yaml,yml,json})
```

Exit code 0 when every call passed, 1 when one failed, 2 for a usage or config error.
Environment: `SIPKIT_TEST_SERVER`, `SIPKIT_TEST_USER`, `SIPKIT_TEST_PASSWORD`, `SIPKIT_TEST_DOMAIN`.

## From code

```ts
import { callTester } from 'sipkit-test';

const t = await callTester({ server: 'wss://pbx.example.com:8089/ws', username: '9001', password });

const result = await t.call('700', async (call) => {
  await call.answered({ within: '10s' });
  await call.hearsAudio({ min: '1s' });
  await call.silence({ min: '800ms' });
  await call.press('1');
  await call.hearsTone(440);
  await call.play('prompts/my-account.wav');
  await call.hungUp({ within: '30s' });
}, { record: true });

console.log(result.passed, result.outcome, result.timings, result.quality);
await t.close();
```

- `t.call()` never throws for a failed check: `result.passed`, `result.error` (which step and
  why, e.g. `tone 1000 Hz: no 1000 Hz tone of 200 ms within 3 s`), `result.steps`,
  `result.timeline`.
- Run calls in parallel with `Promise.all` (up to `concurrency`, default 4; one browser page each).
- Works with any test runner (vitest, jest, node:test, Playwright Test).

### Results

| Field | |
| --- | --- |
| `outcome`, `sipCode`, `endedBy` | How the call ended and who ended it |
| `timings` | `ringingMs` (post-dial delay), `answerMs`, `talkMs`, `totalMs` |
| `quality` | `minMos`, `avgMos`, `maxLossPct`, `maxJitterMs`, `audioBothWays` |
| `steps` | Each step: name, passed, time, error |
| `timeline` | States, audio / silence segments, tones and DTMF heard, keys sent, notes |
| `recording` | Path of the WAV, when recorded |

## How it hears and talks

- The far end's audio is analysed in 20 ms frames: level (audio above -45 dBFS, short pauses
  under 300 ms do not end a prompt), Goertzel tone detection and DTMF decoding. Tune with
  `audio: { thresholdDb, hangoverMs, minAudioMs }`.
- Your side sends WAV / MP3 files, tones or silence instead of a microphone (with an inaudible
  noise floor so audio packets always flow, like a real phone).
- Keys are sent as RFC 4733 events when the PBX can receive them at the audio codec's clock rate,
  otherwise as SIP INFO (Asterisk with Opus offers only `telephone-event/8000`). Force it with
  `dtmfMode: 'rfc4733' | 'info'`.
- `hearsDtmf` hears DTMF played as tones. A browser cannot see DTMF sent as RFC 4733 events.
- Checking the *words* of a prompt (speech recognition) is not built in: record the prompt and
  check its length, or compare recordings.

## Try it locally

The sipkit repository's dev PBX (`infra/asterisk`, Docker) has a test IVR on extensions 650-656
(menu with tones, busy, rejected, echo, far-end hang-up, no answer, early media) and
[`examples/test-ivr.yaml`](https://github.com/aryanhimself/sipkit/tree/main/packages/test/examples):

```sh
SIPKIT_TEST_PASSWORD=sipkitdev123 npx sipkit-test run examples/test-ivr.yaml \
  --server wss://localhost:8089/ws --user 1001 --insecure
```

## Links

- Source, docs and issues: [github.com/aryanhimself/sipkit](https://github.com/aryanhimself/sipkit)
- ⭐ [Star sipkit on GitHub](https://github.com/aryanhimself/sipkit) if it helps you

## License

MIT
