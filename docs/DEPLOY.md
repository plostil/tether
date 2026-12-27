# Deploying the Tether backend

The backend is two services (SPEC §4):

1. **Signaling broker** — the Node/TypeScript rendezvous server (`apps/server`).
   Zero external deps, state in memory only. Serves `wss://…/signal`,
   `GET /health`, and `GET /ice` (ICE config with ephemeral TURN credentials).
   The Docker image also serves the web app, so one https address is a complete
   Tether: open it on both devices and pair.
2. **TURN/STUN (coturn)** — relay of last resort for the ~5–15% of sessions that
   can't hole-punch. Needs a public IP and an open UDP relay-port range.

Clients need only the broker URL; they fetch STUN/TURN from `/ice`.

## Option 0 — no backend at all (what the public site runs)

The app at https://plostil.github.io/tether/app/ is the plain `apps/web`
bundle served by GitHub Pages (`.github/workflows/pages.yml`, built with
`TETHER_STANDALONE=1`). With no broker to talk to, the page uses an in-tab
loopback transport: the demo's virtual device pairs with the page over the real
Noise_IK handshake and streams over real WebRTC, but nothing outside the tab can
be reached, so **Pair a device** is refused with a note. Any static file host
gets the same behaviour from the normal build (the page probes `config` and
falls back when nothing answers).

To let the hosted app pair real devices, deploy a broker with any option below
and enter its address (`https://…` or `wss://…/signal`) under **Settings →
Advanced → Broker URL** on the hosting device, then reload. The QR code carries
the broker's address, so a device that scans it needs no setup. To join by typed
code, or to see remembered devices come online, set it on that device too.

## Quickest — Render (broker + app, no server to manage)

`render.yaml` is a Blueprint. In the Render dashboard choose **New → Blueprint**,
pick this repository, and apply. Then open the service's `https://…` address on
both devices. This gives you TLS and pairing, but no TURN: devices on networks
that block direct connections still need option A's coturn.

A free instance sleeps when idle, so the first visit afterwards is slow; the
page keeps retrying until it answers.

## Option A — single VM with docker compose (recommended)

Gets you TLS (`wss`) and TURN together. Requires a host with a public IP and a
domain pointed at it.

```bash
cp deploy/.env.example .env      # set BROKER_DOMAIN, TURN_DOMAIN, EXTERNAL_IP, TURN_SECRET
#   TURN_SECRET: openssl rand -hex 32
docker compose up -d
```

Open these on the host firewall / cloud security group:

| Port(s) | Proto | For |
|---|---|---|
| 80, 443 | TCP | Caddy (ACME + `wss` to the broker) |
| 3478 | UDP + TCP | TURN/STUN |
| 5349 | TCP | TURN over TLS (`turns:`) |
| 49160–49200 | UDP | TURN relay range (matches `turnserver.conf`) |

Verify:

```bash
curl https://$BROKER_DOMAIN/health         # {"ok":true,...}
npm run check:live -w apps/server -- https://$BROKER_DOMAIN
```

The live check registers two throwaway devices, fetches `/ice` with a session
token, and relays a message between them. It works against any option here.

Caddy terminates TLS and proxies the WebSocket, so clients use
`wss://$BROKER_DOMAIN/signal`.

## Option B — managed broker (Fly.io) + separate TURN VM

Fly is a clean host for the stateless broker but a poor fit for TURN (UDP relay
range). Deploy the broker with `deploy/fly.toml`, run coturn on a small VM, and
point the broker's `TURN_URIS`/`STUN_URIS` at that VM.

```bash
fly launch --no-deploy --copy-config --dockerfile Dockerfile
fly secrets set TURN_SECRET=$(openssl rand -hex 32)
fly deploy
```

## Security checklist

- **TLS everywhere.** Never ship `ws://` to clients — only `wss://` (Caddy) so
  the signaling channel isn't trivially MITM'd. (End-to-end Noise still protects
  session content, but pairing UX and relay metadata benefit from TLS.)
- **`TURN_SECRET`** is the single shared secret; keep it in `.env`/`fly secrets`,
  never in git. The broker and coturn must use the same value.
- **`/ice` is gated**: callers must register over `/signal` and pass the issued
  token as `Authorization: Bearer <sessionToken>`. Tokens are bound to the live
  WebSocket connection and expire `SESSION_TTL` seconds (default 3600) after its
  last sign of life.
  This stops anonymous TURN abuse; TURN creds are additionally scoped per device.
- **Rotate `TURN_SECRET`** periodically; creds are already short-lived (`TURN_TTL`).
- **`CLIENT_IP_HEADER`** must name the header your reverse proxy puts the
  client's address in, or all clients share one join-code budget and one
  connection allowance. The files here set it: `x-forwarded-for` (last entry) for
  Caddy, `fly-client-ip` for Fly, `cf-connecting-ip` for Render. Leave it unset
  when clients connect directly; otherwise they could forge their address.
- **Limits** (environment variables): `MAX_CONNECTIONS` (2000),
  `MAX_CONNECTIONS_PER_IP` (64), `MAX_MESSAGE_BYTES` (262144), `RELAY_RATE` (50
  messages/s per connection), `REGISTER_TIMEOUT_MS` (10000).
- **Known gap: registration does not prove key possession.** The broker checks
  that a device id matches its public key, not that the client holds the private
  key. Someone who has your public key (anyone who saw your QR code) can register
  as you and knock you offline. They cannot pair as you or read anything: the
  Noise handshake needs the private key. Closing it takes a challenge step in the
  wire protocol.
- coturn is configured to refuse relaying to RFC 1918 / loopback ranges.

## Scaling notes

- The broker keeps only in-memory presence (device id → connection). For
  multi-instance, add a shared pub/sub (e.g. Redis) so `relay`/`watch` route
  across instances, and put instances behind a sticky-less load balancer — the
  relay is connectionless per message. Single instance is fine for early use.
- coturn scales vertically first; add more TURN hosts and list several
  `TURN_URIS` when relay bandwidth becomes the bottleneck.
