# Tether

Pair two devices over an end-to-end encrypted channel, then watch one device's screen live on the other. The server only passes along sealed messages, so it can't read them.

**[Try the demo](https://plostil.github.io/tether/app/)** in your browser, with no second device needed, or see the [website](https://plostil.github.io/tether/).

<p align="center"><img src="docs/demo.gif" alt="Tether demo: the page pairs with a virtual device over the real Noise handshake and streams its screen live over WebRTC" width="900"></p>

## How it works

1. **Pair:** scan a QR code or type a six-character code. The two devices prove who they are to each other with a Noise handshake.
2. **Check:** both screens show the same fingerprint, so you know nobody is in the middle.
3. **Share:** the screen streams over an encrypted WebRTC connection, directly between the devices when the network allows it.

## Run it

You need Node.js 22.18 or later.

```bash
git clone https://github.com/plostil/tether.git
cd tether
npm install
npm run dev
```

Open <http://localhost:8080> and click **Try the demo**.

## What works today

| Part | Status |
|---|---|
| Browser app: pairing and screen viewing | Works |
| Controlling an iPhone from a PC | Works over USB, with [extra setup](docs/IOS-CONTROL.md) |
| Android and Windows apps | Early scaffolds only |
| Connecting across different networks | Needs a [TURN server](docs/DEPLOY.md) |

Sharing a screen needs a Chromium browser, such as Chrome or Edge, opened through `localhost` or https. An iPhone can watch a screen but can't share its own from the browser.

## More detail

- [Guide](docs/GUIDE.md): pairing real devices, tests and all the limits
- [Architecture](docs/ARCHITECTURE.md) and [specification](docs/SPEC.md)
- [Deployment](docs/DEPLOY.md)

**Built with:** TypeScript, Node.js, WebRTC and the Noise protocol.

I built this with help from Claude, an AI assistant.

## License

[MIT](LICENSE). The HEVC video codec may need separate patent licences; see section 4 of the [specification](docs/SPEC.md).
