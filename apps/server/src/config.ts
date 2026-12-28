/** Server configuration, read from the environment with safe defaults. */
export interface ServerConfig {
  port: number;
  host: string;
  signalPath: string;
  heartbeatIntervalMs: number;
  relayRatePerSec: number;
  /** How long a session token outlives the last sign of life on its connection. */
  sessionTtlSec: number;
  /** Largest WebSocket message accepted, in bytes. An SDP offer is ~10-20 KB. */
  maxMessageBytes: number;
  /** Open WebSockets allowed in total, and from one client address. */
  maxConnections: number;
  maxConnectionsPerIp: number;
  /** A socket that has not registered within this long is dropped. */
  registerTimeoutMs: number;
  /**
   * Header the reverse proxy puts the client's address in, lower-cased, or null
   * when clients connect directly. Only set it to a header that proxy overwrites
   * or appends to; otherwise clients can forge their address. For a list
   * (x-forwarded-for) the last entry is used: the one the nearest proxy added.
   */
  clientIpHeader: string | null;
  /** ICE servers handed to clients (SPEC §4: ICE + STUN + own TURN). */
  stunUris: string[];
  turnUris: string[];
  /** coturn `use-auth-secret` shared secret for time-limited REST credentials. */
  turnSecret: string | null;
  turnTtlSec: number;
  /** Directory of static files to serve (the built web client), or null. */
  webRoot: string | null;
  /** Tell the web client to auto-start demo mode (TETHER_DEMO=1). */
  demo: boolean;
}

function list(v: string | undefined): string[] {
  return (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** A positive number from the environment; a typo must not disable a limit (NaN). */
function num(name: string, v: string | undefined, fallback: number): number {
  if (v === undefined || v.trim() === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number, got "${v}"`);
  return n;
}

function flag(v: string | undefined): boolean {
  return v === '1' || v?.toLowerCase() === 'true' || v?.toLowerCase() === 'yes';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    port: env.PORT === '0' ? 0 : num('PORT', env.PORT, 8080),
    host: env.HOST ?? '0.0.0.0',
    signalPath: env.SIGNAL_PATH ?? '/signal',
    heartbeatIntervalMs: num('HEARTBEAT_MS', env.HEARTBEAT_MS, 20_000),
    relayRatePerSec: num('RELAY_RATE', env.RELAY_RATE, 50),
    sessionTtlSec: num('SESSION_TTL', env.SESSION_TTL, 3600),
    maxMessageBytes: num('MAX_MESSAGE_BYTES', env.MAX_MESSAGE_BYTES, 256 * 1024),
    maxConnections: num('MAX_CONNECTIONS', env.MAX_CONNECTIONS, 2000),
    maxConnectionsPerIp: num('MAX_CONNECTIONS_PER_IP', env.MAX_CONNECTIONS_PER_IP, 64),
    registerTimeoutMs: num('REGISTER_TIMEOUT_MS', env.REGISTER_TIMEOUT_MS, 10_000),
    clientIpHeader: env.CLIENT_IP_HEADER?.trim().toLowerCase() || null,
    stunUris: list(env.STUN_URIS).length ? list(env.STUN_URIS) : ['stun:stun.l.google.com:19302'],
    turnUris: list(env.TURN_URIS),
    turnSecret: env.TURN_SECRET ?? null,
    turnTtlSec: num('TURN_TTL', env.TURN_TTL, 3600),
    webRoot: env.WEB_ROOT || null,
    demo: flag(env.TETHER_DEMO),
  };
}
