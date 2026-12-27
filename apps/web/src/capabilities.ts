/**
 * What THIS browser advertises it can do, as a function of the chosen mode.
 * Sent in the `register` message (opaque to the broker) and in the `hello`
 * message over the Noise channel, so the peer can gate a session with
 * negotiateSession() before answering.
 */

import type { DeviceCapabilities, Platform } from '@tether/protocol/browser';

export type Mode = 'view' | 'share' | 'control' | 'iphone' | 'text';

function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  if (/Windows/.test(ua)) return 'windows';
  if (/Mac OS X/.test(ua)) return 'macos';
  return 'linux';
}

export const canShareScreen = typeof navigator.mediaDevices?.getDisplayMedia === 'function' && isSecureContext;

/**
 * Chromium on a desktop can capture sound with the screen: "Also share system
 * audio" (Windows, ChromeOS) or "Share tab audio" in its picker. Safari and
 * Firefox capture video only, and phones cannot share a screen at all.
 */
export const canCaptureAudio =
  canShareScreen && /(Chrome|Edg)\//.test(navigator.userAgent) && !/Android|iPhone|iPad|Mobile/.test(navigator.userAgent);

/** Capability profile for this browser page in a given mode. */
export function browserCapabilities(mode: Mode | null): DeviceCapabilities {
  const platform = detectPlatform();
  // In iPhone mode this PC proxies a USB-attached iPhone: it can be viewed (the
  // MJPEG screen re-shared over WebRTC) and controlled ('wda', input forwarded
  // to the bridge). Otherwise a browser page cannot be controlled (no injection
  // API) and can only be viewed when it can actually capture a screen. That
  // holds in view mode too: the peer may ask, and the user decides.
  const iphone = mode === 'iphone';
  const canShare = canShareScreen && mode !== 'text';
  return {
    platform,
    remoteView: {
      canBeViewed: iphone || canShare,
      canView: true,
      unattended: false,
    },
    remoteControl: { controllableVia: iphone ? 'wda' : 'none', canControlPeer: true },
    audioRouting: {
      // The PC's sound travels with its screen when the browser can capture it.
      canExportMediaAudio: !iphone && canShare && canCaptureAudio,
      canPresentVirtualDevice: false,
      canSplitDuplexLoop: false,
    },
    callHandoff: { method: 'none', canActAsHfpUnit: false },
  };
}

/** The in-page virtual device presents as a Windows PC that can be viewed. */
export const VIRTUAL_DEVICE_CAPS: DeviceCapabilities = {
  platform: 'windows',
  remoteView: { canBeViewed: true, canView: true, unattended: true },
  remoteControl: { controllableVia: 'sendinput', canControlPeer: true },
  audioRouting: {
    canExportMediaAudio: true,
    canPresentVirtualDevice: false,
    canSplitDuplexLoop: false,
  },
  callHandoff: { method: 'none', canActAsHfpUnit: false },
};
