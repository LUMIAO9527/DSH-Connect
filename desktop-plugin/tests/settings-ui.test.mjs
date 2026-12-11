import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');

const relay = 'https://relay.example/r/route-fixture';
const status = {
  configured: true, version: '1.0.14', editable: true,
  gateway: { origin: 'http://127.0.0.1:12875' },
  lanOrigin: '', localNetwork: false, fixedOrigin: '',
  relayOrigin: '', relayBase: '', relayAvailable: false, remoteAvailable: false,
  customOrigin: '', customSource: '', customReady: false, tailscaleOrigin: '',
};
const devices = [
  { id: 'a'.repeat(32), label: 'Mobile device', createdAt: 1, expiresAt: Date.now() + 86400000, lastSeenAt: Date.now() },
  { id: 'b'.repeat(32), label: 'Mate 80', createdAt: 1, expiresAt: Date.now() + 86400000, lastSeenAt: Date.now() }
];
const tailscale = 'https://matebook.tail1234.ts.net';

const response = value => ({ ok: true, status: 200, json: async () => value });
const text = node => typeof node === 'string' ? node : (node?.children || []).map(text).join('');
const all = tree => tree && typeof tree === 'object' ? [tree, ...tree.children.flatMap(all)] : [];
const button = (nodes, label) => nodes.find(node => node.type === 'button' && !hasClass(node, 'dfw-slot-hidden')
  && ((node.props['aria-label'] || text(node)) === label || node.props.title === label));
const copyButton = nodes => nodes.find(node => node.type === 'button' && node.props['aria-label'] === '复制链接');
const className = node => String(node.props.className || '');
const hasClass = (node, name) => className(node).split(' ').includes(name);

async function flush() { for (let index = 0; index < 24; index++) await Promise.resolve(); }

async function mount(overrides = {}, options = {}) {
  let module, component, index = 0;
  const states = [], refs = [], requests = [], effects = [], intervals = [], copied = [];
  const timeouts = new Set();
  const deviceList = options.devices ?? devices;
  const pairingLifetime = options.pairingLifetime ?? 600000;
  const active = { status: { ...status, ...overrides } };
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
    useState(initial) { const key = index++; if (!(key in states)) states[key] = initial; return [states[key], value => { states[key] = typeof value === 'function' ? value(states[key]) : value; }]; },
    useEffect(callback) { effects.push(callback); },
    useRef(initial) { const key = index++; if (!(key in refs)) refs[key] = { current: initial }; return refs[key]; }
  };
  const originFor = mode => mode === 'lan' ? active.status.lanOrigin
    : mode === 'relay' ? (active.status.relayBase || active.status.relayOrigin) : active.status.customOrigin;
  const fetch = async (url, settings = {}) => {
    const entry = { url: String(url), method: settings.method || 'GET', body: settings.body ? JSON.parse(settings.body) : undefined };
    requests.push(entry);
    if (entry.url.endsWith('/status')) return response(active.status);
    if (entry.url.endsWith('/updates/status')) return response({ current: '1.0.14', message: '更新保留连接地址和已配对设备。' });
    if (entry.url.endsWith('/updates/check')) {
      if (options.failUpdateCheck) throw new Error('更新服务不可用');
      return response(options.updateCheck ?? { current: '1.0.14', stage: 'current', available: false });
    }
    if (entry.url.endsWith('/updates/apply')) return response({ ...options.updateCheck, stage: 'downloading' });
    if (entry.url.endsWith('/devices')) return response({ devices: deviceList });
    if (entry.url.endsWith('/plugins')) return response({ plugins: [
      { id: 'dsh-pet', name: 'dsh-pet' },
      { id: 'dshmarket', name: 'dshmarket' },
      { id: '@michengai/dsh-skills-manager', name: '@michengai/dsh-skills-manager' }
    ], disabled: options.disabled ?? [] });
    if (entry.url.endsWith('/devices/rename')) {
      const target = deviceList.find(device => device.id === entry.body.deviceId);
      return response({ device: { ...target, label: entry.body.label.trim() } });
    }
    if (entry.url.endsWith('/custom-origin')) {
      const origin = entry.body.origin || active.status.tailscaleOrigin;
      active.status = { ...active.status, customOrigin: origin,
        customSource: entry.body.origin ? 'manual' : origin ? 'tailscale' : '', customReady: Boolean(origin) };
      return response({ saved: true, origin: entry.body.origin });
    }
    if (entry.url.endsWith('/pairing/open')) {
      if (options.failPairing) return { ok: false, status: 409, json: async () => ({ message: '连接暂不可用' }) };
      const origin = originFor(entry.body.mode);
      return response({ pairUrl: (origin || 'https://pair.example') + '/mobile-access/pair#token=fixture',
        qrSvg: '<svg></svg>', expiresAt: Date.now() + pairingLifetime, mode: entry.body.mode });
    }
    return response({});
  };
  const window = { __ModuleLoader__: { load(value) { module = value.factory(name => name === 'react' ? react : {}); } } };
  const document = { querySelector: () => null, querySelectorAll: () => [], hidden: false };
  const navigator = { clipboard: { writeText: async value => { copied.push(value); } } };
  vm.runInNewContext(source, { window, document, navigator, fetch, AbortController, console,
    location: { protocol: 'http:', hostname: '127.0.0.1' },
    setTimeout: (fn, ms) => { const timer = { fn, ms }; timeouts.add(timer); return timer; },
    clearTimeout: timer => timeouts.delete(timer),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }, clearInterval: () => {} });
  module.apply({ effect: setup => setup(), slots: { inject: (_name, setup) => setup(), register: (_options, value) => { component = value; } } });
  const render = () => { index = 0; return component(); };
  const flushEffects = () => { for (const effect of effects.splice(0)) effect(); };
  render();
  flushEffects();
  await flush();
  return { render: () => all(render()), flushEffects, requests, intervals, copied, timeouts,
    get status() { return active.status; },
    async settle() { render(); flushEffects(); await flush(); return all(render()); } };
}

test('mobile plugin switch sends the disabled list to the gateway', async () => {
  const view = await mount();
  let nodes = view.render();
  const toggle = nodes.find(node => node.type === 'button' && node.props.role === 'switch' && node.props['aria-label'] === 'dsh-pet在手机端加载');
  assert.ok(toggle);
  assert.equal(toggle.props['aria-checked'], true);
  assert.equal(toggle.props.className, 'dfw-plugin-tile', 'the whole tile is the switch');
  toggle.props.onClick();
  await flush();
  const request = view.requests.find(entry => entry.method === 'POST' && entry.url.endsWith('/plugins'));
  assert.deepEqual(request.body, { disabled: ['dsh-pet'] });
  nodes = view.render();
  const updated = nodes.find(node => node.type === 'button' && node.props.role === 'switch' && node.props['aria-label'] === 'dsh-pet在手机端加载');
  assert.equal(updated.props['aria-checked'], false);
  assert.ok(String(updated.props.className).includes('is-off'));
});

test('the device refresh keeps its icon and label while busy', async () => {
  const view = await mount();
  const label = '刷新已配对设备';
  const refresh = () => button(view.render(), label);
  const before = view.requests.filter(entry => entry.url.endsWith('/devices')).length;
  const checkButton = busy => {
    const control = refresh();
    assert.equal(control.props['aria-label'], label);
    assert.equal(control.props.title, label);
    assert.equal(control.props.disabled, busy);
    assert.equal(control.props['aria-busy'], busy);
    assert.ok(hasClass(control, 'dfw-icon-button'));
    assert.ok(hasClass(control, 'dfw-devices-refresh'));
    assert.deepEqual(Array.from(control.children, child => child.type), ['svg']);
  };
  checkButton(false);
  refresh().props.onClick();
  checkButton(true);
  await flush();
  checkButton(false);
  assert.equal(view.requests.filter(entry => entry.url.endsWith('/devices')).length, before + 1);
  assert.ok(view.render().some(node => node.props.role === 'status' && text(node) === '已刷新'));
});

test('the plugin shelf moved into a collapsed 高级 card with real names', async () => {
  const view = await mount({}, { disabled: ['dshmarket'] });
  const nodes = view.render();
  const shelf = nodes.find(node => node.type === 'details');
  assert.ok(shelf, 'the advanced block is a native details element');
  assert.equal(shelf.props.className, 'dfw-card dfw-adv-card');
  assert.equal('open' in shelf.props, false, 'it starts collapsed');
  const summary = shelf.children.find(node => node.props.className === 'dfw-adv-summary');
  assert.equal(text(summary.children.find(node => node.props.className === 'dfw-adv-title')), '高级');
  assert.equal(text(summary.children.find(node => node.props.className === 'dfw-adv-sub')), '手机端插件 · 1/3 已关闭');
  assert.ok(summary.children.some(node => node.props.className === 'dfw-adv-chevron'), 'the chevron is the disclosure affordance');
  const body = shelf.children.find(node => node.props.className === 'dfw-adv-body');
  assert.ok(text(body).includes('关闭后仅手机端不加载，电脑端照常运行。'));
  const names = body.children.flatMap(all).filter(node => node.props.className === 'dfw-plugin-name').map(text);
  assert.deepEqual(names, ['dsh-pet', 'dshmarket', 'dsh-skills-manager']);
  const scoped = body.children.flatMap(all).find(node => node.type === 'button' && node.props['aria-label'] === 'dsh-skills-manager在手机端加载');
  assert.equal(scoped.props.title, '@michengai/dsh-skills-manager', 'the full bootstrap id stays available');
});

test('the plugin save hint stays inline and only appears as transient feedback', async () => {
  const view = await mount();
  let nodes = view.render();
  const tile = nodes.find(node => node.type === 'button' && node.props['aria-label'] === 'dshmarket在手机端加载');
  tile.props.onClick();
  await flush();
  nodes = view.render();
  const body = nodes.find(node => node.type === 'details').children.find(node => node.props.className === 'dfw-adv-body');
  const saved = body.children.find(node => node.props.className === 'dfw-saved');
  assert.ok(saved, 'saving reports next to the note');
  assert.equal(text(saved), '已保存，手机刷新后生效');
});

test('connection and device sections replace expanding notices with button feedback', async () => {
  const view = await mount({ relayAvailable: true, relayBase: relay });
  let nodes = await view.settle();
  assert.ok(nodes.find(node => node.type === 'h4' && text(node) === '连接与访问'));
  assert.ok(nodes.find(node => node.type === 'h4' && text(node) === '已配对设备'));
  assert.equal(nodes.some(node => String(node.props.className || '').includes('dfw-notice')), false);

  const copy = copyButton(nodes);
  const field = nodes.find(node => hasClass(node, 'dfw-addr-actions'));
  assert.deepEqual(Array.from(field.children.filter(Boolean)), [copy]);
  assert.equal(copy.props.title, '复制链接');
  assert.equal(text(copy), '');
  const iconPath = node => node.children[0].children[0].props.d;
  const initialIcon = iconPath(copy);
  copy.props.onClick();
  await flush();
  nodes = view.render();
  assert.deepEqual(view.copied, [relay + '/mobile-access/pair#token=fixture']);
  assert.equal(copyButton(nodes).props['data-copied'], true);
  assert.notEqual(iconPath(copyButton(nodes)), initialIcon);
  const reset = [...view.timeouts].find(timer => timer.ms === 1600);
  assert.ok(reset, 'the checkmark lasts 1.6 seconds');
  reset.fn();
  nodes = view.render();
  assert.equal(iconPath(copyButton(nodes)), initialIcon);

  const rename = button(nodes, '重命名');
  assert.ok(rename);
  rename.props.onClick();
  nodes = view.render();
  assert.ok(button(nodes, '保存'), 'the first device action slot becomes Save');
  const name = nodes.find(node => node.type === 'input' && node.props['aria-label'] === '设备名称' && !hasClass(node, 'dfw-slot-hidden'));
  assert.ok(name);
  name.props.onChange({ target: { value: 'Mate 80 Pro' } });
  nodes = view.render();
  button(nodes, '保存').props.onClick();
  await flush();
  const request = view.requests.find(entry => entry.url.endsWith('/devices/rename'));
  assert.deepEqual({ method: request.method, deviceId: request.body.deviceId, label: request.body.label },
    { method: 'POST', deviceId: 'a'.repeat(32), label: 'Mate 80 Pro' });
  nodes = view.render();
  assert.ok(nodes.find(node => node.props.className === 'dfw-device-name' && text(node) === 'Mate 80 Pro'));
  assert.ok(button(nodes, '已命名'));

  button(nodes, '撤销授权').props.onClick();
  nodes = view.render();
  assert.ok(button(nodes, '确认撤销'), 'revoke asks for confirmation through the button label');
});

test('the open panel picks up a pairing made in another browser', async () => {
  const list = [];
  const view = await mount({}, { devices: list });
  let nodes = view.render();
  assert.ok(nodes.find(node => node.props.className === 'dfw-empty'));
  assert.ok(text(nodes.find(node => node.props.className === 'dfw-empty')).includes('暂无已配对设备，扫码或打开链接后自动加入。'));
  list.push({ id: 'c'.repeat(32), label: 'Mate 80', createdAt: 1, expiresAt: Date.now() + 86400000, lastSeenAt: Date.now() });
  const poll = view.intervals.filter(entry => entry.ms === 5000).at(-1);
  assert.ok(poll, 'the open panel polls the device list');
  await poll.fn();
  await flush();
  nodes = view.render();
  assert.ok(nodes.find(node => node.props.className === 'dfw-device-name' && text(node) === 'Mate 80'),
    'a device paired on the phone appears without reopening the settings');
  list.push({ id: 'd'.repeat(32), label: 'iPad', createdAt: 1, expiresAt: Date.now() + 86400000, lastSeenAt: Date.now() });
  await poll.fn();
  await flush();
  nodes = view.render();
  assert.ok(nodes.some(node => node.props.role === 'status' && text(node) === '新设备已配对'));
});

test('the connection grid keeps both segmented controls in their own rows', async () => {
  const view = await mount();
  const nodes = view.render();
  const segs = nodes.filter(node => hasClass(node, 'dfw-seg'));
  assert.equal(segs.length, 2);
  assert.equal(segs[0].props.role, 'tablist');
  assert.equal(segs[0].props['aria-label'], '连接方式');
  assert.deepEqual(segs[0].children.map(node => text(node)), ['公网中继', '局域网', '自定义入口']);
  assert.equal(segs[1].props.role, 'tablist');
  assert.equal(segs[1].props['aria-label'], '链接类型');
  assert.deepEqual(segs[1].children.map(node => text(node)), ['永久', '临时']);
  assert.equal(nodes.some(node => node.props.className === 'dfw-label'), false, 'the two caption labels are gone');
  assert.equal(nodes.some(node => node.props.className === 'dfw-panel-desc'), false, 'no duplicated description block');
  assert.equal(nodes.some(node => node.props.className === 'dfw-panel-route'), false, 'no duplicated route line');
});

test('every route stays visible and switching changes the address and status line', async () => {
  const view = await mount({ lanOrigin: 'https://192.168.1.141:3446', localNetwork: true });
  let nodes = await view.settle();
  const tab = label => nodes.find(node => node.type === 'button' && node.props.role === 'tab' && text(node) === label);
  assert.ok(tab('公网中继') && tab('局域网') && tab('自定义入口'), 'the missing routes are not hidden');
  assert.equal(tab('公网中继').props['aria-selected'], true, 'relay is the default route');

  tab('局域网').props.onClick();
  nodes = await view.settle();
  const address = () => nodes.find(node => node.props.className === 'dfw-link');
  assert.equal(address().props.value, 'https://192.168.1.141:3446/mobile-access/pair#token=fixture');
  assert.equal(address().props.readOnly, true);
  const hint = () => text(nodes.find(node => hasClass(node, 'dfw-hint-line')));
  assert.equal(hint(), '同一 Wi-Fi 直连 · 首次扫码或打开链接配对，下次直接访问');
  assert.equal(view.requests.filter(entry => entry.url.endsWith('/pairing/open')).at(-1).body.mode, 'lan');
});

test('the relay route offers a retry while the relay is still connecting', async () => {
  const view = await mount();
  let nodes = await view.settle();
  const address = nodes.find(node => node.props.className === 'dfw-link');
  assert.equal(address.props.value, '');
  assert.equal(address.props.placeholder, '正在连接公网中继…');
  assert.ok(button(nodes, '重试'));
  assert.ok(nodes.some(node => hasClass(node, 'dfw-qr-slot') && hasClass(node, 'is-connecting')));
  assert.ok(nodes.some(node => hasClass(node, 'dfw-qr-slot') && hasClass(node, 'is-connecting')));
  button(nodes, '临时').props.onClick();
  nodes = await view.settle();
  assert.ok(nodes.some(node => hasClass(node, 'dfw-qr-slot') && hasClass(node, 'is-connecting')));
  assert.equal(view.requests.filter(entry => entry.url.endsWith('/pairing/open')).length, 0);
  button(nodes, '重试').props.onClick();
  await flush();
  assert.ok(view.requests.filter(entry => entry.url.endsWith('/status')).length >= 2, 'retry re-reads the gateway status');
});

test('the LAN route asks to detect again when no private address was found', async () => {
  const view = await mount();
  let nodes = view.render();
  nodes.find(node => node.type === 'button' && text(node) === '局域网').props.onClick();
  nodes = await view.settle();
  const address = nodes.find(node => node.props.className === 'dfw-link');
  assert.equal(address.props.placeholder, '未检测到可用局域网地址');
  assert.ok(button(nodes, '重试'));
  assert.equal(text(nodes.find(node => hasClass(node, 'dfw-hint-line'))), '未检测到可用局域网地址');
});

test('a detected Tailscale entry is shown with its source and can be overwritten by hand', async () => {
  const view = await mount({ customOrigin: tailscale, customSource: 'tailscale', customReady: true, tailscaleOrigin: tailscale });
  let nodes = view.render();
  nodes.find(node => node.type === 'button' && text(node) === '自定义入口').props.onClick();
  nodes = await view.settle();
  const address = () => nodes.find(node => node.props.className === 'dfw-link');
  const hint = () => text(nodes.find(node => hasClass(node, 'dfw-hint-line')));
  assert.equal(address().props.value, tailscale + '/mobile-access/pair#token=fixture');
  assert.equal(address().props.readOnly, true, 'the display state is read only');
  assert.equal(hint(), 'Tailscale 入口 · 首次扫码或打开链接配对，下次直接访问');
  assert.equal(button(nodes, '编辑') !== undefined, true, 'a compact edit control sits beside the address');
  assert.equal(nodes.some(node => hasClass(node, 'dfw-qr-slot')), true, 'a ready entry brings its QR code');

  button(nodes, '临时').props.onClick();
  nodes = await view.settle();
  assert.ok(address().props.value.startsWith(tailscale + '/mobile-access/pair#'));
  button(nodes, '编辑').props.onClick();
  nodes = await view.settle();
  assert.equal(address().props.readOnly, false);
  assert.equal(hint(), '输入本机 Tailscale 或任意 HTTPS 入口');
  address().props.onChange({ target: { value: 'https://dsh.lumierex.cn' } });
  nodes = await view.settle();
  button(nodes, '保存').props.onClick();
  await flush();
  const saved = view.requests.find(entry => entry.url.endsWith('/custom-origin'));
  assert.deepEqual(saved.body, { origin: 'https://dsh.lumierex.cn' });
  assert.equal(view.status.customOrigin, 'https://dsh.lumierex.cn', 'the saved entry becomes the custom origin');
  nodes = await view.settle();
  assert.equal(address().props.value, 'https://dsh.lumierex.cn/');
  assert.equal(hint(), '入口已保存', 'the saved entry is confirmed on the one status line');

  button(nodes, '编辑').props.onClick();
  nodes = await view.settle();
  address().props.onChange({ target: { value: '' } });
  nodes = await view.settle();
  assert.ok(button(nodes, '清空'), 'emptying the field turns the primary action into a clear');
});

test('clearing a saved custom entry is sent as an empty origin', async () => {
  const view = await mount({ customOrigin: 'https://dsh.lumierex.cn', customSource: 'manual', customReady: true });
  let nodes = view.render();
  nodes.find(node => node.type === 'button' && text(node) === '自定义入口').props.onClick();
  nodes = await view.settle();
  const addressActions = () => Array.from(nodes.find(node => hasClass(node, 'dfw-addr-actions')).children,
    node => node.props['aria-label']);
  assert.deepEqual(addressActions(), ['编辑', '复制链接']);
  button(nodes, '编辑').props.onClick();
  nodes = await view.settle();
  assert.deepEqual(addressActions(), ['保存', '取消']);
  assert.ok(button(nodes, '取消'), 'an existing value keeps a cancel affordance');
  assert.equal(button(nodes, '保存').props.disabled, false, 'the unchanged value stays savable');
  const input = nodes.find(node => node.props.className === 'dfw-link');
  input.props.onChange({ target: { value: '' } });
  nodes = await view.settle();
  assert.ok(button(nodes, '清空'), 'an empty draft over an existing entry offers to clear it');
  button(nodes, '清空').props.onClick();
  await flush();
  const saved = view.requests.find(entry => entry.url.endsWith('/custom-origin'));
  assert.deepEqual(saved.body, { origin: '' });
  assert.equal(view.status.customOrigin, '');
  nodes = await view.settle();
  assert.equal(nodes.find(node => node.props.className === 'dfw-link').props.placeholder, 'https://your-host.ts.net');
  assert.equal(text(nodes.find(node => hasClass(node, 'dfw-hint-line'))), '入口已清空');
  const cleared = await mount({ customOrigin: '', customSource: '', customReady: false });
  let fresh = cleared.render();
  fresh.find(node => node.type === 'button' && text(node) === '自定义入口').props.onClick();
  fresh = await cleared.settle();
  assert.equal(text(fresh.find(node => hasClass(node, 'dfw-hint-line'))), '输入本机 Tailscale 或任意 HTTPS 入口');
});

test('clearing a manual entry restores the detected Tailscale address', async () => {
  const tailscale = 'https://node.tail9999.ts.net';
  const view = await mount({ customOrigin: 'https://computer.example.com', customSource: 'manual',
    customReady: true, tailscaleOrigin: tailscale });
  button(view.render(), '自定义入口').props.onClick();
  button(await view.settle(), '编辑').props.onClick();
  const address = nodes => nodes.find(node => node.props.className === 'dfw-link');
  address(await view.settle()).props.onChange({ target: { value: '' } });
  button(await view.settle(), '清空').props.onClick();
  await flush();
  assert.equal(address(await view.settle()).props.value, tailscale + '/');
});

test('an unconfigured custom entry shows the writable address bar straight away', async () => {
  const view = await mount();
  let nodes = view.render();
  nodes.find(node => node.type === 'button' && text(node) === '自定义入口').props.onClick();
  nodes = await view.settle();
  const input = nodes.find(node => node.props.className === 'dfw-link');
  assert.equal(input.props.readOnly, false);
  assert.equal(input.props.placeholder, 'https://your-host.ts.net');
  assert.equal(text(nodes.find(node => hasClass(node, 'dfw-hint-line'))), '输入本机 Tailscale 或任意 HTTPS 入口');
  assert.equal(button(nodes, '保存').props.disabled, true);
  assert.equal(button(nodes, '取消'), undefined, 'nothing to cancel yet');
  assert.ok(nodes.some(node => hasClass(node, 'dfw-qr-slot') && hasClass(node, 'is-unready')));
});

test('the permanent QR is generated on open and refreshed in place', async () => {
  const view = await mount({ relayAvailable: true, relayBase: relay });
  let nodes = await view.settle();
  const body = () => nodes.find(node => hasClass(node, 'dfw-conn'));
  assert.deepEqual(Array.from(body().children, node => node.props.className),
    ['dfw-seg dfw-mode', 'dfw-link-row', 'dfw-addr-row is-copy-only', 'dfw-hint-line', 'dfw-qr-slot is-ready']);
  const css = text(nodes.find(node => node.type === 'style'));
  assert.match(css, /grid-template-areas:"mode qr" "link qr" "addr qr" "hint qr"/);
  assert.match(css, /@container dsh-connect-settings \(max-width: 440px\)\s*\{[^}]+grid-template-rows:36px 36px 40px 20px 184px;grid-template-areas:"mode" "link" "addr" "hint" "qr"/);
  const slot = () => nodes.find(node => hasClass(node, 'dfw-qr-slot'));
  assert.ok(slot());
  assert.equal(slot().props['aria-label'], '配对二维码');
  assert.ok(String(slot().children[0].props.dangerouslySetInnerHTML.__html).startsWith('<svg'));
  const opened = view.requests.filter(entry => entry.url.endsWith('/pairing/open'));
  assert.equal(opened.length, 1, 'opening the page is enough to get a QR code');
  assert.equal(opened[0].body.mode, 'relay');
  const address = nodes.find(node => node.props.className === 'dfw-link');
  assert.equal(address.props.value, relay + '/mobile-access/pair#token=fixture');
  assert.equal(text(nodes.find(node => hasClass(node, 'dfw-hint-line'))), '跨网络可用 · 首次扫码或打开链接配对，下次直接访问');
  assert.ok(hasClass(button(nodes, '刷新二维码'), 'dfw-link-refresh'));
  assert.equal(copyButton(nodes).props.disabled, false);
  button(nodes, '刷新二维码').props.onClick();
  await flush();
  assert.equal(view.requests.filter(entry => entry.url.endsWith('/pairing/open')).length, 2);
});

test('switching to temporary automatically opens one pairing and shows its address, QR and countdown', async () => {
  const view = await mount({ lanOrigin: 'https://192.168.1.141:3446', localNetwork: true });
  let nodes = await view.settle();
  nodes.find(node => node.type === 'button' && text(node) === '局域网').props.onClick();
  nodes = await view.settle();
  const opened = () => view.requests.filter(entry => entry.url.endsWith('/pairing/open'));
  const before = opened().length;
  button(nodes, '临时').props.onClick();
  nodes = await view.settle();
  assert.equal(opened().length, before + 1);
  assert.deepEqual(opened().at(-1).body, { ttlMs: 600000, mode: 'lan' });
  assert.ok(String(nodes.find(node => node.props.className === 'dfw-link').props.value).includes('/pair#token='));
  assert.equal(text(nodes.find(node => hasClass(node, 'dfw-hint-line'))), '10 分钟一次性链接 · 剩余 10:00');
  assert.ok(nodes.some(node => hasClass(node, 'dfw-qr-slot')), 'the QR appears once the temporary link exists');
  assert.equal(copyButton(nodes).props.disabled, false);
  nodes = await view.settle();
  assert.equal(opened().length, before + 1);
  button(nodes, '刷新二维码').props.onClick();
  await flush();
  assert.equal(opened().length, before + 2);
});

test('an expired temporary pairing dims the QR and refreshes it in place', async () => {
  const view = await mount({ lanOrigin: 'https://192.168.1.141:3446', localNetwork: true }, { pairingLifetime: -1 });
  let nodes = await view.settle();
  nodes.find(node => node.type === 'button' && text(node) === '局域网').props.onClick();
  nodes = await view.settle();
  nodes.find(node => node.type === 'button' && text(node) === '临时').props.onClick();
  nodes = await view.settle();
  const slot = nodes.find(node => hasClass(node, 'dfw-qr-slot'));
  assert.ok(slot, 'the expired QR keeps its slot');
  assert.equal(hasClass(slot, 'is-expired'), true);
  assert.equal(slot.props['aria-label'], '二维码已过期');
  const capsule = slot.children.find(node => node.type === 'button' && hasClass(node, 'dfw-qr-refresh'));
  assert.ok(capsule, 'the capsule refreshes without leaving the page');
  assert.equal(text(capsule), '刷新');
  assert.equal(text(nodes.find(node => hasClass(node, 'dfw-hint-line'))), '已过期，请重新生成');
  assert.equal(nodes.find(node => node.props.className === 'dfw-link').props.value, '');
  const opened = view.requests.filter(entry => entry.url.endsWith('/pairing/open')).length;
  capsule.props.onClick();
  await flush();
  assert.equal(view.requests.filter(entry => entry.url.endsWith('/pairing/open')).length, opened + 1);
});

test('a failed temporary generation keeps the QR slot and its retry action', async () => {
  const view = await mount({ lanOrigin: 'https://192.168.1.141:3446', localNetwork: true }, { failPairing: true });
  let nodes = await view.settle();
  nodes.find(node => node.type === 'button' && text(node) === '局域网').props.onClick();
  nodes = await view.settle();
  nodes.find(node => node.type === 'button' && text(node) === '临时').props.onClick();
  nodes = await view.settle();
  assert.ok(nodes.some(node => hasClass(node, 'dfw-qr-slot') && hasClass(node, 'is-unready')));
  assert.equal(text(nodes.find(node => hasClass(node, 'dfw-hint-line'))), '生成失败，请重试');
  const opened = () => view.requests.filter(entry => entry.url.endsWith('/pairing/open')).length;
  const before = opened();
  nodes = await view.settle();
  assert.equal(opened(), before);
  button(nodes, '重试').props.onClick();
  await flush();
  assert.equal(opened(), before + 1);
});

test('an unconfigured installation keeps its setup and update controls', async () => {
  const view = await mount({ configured: false, message: '填写这台电脑的 HTTPS 访问地址，启用后即可连接手机。' });
  const nodes = view.render();
  const address = nodes.find(node => node.type === 'input' && node.props.type === 'url');
  assert.ok(address);
  address.props.onChange({ target: { value: 'https://computer.example.com' } });
  const updated = view.render();
  assert.equal(button(updated, '启用连接').props.disabled, false);
  assert.equal(button(updated, '检查更新').props.disabled, false);
  assert.equal(text(button(updated, '检查更新')), '↻ v1.0.14');
});

test('the header capsule checks for updates and clears the current-version feedback', async () => {
  const view = await mount();
  const capsule = () => all(view.render().find(node => node.type === 'header')).find(node => node.type === 'button');
  capsule().props.onClick();
  assert.equal(text(capsule()), '检查中…');
  assert.equal(capsule().props.disabled, true);
  await flush();
  assert.equal(text(capsule()), '已是最新 v1.0.14');
  const feedback = [...view.timeouts].find(timer => timer.ms === 2200);
  assert.ok(feedback);
  feedback.fn();
  assert.equal(text(capsule()), '↻ v1.0.14');
  assert.deepEqual(view.requests.find(entry => entry.url.endsWith('/updates/check')),
    { url: '/api/foreverweb/updates/check', method: 'POST', body: {} });
});

test('the same capsule applies an available update and shows install progress', async () => {
  const view = await mount({}, { updateCheck: { current: '1.0.14', latest: '1.0.15', stage: 'available', available: true, canUpdate: true } });
  const capsule = () => view.render().find(node => hasClass(node, 'dfw-version'));
  capsule().props.onClick();
  await flush();
  assert.equal(text(capsule()), '更新到 v1.0.15');
  capsule().props.onClick();
  await flush();
  assert.equal(text(capsule()), '正在下载…');
  assert.equal(capsule().props.disabled, true);
  assert.deepEqual(view.requests.find(entry => entry.url.endsWith('/updates/apply'))?.body, { version: '1.0.15' });
});

test('a check failure leaves the capsule available for retry', async () => {
  const view = await mount({}, { failUpdateCheck: true });
  const capsule = () => view.render().find(node => hasClass(node, 'dfw-version'));
  capsule().props.onClick();
  await flush();
  assert.equal(text(capsule()), '检查失败，重试');
  assert.equal(capsule().props.disabled, false);
  assert.equal(capsule().props['data-error'], true);
});

test('the page orders three blocks below the header', async () => {
  const view = await mount({ relayAvailable: true, relayBase: relay });
  const nodes = await view.settle();
  const wrapper = nodes.find(node => node.type === 'div' && node.children.some(child => child?.type === 'section'));
  const labels = wrapper.children.filter(node => node && typeof node === 'object').map(node => node.type === 'section'
    ? (text(node).includes('连接与访问') ? 'connection' : 'devices')
    : node.type === 'details' ? 'advanced' : 'other');
  assert.deepEqual(labels, ['connection', 'devices', 'advanced']);
  const root = nodes[0];
  const tail = root.children.filter(node => node && typeof node === 'object').map(node => node.type === 'header' ? 'header'
    : node.type === 'style' ? 'style'
      : className(node) === 'dfw-sr' ? 'live' : 'blocks');
  assert.deepEqual(tail, ['style', 'header', 'blocks', 'live']);
  assert.ok(!nodes.some(node => node.type === 'a' && text(node) === '发布记录'));
  const details = wrapper.children.find(node => node.type === 'details');
  assert.equal(details.props.className, 'dfw-card dfw-adv-card');
});
