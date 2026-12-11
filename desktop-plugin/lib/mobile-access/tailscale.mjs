import { execFile } from 'node:child_process';
import { join } from 'node:path';

// Tailscale Serve/Funnel publishes this computer under a `*.ts.net` HTTPS name
// and forwards it to one loopback port. Reading that configuration is the only
// way to offer the address without asking the user to copy it by hand. The
// probe is read-only, bounded, and silent: a machine without Tailscale, a
// stopped backend, a missing CLI or a sandboxed spawn must all look like
// "nothing detected" and must never delay the settings page.
const PROBE_TIMEOUT_MS = 1500;
const MAX_OUTPUT_BYTES = 128 * 1024;
const REFRESH_INTERVAL_MS = 15000;
const TS_NET_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.ts\.net$/i;
// `BackendState` decides whether the published name is reachable at all; an
// offline daemon keeps its serve configuration but cannot answer on it.
const RUNNING = new Set(['Running']);
const CLI_CANDIDATES = () => process.platform === 'win32'
  ? ['tailscale', join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe'),
    join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Tailscale', 'tailscale.exe')]
  : process.platform === 'darwin' ? ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'] : ['tailscale'];

function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : undefined;
  } catch { return undefined; }
}

function urlPort(value) {
  try {
    const url = new URL(String(value));
    return Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  } catch { return undefined; }
}

function httpsOrigin(host, port) {
  const name = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  if (!TS_NET_HOST.test(name) || !Number.isSafeInteger(port) || port < 1 || port > 65535) return '';
  return port === 443 ? 'https://' + name : 'https://' + name + ':' + port;
}

function proxyPorts(handlers) {
  const ports = [];
  if (!handlers || typeof handlers !== 'object') return ports;
  for (const handler of Object.values(handlers)) {
    const port = handler && typeof handler.Proxy === 'string' ? urlPort(handler.Proxy) : undefined;
    if (Number.isSafeInteger(port)) ports.push(port);
  }
  return ports;
}

// `tailscale serve|funnel status --json` publishes `{ Web: { "host:443": { Handlers: { "/": { Proxy } } } } }`.
// Only the top-level `Web` map counts: `Foreground` is a temporary session that
// points at some other process.
export function tailscaleOriginsFromJson(text) {
  const entries = [];
  const data = parseJson(text);
  const web = data && typeof data === 'object' ? data.Web : undefined;
  if (!web || typeof web !== 'object') return entries;
  for (const [authority, value] of Object.entries(web)) {
    const match = /^(.*?)(?::(\d+))?$/.exec(String(authority));
    const origin = httpsOrigin(match?.[1], Number(match?.[2] || 443));
    if (!origin) continue;
    entries.push({ origin, proxies: proxyPorts(value && value.Handlers) });
  }
  return entries;
}

// Older CLIs print the same routes as a small table:
//   https://machine.tailnet.ts.net (Funnel on)
//   |-- / proxy http://127.0.0.1:3446
// The `#` preamble repeats the names without their proxy targets, so it is skipped.
export function tailscaleOriginsFromText(text) {
  const entries = [];
  let current;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const proxy = current && /proxy\s+(\S+)/i.exec(line);
    if (proxy) {
      const port = urlPort(proxy[1]);
      if (Number.isSafeInteger(port)) current.proxies.push(port);
      continue;
    }
    const address = /https:\/\/([a-z0-9.-]+\.ts\.net)(?::(\d+))?/i.exec(line);
    if (!address) continue;
    const origin = httpsOrigin(address[1], Number(address[2] || 443));
    current = origin ? { origin, proxies: [] } : undefined;
    if (current) entries.push(current);
  }
  return entries;
}

// The gateway port is what makes a published name usable: an entry forwarded to
// some other local port belongs to a different service. Entries with no proxy
// information (older text output) stay usable because nothing contradicts them.
export function chooseTailscaleOrigin({ status = '', serve = '', funnel = '' } = {}, port) {
  const state = parseJson(status)?.BackendState;
  if (typeof state === 'string' && !RUNNING.has(state)) return '';
  const entries = [], seen = new Set();
  for (const entry of [...tailscaleOriginsFromJson(funnel), ...tailscaleOriginsFromText(funnel),
    ...tailscaleOriginsFromJson(serve), ...tailscaleOriginsFromText(serve)]) {
    if (!entry.origin || seen.has(entry.origin)) continue;
    seen.add(entry.origin); entries.push(entry);
  }
  const routed = entries.find(entry => entry.proxies.includes(port));
  if (routed) return routed.origin;
  return entries.find(entry => !entry.proxies.length)?.origin ?? '';
}

function attempt(file, args, timeout) {
  return new Promise(done => {
    try {
      execFile(file, args, { timeout, windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES, encoding: 'utf8' },
        (error, stdout) => done(error || typeof stdout !== 'string' ? '' : stdout.trim()));
    } catch { done(''); }
  });
}

// PATH first, then the platform's default install location: on Windows the CLI
// is not usually on PATH, and a missing binary must stay a non-event.
export async function runTailscale(args, { timeout = PROBE_TIMEOUT_MS } = {}) {
  for (const file of CLI_CANDIDATES()) {
    const output = await attempt(file, args, timeout);
    if (output) return output;
  }
  return '';
}

async function command(run, base) {
  const json = await probe(run, [...base, '--json']);
  if (json) return { json, text: '' };
  return { json: '', text: await probe(run, base) };
}

// A sandboxed spawn can fail synchronously (EPERM) as well as asynchronously;
// both outcomes mean "no Tailscale answer", never an exception.
async function probe(run, args) {
  try {
    const output = await run(args);
    return typeof output === 'string' ? output.trim() : '';
  } catch { return ''; }
}

export async function detectTailscaleOrigin({ run = runTailscale, port } = {}) {
  const [status, serve, funnel] = await Promise.all([
    probe(run, ['status', '--json']), command(run, ['serve', 'status']), command(run, ['funnel', 'status']),
  ]);
  return chooseTailscaleOrigin({ status, serve: serve.json || serve.text, funnel: funnel.json || funnel.text }, port);
}

// One shared reading of the CLI, refreshed at most every `intervalMs`. The
// settings page polls /status, so a subscription is all the wiring needed; the
// first read happens in the background and never blocks startup.
export function tailscaleDiscovery({ run = runTailscale, port, now = () => Date.now(), intervalMs = REFRESH_INTERVAL_MS } = {}) {
  let origin = '', checkedAt = 0, inflight;
  const listeners = new Set();
  const refresh = () => {
    if (inflight) return inflight;
    if (checkedAt && now() - checkedAt < intervalMs) return Promise.resolve(origin);
    const settle = next => {
      checkedAt = now();
      if (next === origin) return origin;
      origin = next;
      for (const listener of [...listeners]) { try { listener(origin); } catch { /* a listener must not break detection */ } }
      return origin;
    };
    inflight = detectTailscaleOrigin({ run, port }).then(settle, () => settle('')).finally(() => { inflight = undefined; });
    return inflight;
  };
  return {
    origin: () => origin,
    refresh,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}