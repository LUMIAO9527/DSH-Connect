import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import { DSHConnectGateway, VERSION } from '../lib/mobile-access/connection.mjs';
import { MemoryDeviceStore } from '../lib/mobile-access/core/storage.mjs';
import { createLanCertificate, localNetworkAddress } from '../lib/mobile-access/lan.mjs';
import { relayRouteKey, relaySettings, startRelayAgent, startRelayServer } from '../lib/mobile-access/relay.mjs';
import forge from 'node-forge';
const WebSocket = createRequire(new URL('../package.json', import.meta.url))('ws');
const { WebSocketServer } = WebSocket;

const origin = 'https://harmony.test';
const listen = server => new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
function request(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers: { host: 'harmony.test', ...headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.once('error', reject);
      res.once('end', () => { const data = Buffer.concat(chunks); resolve({ status: res.statusCode, headers: res.headers, data, text: data.toString(), json: () => JSON.parse(data) }); });
    });
    req.once('error', reject); req.setTimeout(3000, () => req.destroy(new Error('Fixture request timed out'))); req.end(body);
  });
}
const post = (port, path, data, headers = {}) => request(port, path, { method: 'POST',
  headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(data) });
const cookies = response => (response.headers['set-cookie'] || []).map(value => value.split(';')[0]).join('; ');
const localDns = (_name, options, done) => options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4);
const secureRequest = (url, { ca, method = 'GET', data, headers = {} } = {}) => new Promise((resolve, reject) => {
  const request = https.request(url, { ca, lookup: localDns, method, headers }, response => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    response.once('error', reject);
    response.once('end', () => resolve({ status: response.statusCode, headers: response.headers,
      json: () => JSON.parse(Buffer.concat(chunks)) }));
  });
  request.once('error', reject);
  request.setTimeout(3000, () => request.destroy(new Error('TLS fixture request timed out')));
  request.end(data === undefined ? undefined : JSON.stringify(data));
});
async function openPairing(gateway, mode) {
  const route = gateway.localAdminRoute('/admin', () => true);
  const server = http.createServer(route.handler);
  await listen(server);
  try {
    const host = '127.0.0.1:' + server.address().port;
    const reply = await request(server.address().port, '/admin/pairing/open', {
      method: 'POST', headers: { host, origin: 'http://' + host, 'content-type': 'application/json' }, body: JSON.stringify({ mode }),
    });
    return { status: reply.status, ...reply.json() };
  } finally { await close(server); }
}

async function adminStatus(gateway) {
  const route = gateway.localAdminRoute('/admin', () => true);
  const server = http.createServer(route.handler);
  await listen(server);
  try {
    const host = '127.0.0.1:' + server.address().port;
    const reply = await request(server.address().port, '/admin/status', { headers: { host, origin: 'http://' + host } });
    return reply.json();
  } finally { await close(server); }
}

test('automatic local binding selects one private subnet and excludes public and virtual adapters', () => {
  const wireless = { address: '192.168.1.141', cidr: '192.168.1.141/25' };
  const virtual = { address: '172.22.16.1', cidr: '172.22.16.1/20' };
  const publicAddress = { address: '198.51.100.2', cidr: '198.51.100.2/24' };
  assert.deepEqual(localNetworkAddress({ WLAN: [wireless], 'vEthernet (WSL)': [virtual], Ethernet: [publicAddress] }),
    { host: wireless.address, cidr: '192.168.1.128/25' });
  assert.equal(localNetworkAddress({ Ethernet: [publicAddress], 'vEthernet (WSL)': [virtual] }), undefined);
  assert.deepEqual(localNetworkAddress({ WLAN: [wireless], Ethernet: [virtual] }),
    { host: wireless.address, cidr: '192.168.1.128/25' });
});

test('a second private adapter keeps same-network pairing on the first one', () => {
  const wireless = { address: '192.168.1.141', cidr: '192.168.1.141/24' };
  const cable = { address: '10.8.4.20', cidr: '10.8.4.20/24' };
  const hotspot = { address: '192.168.137.1', cidr: '192.168.137.1/24' };
  // The Wi-Fi the phone is likely on wins over a cable and a phone-hotspot bridge.
  assert.deepEqual(localNetworkAddress({ WLAN: [wireless], Ethernet: [cable], 'Local Area Connection* 10': [hotspot] }),
    { host: wireless.address, cidr: '192.168.1.0/24' });
  // Two wired subnets: the tighter, more homelike one wins instead of dropping LAN.
  assert.deepEqual(localNetworkAddress({ Ethernet: [cable], 'Ethernet 2': [{ address: '172.20.10.2', cidr: '172.20.10.2/28' }] }),
    { host: '172.20.10.2', cidr: '172.20.10.0/28' });
  // A leftover virtual adapter that passes the name filter cannot outrank Wi-Fi.
  assert.deepEqual(localNetworkAddress({ WLAN: [wireless], 'Ethernet 3': [cable] }),
    { host: wireless.address, cidr: '192.168.1.0/24' });
});

test('a LAN QR binds its one-use token to the private TLS listener and the same revocation list', { timeout: 10000 }, async t => {
  const credentials = await createLanCertificate('127.0.0.1');
  const fingerprint = new X509Certificate(credentials.cert).fingerprint256.replaceAll(':', '').toLowerCase();
  const { gateway, port } = await fixture(t, { gateway: { lan: { ...credentials, fingerprint, host: '127.0.0.1', cidr: '127.0.0.0/8' } } });
  const opened = await openPairing(gateway, 'lan');
  assert.equal(opened.status, 201);
  const link = new URL(opened.pairUrl);
  assert.equal(link.origin, gateway.lanOrigin);
  const fragment = new URLSearchParams(link.hash.slice(1));
  assert.equal(fragment.get('pin'), fingerprint);
  assert.deepEqual(Buffer.from(fragment.get('cert'), 'base64url'), new X509Certificate(credentials.cert).raw);
  await assert.rejects(secureRequest(new URL('/mobile-access/health', link)), /self.signed/i);
  assert.equal((await post(port, '/mobile-access/auth/pair', { token: opened.token })).status, 401);
  const pair = () => secureRequest(new URL('/mobile-access/auth/pair', link), {
    ca: credentials.cert, method: 'POST', data: { token: opened.token },
    headers: { origin: link.origin, 'content-type': 'application/json' },
  });
  const paired = await pair();
  assert.equal(paired.status, 201);
  const lanRoute = { kind: 'lan', base: link.origin, certificate: fragment.get('cert') };
  assert.deepEqual(paired.json().connection.routes[0], lanRoute);
  assert.equal((await pair()).status, 401);
  const access = () => secureRequest(new URL('/mobile-access/status', link), { ca: credentials.cert, headers: { cookie: cookies(paired) } });
  const status = await access();
  assert.equal(status.status, 200);
  assert.deepEqual(status.json().routes[0], lanRoute);
  assert.equal(await gateway.access.revokeDevice(paired.json().deviceId), true);
  assert.equal((await access()).status, 401);
  const before = gateway.access.hostId;
  await gateway.configureLan(undefined);
  assert.equal(gateway.lanOrigin, '');
  assert.equal((await openPairing(gateway, 'lan')).status, 409);
  assert.equal((await request(port, '/mobile-access/health')).status, 200);
  await gateway.configureLan({ ...credentials, fingerprint, host: '127.0.0.1', cidr: '127.0.0.0/8' });
  assert.equal(gateway.access.hostId, before);
  assert.equal((await openPairing(gateway, 'lan')).status, 201);
});

test('native route discovery preserves an independent Tailscale and routed relay', () => {
  const ready = { remote: true, relay: true };
  const gateway = new DSHConnectGateway({ stateFile: '/tmp/dsh-native-routes.json',
    upstreamOrigin: 'http://127.0.0.1:3456', publicOrigin: 'https://computer.example.ts.net',
    relayOrigin: 'https://relay.example', relayAccessOrigin: 'https://edge.example:8443', nativeRelayRoute: 'a'.repeat(32),
  }, { store: new MemoryDeviceStore(), remoteReady: () => ready.remote, relayReady: () => ready.relay });
  assert.deepEqual(gateway.connectionRoutes(), [
    { kind: 'tailscale', base: 'https://computer.example.ts.net' },
    { kind: 'relay', base: 'https://edge.example:8443/r/' + 'a'.repeat(32) },
  ]);
  ready.relay = false;
  assert.deepEqual(gateway.connectionRoutes(), [{ kind: 'tailscale', base: 'https://computer.example.ts.net' }]);
  ready.remote = false;
  assert.deepEqual(gateway.connectionRoutes(), []);
});

for (const behindProxy of [false, true]) test((behindProxy ? 'proxied' : 'TLS') + ' relay reconnects and carries authenticated HTTPS, writes and WebSockets', { timeout: 15000 }, async t => {
  const credentials = await createLanCertificate('127.0.0.1');
  const leaf = forge.pki.certificateFromPem(credentials.cert);
  leaf.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 2, value: '*.fixture.test' }] }]);
  leaf.sign(forge.pki.privateKeyFromPem(credentials.key), forge.md.sha256.create());
  const cert = forge.pki.certificateToPem(leaf);
  const seed = 'e'.repeat(64), route = 'f'.repeat(32);
  let service;
  let origin = 'https://relay.fixture.test:0';
  if (behindProxy) {
    const proxy = tls.createServer({ key: credentials.key, cert }, client => {
      const upstream = net.connect(service.port, '127.0.0.1');
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
      client.once('close', () => upstream.destroy());
      upstream.once('close', () => client.destroy());
      client.pipe(upstream).pipe(client);
    });
    await listen(proxy);
    origin = 'https://relay.fixture.test:' + proxy.address().port;
    t.after(() => proxy.close());
  }
  const start = port => startRelayServer({ origin, behindProxy, seed, key: credentials.key, cert, port });
  service = await start(0);
  t.after(() => service.close());
  const endpoint = behindProxy ? origin : 'https://relay.fixture.test:' + service.port;
  origin = endpoint;
  const settings = relaySettings({ endpoint, route, key: relayRouteKey(seed, route) });
  const env = await fixture(t, { gateway: { publicOrigin: behindProxy ? 'https://fixed.fixture.test' : settings.origin, relayOrigin: settings.origin } });
  const fetch = (path, options = {}) => secureRequest(new URL(path, settings.origin), { ca: cert, ...options });
  assert.equal((await fetch('/mobile-access/health')).status, 503);
  const invalid = new WebSocket(endpoint.replace('https:', 'wss:') + '/v1/connect', { ca: cert, lookup: localDns,
    headers: { authorization: 'Bearer ' + '0'.repeat(64), 'x-dsh-relay-route': route } });
  const [, response] = await once(invalid, 'unexpected-response');
  assert.equal(response.statusCode, 403);
  invalid.on('error', () => {}); invalid.terminate();
  const agent = startRelayAgent({ settings, gatewayPort: env.gateway.relayServer?.address().port ?? env.port, ca: cert, lookup: localDns });
  t.after(() => agent.close());
  const waitOnline = async () => {
    for (let attempt = 0; attempt < 100 && !agent.online; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(agent.online, true);
  };
  await waitOnline();
  assert.equal((await fetch('/mobile-access/health')).status, 200);
  assert.equal((await fetch('/api/foreverweb/devices')).status, 404);
  assert.equal((await fetch('/mobile-access/status')).status, 401);
  env.gateway.relayReady = () => agent.online;
  const opened = await openPairing(env.gateway, behindProxy ? 'relay' : 'remote');
  assert.equal(opened.status, 201);
  const link = new URL(opened.pairUrl);
  assert.equal(link.origin, settings.origin);
  assert.equal((await fetch(link.pathname)).status, 200);
  const token = new URLSearchParams(link.hash.slice(1)).get('token');
  const browserPost = (path, data, headers = {}) => fetch(path, { method: 'POST', data,
    headers: { origin: settings.origin, 'content-type': 'application/json', ...headers } });
  const paired = await browserPost('/mobile-access/auth/pair', { token });
  assert.equal(paired.status, 201);
  assert.equal((await browserPost('/mobile-access/auth/pair', { token })).status, 401);
  const cookie = cookies(paired);
  const deviceCookie = cookie.split('; ').filter(value => /(?:^|-)dsh_ma_device(?:_id)?=/.test(value)).join('; ');
  assert.ok(paired.json().deviceExpiresAt > paired.json().sessionExpiresAt);
  const resumed = await browserPost('/mobile-access/auth/renew', {}, { cookie: deviceCookie });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.json().deviceId, paired.json().deviceId);
  assert.equal((await fetch('/', { headers: { cookie: cookies(resumed), accept: 'text/html' } })).status, 200);
  assert.equal((await browserPost('/write', { file: 'x'.repeat(160000) }, { cookie, 'x-dsh-mobile-csrf': paired.json().csrfToken })).status, 200);
  const client = new WebSocket(settings.origin.replace('https:', 'wss:') + '/api/remote.mux', {
    ca: cert, lookup: localDns, headers: { cookie, origin: settings.origin },
  });
  t.after(() => client.terminate());
  await once(client, 'open');
  const echoed = once(client, 'message'); client.send('fixture');
  assert.equal(String((await echoed)[0]), 'fixture');
  const closed = once(client, 'close');
  await env.gateway.access.revokeDevice(paired.json().deviceId);
  await closed;
  assert.equal((await fetch('/mobile-access/status', { headers: { cookie } })).status, 401);
  await service.close();
  for (let attempt = 0; attempt < 100 && agent.online; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(agent.online, false);
  service = await start(behindProxy ? 0 : Number(new URL(endpoint).port));
  await waitOnline();
  assert.equal((await fetch('/mobile-access/health')).status, 200);
});

test('two native clients keep independent pairings on two computers at a shared relay address', { timeout: 20000 }, async t => {
  const credentials = await createLanCertificate('127.0.0.1');
  const leaf = forge.pki.certificateFromPem(credentials.cert);
  leaf.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 2, value: '*.fixture.test' }] }]);
  leaf.sign(forge.pki.privateKeyFromPem(credentials.key), forge.md.sha256.create());
  const cert = forge.pki.certificateToPem(leaf);
  let relay;
  const front = tls.createServer({ key: credentials.key, cert }, client => {
    const peer = net.connect(relay.port, '127.0.0.1');
    client.on('error', () => peer.destroy());
    peer.on('error', () => client.destroy());
    client.on('close', () => peer.destroy());
    peer.on('close', () => client.destroy());
    client.pipe(peer).pipe(client);
  });
  await listen(front);
  t.after(() => front.close());
  const port = front.address().port;
  const endpoint = 'https://relay.fixture.test:' + port;
  const deviceOrigin = 'https://device.fixture.test:' + port;
  const seed = 'd'.repeat(64);
  const routes = ['a'.repeat(32), 'b'.repeat(32)];
  relay = await startRelayServer({ origin: endpoint, deviceOrigin, behindProxy: true, dedicatedRoute: routes[0], seed, port: 0 });
  t.after(() => relay.close());
  const pairings = [];
  const gateways = [];
  for (const [index, route] of routes.entries()) {
    const settings = relaySettings({ endpoint, deviceOrigin, route, key: relayRouteKey(seed,route), routed: index === 1 });
    const env = await fixture(t, { gateway: { publicOrigin: 'https://fixed.fixture.test', relayOrigin: deviceOrigin, nativeRelayRoute: index ? route : undefined } });
    gateways.push(env.gateway);
    const agent = startRelayAgent({settings, gatewayPort: env.gateway.relayServer.address().port, ca:cert, lookup:localDns});
    t.after(() => agent.close());
    for (let n = 0; n < 100 && !agent.online; n++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(agent.online,true);
    env.gateway.relayReady = () => agent.online;
    const clients = [];
    for (const label of ['Phone', 'Tablet']) {
      const opened = await openPairing(env.gateway,'relay');
      assert.equal(new URL(opened.pairUrl).pathname, (index ? '/r/' + route : '') + '/mobile-access/pair');
      const paired = await secureRequest(deviceOrigin + '/mobile-access/auth/pair', {ca:cert,method:'POST',
        headers:{connection:'close', origin:deviceOrigin,'content-type':'application/json',...(index ? {'x-dsh-target':route} : {})},
        data:{token:opened.token,label}});
      assert.equal(paired.status,201);
      clients.push({cookie:cookies(paired), id:paired.json().deviceId});
    }
    pairings.push(clients);
  }
  const status = (host, device) => secureRequest(deviceOrigin + '/mobile-access/status', {ca:cert,
    headers:{connection:'close', ...(host ? {'x-dsh-target':routes[host],'x-dsh-device-cookie':device.cookie} : {cookie:device.cookie})}});
  for (const index of [1,0,1]) {
    for (const client of pairings[index]) assert.equal((await status(index,client)).status,200);
    assert.equal((await status(index,pairings[1-index][0])).status,401);
  }
  await gateways[1].access.revokeDevice(pairings[1][0].id);
  assert.equal((await status(1,pairings[1][0])).status,401);
  assert.equal((await status(1,pairings[1][1])).status,200);
  assert.equal((await status(0,pairings[0][0])).status,200);
});

async function fixture(t, options = {}) {
  const counters = { writes: 0, auth: 0, upgrades: 0 }, paths = [];
  let startLateDenied, releaseLateDenied;
  const lateDeniedStarted = new Promise(resolve => { startLateDenied = resolve; });
  const lateDeniedReleased = new Promise(resolve => { releaseLateDenied = resolve; });
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  const host = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fixture');
    if (url.searchParams.get('launch') === 'fixture') {
      if (options.rejectHostAuth) { counters.auth++; res.writeHead(401); res.end(); return; }
      counters.auth++; res.writeHead(303, { 'set-cookie': 'dsh-auth-fixture=fixture.cookie; Max-Age=3600; HttpOnly; Path=/', location: '/' }); res.end(); return;
    }
    paths.push(req.url);
    if (req.headers.cookie !== 'dsh-auth-fixture=fixture.cookie') { res.writeHead(401); res.end('host authentication required'); return; }
    if (options.echoRpc && url.pathname.startsWith('/api/') && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks));
      if (url.pathname !== '/api/' + payload.method) { res.writeHead(400); res.end(); return; }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ type: 'server-response', rpcId: payload.rpcId, result: { ok: true, value: payload.payload.args } }));
      return;
    }
    if (url.pathname === '/late-denied') {
      startLateDenied(); await lateDeniedReleased; res.writeHead(401); res.end('old Host credential'); return;
    }
    if (url.pathname === '/') { res.setHeader('content-type', 'text/html'); res.end('<html><head><base href="./"><link rel="preload" as="script" href="plugins/??dsh-pet/client.js,ds-bot/client.js&rev=merged"><script>window.fixture=true</script></head><body>DSH fixture<script>globalThis["__DSH_BOOT__"] = {"rev":"boot-rev","release":{"version":"1.2.11"},"entries":[{"id":"dsh-pet","url":"plugins/??dsh-pet/client.js&rev=pet","rev":"pet"},{"id":"ds-bot","url":"plugins/??ds-bot/client.js&rev=bot","rev":"bot"}],"batches":[{"phase":"application","url":"plugins/??dsh-pet/client.js,ds-bot/client.js&rev=merged","rev":"merged","entries":["dsh-pet","ds-bot"]}]}</script></body></html>'); return; }
    if (url.pathname.startsWith('/assets/')) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end('fixture asset'); return; }
    if (url.pathname === '/api/status' && req.method === 'GET') {
      const body = JSON.stringify({ ok: true, payload: 'x'.repeat(2048) });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
      res.end(body); return;
    }
    if (url.pathname === '/write' || url.pathname === '/host-denied') {
      counters.writes++; for await (const chunk of req) {}
      res.writeHead(url.pathname === '/host-denied' ? 401 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ accepted: url.pathname !== '/host-denied' })); return;
    }
    if (url.pathname === '/failed-write') {
      counters.writes++; for await (const chunk of req) {} req.socket.destroy(); return;
    }
    if (url.pathname === '/api/file') {
      const location = '?path=' + encodeURIComponent('D:\\Programs\\AppLab\\DSH-Connect\\_wip\\preview\\icon.png') + '&v=7';
      res.writeHead(302, { location }); res.end(); return;
    }
    if (url.pathname === '/cancel-stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: initial\n\n'); return;
    }
    if (url.pathname === '/plugins/' || url.pathname === '/extension/font/example.ttf') {
      const type = url.pathname === '/plugins/' ? 'text/javascript' : 'font/ttf';
      res.writeHead(200, { 'content-type': type, etag: '"fixture"' });
      res.end('fixture asset'.repeat(100));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' }); res.end('fixture asset');
  });
  host.on('upgrade', (req, socket, head) => {
    counters.upgrades++;
    if (options.rejectFirstUpgrade && counters.upgrades === 1) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); return;
    }
    wss.handleUpgrade(req, socket, head, peer => {
      peer.on('error', () => {});
      if (options.largeMessage) peer.send(Buffer.alloc(2048, 'x'));
      else peer.on('message', (data, binary) => peer.send(data, { binary }));
    });
  });
  await listen(host);
  const store = new MemoryDeviceStore();
  const input = { stateFile: '/tmp/dsh-connection-gateway-fixture.json', upstreamOrigin: `http://127.0.0.1:${host.address().port}`,
    publicOrigin: origin, listenPort: 0, ...options.gateway };
  const dependencies = { store, authenticatedUrl: () => input.upstreamOrigin + '/?launch=fixture', ...options.dependencies };
  let gateway = new DSHConnectGateway(input, dependencies); await gateway.start();
  const pair = async () => {
    const opening = await gateway.access.openPairing();
    const response = await post(gateway.address().port, '/mobile-access/auth/pair', { token: opening.token, label: 'integration fixture' });
    assert.equal(response.status, 201);
    return { cookie: cookies(response), csrf: response.json().csrfToken, deviceId: response.json().deviceId, response };
  };
  t.after(async () => { await gateway.close(); for (const socket of wss.clients) socket.terminate(); await new Promise(resolve => wss.close(resolve)); await close(host); });
  return { get gateway() { return gateway; }, get port() { return gateway.address().port; }, counters, paths, pair, lateDeniedStarted, releaseLateDenied,
    async restart() { await gateway.close(); gateway = new DSHConnectGateway(input, dependencies); await gateway.start(); } };
}

test('paired Harmony clients can forward host catalogs, plugin commands and seq pagination', async t => {
  const env = await fixture(t, { echoRpc: true });
  const paired = await env.pair();
  const headers = { cookie: paired.cookie, 'x-dsh-mobile-csrf': paired.csrf };
  const calls = [
    ['commands/list', { agentId: 'fixture-agent' }],
    ['permissionPresets/catalog', {}],
    ['session/modelCatalog', {}],
    ['session/page', { request: { address: { kind: 'session', sessionId: 'session-1' }, maxMessages: 12, beforeSeq: 64 } }],
  ];
  for (const [method, args] of calls) {
    const rpcId = 'fixture-' + method;
    const reply = await post(env.port, '/api/' + method, { type: 'client-request', rpcId, method, payload: { args } }, headers);
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.json(), { type: 'server-response', rpcId, result: { ok: true, value: args } });
  }
});

test('session notification registration needs the paired cookie and CSRF and ends on revocation', async t => {
  const env = await fixture(t);
  const paired = await env.pair();
  const endpoint = '/mobile-access/notices';
  const payload = { session: 'session-1', token: 'fixture', route: 'da3f14ba-0942-4c83-bcc0-602ea100680c', background: true };
  assert.equal((await post(env.port, endpoint, payload)).status, 401);
  assert.equal((await post(env.port, endpoint, payload, { cookie: paired.cookie })).status, 403);
  env.gateway.push.send = async () => {};
  const headers = { cookie: paired.cookie, 'x-dsh-mobile-csrf': paired.csrf };
  const registered = await post(env.port, endpoint, payload, headers);
  assert.equal(registered.status, 200);
  assert.equal(registered.json().registered, true);
  assert.equal(env.gateway.push.subscriptions.get(paired.deviceId).expiresAt, paired.response.json().deviceExpiresAt);
  await env.gateway.access.revokeDevice(paired.deviceId);
  assert.equal(env.gateway.push.subscriptions.size, 0);
});

test('authenticated status and stock entry preserve existing authorization and hide credentials', { timeout: 10000 }, async t => {
  const env = await fixture(t);
  const anonymous = await request(env.port, '/mobile-access/status');
  assert.equal(anonymous.status, 401); assert.equal(anonymous.json().connection.scope, 'session');
  assert.equal(anonymous.json().connection.action, 'renew');
  const metadata = (await request(env.port, '/mobile-access/metadata')).json();
  assert.equal(metadata.version, 1); assert.equal(metadata.protocolVersion, 1); assert.equal('hostId' in metadata, false);
  const health = (await request(env.port, '/mobile-access/health')).json(); assert.equal('host' in health, false);
  const redirect = await request(env.port, '/?session=fixture', { headers: { accept: 'text/html' } });
  assert.equal(redirect.status, 303); assert.equal(new URL(redirect.headers.location, origin).searchParams.get('return'), '/?session=fixture');
  const paired = await env.pair();
  const status = (await request(env.port, '/mobile-access/status', { headers: { cookie: paired.cookie } })).json();
  assert.equal(status.host.state, 'unknown'); assert.equal(status.device.state, 'valid'); assert.equal(status.session.state, 'valid');
  assert.match(status.hostId, /^[a-f0-9]{64}$/); assert.equal(status.pluginVersion, VERSION);
  assert.equal(status.device.expiresAt, paired.response.json().deviceExpiresAt);
  assert.doesNotMatch(JSON.stringify(status), /sessionToken|deviceToken|csrfToken|tokenDigest/);
  const page = await request(env.port, '/?session=fixture', { headers: { cookie: paired.cookie, accept: 'text/html' } });
  assert.equal(page.status, 200); assert.equal(env.paths.at(-1), '/?session=fixture');
  const match = page.text.match(/<script type="application\/json" id="dsh-foreverweb-access-state">([^<]+)<\/script>/);
  assert.ok(match); const initial = JSON.parse(match[1]);
  assert.equal(initial.session.expiresAt, status.session.expiresAt); assert.equal(initial.host.state, 'reachable');
  assert.equal(initial.hostId, status.hostId); assert.doesNotMatch(page.text, /fixture\.cookie|csrfToken|deviceToken/);
  assert.doesNotMatch(page.text, /app.webmanifest|dhm-frame|dhc-frame/);
  assert.doesNotMatch(page.text, /<base\b/);
  assert.ok(page.headers['content-security-policy'].includes("base-uri 'none'"));
  assert.match(page.text, /<link rel="manifest" href="\/mobile-access\/manifest\.webmanifest">/);
  assert.match(page.text, /<link rel="apple-touch-icon" sizes="180x180" href="\/mobile-access\/apple-touch-icon\.png">/);
  assert.match(page.text, /<link rel="icon" type="image\/png" sizes="192x192" href="\/mobile-access\/icon-192\.png">/);
  assert.equal((page.text.match(/rel="manifest"/g) || []).length, 1);
  const manifest = await request(env.port, '/mobile-access/manifest.webmanifest');
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers['content-type'], /^application\/manifest\+json/);
  const descriptor = JSON.parse(manifest.text);
  assert.equal(descriptor.short_name, 'DSH');
  assert.deepEqual(descriptor.icons.map(icon => icon.sizes), ['192x192', '512x512', '512x512']);
  for (const path of ['/mobile-access/apple-touch-icon.png', '/mobile-access/icon-192.png',
    '/mobile-access/icon-512.png', '/mobile-access/icon-maskable-512.png']) {
    const icon = await request(env.port, path);
    assert.equal(icon.status, 200, path);
    assert.equal(icon.headers['content-type'], 'image/png', path);
    assert.equal(icon.data.subarray(1, 4).toString(), 'PNG', path);
    assert.ok(icon.data.length > 1000, path);
  }
  const asset = await request(env.port, '/assets/test.js', { headers: { cookie: paired.cookie } });
  assert.equal(asset.status, 200); assert.equal(env.paths.at(-1), '/assets/test.js');
});

test('proxied relative redirects keep the request path under the public origin', { timeout: 10000 }, async t => {
  const env = await fixture(t); const paired = await env.pair();
  const response = await request(env.port, '/api/file?path=fixture', { headers: { cookie: paired.cookie } });
  assert.equal(response.status, 302);
  const location = new URL(response.headers.location);
  assert.equal(location.origin + location.pathname, origin + '/api/file');
  assert.equal(location.searchParams.get('path'), 'D:\\Programs\\AppLab\\DSH-Connect\\_wip\\preview\\icon.png');
  assert.equal(location.searchParams.get('v'), '7');
});

test('mobile boot filtering drops a disabled plugin and its merged bundle', { timeout: 10000 }, async t => {
  const env = await fixture(t, { gateway: { mobileDisabledPlugins: ['dsh-pet'] } });
  const paired = await env.pair();
  const response = await request(env.port, '/', { headers: { cookie: paired.cookie } });
  assert.equal(response.status, 200);
  const html = response.text;
  assert.doesNotMatch(html, /@linxin666\/dsh-pet/);
  assert.match(html, /ds-bot/);
  assert.doesNotMatch(html, /@linxin666\/dsh-pet\/client\.js,ds-bot/);
  assert.match(html, /<link rel="preload" as="script" href="plugins\/\?\?ds-bot\/client\.js&amp;rev=bot">/);
  const boot = /<script>globalThis\["__DSH_BOOT__"\] = ([\s\S]*?)<\/script>/.exec(html);
  assert.ok(boot);
  const graph = JSON.parse(boot[1]);
  assert.deepEqual(graph.entries.map(entry => entry.id), ['ds-bot']);
  assert.deepEqual(graph.batches.map(batch => batch.entries), [['ds-bot']]);
});

test('read-only lite probe requires pairing and opens the Remote mux', { timeout: 10000 }, async t => {
  const env = await fixture(t);
  const denied = await request(env.port, '/mobile-access/lite');
  assert.equal(denied.status, 401);
  const paired = await env.pair();
  const page = await request(env.port, '/mobile-access/lite', { headers: { cookie: paired.cookie } });
  assert.equal(page.status, 200);
  assert.match(page.text, /\/api\/remote\.mux/);
  assert.match(page.text, /\/api\/session\/list/);
  assert.match(page.text, /x-dsh-mobile-csrf/);
  assert.match(page.text, /\/api\/remote\.mux/);
});

test('service worker caches hashed assets and plugin bundles only', { timeout: 10000 }, async t => {
  const env = await fixture(t);
  const worker = await request(env.port, '/mobile-access/sw.js');
  assert.equal(worker.status, 200);
  assert.match(worker.headers['content-type'], /javascript/);
  assert.equal(worker.headers['service-worker-allowed'], '/');
  assert.match(worker.text, /dsh-connect-static-/);
  assert.match(worker.text, /path\.startsWith\('\/assets\/'\)/);
  assert.match(worker.text, /path\.startsWith\('\/plugins\/'\)/);
  assert.doesNotMatch(worker.text, /\/api\//);
  const paired = await env.pair();
  const page = await request(env.port, '/', { headers: { cookie: paired.cookie } });
  assert.match(page.text, /serviceWorker\.register\("\/mobile-access\/sw\.js"/);
});

function workerRuntime(source, { caches, fetch = async () => { throw new Error('offline'); } }) {
  const listeners = new Map();
  runInNewContext(source, {
    URL, caches, fetch,
    self: { location: { origin }, skipWaiting() {}, clients: { async claim() {} },
      addEventListener(name, callback) { listeners.set(name, callback); } },
  });
  return {
    async activate() {
      let done;
      listeners.get('activate')({ waitUntil(value) { done = value; } });
      await done;
    },
    fetch(request) {
      let response;
      listeners.get('fetch')({ request, respondWith(value) { response = value; } });
      return response;
    },
  };
}

test('service worker activation preserves caches owned by Harness and other plugins', { timeout: 10000 }, async t => {
  const env = await fixture(t);
  const worker = await request(env.port, '/mobile-access/sw.js');
  const current = `dsh-connect-static-${VERSION}`;
  const stored = new Set(['dsh-connect-static-0.0.0', current, 'harness-assets', 'other-plugin-state']);
  const runtime = workerRuntime(worker.text, { caches: {
    async keys() { return [...stored]; },
    async delete(name) { return stored.delete(name); },
  } });
  await runtime.activate();
  assert.deepEqual([...stored].sort(), [current, 'harness-assets', 'other-plugin-state'].sort());
});

test('offline plugin requests never substitute a different bundle or revision', { timeout: 10000 }, async t => {
  const env = await fixture(t);
  const worker = await request(env.port, '/mobile-access/sw.js');
  const saved = new Map([[origin + '/plugins/?bundle=fixture&rev=1', 'revision one']]);
  let networkCalls = 0;
  const runtime = workerRuntime(worker.text, { caches: {
    async open() { return {
      async match(input, options = {}) {
        if (!options.ignoreSearch) return saved.get(input.url);
        const url = new URL(input.url);
        return [...saved].find(([key]) => new URL(key).pathname === url.pathname)?.[1];
      },
    }; },
  }, fetch: async () => { networkCalls += 1; throw new Error('fixture offline'); } });
  for (const path of ['/plugins/?bundle=fixture&rev=2', '/plugins/?bundle=different&rev=1']) {
    await assert.rejects(runtime.fetch({ method: 'GET', url: origin + path }), /fixture offline/);
  }
  assert.equal(networkCalls, 2);
});

test('an exact cached revision stays available offline without fetching the network', { timeout: 10000 }, async t => {
  const env = await fixture(t);
  const worker = await request(env.port, '/mobile-access/sw.js');
  const url = origin + '/plugins/?bundle=fixture&rev=1';
  let networkCalls = 0;
  const runtime = workerRuntime(worker.text, { caches: {
    async open() { return { async match(input) { return input.url === url ? 'cached exact revision' : undefined; } }; },
  }, fetch: async () => { networkCalls += 1; throw new Error('offline'); } });
  assert.equal(await runtime.fetch({ method: 'GET', url }), 'cached exact revision');
  assert.equal(networkCalls, 0);
  assert.equal(runtime.fetch({ method: 'GET', url: origin + '/api/session/list' }), undefined);
  assert.equal(runtime.fetch({ method: 'GET', url: 'https://other.test/plugins/?rev=1' }), undefined);
});

test('hashed Harness assets receive a long-lived cache policy', { timeout: 10000 }, async t => {
  const env = await fixture(t); const paired = await env.pair();
  const response = await request(env.port, '/assets/index-ABCD1234.js', { headers: { cookie: paired.cookie } });
  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'public, max-age=31536000, immutable');
  const plugin = await request(env.port, '/plugins/index.js', { headers: { cookie: paired.cookie } });
  assert.equal(plugin.headers['cache-control'], undefined);
});

test('authenticated JSON GET responses negotiate Brotli compression', { timeout: 10000 }, async t => {
  const env = await fixture(t); const paired = await env.pair();
  const response = await request(env.port, '/api/status', { headers: { cookie: paired.cookie, 'accept-encoding': 'gzip, br' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-encoding'], 'br');
  assert.equal(response.headers.vary, 'Accept-Encoding');
  assert.deepEqual(JSON.parse(brotliDecompressSync(response.data).toString()), { ok: true, payload: 'x'.repeat(2048) });
  const identity = await request(env.port, '/api/status', { headers: { cookie: paired.cookie } });
  assert.equal(identity.headers['content-encoding'], undefined);
});

test('proxied documents negotiate gzip compression', { timeout: 10000 }, async t => {
  const env = await fixture(t); const paired = await env.pair();
  const response = await request(env.port, '/', { headers: { cookie: paired.cookie, 'accept-encoding': 'gzip' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-encoding'], 'gzip');
  assert.equal(response.headers.vary, 'Accept-Encoding');
  const html = gunzipSync(response.data).toString();
  assert.match(html, /dsh-foreverweb-access-state/);
  assert.match(html, /DSH fixture/);
});

test('startup bundles and uncompressed fonts negotiate Brotli with gzip fallback', { timeout: 10000 }, async t => {
  const env = await fixture(t);
  const paired = await env.pair();
  for (const path of ['/plugins/?bundle=fixture&rev=1', '/extension/font/example.ttf']) {
    const get = headers => request(env.port, path, { headers: { cookie: paired.cookie, ...headers } });
    const body = 'fixture asset'.repeat(100);
    const brotli = await get({ 'accept-encoding': 'gzip, br' });
    assert.equal(brotli.headers['content-encoding'], 'br');
    assert.equal(brotli.headers.vary, 'Accept-Encoding');
    assert.equal(brotli.headers.etag, 'W/"fixture"');
    assert.equal(brotliDecompressSync(brotli.data).toString(), body);
    const gzip = await get({ 'accept-encoding': 'gzip, br;q=0' });
    assert.equal(gzip.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(gzip.data).toString(), body);
    const identity = await get({ 'accept-encoding': 'br', range: 'bytes=0-30' });
    assert.equal(identity.headers['content-encoding'], undefined);
    assert.equal(identity.text, body);
  }
});

test('gateway restart preserves grant/host identity but invalidates only the short session', { timeout: 10000 }, async t => {
  const env = await fixture(t); const paired = await env.pair();
  const before = (await request(env.port, '/mobile-access/status', { headers: { cookie: paired.cookie } })).json();
  await env.restart();
  const stale = await request(env.port, '/mobile-access/status', { headers: { cookie: paired.cookie } });
  assert.equal(stale.status, 401); assert.equal(stale.headers['x-dsh-foreverweb-error-scope'], 'session');
  const renewed = await post(env.port, '/mobile-access/auth/renew', {}, { cookie: paired.cookie });
  assert.equal(renewed.status, 200);
  const connection = renewed.json().connection;
  assert.equal(connection.hostId, before.hostId); assert.notEqual(connection.connectorInstanceId, before.connectorInstanceId);
  assert.equal(connection.device.expiresAt, before.device.expiresAt);
  assert.equal((await request(env.port, '/mobile-access/status', { headers: { cookie: cookies(renewed) } })).status, 200);
});

test('downstream interruption and device revocation do not report a healthy Host unavailable', { timeout: 10000 }, async t => {
  const env = await fixture(t); const paired = await env.pair();
  const open = () => new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port: env.port, path: '/cancel-stream', headers: { host: 'harmony.test', cookie: paired.cookie } });
    req.on('error', reject);
    req.once('response', response => {
      response.on('error', () => {});
      response.once('data', () => resolve({ req, response }));
    });
  });
  let current = await open();
  assert.equal(env.gateway.hostState.state, 'reachable');
  let closed = new Promise(resolve => current.response.once('close', resolve)); current.req.destroy(); await closed;
  for (let i = 0; i < 50 && env.gateway.operations.size; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(env.gateway.operations.size, 0);
  assert.equal(env.gateway.hostState.state, 'reachable', 'mobile transport cut is not a Host outage');
  current = await open();
  closed = new Promise(resolve => current.response.once('close', resolve));
  await env.gateway.access.revokeDevice(paired.deviceId); await closed;
  for (let i = 0; i < 50 && env.gateway.operations.size; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(env.gateway.operations.size, 0);
  assert.equal(env.gateway.hostState.state, 'reachable', 'authorization cancellation is not a Host outage');
  assert.equal(env.gateway.diagnostics.snapshot().entries.some(entry => entry.kind === 'host_state' && entry.code === 'upstream_unavailable'), false);
});

test('scoped errors distinguish CSRF, Host auth, revoked grant and unknown write outcome without replay', { timeout: 10000 }, async t => {
  const env = await fixture(t); const paired = await env.pair();
  const csrf = await post(env.port, '/write', { content: 'not sent' }, { cookie: paired.cookie });
  assert.equal(csrf.status, 403); assert.equal(csrf.json().connection.scope, 'csrf'); assert.equal(env.counters.writes, 0);
  const headers = { cookie: paired.cookie, 'x-dsh-mobile-csrf': paired.csrf };
  const denied = await post(env.port, '/host-denied', { content: 'once' }, headers);
  assert.equal(denied.status, 401); assert.equal(denied.headers['x-dsh-foreverweb-error-scope'], 'host');
  assert.deepEqual(denied.json(), { accepted: false }); assert.equal(env.counters.writes, 1);
  const hostState = (await request(env.port, '/mobile-access/status', { headers: { cookie: paired.cookie } })).json();
  assert.equal(hostState.host.state, 'authentication-failed'); assert.equal(hostState.device.state, 'valid');
  const failedWrite = await post(env.port, '/failed-write', { content: 'once' }, headers);
  assert.equal(failedWrite.status, 502); assert.equal(failedWrite.json().connection.scope, 'host'); assert.equal(env.counters.writes, 2);
  await env.gateway.access.revokeDevice(paired.deviceId);
  const invalid = await post(env.port, '/mobile-access/auth/renew', {}, { cookie: paired.cookie });
  assert.equal(invalid.status, 401); assert.equal(invalid.json().connection.scope, 'device');
  assert.equal(invalid.json().connection.action, 'pair'); assert.equal(invalid.json().error, 'authentication_failed');
});

test('a late Host 401 cannot discard a newer exchanged Host credential or healthy observation', { timeout: 10000 }, async t => {
  const env = await fixture(t); const paired = await env.pair();
  const headers = { cookie: paired.cookie, 'x-dsh-mobile-csrf': paired.csrf };
  const late = request(env.port, '/late-denied', { headers });
  await env.lateDeniedStarted;
  assert.equal((await post(env.port, '/host-denied', {}, headers)).status, 401);
  assert.equal((await post(env.port, '/write', {}, headers)).status, 200);
  assert.equal(env.counters.auth, 2);
  env.releaseLateDenied(); assert.equal((await late).status, 401);
  assert.equal(env.gateway.hostState.state, 'reachable');
  assert.equal((await post(env.port, '/write', {}, headers)).status, 200);
  assert.equal(env.counters.auth, 2);
});

test('failed Host credential exchange is projected as Host authentication failure, not an invalid device', { timeout: 10000 }, async t => {
  const env = await fixture(t, { rejectHostAuth: true }); const paired = await env.pair();
  const response = await post(env.port, '/write', {}, { cookie: paired.cookie, 'x-dsh-mobile-csrf': paired.csrf });
  assert.equal(response.status, 502); assert.equal(response.json().connection.code, 'upstream_authentication_failed');
  assert.equal(response.json().connection.scope, 'host'); assert.equal(env.counters.writes, 0);
  const status = (await request(env.port, '/mobile-access/status', { headers: { cookie: paired.cookie } })).json();
  assert.equal(status.host.state, 'authentication-failed'); assert.equal(status.device.state, 'valid');
});

test('compressed bridge rejects shared queue overflow and releases every reservation', { timeout: 10000 }, async t => {
  const env = await fixture(t, { largeMessage: true, gateway: { maxDeviceQueuedBytes: 1024, maxTotalQueuedBytes: 1024 } });
  const paired = await env.pair();
  const client = new WebSocket(`ws://127.0.0.1:${env.port}/api/remote.mux`, {
    perMessageDeflate: true, headers: { host: 'harmony.test', origin, cookie: paired.cookie }
  });
  client.on('error', () => {}); t.after(() => client.terminate());
  const [code] = await once(client, 'close');
  assert.equal(code, 1009); assert.equal(env.gateway.queueBudget.total, 0);
  assert.ok(env.gateway.diagnostics.snapshot().entries.some(entry => entry.code === 'shared_queue_limit'));
});

test('per-device websocket limit applies to compressed and raw branches', { timeout: 10000 }, async t => {
  const env = await fixture(t, { gateway: { maxDeviceWebSockets: 1 } });
  const paired = await env.pair();
  const headers = { host: 'harmony.test', origin, cookie: paired.cookie };
  const first = new WebSocket(`ws://127.0.0.1:${env.port}/api/remote.mux`, { perMessageDeflate: false, headers });
  first.on('error', () => {}); t.after(() => first.terminate()); await once(first, 'open');
  const second = new WebSocket(`ws://127.0.0.1:${env.port}/api/remote.mux`, { perMessageDeflate: true, headers });
  second.on('error', () => {}); t.after(() => second.terminate());
  const [, response] = await once(second, 'unexpected-response');
  assert.equal(response.statusCode, 429); assert.equal(response.headers['x-dsh-foreverweb-error-code'], 'device_connection_limit');
  response.resume(); second.terminate(); first.terminate();
});

test('Host websocket 401 invalidates only the upstream credential in both bridge branches', { timeout: 10000 }, async t => {
  for (const compressed of [false, true]) await t.test(compressed ? 'compressed' : 'raw', async sub => {
    const env = await fixture(sub, { rejectFirstUpgrade: true });
    const paired = await env.pair();
    const headers = { host: 'harmony.test', origin, cookie: paired.cookie };
    const first = new WebSocket(`ws://127.0.0.1:${env.port}/api/remote.mux`, { perMessageDeflate: compressed, headers });
    first.on('error', () => {});
    first.on('unexpected-response', (_req, response) => { response.resume(); first.terminate(); });
    await new Promise(resolve => first.once('close', resolve));
    const state = (await request(env.port, '/mobile-access/status', { headers: { cookie: paired.cookie } })).json();
    assert.equal(state.host.state, 'authentication-failed');
    assert.equal(state.device.state, 'valid'); assert.equal(state.session.state, 'valid');
    assert.equal(env.counters.auth, 1);
    const second = new WebSocket(`ws://127.0.0.1:${env.port}/api/remote.mux`, { perMessageDeflate: compressed, headers });
    second.on('error', () => {}); sub.after(() => second.terminate());
    await once(second, 'open');
    assert.equal(env.counters.auth, 2); assert.equal(env.gateway.hostState.state, 'reachable');
    second.terminate();
  });
});

test('separate browsers retain independent grants through restart and selective revocation', { timeout: 10000 }, async t => {
  const env = await fixture(t);
  const opening = await env.gateway.access.openPairing();
  const first = await post(env.port, '/mobile-access/auth/pair', { token: opening.token, label: 'First browser' });
  assert.equal(first.status, 201);
  assert.equal((await post(env.port, '/mobile-access/auth/pair', { token: opening.token, label: 'Replay' })).status, 401);
  const second = await env.pair();
  const firstId = first.json().deviceId;
  assert.notEqual(firstId, second.deviceId);
  await env.restart();
  assert.equal((await post(env.port, '/mobile-access/auth/renew', {}, { cookie: cookies(first) })).status, 200);
  assert.equal((await post(env.port, '/mobile-access/auth/renew', {}, { cookie: second.cookie })).status, 200);
  await env.gateway.access.revokeDevice(firstId);
  assert.equal((await post(env.port, '/mobile-access/auth/renew', {}, { cookie: cookies(first) })).status, 401);
  const renewed = await post(env.port, '/mobile-access/auth/renew', {}, { cookie: second.cookie });
  assert.equal(renewed.status, 200);
  assert.equal(renewed.json().deviceId, second.deviceId);
});

test('remote users cannot reach pairing administration or removed app endpoints', { timeout: 10000 }, async t => {
  const env = await fixture(t), paired = await env.pair();
  for (const path of ['/api/foreverweb/status', '/api/foreverweb/devices', '/api/mobile-access/harmony/status', '/mobile-access/client-modules', '/mobile-access/app.webmanifest']) {
    assert.equal((await request(env.port, path, { headers: { cookie: paired.cookie } })).status, 404, path);
  }
  assert.equal((await post(env.port, '/mobile-access/auth/native-pair', {})).status, 404);
  assert.equal((await post(env.port, '/mobile-access/auth/native-renew', {})).status, 404);
});

test('missing browser credential is distinguished from expiry without deleting other devices', { timeout: 10000 }, async t => {
  const env = await fixture(t), paired = await env.pair();
  const missing = await post(env.port, '/mobile-access/auth/renew', {});
  assert.equal(missing.status, 401);
  assert.equal(missing.headers['x-dsh-foreverweb-error-code'], 'device_credential_missing');
  assert.equal(missing.json().connection.scope, 'device');
  assert.equal(env.gateway.access.listDevices().length, 1);
  assert.equal((await post(env.port, '/mobile-access/auth/renew', {}, { cookie: paired.cookie })).status, 200);
  const binding = '__Host-dsh_ma_device_id';
  const conflicted = paired.cookie + '; ' + binding + '=' + 'f'.repeat(32);
  const conflict = await post(env.port, '/mobile-access/auth/renew', {}, { cookie: conflicted });
  assert.equal(conflict.status, 401);
  assert.equal(conflict.headers['x-dsh-foreverweb-error-code'], 'device_cookie_conflict');
  assert.equal((await post(env.port, '/mobile-access/auth/renew', {}, { cookie: paired.cookie })).status, 200);
});

test('recovery pairing form stays reachable with a closed window while creation still requires a current token', { timeout: 10000 }, async t => {
  const env = await fixture(t);
  assert.equal(env.gateway.access.pairingStatus().open, false);
  const form = await request(env.port, '/mobile-access/pair');
  assert.equal(form.status, 200); assert.match(form.text, /pair-form/); assert.match(form.text, /href="\/"/);
  assert.equal((await request(env.port, '/mobile-access/pair.js')).status, 200);
  assert.equal((await post(env.port, '/mobile-access/auth/pair', { token: 'A'.repeat(43) })).status, 401);
  assert.equal(env.gateway.access.listDevices().length, 0);
  const paired = await env.pair();
  assert.equal((await request(env.port, '/mobile-access/pair')).status, 200);
  assert.equal((await post(env.port, '/mobile-access/auth/renew', {}, { cookie: paired.cookie })).status, 200);
  for (const path of ['/mobile/app', '/mobile/app/', '/mobile/app?frontend=old']) {
    const redirect = await request(env.port, path, { headers: { accept: 'text/html' } });
    assert.equal(redirect.status, 303); assert.equal(redirect.headers.location, '/');
  }
});

test('plain and compressed browser sockets preserve text and binary messages', { timeout: 10000 }, async t => {
  for (const compressed of [false, true]) await t.test(compressed ? 'compressed browser' : 'plain browser', async sub => {
    const env = await fixture(sub), paired = await env.pair();
    const socket = new WebSocket(`ws://127.0.0.1:${env.port}/api/remote.mux`, { perMessageDeflate: compressed,
      headers: { host: 'harmony.test', origin, cookie: paired.cookie } });
    socket.on('error', () => {}); sub.after(() => socket.terminate());
    await once(socket, 'open');
    let received = once(socket, 'message'); socket.send('browser round trip');
    let [message, binary] = await received; assert.equal(message.toString(), 'browser round trip'); assert.equal(binary, false);
    const bytes = Buffer.alloc(256 * 1024, 137); received = once(socket, 'message'); socket.send(bytes);
    [message, binary] = await received; assert.equal(binary, true); assert.deepEqual(message, bytes);
    assert.equal(env.gateway.hostState.state, 'reachable');
  });
});

test('resetting all grants ends existing sockets and rejects old requests and renewal', { timeout: 10000 }, async t => {
  const env = await fixture(t);
  const devices = [await env.pair(), await env.pair()];
  const sockets = [];
  for (const [index, compressed] of [false, true].entries()) {
    const socket = new WebSocket(`ws://127.0.0.1:${env.port}/api/remote.mux`, {
      perMessageDeflate: compressed,
      headers: { host: 'harmony.test', origin, cookie: devices[index].cookie },
    });
    socket.on('error', () => {});
    t.after(() => socket.terminate());
    await once(socket, 'open');
    sockets.push(socket);
  }
  const closed = sockets.map(socket => once(socket, 'close'));
  await env.gateway.access.resetDevices();
  await Promise.all(closed);
  assert.equal(env.gateway.webSockets.size, 0);
  assert.equal(env.gateway.access.listDevices().length, 0);
  for (const device of devices) {
    assert.equal((await request(env.port, '/', { headers: { cookie: device.cookie } })).status, 401);
    assert.equal((await post(env.port, '/mobile-access/auth/renew', {}, { cookie: device.cookie })).status, 401);
  }
});

test('a saved address is the custom entry and a detected tailnet name stays a recommendation', async t => {
  const detected = 'https://fixture-node.tail1234.ts.net';
  const env = await fixture(t, { dependencies: { detectedOrigin: () => detected } });
  await env.gateway.refreshDetectedOrigin();
  assert.deepEqual(env.gateway.customEntry(), { origin, source: 'manual', ready: true });
  assert.equal(env.gateway.detectedServer, undefined, 'a saved entry keeps the loopback port to itself');
  const status = await adminStatus(env.gateway);
  assert.equal(status.customOrigin, origin);
  assert.equal(status.customSource, 'manual');
  assert.equal(status.customReady, true);
  assert.equal(status.tailscaleOrigin, detected, 'the detection is still reported');
  assert.equal(status.fixedOrigin, origin, 'the existing fixedOrigin field keeps working');
  const opened = await openPairing(env.gateway, 'custom');
  assert.equal(opened.status, 201);
  assert.match(opened.pairUrl, /^https:\/\/harmony\.test\/mobile-access\/pair#instance=/);
});

test('a detected Tailscale name is served on its own loopback listener and can pair', { timeout: 10000 }, async t => {
  const detected = 'https://fixture-node.tail1234.ts.net';
  const env = await fixture(t, { gateway: { publicOrigin: '' }, dependencies: { detectedOrigin: () => detected } });
  await env.gateway.refreshDetectedOrigin();
  assert.deepEqual(env.gateway.customEntry(), { origin: detected, source: 'tailscale', ready: true });
  const port = env.gateway.detectedServer.address().port;
  const health = await request(port, '/mobile-access/health', { headers: { host: 'fixture-node.tail1234.ts.net' } });
  assert.equal(health.status, 200, 'the tailnet edge reaches the gateway on loopback');
  assert.equal((await request(port, '/mobile-access/health', { headers: { host: 'other.example' } })).status, 403);
  const status = await adminStatus(env.gateway);
  assert.equal(status.customOrigin, detected);
  assert.equal(status.customSource, 'tailscale');
  assert.equal(status.customReady, true);
  assert.equal(status.configured, true, 'a detected entry is enough to show the connection card');
  assert.ok(env.gateway.connectionRoutes().some(route => route.kind === 'tailscale' && route.base === detected));
  const opened = await openPairing(env.gateway, 'custom');
  assert.equal(opened.status, 201);
  assert.match(opened.pairUrl, /^https:\/\/fixture-node\.tail1234\.ts\.net\/mobile-access\/pair#instance=[a-f0-9]{64}&token=[A-Za-z0-9_-]{43}$/);
  const before = env.gateway.detectedServer;
  await env.gateway.refreshDetectedOrigin();
  assert.equal(env.gateway.detectedServer, before, 'an unchanged detection reuses its listener');
});

test('a custom pairing request is refused while nothing is configured', async t => {
  const env = await fixture(t, { gateway: { publicOrigin: '' } });
  assert.deepEqual(env.gateway.customEntry(), { origin: '', source: '', ready: false });
  assert.equal((await openPairing(env.gateway, 'custom')).status, 409);
  assert.equal((await openPairing(env.gateway, 'pastry')).status, 400);
});
