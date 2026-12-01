import { Web, type Session, type URI } from 'sip.js';
import { abortableSleep, dtmfRelayBody, withTimeout } from './helpers';

const SIGNALLING_TIMEOUT_MS = 32_000; // SIP Timer F

/** The Web SessionDescriptionHandler of a session, if it has one yet. */
export function webSdh(session: Session): Web.SessionDescriptionHandler | undefined {
  const sdh = session.sessionDescriptionHandler;
  return sdh instanceof Web.SessionDescriptionHandler ? sdh : undefined;
}

/** Hold/resume via re-INVITE with a=sendonly / a=sendrecv (SIP.js `hold` SDH option). */
export async function reinviteHold(session: Session, hold: boolean): Promise<void> {
  const options: Web.SessionDescriptionHandlerOptions = { hold };
  session.sessionDescriptionHandlerOptionsReInvite = options;
  await withTimeout<void>(
    (resolve, reject) => {
      session
        .invite({
          requestDelegate: {
            onAccept: () => resolve(),
            onReject: (response) =>
              reject(new Error(`re-INVITE rejected (${response.message.statusCode ?? '?'})`)),
          },
        })
        .catch(reject);
    },
    SIGNALLING_TIMEOUT_MS,
    'Hold re-INVITE',
  );
}

/**
 * Enable/disable tracks to match hold + mute (media must stop even if the far end ignores sendonly).
 * Mute only silences audio; the camera (video sender) follows hold alone.
 */
export function applyTrackState(session: Session, held: boolean, muted: boolean): void {
  const pc = webSdh(session)?.peerConnection;
  if (!pc) return;
  for (const receiver of pc.getReceivers()) {
    if (receiver.track) receiver.track.enabled = !held;
  }
  for (const sender of pc.getSenders()) {
    if (sender.track) sender.track.enabled = sender.track.kind === 'video' ? !held : !held && !muted;
  }
}

/** Send REFER and resolve once the transferee accepts it (202). */
export function referAndWait(session: Session, referTo: URI | Session): Promise<void> {
  return withTimeout<void>(
    (resolve, reject) => {
      session
        .refer(referTo, {
          requestDelegate: {
            onAccept: () => resolve(),
            onReject: (response) => reject(new Error(`REFER rejected (${response.message.statusCode ?? '?'})`)),
          },
        })
        .catch(reject);
    },
    SIGNALLING_TIMEOUT_MS,
    'REFER',
  );
}

/**
 * Send DTMF. 'rfc2833' uses RTCDTMFSender (in-band RTP events), 'info' uses
 * SIP INFO application/dtmf-relay, 'auto' tries RFC 2833 then falls back to INFO
 * when the remote did not negotiate telephone-event.
 */
/**
 * True when the negotiated SDP lets the browser send RFC 4733 events the far end understands:
 * a telephone-event at the clock rate of the audio codec in use. Browsers only send events at
 * the codec's rate, so Opus (48 kHz) with telephone-event/8000 only (common with Asterisk)
 * means the PBX never sees the keys.
 */
export function rfc4733Usable(sdp: string | undefined): boolean {
  if (!sdp) return true; // unknown: keep the default behaviour
  const remoteSdp = sdp.replace(/\r/g, '');
  const audio = /^m=audio \S+ \S+ ([\d ]+)$/m.exec(remoteSdp);
  if (!audio) return true;
  const first = audio[1]!.trim().split(/\s+/)[0];
  const rate = (pt: string) => new RegExp(`^a=rtpmap:${pt} [^/]+/(\\d+)`, 'm').exec(remoteSdp)?.[1];
  const codecRate = first ? rate(first) : undefined;
  const eventRates = [...remoteSdp.matchAll(/^a=rtpmap:\d+ telephone-event\/(\d+)/gim)].map((m) => m[1]);
  if (!eventRates.length) return false;
  return !codecRate || eventRates.includes(codecRate);
}

export async function sendDtmf(
  session: Session,
  tones: string,
  mode: 'auto' | 'rfc2833' | 'info',
  signal: AbortSignal,
): Promise<void> {
  const remoteSdp = (session as { sessionDescriptionHandler?: { peerConnection?: RTCPeerConnection } }).sessionDescriptionHandler
    ?.peerConnection?.remoteDescription?.sdp;
  // 'auto': SIP INFO when the far end cannot receive RFC 4733 at the codec's clock rate.
  const useRtp = mode === 'rfc2833' || (mode === 'auto' && rfc4733Usable(remoteSdp));
  if (useRtp) {
    const sdh = webSdh(session);
    if (sdh?.sendDtmf(tones, { duration: 100, interToneGap: 70 })) return;
    if (mode === 'rfc2833') throw new Error('RFC 2833 DTMF not available on this call');
  }
  for (const tone of tones) {
    if (tone === ',') {
      await abortableSleep(2000, signal);
      continue;
    }
    await session.info({
      requestOptions: {
        body: { contentDisposition: 'render', contentType: 'application/dtmf-relay', content: dtmfRelayBody(tone) },
      },
    });
    await abortableSleep(100, signal);
  }
}

/** The RTCRtpSender carrying our audio. */
export function audioSender(session: Session): RTCRtpSender | undefined {
  const pc = webSdh(session)?.peerConnection;
  if (!pc) return undefined;
  const senders = pc.getSenders();
  return senders.find((s) => s.track?.kind === 'audio') ?? senders.find((s) => s.track === null);
}

/**
 * Swap the microphone track on a live call (device change, new voice processing settings);
 * also updates SIP.js' local stream so later operations see it.
 */
export async function replaceMicrophoneTrack(session: Session, track: MediaStreamTrack, enabled: boolean): Promise<void> {
  const sdh = webSdh(session);
  const sender = audioSender(session);
  if (!sdh || !sender) {
    track.stop();
    return;
  }
  track.enabled = enabled;
  const local = sdh.localMediaStream;
  const old = local.getAudioTracks()[0];
  // If the sender carries a different track (conference mix), only refresh the local stream.
  if (!sender.track || sender.track === old) await sender.replaceTrack(track);
  if (old) {
    local.removeTrack(old);
    old.stop();
  }
  local.addTrack(track);
}
