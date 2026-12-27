import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { randomBytes } from 'node:crypto';
import { createBrokerServer } from '../src/server.ts';
import { loadConfig, type ServerConfig } from '../src/config.ts';
import { Broker, type Connection } from '../src/broker.ts';
import { generateDeviceKeypair, PROTOCOL_VERSION, type ServerMessage } from '@tether/protocol';

/** What a broker on the open internet has to survive. */

async function withServer(patch: Partial<ServerConfig>, fn: (port: number) => Promise<void>): Promise<void> {
  const { server, closeSockets } = createBrokerServer({ ...loadConfig({}), webRoot: null, ...patch });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  try {
    await fn((server.address() as AddressInfo).port);
  } finally {
    closeSockets();
    server.closeAllConnections();
    await new Promise<void>((res) => server.close(() => res()));
  }
}

/** Send raw bytes and collect what comes back until the server closes (or 1 s). */
function raw(port: number, ...chunks: Array<string | Buffer>): Promise<Buffer> {
  return new Promise((resolve) => {
    const got: Buffer[] = [];
    const s: Socket = connect(port, '127.0.0.1', () => chunks.forEach((c) => s.write(c)));
    const done = () => {
      clearTimeout(t);
      s.destroy();
      resolve(Buffer.concat(got));
    };
    const t = setTimeout(done, 1000);
    s.on('data', (d) => got.push(d));
    s.on('end', done);
    s.on('error', done);
  });
}

const get = (target: string) => `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`;
const upgrade = (target = '/signal', extra = '') =>
  `GET ${target} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
  `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n${extra}\r\n`;

/** A masked client frame (short payloads only). */
function frame(opcode: number, text: string, fin = true): Buffer {
  const body = Buffer.from(text);
  assert.ok(body.length < 126);
  const mask = randomBytes(4);
  return Buffer.concat([
    Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | body.length]),
    mask,
    body.map((b, i) => b ^ mask[i % 4]!),
  ]);
}

test('malformed request targets are answered, not fatal', async () => {
  await withServer({}, async (port) => {
    assert.match((await raw(port, get('//'))).toString(), /^HTTP\/1\.1 400/);
    assert.match((await raw(port, get('/pair-code/%'))).toString(), /^HTTP\/1\.1 404/);
    assert.match((await raw(port, upgrade('//'))).toString(), /^HTTP\/1\.1 404/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
  });
});

test('an oversized message is refused from its declared length', async () => {
  await withServer({}, async (port) => {
    const header = Buffer.alloc(14);
    header[0] = 0x81;
    header[1] = 0xff; // masked, 64-bit length
    header.writeBigUInt64BE(1n << 40n, 2);
    const reply = await raw(port, upgrade(), header);
    assert.ok(reply.includes('message too big'));
  });
});

test('fragments are reassembled, and count together towards the limit', async () => {
  await withServer({ maxMessageBytes: 100 }, async (port) => {
    // The ping even arrives in the same packet as the upgrade request.
    const first = Buffer.concat([Buffer.from(upgrade()), frame(0x1, '{"t":', false)]);
    assert.ok((await raw(port, first, frame(0x0, '"ping"}'))).includes('{"t":"pong"}'));

    const half = 'x'.repeat(60);
    assert.ok((await raw(port, upgrade(), frame(0x1, half, false), frame(0x0, half))).includes('message too big'));
  });
});

test('a socket that never registers is dropped', async () => {
  await withServer({ registerTimeoutMs: 50 }, async (port) => {
    assert.ok((await raw(port, upgrade())).includes('register first'));
  });
});

test('a peer that stops answering pings goes offline; one that answers stays', async () => {
  await withServer({ heartbeatIntervalMs: 60 }, async (port) => {
    const online = async () => ((await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { online: number }).online;
    const register = (kp = generateDeviceKeypair()) =>
      JSON.stringify({
        t: 'register',
        protocolVersion: PROTOCOL_VERSION,
        deviceId: kp.deviceId,
        publicKey: Buffer.from(kp.rawPublicKey).toString('base64'),
        capabilities: {},
      });

    // A real client answers pings by itself.
    const ws = new WebSocket(`ws://127.0.0.1:${port}/signal`);
    ws.addEventListener('open', () => ws.send(register()));
    await new Promise((res) => ws.addEventListener('message', res, { once: true }));

    // This one registers over a raw socket and then goes quiet.
    const s = connect(port, '127.0.0.1');
    s.on('error', () => {});
    s.write(upgrade());
    const body = Buffer.from(register());
    const len = Buffer.alloc(2);
    len.writeUInt16BE(body.length);
    s.write(Buffer.concat([Buffer.from([0x81, 0x80 | 126]), len, Buffer.alloc(4), body]));
    await new Promise((res) => setTimeout(res, 60));
    assert.equal(await online(), 2);

    await new Promise((res) => setTimeout(res, 500));
    assert.equal(await online(), 1);
    assert.equal(ws.readyState, WebSocket.OPEN);
    ws.close();
    s.destroy();
  });
});

test('sockets per address are capped, using the address the proxy reports', async () => {
  await withServer({ maxConnectionsPerIp: 1, clientIpHeader: 'x-forwarded-for' }, async (port) => {
    const from = (ip: string) => raw(port, upgrade('/signal', `X-Forwarded-For: ${ip}\r\n`));
    const [a, b, forged] = await Promise.all([from('10.0.0.1'), from('10.0.0.2'), from('6.6.6.6, 10.0.0.1')]);
    assert.match(b.toString('latin1'), /^HTTP\/1\.1 101/);
    // The same last hop twice: exactly one gets in, whatever the client prepends.
    const statuses = [a, forged].map((r) => r.toString('latin1').slice(9, 12)).sort();
    assert.deepEqual(statuses, ['101', '429']);
  });
});

test('the hosted app may call the API routes from another origin', async () => {
  await withServer({}, async (port) => {
    const base = `http://127.0.0.1:${port}`;
    const pre = await fetch(`${base}/ice`, { method: 'OPTIONS' });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), '*');
    assert.match(pre.headers.get('access-control-allow-headers') ?? '', /authorization/);
    // A refusal is readable too, so the page can explain it.
    assert.equal((await fetch(`${base}/ice`)).headers.get('access-control-allow-origin'), '*');
    assert.equal((await fetch(`${base}/net-info`)).headers.get('access-control-allow-origin'), null);
  });
});

test('/net-info keeps internal addresses private behind a proxy', async () => {
  await withServer({ clientIpHeader: 'x-forwarded-for' }, async (port) => {
    const info = (await (await fetch(`http://127.0.0.1:${port}/net-info`)).json()) as { lanAddresses: string[] };
    assert.deepEqual(info.lanAddresses, []);
  });
});

test('a mistyped limit stops the server instead of switching the limit off', () => {
  assert.throws(() => loadConfig({ MAX_CONNECTIONS: 'lots' }), /MAX_CONNECTIONS/);
});

test('session tokens slide while connected, and die when replaced', () => {
  let now = 0;
  let n = 0;
  const broker = new Broker({ sessionTtlMs: 1000, now: () => now, randomToken: () => `t${++n}` });
  const sent: ServerMessage[] = [];
  const conn: Connection = { id: '1', send: (m) => void sent.push(m), close: () => {} };
  const reg = (kp = generateDeviceKeypair()) => {
    broker.onMessage(conn, {
      t: 'register',
      protocolVersion: PROTOCOL_VERSION,
      deviceId: kp.deviceId,
      publicKey: Buffer.from(kp.rawPublicKey).toString('base64'),
    });
    return kp.deviceId;
  };
  broker.onConnect(conn);
  const first = reg();
  now = 900;
  broker.touch(conn);
  now = 1800;
  assert.equal(broker.validateSession('t1')?.deviceId, first);

  // Registering a second identity on the same socket releases the first.
  reg();
  assert.equal(broker.validateSession('t1'), null);
  assert.equal(broker.isOnline(first), false);
  assert.equal(broker.onlineCount, 1);

  now = 5000; // no sign of life
  assert.equal(broker.validateSession('t2'), null);
});
