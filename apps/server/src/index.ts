/**
 * Tether rendezvous + signaling server entrypoint.
 *
 *   GET  /health            -> { ok, online }
 *   GET  /ice               -> ICE config (STUN + time-limited TURN creds)
 *   GET  /net-info          -> this machine's LAN addresses (for the pairing QR)
 *   GET  /*                 -> the built web client, when apps/web/dist exists
 *   WS   /signal            -> the broker (register / relay / watch)
 *
 * Run: `npm run dev -w apps/server`  (Node >= 22 for native TS; the server
 * implements its own WS transport, so it has no runtime dependencies).
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.ts';
import { createBrokerServer, lanAddresses } from './server.ts';

const config = loadConfig();

// Serve the web client by default when it has been built (npm run build:web).
if (!config.webRoot) {
  const dist = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'dist');
  if (existsSync(join(dist, 'index.html'))) config.webRoot = dist;
}

const { server, closeSockets } = createBrokerServer(config);

server.listen(config.port, config.host, () => {
  console.log(
    `[tether] signaling on ws://${config.host}:${config.port}${config.signalPath} ` +
      `(health: /health, ice: /ice)`,
  );
  if (config.webRoot) {
    console.log(`[tether] web client: http://localhost:${config.port} (open this on the PC)`);
    for (const addr of lanAddresses()) {
      console.log(`[tether]             http://${addr}:${config.port} (reachable from the phone's Wi-Fi)`);
    }
  } else {
    console.log('[tether] web client not built — run `npm run build:web` to serve it here');
  }
  if (config.demo) {
    console.log('[tether] demo mode: on (TETHER_DEMO=1) — the web client pairs with an in-page virtual device');
  }
  if (!config.turnUris.length) {
    console.log('[tether] no TURN configured — internet-relayed sessions will fail (SPEC §4); LAN is fine. Set TURN_URIS + TURN_SECRET.');
  }
});

// Containers run this as PID 1, where an unhandled SIGTERM is ignored and every
// deploy would wait for the kill timeout. Clients see 1001 and reconnect.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, () => {
    console.log(`[tether] ${sig}: closing connections`);
    server.close(() => process.exit(0));
    closeSockets();
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
