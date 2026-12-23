# sipkit-test

## 0.7.2

## 0.7.1

## 0.7.0

## 0.6.0

### Minor Changes

- c86ce65: New package `sipkit-test`: test calls and IVR flows against a real PBX. Scripted calls through sipkit in headless Chromium; checks for answer, outcome and SIP code, audio, silence, tones (and tone pairs), DTMF heard; key presses, WAV / tone playback, recording; timings and quality; YAML/JSON flow files with `${VAR}` expansion; `sipkit-test run` CLI with concurrency, tags and grep; console, JUnit and HTML reports.
