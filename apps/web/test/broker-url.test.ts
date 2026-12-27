import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brokerApiBase, normalizeBrokerUrl, shareablePageUrl } from '../src/broker-url.ts';
import { encodePairUrl, parsePairBroker, parsePairFragment } from '../src/pairing.ts';

test('a broker address is accepted the way people type it', () => {
  const wss = 'wss://b.example.com/signal';
  for (const typed of [wss, 'https://b.example.com', 'https://b.example.com/', ' b.example.com ', 'b.example.com/signal']) {
    assert.equal(normalizeBrokerUrl(typed), wss, typed);
  }
  assert.equal(normalizeBrokerUrl('localhost:8080'), 'ws://localhost:8080/signal');
  assert.equal(normalizeBrokerUrl('http://192.168.1.5:8080'), 'ws://192.168.1.5:8080/signal');
  assert.equal(normalizeBrokerUrl('wss://x.example/tether/signal'), 'wss://x.example/tether/signal');
  for (const bad of ['', '  ', 'not a url', 'ftp://x', 'javascript://x', 'https://u:p@x.example']) {
    assert.equal(normalizeBrokerUrl(bad), null, bad);
  }
});

test('API calls go to the broker, sub-path included', () => {
  assert.equal(brokerApiBase('wss://b.example.com/signal'), 'https://b.example.com');
  assert.equal(brokerApiBase('ws://localhost:8080/signal'), 'http://localhost:8080');
  assert.equal(brokerApiBase('wss://x.example/tether/signal'), 'https://x.example/tether');
});

const loc = (href: string) => new URL(href);

test('the QR opens the same page: LAN address from localhost, own address otherwise', () => {
  assert.equal(shareablePageUrl(loc('http://localhost:8080/'), '192.168.1.5'), 'http://192.168.1.5:8080/');
  assert.equal(shareablePageUrl(loc('http://localhost:8080/'), undefined), 'http://localhost:8080/');
  assert.equal(shareablePageUrl(loc('https://b.example.com/'), '10.0.0.3'), 'https://b.example.com/');
  assert.equal(shareablePageUrl(loc('https://plostil.github.io/tether/app/index.html'), undefined), 'https://plostil.github.io/tether/app/');
});

test('a pairing link carries the blob, and the broker when it is elsewhere', () => {
  const blob = { id: 'ABC', key: 'a+b/c=' };
  const page = 'https://plostil.github.io/tether/app/';
  const far = encodePairUrl(blob, page, 'wss://b.example.com/signal');
  assert.ok(far.startsWith(`${page}#/pair/join?blob=`));
  const hash = new URL(far).hash;
  assert.deepEqual(parsePairFragment(hash), blob);
  assert.equal(parsePairBroker(hash), 'wss://b.example.com/signal');

  const near = new URL(encodePairUrl(blob, page)).hash;
  assert.deepEqual(parsePairFragment(near), blob);
  assert.equal(parsePairBroker(near), null);
  assert.equal(parsePairBroker('#/settings?broker=wss://evil.example'), null);
});
