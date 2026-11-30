# Call alerts

How sipkit gets an incoming call in front of the user when the softphone is not the window they are looking at.

## System notifications

`browserNotificationsPlugin` (sipkit-core) shows an operating system notification for every incoming call while the
user is somewhere else: in another tab, another app, or with the browser minimised. With a service worker the
notification has **Answer** and **Decline** buttons that act on the call directly, like Google Meet or Messenger.
The user does not have to switch to the browser first. Answer brings the softphone window to the front and picks up.
Decline rejects the call (SIP 486 Busy Here) and leaves the user where they are.

The notification closes by itself when the call is answered (from the notification, the app, or another device),
stops ringing, or ends.

### Enable it

```ts
import { browserNotificationsPlugin, createSoftphone } from 'sipkit-core';

const softphone = createSoftphone({
  config: { /* … */ },
  plugins: [
    browserNotificationsPlugin({
      // when: 'unfocused',             // default: tab hidden OR window not focused. 'hidden' | 'always'
      // icon: '/phone-icon.png',
      // format: (call) => ({ title: 'Incoming call', body: call.remoteDisplayName ?? call.remoteNumber }),
      // labels: { answer: 'Answer', decline: 'Decline' },
      // serviceWorker: registration,   // or () => Promise<registration | undefined>
      // serviceWorkerUrl: '/sipkit-push-sw.js', // register this worker if none is found (off by default)
      // serviceWorkerScope: '/',
    }),
  ],
});

// Ask for permission from a click (browsers ignore the prompt without a user gesture).
const alerts = softphone.plugin<BrowserNotificationsApi>('browser-notifications')!;
button.onclick = () => alerts.requestPermission();
```

Plugin API (`softphone.plugin<BrowserNotificationsApi>('browser-notifications')`):

| Member | What it is |
|---|---|
| `supported` | The browser has the Notification API |
| `permission` | `'default'`, `'granted'`, `'denied'` or `'unsupported'` |
| `requestPermission()` | Shows the browser prompt (call it from a click) |
| `actionsSupported` | Notifications get Answer / Decline: a service worker was found and the browser shows buttons (`Notification.maxActions > 0` where the browser reports it) |
| `ready()` | Resolves when the service worker lookup is done, so `actionsSupported` is final |
| `test({ title?, body? })` | Shows a sample call notification now (for a "Send test alert" button). Resolves `false` without permission |

`onlyWhenHidden` still works: `true` means `when: 'hidden'` and `false` means `when: 'always'`.

### The service worker

Buttons on a notification need a service worker: only `ServiceWorkerRegistration.showNotification` accepts `actions`,
and only a worker receives the `notificationclick` event. sipkit-ui ships that worker. It is the same file as for
[push notifications](push.md):

1. Serve `node_modules/sipkit-ui/dist/sipkit-push-sw.js` from your own origin, for example at `/sipkit-push-sw.js`.
   Browsers do not accept a worker from a CDN or another origin. Its scope must include the softphone page. Served from
   the site root, it covers the whole site.
2. Make sure it is registered. If you use push (`push.enabled`), sipkit registers it when the user subscribes.
   Otherwise pass `serviceWorkerUrl: '/sipkit-push-sw.js'` to the plugin, or register it yourself with
   `navigator.serviceWorker.register('/sipkit-push-sw.js')`.

By default the plugin only looks up an existing registration (`navigator.serviceWorker.getRegistration()`). It never
registers a worker unless you give it `serviceWorkerUrl`. Without a worker it falls back to a plain notification. That
notification has no buttons, and clicking it focuses the softphone.

How a click travels (the page side is the plugin, the worker side is `sipkit-push-sw.js`):

1. The page shows the notification with tag `sipkit-ring-<callId>` and
   `data: { sipkit: 'incoming-call', callId, instance, url, remoteNumber, remoteDisplayName? }`.
2. On a click the worker finds the tab that showed it. It matches `data.clientId` if set, then the page URL, then the
   focused or a visible tab. For Answer and a plain click it focuses that tab. For Decline it does not.
3. The worker posts `{ type: 'sipkit:incoming-call-action', action: 'answer' | 'decline' | 'open', callId, instance }`
   to the open tabs. Only the softphone instance that showed the notification acts. It does nothing when the call is no
   longer ringing (for example, answered somewhere else in the meantime).
4. If no tab is left, Answer and a plain click open the page (`data.url`, else the worker's `appUrl`, else its scope).

### Make it stay on screen

- **macOS:** by default Chrome notifications are *banners* that slide away after a few seconds. To keep the call on
  screen until the user acts, like Meet does, open **System Settings → Notifications → Google Chrome** (or your
  browser) and set the notification style to **Alerts**. Also check that **Allow notifications** is on. Chrome itself
  must be allowed to notify, as well as the site.
- **Windows:** **Focus Assist** (Windows 10) or **Do not disturb** (Windows 11) hides notifications. Add the browser
  to the priority list, or turn it off during working hours. In **Settings → System → Notifications**, check that the
  browser is allowed to show notifications and banners.
- **Firefox** shows no buttons on notifications. Clicking the notification opens (focuses) the softphone, and the
  user answers there.
- The site permission must be **Allow** (lock icon in the address bar → Notifications).

### Browser support

| Browser | Notification | Answer / Decline buttons | Notes |
|---|---|---|---|
| Chrome, Edge (desktop) | Yes | Yes (with the service worker) | Stays on screen with `requireInteraction` (macOS: set the style to Alerts) |
| Opera, Brave, other Chromium | Yes | Yes (with the service worker) | Brave may need notifications enabled in its own settings |
| Firefox (desktop) | Yes | No | Click opens the softphone |
| Safari (macOS 13+) | Yes | No | Click opens the softphone. `requireInteraction` is ignored |
| Mobile browsers | Partial | Varies | A tab in the background is often suspended. Use [push notifications](push.md) |

`actionsSupported` tells you at run time whether the buttons will show. Use it to adjust the settings text, for
example "Answer from the notification" versus "Click the notification to answer".

## Floating call window

A small window that stays on top of every app during a call, like a video meeting's
picture-in-picture. It uses the Document Picture-in-Picture API (Chrome and Edge 116+).

| What | How |
|---|---|
| Open it | **Pop out** button (top corner of the call screen) |
| Opens by itself | When you switch tabs during a call (Settings → Calls → **Pop out the call when I switch tabs**, on by default) |
| Shows | Caller, timer, call quality, **Mute**, **Hold**, **Keypad** (DTMF), **Hang up**; the remote video in a video call |
| A second call rings | The window shows it on top with **Answer** / **Decline** |
| Closes | When the last call ends, and when you come back to the tab if it opened by itself |

- It is part of `<Softphone>` (sipkit-ui); turn it off with `<Softphone pictureInPicture={false} />`.
  Other layouts can use `CallPipProvider` / `useCallPip()` and `PipCallView`.
- The window is a separate document: the widget's stylesheets, theme (light / dark) and brand
  tokens are copied into it, and it renders the same React tree through a portal, so state and
  translations stay live.
- **Opening by itself** relies on Chrome's automatic picture-in-picture for pages that use the
  microphone: sipkit registers the Media Session `enterpictureinpicture` action while a call is
  connected. Chrome decides when it fires (tab switch, the page must be capturing audio).
- A ringing call before you have clicked anywhere on the page cannot open the window: browsers
  need a click or the automatic case above. Ringing is covered by the system notification.
- **Firefox and Safari** do not support it: there is no Pop out button and the setting is
  hidden; the call stays in the page.
- **Browser extension**: the popup does not offer it (Chrome closes the popup, and any window it
  opened, on the first click elsewhere). Web pages connected to the extension do get it.
