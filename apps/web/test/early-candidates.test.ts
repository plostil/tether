import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { VIRTUAL_DEVICE_CAPS } from '../src/capabilities.ts';

// rtc.ts uses parameter properties, which Node's type stripping can't run.
const out = await build({
  entryPoints: [fileURLToPath(new URL('../src/rtc.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
});
const { ScreenShareSink } = (await import(
  `data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.contents).toString('base64')}`
)) as typeof import('../src/rtc.ts');

/**
 * The offer waits for ICE servers from the broker while the sender's candidates
 * already arrive. Dropping them leaves the receiver without a route back, which
 * a LAN forgives and the internet does not.
 */
test('candidates that arrive before their offer is handled are kept', async () => {
  const added: string[] = [];
  class FakePc {
    connectionState = 'new';
    async setRemoteDescription() {}
    async createAnswer() {
      return { type: 'answer', sdp: 'a' };
    }
    async setLocalDescription() {}
    async addIceCandidate(c: { candidate: string }) {
      added.push(c.candidate);
    }
    close() {}
  }
  (globalThis as Record<string, unknown>).RTCPeerConnection = FakePc;

  const sink = new ScreenShareSink(() => {}, () => {}, () => {});
  const cand = (sessionId: string, candidate: string) =>
    sink.handle({ t: 'ice-candidate', sessionId, candidate: JSON.stringify({ candidate }) });
  await cand('s1', 'early');
  await cand('other', 'stray');
  await sink.handleOffer(
    { t: 'session-offer', sessionId: 's1', subsystem: 'remote-view', tracks: [], sdp: 'o' },
    [],
    { localCaps: VIRTUAL_DEVICE_CAPS, peerCaps: VIRTUAL_DEVICE_CAPS, localId: 'a', peerId: 'b' },
  );
  await cand('s1', 'late');
  assert.deepEqual(added, ['early', 'late']);
});
