/** The single app state shape held by the store. */

import type { DeviceCapabilities } from '@tether/protocol/browser';
import type { LinkFault } from '../broker-client.ts';
import type { LinkState } from '../secure-link.ts';
import type { HandshakeStep, StepStatus } from '../secure-link.ts';
import type { RtcStats } from '../rtc.ts';
import type { Mode } from '../capabilities.ts';

export interface LinkView {
  state: LinkState | 'idle';
  fault: LinkFault | null;
  steps: Partial<Record<HandshakeStep, StepStatus>>;
  peer: { id: string; name: string | null; caps: DeviceCapabilities | null } | null;
  sessionFingerprint: string | null;
}

export interface SessionView {
  kind: Mode | null;
  rtcState: RTCPeerConnectionState | null;
  dtlsState: string | null;
  stats: RtcStats | null;
  /** A decoded frame is on screen (not merely a negotiated track). */
  hasVideo: boolean;
  /** Where the frames come from: WebRTC, or (demo only) straight from the
   *  virtual device in this tab when the network blocks WebRTC. */
  path: 'webrtc' | 'in-tab' | null;
  /** Negotiated, but no network path has connected for a while. */
  stalled: boolean;
  /** The PC's sound on this device: none in the stream, present but muted
   *  (browsers only play sound after a tap), or playing. */
  audio: 'none' | 'muted' | 'on';
  /** Why the offered sound may not play here (audio-route gate), if it may not. */
  audioRefused: string | null;
  /** This device's own screen: not involved, asked for by the peer (waiting for
   *  the user), being captured, streaming, or stopped after streaming. */
  sharing: 'no' | 'asked' | 'starting' | 'live' | 'stopped';
  /** Sharing side: the capture carries this PC's sound. */
  sendingAudio: boolean;
  fault: string | null;
  refused: string | null;
}

export interface AppState {
  config: { demo: boolean; turn: boolean; standalone: boolean };
  online: boolean;
  mode: Mode | null;
  link: LinkView;
  session: SessionView;
  presence: Record<string, boolean>;
}

export const initialState: AppState = {
  config: { demo: false, turn: false, standalone: false },
  online: true,
  mode: null,
  link: { state: 'idle', fault: null, steps: {}, peer: null, sessionFingerprint: null },
  session: { kind: null, rtcState: null, dtlsState: null, stats: null, hasVideo: false, path: null, stalled: false, audio: 'none', audioRefused: null, sharing: 'no', sendingAudio: false, fault: null, refused: null },
  presence: {},
};
