import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import http from 'node:http';
import { connect, createServer } from 'node:net';
import { isAbsolute } from 'node:path';
import { networkInterfaces } from 'node:os';
import tls from 'node:tls';
import WebSocket, { createWebSocketStream, WebSocketServer } from 'ws';
import { restrictPrivateFile } from './core/private-file.mjs';

const routeId = /^[a-f0-9]{32}$/;
const relayKey = /^[a-f0-9]{64}$/;
const namePattern = /^relay\.(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const maxPayload = 256 * 1024;
const streamLimit = 64;
const connectTimeout = 20000;

function endpoint(value, dedicated = false) {
  const address = new URL(value);
  if (address.protocol !== 'https:' || !(dedicated ? /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(address.hostname) : namePattern.test(address.hostname)) || address.pathname !== '/' ||
    address.username || address.password || address.search || address.hash) throw new Error('Invalid DSH Connect relay endpoint');
  return address;
}

export function relaySettings(value) {
  const address = endpoint(value?.endpoint, Boolean(value?.deviceOrigin));
  if (typeof value.route !== 'string' || typeof value.key !== 'string' || !routeId.test(value.route) || !relayKey.test(value.key)) {
    throw new Error('Invalid DSH Connect relay credentials');
  }
  const origin = value.deviceOrigin ? endpoint(value.deviceOrigin, true) : new URL(address);
  if (value.deviceOrigin && origin.host === address.host) throw new Error('Device and control hostnames must differ');
  if (!value.deviceOrigin) origin.hostname = value.route + address.hostname.slice('relay'.length);
  const transport = value.transportOrigin ? endpoint(value.transportOrigin, true).origin : undefined;
  return Object.freeze({ endpoint: address.origin, origin: origin.origin, ...(value.deviceOrigin ? { deviceOrigin: origin.origin } : {}), transportOrigin: transport,
    routed: value.routed === true, ca: value.ca, interfaceName: value.interfaceName, route: value.route, key: value.key });
}

export async function readRelaySettings(file) {
  if (!isAbsolute(file)) throw new Error('The DSH Connect relay settings path must be absolute');
  const metadata = await lstat(file);
  if (!metadata.isFile() || metadata.size > 8192) throw new Error('Invalid DSH Connect relay settings file');
  await restrictPrivateFile(file);
  const credentials = JSON.parse(await readFile(file, 'utf8'));
  let transport;
  try { transport = JSON.parse(await readFile(file + '.transport.json', 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return relaySettings(transport ? { ...credentials, transportOrigin: transport.origin, interfaceName: transport.interfaceName, ca: transport.ca } : credentials);
}

export function relayRouteKey(seed, route) {
  if (!relayKey.test(seed) || !routeId.test(route)) throw new Error('Invalid relay route key input');
  return createHmac('sha256', Buffer.from(seed, 'hex')).update('dsh-connect-relay/v1/' + route).digest('hex');
}

function bind(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(); });
  });
}

function bridge(left, right) {
  for (const [source, destination] of [[left, right], [right, left]]) {
    source.on('error', () => source.destroy());
    source.once('close', () => {
      if (!source.readableEnded) destination.destroy();
    });
    source.pipe(destination);
  }
}

function heartbeat(peer) {
  let alive = true;
  peer.on('error', () => peer.terminate());
  peer.on('pong', () => { alive = true; });
  const timer = setInterval(() => {
    if (!alive || peer.readyState !== WebSocket.OPEN) { peer.terminate(); return; }
    alive = false;
    peer.ping();
  }, 20000);
  timer.unref();
  peer.once('close', () => clearInterval(timer));
}

function reject(socket, status = '503 Service Unavailable') {
  if (!socket.destroyed) socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
}

// The reverse proxy preserves Host and handles public TLS. Route each HTTP/1.1
// connection before forwarding its original headers (including WS upgrades).
function receiveProxyHost(socket, deviceHost, dispatch) {
  let prefix = Buffer.alloc(0);
  socket.setTimeout(connectTimeout);
  socket.once('timeout', () => socket.destroy());
  const read = chunk => {
    prefix = Buffer.concat([prefix, chunk]);
    const end = prefix.indexOf('\r\n\r\n');
    if (end > 16384 || (end < 0 && prefix.length > 16384)) return socket.destroy();
    if (end < 0) return;
    socket.pause();
    socket.off('data', read);
    const hosts = prefix.subarray(0, end).toString('latin1').split('\r\n').slice(1)
      .filter(line => /^host:/i.test(line));
    if (hosts.length !== 1) return reject(socket, '400 Bad Request');
    const targets = prefix.subarray(0, end).toString('latin1').split('\r\n').slice(1)
      .filter(line => /^x-dsh-target:/i.test(line));
    const target = targets[0]?.slice('x-dsh-target:'.length).trim();
    if (targets.length > 1 || (targets.length && !routeId.test(target))) return reject(socket, '400 Bad Request');
    const host = hosts[0].slice(5).trim().toLowerCase();
    if (target && host !== deviceHost) return reject(socket, '400 Bad Request');
    if (host === deviceHost) {
      let lines = prefix.subarray(0,end).toString('latin1').split('\r\n');
      if (target) {
        if (lines.some(line => /^(cookie|authorization|sec-fetch-[^:]+):/i.test(line))) return reject(socket, '403 Forbidden');
        lines = lines.filter(line => !/^x-dsh-target:/i.test(line))
          .map(line => line.replace(/^x-dsh-device-cookie:/i, 'Cookie:'));
        lines.push('Sec-Fetch-Site: same-origin');
      }
      // The tunnel is bound to one computer until this upstream connection closes.
      if (!lines.some(line => /^upgrade:\s*websocket\s*$/i.test(line))) {
        lines = lines.filter(line => !/^connection:/i.test(line));
        lines.push('Connection: close');
      }
      prefix = Buffer.concat([Buffer.from(lines.join('\r\n'), 'latin1'), prefix.subarray(end)]);
    }
    socket.unshift(prefix);
    dispatch(socket, hosts[0].slice(5).trim().toLowerCase(), target);
  };
  socket.on('data', read);
}

export async function startRelayServer({ origin, seed, key, cert, host = '127.0.0.1', port = 443, behindProxy = false, deviceOrigin, dedicatedRoute }) {
  const address = endpoint(origin, Boolean(deviceOrigin));
  const device = deviceOrigin ? endpoint(deviceOrigin, true) : undefined;
  if (device && (!behindProxy || device.host === address.host || !routeId.test(dedicatedRoute))) throw new Error('Invalid dedicated relay route');
  if (!relayKey.test(seed)) throw new Error('Invalid DSH Connect relay seed');
  const suffix = address.hostname.slice('relay'.length);
  const peers = new Map(), pending = new Map(), connections = new Set();
  const upgrade = new WebSocketServer({ noServer: true, maxPayload, perMessageDeflate: false });
  const control = http.createServer({ maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 10000 },
    (_request, response) => response.writeHead(404).end());
  if (behindProxy && host !== '127.0.0.1' && host !== '::1') throw new Error('Proxy listener requires loopback');
  const edge = behindProxy ? createServer(socket => receiveProxyHost(socket, device?.host, (peer, hostHeader, target) => {
    const suffix = address.port ? ':' + address.port : '';
    if (suffix && !hostHeader.endsWith(suffix)) return reject(peer, '400 Bad Request');
    dispatch(peer, suffix ? hostHeader.slice(0, -suffix.length) : hostHeader, target);
  })) : tls.createServer({ key, cert, minVersion: 'TLSv1.2', handshakeTimeout: 5000, ALPNProtocols: ['http/1.1'] });
  edge.maxConnections = 512;
  edge.on('connection', socket => {
    connections.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => connections.delete(socket));
  });
  control.on('upgrade', (request, socket, head) => {
    const route = request.headers['x-dsh-relay-route'];
    const supplied = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.authorization ?? '')?.[1];
    if (request.headers.host !== address.host || typeof route !== 'string' || !routeId.test(route) || !supplied
      || !timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(relayRouteKey(seed, route), 'hex'))) {
      reject(socket, '403 Forbidden');
      return;
    }
    if (request.url === '/v1/connect') {
      if (peers.has(route)) { reject(socket, '409 Conflict'); return; }
      upgrade.handleUpgrade(request, socket, head, peer => {
        const streams = new Set();
        const idle = new Set();
        peers.set(route, { peer, streams, idle });
        heartbeat(peer);
        peer.on('message', () => peer.terminate());
        peer.once('close', () => {
          peers.delete(route);
          for (const standby of idle) standby.terminate();
          for (const stream of streams) stream.destroy();
        });
      });
      return;
    }
    if (request.url === '/v1/standby') {
      const registered = peers.get(route);
      if (!registered || registered.idle.size >= 4) return reject(socket);
      upgrade.handleUpgrade(request, socket, head, standby => {
        registered.idle.add(standby);
        heartbeat(standby);
        standby.once('close', () => registered.idle.delete(standby));
      });
      return;
    }
    const ticket = /^\/v1\/stream\/([a-f0-9]{32})$/.exec(request.url ?? '')?.[1];
    const waiting = pending.get(ticket);
    if (!waiting || waiting.route !== route || waiting.socket.destroyed) { reject(socket, '404 Not Found'); return; }
    upgrade.handleUpgrade(request, socket, head, peer => {
      pending.delete(ticket);
      clearTimeout(waiting.timer);
      peer.on('error', () => peer.terminate());
      bridge(waiting.socket, createWebSocketStream(peer));
    });
  });
  function dispatch(socket, hostname, target) {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(180000, () => socket.destroy());
    if (hostname === address.hostname) {
      const proxy = connect(control.address().port, '127.0.0.1');
      bridge(socket, proxy);
      return;
    }
    const name = hostname || '';
    const route = device ? (name === device.hostname ? (target ?? dedicatedRoute) : '') : (name.endsWith(suffix) ? name.slice(0, -suffix.length) : '');
    const registration = routeId.test(route) && peers.get(route);
    if (!registration || registration.peer.readyState !== WebSocket.OPEN || registration.streams.size >= streamLimit) {
      reject(socket);
      return;
    }
    socket.pause();
    for (const standby of registration.idle) {
      registration.idle.delete(standby);
      if (standby.readyState !== WebSocket.OPEN) continue;
      registration.streams.add(socket);
      socket.once('close', () => registration.streams.delete(socket));
      standby.send('start');
      bridge(socket, createWebSocketStream(standby));
      return;
    }
    const ticket = randomBytes(16).toString('hex');
    const timer = setTimeout(() => { pending.delete(ticket); reject(socket); }, connectTimeout);
    pending.set(ticket, { route, socket, timer });
    registration.streams.add(socket);
    socket.once('close', () => {
      clearTimeout(timer);
      pending.delete(ticket);
      registration.streams.delete(socket);
    });
    registration.peer.send(ticket, error => { if (error) socket.destroy(); });
  }
  if (!behindProxy) edge.on('secureConnection', socket => dispatch(socket, socket.servername));
  const close = async () => {
    for (const socket of connections) socket.destroy();
    for (const peer of upgrade.clients) peer.terminate();
    await Promise.all([edge, control].filter(server => server.listening).map(server => new Promise(resolve => server.close(resolve))));
  };
  try {
    await bind(control, 0, '127.0.0.1');
    await bind(edge, port, host);
    if (!behindProxy && port === 0) address.port = String(edge.address().port);
    if (!behindProxy && Number(address.port || 443) !== edge.address().port) throw new Error('Relay origin must match the public TLS port');
    return { port: edge.address().port, close };
  } catch (error) { await close(); throw error; }
}

export function startRelayAgent({ settings, gatewayPort, ca, lookup }) {
  const configuration = relaySettings(settings);
  const headers = { authorization: 'Bearer ' + configuration.key, 'x-dsh-relay-route': configuration.route };
  const streams = new Set();
  const idle = new Set();
  let control, timer, closed = false, online = false, retry = 500;
  const websocket = path => {
    const localAddress = networkInterfaces()[configuration.interfaceName]?.find(item => !item.internal && item.family === 'IPv4')?.address;
    return new WebSocket((configuration.transportOrigin || configuration.endpoint).replace(/^https:/, 'wss:') + path,
      { headers, ca: ca ?? configuration.ca, localAddress, lookup, handshakeTimeout: connectTimeout, maxPayload, perMessageDeflate: false });
  };
  let refill;
  const fill = () => {
    if (closed || !online) return;
    while (idle.size < 3 && streams.size < streamLimit) {
      const standby = websocket('/v1/standby');
      idle.add(standby);
      streams.add(standby);
      standby.on('error', () => standby.terminate());
      standby.once('message', (message, binary) => {
        if (binary || String(message) !== 'start') return standby.terminate();
        idle.delete(standby);
        bridge(createWebSocketStream(standby), connect(gatewayPort, '127.0.0.1'));
        fill();
      });
      standby.once('close', () => { idle.delete(standby); streams.delete(standby); });
    }
  };
  const connectControl = () => {
    control = websocket('/v1/connect');
    control.on('error', () => control.terminate());
    control.on('open', () => {
      online = true; retry = 500; heartbeat(control);
      fill();
      refill = setInterval(fill, 5000);
      refill.unref();
    });
    control.on('message', (data, binary) => {
      const ticket = String(data);
      if (binary || !routeId.test(ticket) || streams.size >= streamLimit) return;
      const peer = websocket('/v1/stream/' + ticket);
      streams.add(peer);
      peer.on('error', () => peer.terminate());
      peer.once('close', () => streams.delete(peer));
      peer.once('open', () => bridge(createWebSocketStream(peer), connect(gatewayPort, '127.0.0.1')));
    });
    control.once('close', () => {
      clearInterval(refill);
      online = false;
      for (const stream of streams) stream.terminate();
      if (closed) return;
      timer = setTimeout(connectControl, retry + Math.floor(Math.random() * 250));
      timer.unref();
      retry = Math.min(retry * 2, 15000);
    });
  };
  connectControl();
  return {
    get online() { return online; },
    close() {
      closed = true; online = false;
      clearTimeout(timer);
      for (const stream of streams) stream.terminate();
      control.terminate();
    },
  };
}
