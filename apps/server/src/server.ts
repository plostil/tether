/**
 * Broker server factory — builds the HTTP + WebSocket signaling server WITHOUT
 * starting to listen. index.ts wraps this for the CLI; tests and the reference
 * demo use it to spin an ephemeral broker in-process.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { Broker } from './broker.ts';
import { attachWebSocket } from './ws.ts';
import { buildIceConfig } from './turn.ts';
import type { ServerConfig } from './config.ts';
import { PROTOCOL_VERSION } from '@tether/protocol';

/** IPv4 addresses the phone can reach this machine on (for the pairing QR). */
export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  }
  return out;
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/** Serve a file from webRoot; false if the path escapes it or doesn't exist. */
function serveStatic(webRoot: string, pathname: string, res: ServerResponse): boolean {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = resolve(join(webRoot, rel));
  const rootAbs = resolve(webRoot);
  if (file !== rootAbs && !file.startsWith(rootAbs + sep)) return false; // traversal guard
  if (!existsSync(file) || !statSync(file).isFile()) return false;
  res.writeHead(200, {
    'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
    'cache-control': 'no-cache', // file names carry no hash, so always revalidate
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY', // no clickjacking the pairing and share buttons
    'referrer-policy': 'no-referrer',
  });
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
  return true;
}

/** Per-IP token bucket for join-code lookups, so 30 bits of code entropy
 *  cannot be brute-forced within a code's 10-minute lifetime. */
function makeLookupLimiter(perMin = 20): (ip: string) => boolean {
  const buckets = new Map<string, { tokens: number; last: number }>();
  return (ip: string) => {
    const now = Date.now();
    // A bucket idle for a minute is full again, so forgetting it changes nothing.
    if (buckets.size > 10_000) for (const [k, v] of buckets) if (now - v.last > 60_000) buckets.delete(k);
    const b = buckets.get(ip) ?? { tokens: perMin, last: now };
    b.tokens = Math.min(perMin, b.tokens + ((now - b.last) / 60_000) * perMin);
    b.last = now;
    buckets.set(ip, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  };
}

/**
 * The client's address: the socket's own, or what the reverse proxy reports in
 * `config.clientIpHeader`. Without that setting every client behind a proxy
 * would share one address, and so one join-code budget.
 */
export function clientIp(req: IncomingMessage, header: string | null): string {
  const raw = header ? req.headers[header] : undefined;
  const last = (Array.isArray(raw) ? raw.join(',') : raw)?.split(',').pop()?.trim();
  return (last || req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}

/** The request path, or null for a target URL can't parse (`//`, for one). */
export function requestPath(req: IncomingMessage): string | null {
  try {
    return new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    return null;
  }
}

/** Routes the web app calls from another origin (the copy on GitHub Pages). */
function isApiPath(path: string): boolean {
  return path === '/config' || path === '/ice' || path === '/pair-code' || path.startsWith('/pair-code/');
}

export function createBrokerServer(config: ServerConfig): {
  server: Server;
  broker: Broker;
  /** Tell every client to reconnect elsewhere, and drop their sockets. */
  closeSockets: () => void;
} {
  const broker = new Broker({
    heartbeatIntervalMs: config.heartbeatIntervalMs,
    relayRatePerSec: config.relayRatePerSec,
    sessionTtlMs: config.sessionTtlSec * 1000,
  });
  const allowLookup = makeLookupLimiter();

  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    const path = requestPath(req);
    if (path === null) {
      json(res, 400, { error: 'bad-request' });
      return;
    }
    if (isApiPath(path)) {
      // Any origin may call these. Nothing rides on cookies: the gated routes
      // need a bearer token that only a registered client holds.
      res.setHeader('access-control-allow-origin', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-methods': 'GET, POST',
          'access-control-allow-headers': 'authorization',
          'access-control-max-age': '600',
        });
        res.end();
        return;
      }
    }
    if (path === '/config') {
      // Public, non-secret runtime hints for the web client.
      json(res, 200, {
        demo: config.demo,
        signalPath: config.signalPath,
        protocolVersion: PROTOCOL_VERSION,
        turn: config.turnUris.length > 0,
      });
      return;
    }
    if (path === '/health') {
      json(res, 200, { ok: true, online: broker.onlineCount });
      return;
    }
    if (path === '/ice') {
      // Gated: caller must present a session token issued at registration, as
      // `Authorization: Bearer <sessionToken>`. Stops anonymous TURN abuse.
      const auth = req.headers['authorization'];
      const token =
        typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null;
      const session = token ? broker.validateSession(token) : null;
      if (!session) {
        json(res, 401, {
          error: 'unauthorized',
          hint: 'register over /signal, then send Authorization: Bearer <sessionToken>',
        });
        return;
      }
      json(
        res,
        200,
        buildIceConfig({
          stunUris: config.stunUris,
          turnUris: config.turnUris,
          turnSecret: config.turnSecret,
          turnTtlSec: config.turnTtlSec,
          // Scope TURN creds to the device for attribution / per-device limits.
          userId: session.deviceId,
        }),
      );
      return;
    }
    if (path === '/pair-code' && req.method === 'POST') {
      // Host mints a short join code. Requires the Bearer session token from
      // registration, so only a registered device can publish a code.
      const auth = req.headers['authorization'];
      const token =
        typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null;
      const made = token ? broker.createPairCode(token) : null;
      if (!made) {
        json(res, 401, { error: 'unauthorized', hint: 'register over /signal first' });
        return;
      }
      json(res, 200, made);
      return;
    }
    if (path.startsWith('/pair-code/') && req.method === 'GET') {
      if (!allowLookup(clientIp(req, config.clientIpHeader))) {
        json(res, 429, { error: 'rate-limited' });
        return;
      }
      // Codes are plain ASCII, so a percent-escape simply never matches.
      const blob = broker.resolvePairCode(path.slice('/pair-code/'.length));
      if (!blob) {
        json(res, 404, { error: 'not-found', hint: 'code expired, used up, or wrong' });
        return;
      }
      json(res, 200, blob);
      return;
    }
    if (path === '/net-info') {
      // The web client cannot learn its own machine's LAN address; it needs it
      // to build the pairing URL for the phone. Addresses only — no secrets.
      // Behind a proxy they are the host's internal addresses: useless, and not
      // for strangers.
      json(res, 200, { lanAddresses: config.clientIpHeader ? [] : lanAddresses(), port: config.port });
      return;
    }
    if (config.webRoot && (req.method === 'GET' || req.method === 'HEAD')) {
      if (serveStatic(config.webRoot, path, res)) return;
    }
    json(res, 404, { error: 'not found' });
  };

  const server = createServer((req, res) => {
    // One bad request must never take the broker down for everyone else.
    try {
      handle(req, res);
    } catch (e) {
      console.error('[tether] request failed:', e);
      if (res.headersSent) res.destroy();
      else json(res, 500, { error: 'internal' });
    }
  });

  const { closeSockets } = attachWebSocket(server, broker, {
    path: config.signalPath,
    maxMessageBytes: config.maxMessageBytes,
    maxConnections: config.maxConnections,
    maxConnectionsPerIp: config.maxConnectionsPerIp,
    registerTimeoutMs: config.registerTimeoutMs,
    heartbeatIntervalMs: config.heartbeatIntervalMs,
    pathOf: requestPath,
    ipOf: (req) => clientIp(req, config.clientIpHeader),
  });
  return { server, broker, closeSockets };
}
