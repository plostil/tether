/**
 * Broker addresses. The page and its broker can live on different origins (the
 * copy on GitHub Pages with a broker elsewhere), so API calls and pairing links
 * must follow the broker the page is on, not `location`. DOM-free, for tests.
 */

/** Hosts a phone can't resolve, or where plain ws:// is the only option. */
function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127\./.test(hostname);
}

/**
 * What a person types into Settings (or a pairing link carries) → a WebSocket
 * URL, or null if it can't be one. Accepts a bare host or the broker's https://
 * address, and fills in the default `/signal` path.
 */
export function normalizeBrokerUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  let url: URL;
  try {
    url = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    return null;
  }
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  if (!secure && url.protocol !== 'http:' && url.protocol !== 'ws:') return null;
  if (url.username || url.password) return null;
  const scheme = secure && (hasScheme || !isLoopback(url.hostname)) ? 'wss' : 'ws';
  const path = url.pathname === '/' ? '/signal' : url.pathname;
  return `${scheme}://${url.host}${path}`;
}

/** `wss://host/signal` → `https://host`: where /ice and /pair-code live. */
export function brokerApiBase(serverUrl: string): string {
  const url = new URL(serverUrl);
  const dir = url.pathname.replace(/\/[^/]*$/, '');
  return `${url.protocol === 'wss:' ? 'https' : 'http'}://${url.host}${dir}`;
}

/**
 * The address of this page as another device should open it. On `localhost`
 * that is the PC's LAN address; anywhere else the page's own address works.
 */
export function shareablePageUrl(
  loc: { protocol: string; hostname: string; port: string; host: string; pathname: string },
  lanAddress: string | undefined,
): string {
  const path = loc.pathname.replace(/[^/]*$/, '');
  if (isLoopback(loc.hostname) && lanAddress) {
    return `http://${lanAddress}${loc.port ? `:${loc.port}` : ''}${path}`;
  }
  return `${loc.protocol}//${loc.host}${path}`;
}
