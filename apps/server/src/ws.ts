/**
 * Minimal RFC 6455 WebSocket server transport.
 *
 * Deliberately dependency-free so the broker runs on stock Node with no install
 * step. It implements exactly what the signaling protocol needs: the upgrade
 * handshake, masked client->server text frames (with 16/64-bit lengths),
 * server->client text frames, ping/pong, and close. A fragmented text message is
 * reassembled (a proxy may split one); binary frames are not used and ignored.
 *
 * It faces the open internet, so everything a client can grow is bounded:
 * message size, unsent output, sockets per address, and time to register.
 *
 * For production you may swap this for the `ws` package without touching
 * broker.ts — the Connection interface is the seam.
 */

import { createHash } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { ServerMessage } from '@tether/protocol';
import type { Broker, Connection } from './broker.ts';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function acceptKey(clientKey: string): string {
  return createHash('sha1')
    .update(clientKey + WS_GUID)
    .digest('base64');
}

/** Unsent output a client may pile up by not reading, before it is dropped. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

let connSeq = 0;

class WsConnection implements Connection {
  readonly id = `c${++connSeq}`;
  private closed = false;
  private readonly socket: Duplex;

  constructor(socket: Duplex) {
    this.socket = socket;
  }

  send(msg: ServerMessage): void {
    if (this.closed) return;
    this.write(encodeTextFrame(JSON.stringify(msg)));
  }

  ping(): void {
    if (!this.closed) this.write(encodeFrame(0x9, Buffer.alloc(0)));
  }

  /** Drop the socket at once, for a peer that is gone or not reading. */
  terminate(): void {
    this.closed = true;
    this.socket.destroy(); // 'close' tells the broker
  }

  private write(frame: Buffer): void {
    if (this.socket.writableLength > MAX_BUFFERED_BYTES) this.terminate();
    else this.socket.write(frame);
  }

  sendPong(payload: Buffer): void {
    if (this.closed) return;
    this.write(encodeFrame(0xa, payload));
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    this.closed = true;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    try {
      this.socket.write(encodeFrame(0x8, body));
      this.socket.end();
      // A peer that never closes its half must not hold the socket open.
      setTimeout(() => this.socket.destroy(), 2000).unref();
    } catch {
      /* socket already gone */
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }
}

function encodeTextFrame(text: string): Buffer {
  return encodeFrame(0x1, Buffer.from(text, 'utf8'));
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode; // FIN + opcode
  return Buffer.concat([header, payload]);
}

/**
 * Incremental frame decoder for a single connection. Feeds complete text
 * message payloads to onText; answers control frames itself.
 */
class FrameDecoder {
  private buf = Buffer.alloc(0);
  private readonly conn: WsConnection;
  private readonly onText: (text: string) => void;
  private readonly onClose: () => void;
  private readonly maxBytes: number;
  /** Payloads of a fragmented text message so far; null when not in one. */
  private fragments: Buffer[] | null = null;
  private fragmentBytes = 0;

  constructor(conn: WsConnection, maxBytes: number, onText: (text: string) => void, onClose: () => void) {
    this.maxBytes = maxBytes;
    this.conn = conn;
    this.onText = onText;
    this.onClose = onClose;
  }

  private fail(code: number, reason: string): void {
    this.buf = Buffer.alloc(0);
    this.conn.close(code, reason);
    this.onClose();
  }

  push(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk]);
    // Loop while a full frame is available.
    for (;;) {
      if (this.conn.isClosed || this.buf.length < 2) return;
      const b0 = this.buf[0]!;
      const b1 = this.buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (this.buf.length < offset + 2) return;
        len = this.buf.readUInt16BE(offset);
        offset += 2;
      } else if (len === 127) {
        if (this.buf.length < offset + 8) return;
        const big = this.buf.readBigUInt64BE(offset);
        len = Number(big);
        offset += 8;
      }

      // All client->server frames MUST be masked (RFC 6455 §5.1).
      if (!masked) {
        this.fail(1002, 'unmasked client frame');
        return;
      }
      // Judge the declared length before buffering towards it.
      if (len + this.fragmentBytes > this.maxBytes) {
        this.fail(1009, 'message too big');
        return;
      }
      if (this.buf.length < offset + 4 + len) return; // wait for full frame
      const mask = this.buf.subarray(offset, offset + 4);
      offset += 4;
      const payload = Buffer.alloc(len);
      for (let i = 0; i < len; i++) {
        payload[i] = this.buf[offset + i]! ^ mask[i % 4]!;
      }
      this.buf = this.buf.subarray(offset + len);

      switch (opcode) {
        case 0x1: // text
          if (fin) this.onText(payload.toString('utf8'));
          else {
            this.fragments = [payload];
            this.fragmentBytes = len;
          }
          break;
        case 0x0: // continuation
          if (!this.fragments) break;
          // Counting a byte per frame bounds a flood of empty ones too.
          this.fragments.push(payload);
          this.fragmentBytes += len + 1;
          if (fin) {
            const whole = Buffer.concat(this.fragments);
            this.fragments = null;
            this.fragmentBytes = 0;
            this.onText(whole.toString('utf8'));
          }
          break;
        case 0x8: // close
          this.conn.close(1000, '');
          this.onClose();
          return;
        case 0x9: // ping
          this.conn.sendPong(payload);
          break;
        case 0xa: // pong
          break;
        default:
          // 0x2 binary — unused by our protocol.
          break;
      }
    }
  }
}

export interface WebSocketOptions {
  path: string;
  maxMessageBytes: number;
  maxConnections: number;
  maxConnectionsPerIp: number;
  registerTimeoutMs: number;
  heartbeatIntervalMs: number;
  pathOf: (req: IncomingMessage) => string | null;
  ipOf: (req: IncomingMessage) => string;
}

/** Attach WebSocket signaling to an existing HTTP server, wired to the broker. */
export function attachWebSocket(server: Server, broker: Broker, opts: WebSocketOptions): { closeSockets: () => void } {
  const open = new Set<WsConnection>();
  const perIp = new Map<string, number>();

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // First of all: a reset on a socket with no listener would crash the process.
    socket.on('error', () => socket.destroy());
    const refuse = (status: string): void => {
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`, () => socket.destroy());
    };

    if (opts.pathOf(req) !== opts.path) return refuse('404 Not Found');
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string') return refuse('400 Bad Request');
    const ip = opts.ipOf(req);
    if (open.size >= opts.maxConnections) return refuse('503 Service Unavailable');
    if ((perIp.get(ip) ?? 0) >= opts.maxConnectionsPerIp) return refuse('429 Too Many Requests');

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
    );

    const conn = new WsConnection(socket);
    open.add(conn);
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    broker.onConnect(conn);

    const decoder = new FrameDecoder(
      conn,
      opts.maxMessageBytes,
      (text) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          conn.send({ t: 'error', code: 'bad-message', message: 'invalid JSON' });
          return;
        }
        broker.onMessage(conn, parsed);
      },
      () => broker.onDisconnect(conn),
    );

    let lastSeen = Date.now();
    const onData = (chunk: Buffer): void => {
      lastSeen = Date.now();
      broker.touch(conn);
      try {
        decoder.push(chunk);
      } catch (e) {
        console.error('[tether] message failed:', e);
        conn.terminate();
      }
    };

    // Browsers answer pings on their own. This keeps idle sockets alive through
    // proxies, and notices a phone that left without closing: until then its
    // peers would see it as online.
    const heartbeat = setInterval(() => {
      if (Date.now() - lastSeen > opts.heartbeatIntervalMs * 2.5) conn.terminate();
      else conn.ping();
    }, opts.heartbeatIntervalMs);
    const registerTimer = setTimeout(() => {
      if (!broker.isRegistered(conn)) conn.close(1008, 'register first');
    }, opts.registerTimeoutMs);

    socket.on('data', onData);
    socket.on('close', () => {
      clearInterval(heartbeat);
      clearTimeout(registerTimer);
      open.delete(conn);
      const left = (perIp.get(ip) ?? 1) - 1;
      if (left > 0) perIp.set(ip, left);
      else perIp.delete(ip);
      broker.onDisconnect(conn);
    });
    if (head.length) onData(head); // sent together with the upgrade request
  });

  return {
    closeSockets: () => {
      for (const conn of open) conn.close(1001, 'server restarting');
    },
  };
}
