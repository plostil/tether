import { test, expect, type Browser, type Page } from '@playwright/test';

/**
 * Two real devices through a broker on another origin: the page is the static
 * copy on :8092 (the GitHub Pages shape), the broker is on :8091. Each device
 * is its own browser context, so it has its own identity and storage.
 */
const APP = 'http://localhost:8092/tether/app/';
const BROKER = 'localhost:8091';

/** A device that shares a canvas when asked for its screen, picker-free. */
async function device(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.addInitScript(() => {
    const w = window as unknown as { pickers: number };
    w.pickers = 0;
    navigator.mediaDevices.getDisplayMedia = async () => {
      w.pickers++;
      await new Promise((r) => setTimeout(r, 300)); // a person choosing
      const c = document.createElement('canvas');
      c.width = 640;
      c.height = 360;
      const g = c.getContext('2d')!;
      setInterval(() => {
        g.fillStyle = `hsl(${Date.now() % 360} 60% 50%)`;
        g.fillRect(0, 0, 640, 360);
      }, 50);
      return c.captureStream(15);
    };
  });
  return page;
}

async function hostWithBroker(browser: Browser, mode = 'view'): Promise<Page> {
  const host = await device(browser);
  await host.goto(`${APP}#/settings`);
  await host.getByTestId('broker-input').fill(BROKER);
  await host.getByTestId('broker-input').blur();
  await expect(host.getByTestId('broker-input')).toHaveValue(`ws://${BROKER}/signal`);
  await host.goto(`${APP}#/pair/host?mode=${mode}`);
  await host.reload();
  await expect(host.getByTestId('standalone-banner')).toHaveCount(0);
  await expect(host.getByTestId('join-code')).toHaveText(/^[A-Z2-9]{6}$/);
  return host;
}

/** Both paired; `from` agrees to share, and `to` sees it. */
async function expectSharedScreen(host: Page, guest: Page, from: Page, to: Page): Promise<void> {
  await expect(guest.getByTestId('link-pill')).toContainText(/verified/i);
  await expect(host.getByTestId('link-pill')).toContainText(/verified/i);
  await from.getByTestId('share-now').click();
  await expect
    .poll(() => to.getByTestId('remote-video').evaluate((v: HTMLVideoElement) => v.videoWidth))
    .toBeGreaterThanOrEqual(320);
}

test('the QR link alone takes a fresh device to the right page and broker', async ({ browser }) => {
  const host = await hostWithBroker(browser);
  const url = await host.locator('#qr').getAttribute('data-url');
  expect(url).toContain(`${APP}#/pair/join?blob=`);

  const ice: number[] = [];
  const guest = await device(browser);
  guest.on('response', (r) => {
    if (r.request().method() === 'GET' && r.url() === `http://${BROKER}/ice`) ice.push(r.status());
  });
  await guest.goto(url!);
  await expectSharedScreen(host, guest, host, guest);
  expect(ice).toContain(200); // ICE config came from the broker, across origins
});

test('a typed join code resolves on the configured broker', async ({ browser }) => {
  const host = await hostWithBroker(browser);
  const code = await host.getByTestId('join-code').textContent();

  const guest = await device(browser);
  await guest.goto(`${APP}#/settings`);
  await guest.getByTestId('broker-input').fill(BROKER);
  await guest.getByTestId('broker-input').blur();
  await guest.goto(`${APP}#/pair/join`);
  await guest.reload();
  await guest.getByTestId('code-input').fill(code!);
  await guest.getByRole('button', { name: 'Connect' }).click();
  await expectSharedScreen(host, guest, guest, host);
});

test('"Share this screen" streams at once, and opens the picker only once', async ({ browser }) => {
  const host = await hostWithBroker(browser, 'share');
  const url = await host.locator('#qr').getAttribute('data-url');
  const guest = await device(browser);
  await guest.goto(url!);
  await expect
    .poll(() => guest.getByTestId('remote-video').evaluate((v: HTMLVideoElement) => v.videoWidth))
    .toBeGreaterThanOrEqual(320);
  expect(await host.evaluate(() => (window as unknown as { pickers: number }).pickers)).toBe(1);
});
