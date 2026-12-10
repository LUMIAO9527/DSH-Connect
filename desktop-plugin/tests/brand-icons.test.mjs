import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { readFile, readdir } from 'node:fs/promises';

const read = relative => readFile(new URL('../' + relative, import.meta.url), 'utf8');
const repo = relative => readFile(new URL('../../' + relative, import.meta.url), 'utf8');
const repoBytes = relative => readFile(new URL('../../' + relative, import.meta.url));
const bytes = relative => readFile(new URL('../' + relative, import.meta.url));
const root = relative => new URL('../../' + relative, import.meta.url);

// Minimal 8-bit truecolour PNG reader: enough to assert the generated icons
// have the size and the empty margins the manifest promises.
function decode(buffer) {
  let offset = 8, width = 0, height = 0, colour = 0;
  const data = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset), type = buffer.toString('ascii', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); assert.equal(body[8], 8, 'eight bit channels'); assert.equal(body[9], 6, 'RGBA'); colour = 6; }
    else if (type === 'IDAT') data.push(body);
    else if (type === 'IEND') break;
  }
  assert.equal(colour, 6);
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * 4, pixels = Buffer.alloc(stride * height);
  for (let row = 0; row < height; row++) {
    const filter = raw[row * (stride + 1)];
    const line = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
    for (let index = 0; index < stride; index++) {
      const left = index >= 4 ? pixels[row * stride + index - 4] : 0;
      const up = row ? pixels[(row - 1) * stride + index] : 0;
      const upLeft = row && index >= 4 ? pixels[(row - 1) * stride + index - 4] : 0;
      const predictor = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1
        : filter === 4 ? (() => {
          const guess = left + up - upLeft;
          const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - upLeft)];
          return a <= b && a <= c ? left : b <= c ? up : upLeft;
        })() : 0;
      pixels[row * stride + index] = (line[index] + predictor) & 255;
    }
  }
  return { width, height, pixel: (x, y) => pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4) };
}

test('the plugin icon is the HarmonyOS launcher mark, not the retired ring mark', async () => {
  const icon = await read('icon.svg');
  assert.match(icon, /viewBox="0 0 1024 1024"/, 'drawn in the launcher artwork space');
  assert.match(icon, /<linearGradient id="dsc-tile"[\s\S]*?#fafafa[\s\S]*?#eaeaea[\s\S]*?#c6c6c6/, 'same light-grey gradient as app_icon_background.svg');
  assert.match(icon, /stroke-linecap="round"/, 'the halftone discs');
  const discs = icon.match(/M[\d.]+ [\d.]+h\.01/g) ?? [];
  assert.ok(discs.length >= 900, 'the whole traced whale is drawn');
  assert.doesNotMatch(icon, /#17191e/, 'the retired dark ring tile is gone');
  assert.doesNotMatch(icon, /stroke-dasharray/, 'no portal ring');
  assert.equal(await repo('branding/whale-icon.svg'), icon, 'the branding source and the shipped icon are one asset');
})

test('the sidebar glyph is a single-colour silhouette that follows the host text colour', async () => {
  const glyph = await read('brand.svg');
  assert.match(glyph, /fill="currentColor"/);
  assert.doesNotMatch(glyph, /linearGradient|url\(#/);
  assert.match(glyph, /viewBox="0 0 32 32"/);
  const brand = await read('lib/brand.mjs');
  assert.ok(brand.includes('export const BRAND_SVG = '));
  assert.ok(brand.includes('export const BRAND_LOCKUP_SVG = '), 'the host lockup still ships for the splash');
  const svg = JSON.parse(brand.match(/export const BRAND_SVG = ("(?:[^"\\]|\\.)*");/)[1]);
  assert.equal(svg, glyph.trim(), 'the settings entry renders the shipped glyph');
})

test('every generated icon decodes at its advertised size with the artwork inside the maskable safe zone', async () => {
  const icons = await read('lib/icons.mjs');
  const entries = [...icons.matchAll(/"([\w.-]+\.png)": "\\u0027?data:image\/png;base64,([^"]+)"/g)]
    .map(([, name, data]) => [name, decode(Buffer.from(data, 'base64'))]);
  assert.deepEqual(entries.map(([name]) => name), ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png']);
  const sizes = Object.fromEntries(entries.map(([name, png]) => [name, [png.width, png.height]]));
  assert.deepEqual(sizes, { 'apple-touch-icon.png': [180, 180], 'icon-192.png': [192, 192], 'icon-512.png': [512, 512], 'icon-maskable-512.png': [512, 512] });
  for (const [name, png] of entries) {
    // A light tile: no transparent corner, so the icon keeps its own background
    // on light and dark launchers alike.
    assert.equal(png.pixel(1, 1)[3], 255, name + ' covers its square');
    assert.ok(png.pixel(1, 1)[0] > 200, name + ' keeps the light gradient at the edge');
  }
  // The maskable tile insets the whale so any launcher mask keeps it whole: the
  // outer fifth stays background-only.
  const maskable = entries.find(([name]) => name === 'icon-maskable-512.png')[1];
  for (const [x, y] of [[0, 256], [511, 256], [256, 0], [256, 511]]) {
    assert.ok(maskable.pixel(x, y)[0] > 200, 'maskable margin stays clear at ' + x + ',' + y);
  }
  const full = entries.find(([name]) => name === 'icon-512.png')[1];
  assert.ok(full.pixel(256, 256)[0] < 200, 'the full-bleed icon carries the mark at its centre');
})

test('the traced artwork still records where it came from', async () => {
  const artwork = JSON.parse(await repo('branding/whale-dots.json'));
  assert.match(artwork.source, /DSH-Connect-HM.*whale_launcher\.png/);
  assert.deepEqual(artwork.viewBox, [0, 0, 1024, 1024]);
  assert.ok(artwork.dots.length >= 900);
  const png = await repoBytes('branding/hm/whale-launcher.png');
  const header = decode(png);
  assert.deepEqual([header.width, header.height], [1024, 1024], 'the HarmonyOS launcher artwork is kept at its own size');
})

test('the Orca project icon is the shipped dot-matrix tile', async () => {
  // Orca reads a project's sidebar icon out of the repository: the first PNG or
  // WebP of favicon/logo/app-icon/icon under the root or public/, app/, src/,
  // assets/, static/ wins, then package.json's homepage favicon, then the GitHub
  // avatar. It caps that file at 256 KB, so icon.png is the entry point here.
  const icon = await repoBytes('icon.png');
  assert.ok(icon.length <= 262144, 'Orca caps a project icon at 256 KB, got ' + icon.length);
  const header = decode(icon);
  assert.deepEqual([header.width, header.height], [512, 512], 'the launcher tile at a size every picker can crop');
  assert.deepEqual(icon, await repoBytes('branding/dsh-icon-512.png'), 'the project icon is the generated tile, not a second drawing');
})

test('the settings entry falls back to the same glyph the host injects', async () => {
  const glyph = await read('brand.svg');
  const client = await read('client.js');
  const match = client.match(/const BRAND_SVG = ("(?:[^"\\]|\\.)*");/);
  assert.ok(match, 'client.js keeps a mark for hosts that have not injected one');
  const fallback = JSON.parse(match[1]);
  // The host injects brand.svg as window.__DSH_CONNECT_BRAND__; the copy inside
  // the bundle is only a fallback, so it has to be the same artwork, never the
  // retired ring that used to sit beside the whale.
  assert.equal(fallback, glyph.trim(), 'the fallback is brand.svg byte for byte');
  assert.doesNotMatch(fallback, /stroke-dasharray|<circle/, 'no retired ring geometry');
})

// Every text asset the plugin ships or draws from, minus the test fixtures
// (which quote the retired geometry on purpose) and the build helpers.
async function shippedSources() {
  const found = [];
  for (const folder of ['../../branding', '../']) {
    const base = new URL(folder + '/', import.meta.url);
    for (const entry of await readdir(base, { recursive: true })) {
      const relative = entry.replaceAll('\\', '/');
      if (/(^|\/)(tests|tools|node_modules)\//.test(relative) || !/\.(svg|js|mjs|css|json)$/.test(relative)) continue;
      found.push([folder.replace('../../', '') + '/' + relative, await readFile(new URL(relative, base), 'utf8')]);
    }
  }
  return found;
}

test('the retired R1C ring mark is gone from the shipped sources', async () => {
  const marks = (await readdir(new URL('../../branding/', import.meta.url))).filter(name => name.endsWith('.svg'));
  assert.ok(!marks.some(name => name.startsWith('r1c-')), marks.join(','));
  for (const file of ['../../README.md', '../package.json', '../../package.json']) {
    assert.doesNotMatch(await readFile(new URL(file, import.meta.url), 'utf8'), /r1c/i, file);
  }
  const sources = await shippedSources();
  assert.ok(sources.length >= 30, 'the scan reads the shipped assets, found ' + sources.length);
  for (const [name, content] of sources) {
    assert.doesNotMatch(content, /stroke-dasharray/i, name + ' keeps no portal ring');
    assert.doesNotMatch(content, /<circle|<ellipse/i, name + ' draws no ring geometry');
  }
})