import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseTailscaleOrigin, detectTailscaleOrigin, tailscaleDiscovery,
  tailscaleOriginsFromJson, tailscaleOriginsFromText } from '../lib/mobile-access/tailscale.mjs';

// Captured from a real `tailscale funnel status` on a machine that publishes the
// gateway on 443 and an unrelated service on 8443.
const FUNNEL_JSON = JSON.stringify({
  TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } },
  Web: {
    'matebook.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3446' } } },
    'matebook.tail1234.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8765' } } },
  },
  AllowFunnel: { 'matebook.tail1234.ts.net:443': true, 'matebook.tail1234.ts.net:8443': true },
  Foreground: { abc123: { Web: { 'matebook.tail1234.ts.net:10000': { Handlers: { '/': { Proxy: 'http://127.0.0.1:24965' } } } } } },
});
const FUNNEL_TEXT = `# Funnel on:
#     - https://matebook.tail1234.ts.net
#     - https://matebook.tail1234.ts.net:8443

https://matebook.tail1234.ts.net (Funnel on)
|-- / proxy http://127.0.0.1:3446

https://matebook.tail1234.ts.net:8443 (Funnel on)
|-- / proxy http://127.0.0.1:8765
`;
const RUNNING = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'matebook.tail1234.ts.net.' } });

test('the published address whose proxy lands on the gateway port wins', () => {
  assert.equal(chooseTailscaleOrigin({ status: RUNNING, funnel: FUNNEL_JSON }, 3446), 'https://matebook.tail1234.ts.net');
  assert.equal(chooseTailscaleOrigin({ status: RUNNING, serve: FUNNEL_JSON }, 3446), 'https://matebook.tail1234.ts.net');
  assert.equal(chooseTailscaleOrigin({ status: RUNNING, funnel: FUNNEL_JSON }, 8765), 'https://matebook.tail1234.ts.net:8443');
  assert.equal(chooseTailscaleOrigin({ status: RUNNING, funnel: FUNNEL_JSON }, 9999), '', 'another service is not our entry');
});

test('older text output is read with the same rule', () => {
  assert.deepEqual(tailscaleOriginsFromText(FUNNEL_TEXT), [
    { origin: 'https://matebook.tail1234.ts.net', proxies: [3446] },
    { origin: 'https://matebook.tail1234.ts.net:8443', proxies: [8765] },
  ]);
  assert.equal(chooseTailscaleOrigin({ status: RUNNING, funnel: FUNNEL_TEXT }, 3446), 'https://matebook.tail1234.ts.net');
  assert.equal(chooseTailscaleOrigin({ status: RUNNING, serve: FUNNEL_TEXT }, 3446), 'https://matebook.tail1234.ts.net');
  // A name without proxy information stays usable: nothing contradicts it.
  assert.equal(chooseTailscaleOrigin({ text: '' , serve: 'https://node.tail9999.ts.net\n' }, 3446), 'https://node.tail9999.ts.net');
});

test('an offline daemon or an unrelated host never becomes the recommended entry', () => {
  for (const state of ['Stopped', 'NoState', 'NeedsLogin']) {
    assert.equal(chooseTailscaleOrigin({ status: JSON.stringify({ BackendState: state }), funnel: FUNNEL_JSON }, 3446), '');
  }
  assert.equal(chooseTailscaleOrigin({ funnel: JSON.stringify({ Web: { 'example.com:443': { Handlers: {} } } }) }, 3446), '');
  assert.equal(chooseTailscaleOrigin({}, 3446), '');
  assert.equal(chooseTailscaleOrigin({ funnel: 'not json at all' }, 3446), '');
  assert.deepEqual(tailscaleOriginsFromJson('nonsense'), []);
  // `Foreground` is a temporary session for another process and is ignored.
  assert.equal(chooseTailscaleOrigin({ funnel: FUNNEL_JSON }, 24965), '');
});

test('detection reads the CLI without ever rejecting', async () => {
  const seen = [];
  const run = async args => {
    seen.push(args.join(' '));
    if (args[0] === 'status') return RUNNING;
    if (args.join(' ').endsWith('--json')) return FUNNEL_JSON;
    return '';
  };
  assert.equal(await detectTailscaleOrigin({ run, port: 3446 }), 'https://matebook.tail1234.ts.net');
  assert.deepEqual(seen, ['status --json', 'serve status --json', 'funnel status --json']);
  assert.equal(await detectTailscaleOrigin({ run: () => { throw new Error('spawn EPERM'); }, port: 3446 }), '');
  assert.equal(await detectTailscaleOrigin({ run: async () => { throw new Error('spawn EPERM'); }, port: 3446 }), '');
});

test('a CLI without --json still answers through its text output', async () => {
  const run = async args => {
    if (args[0] === 'status') return RUNNING;
    if (args.includes('--json')) return '';
    return FUNNEL_TEXT;
  };
  assert.equal(await detectTailscaleOrigin({ run, port: 3446 }), 'https://matebook.tail1234.ts.net');
});

test('the discovery caches, debounces and notifies only on change', async () => {
  let now = 1000, probes = 0, answer = '';
  const seen = [];
  const discovery = tailscaleDiscovery({
    port: 3446, now: () => now, intervalMs: 15000,
    run: async args => {
      if (args[0] === 'status') { probes++; return RUNNING; }
      if (args.includes('--json')) return answer;
      return '';
    },
  });
  const changes = [];
  const stop = discovery.subscribe(value => changes.push(value));
  assert.equal(discovery.origin(), '');
  assert.equal(await discovery.refresh(), '');
  assert.equal(probes, 1);
  await discovery.refresh();
  assert.equal(probes, 1, 'a second read inside the interval is skipped');
  now += 16000; answer = FUNNEL_JSON;
  assert.equal(await discovery.refresh(), 'https://matebook.tail1234.ts.net');
  assert.deepEqual(changes, ['https://matebook.tail1234.ts.net']);
  now += 16000;
  await discovery.refresh();
  assert.deepEqual(changes, ['https://matebook.tail1234.ts.net'], 'an unchanged answer is not announced twice');
  stop();
  now += 16000; answer = '';
  await discovery.refresh();
  assert.equal(changes.length, 1, 'a removed subscription stops the forwarding');
});