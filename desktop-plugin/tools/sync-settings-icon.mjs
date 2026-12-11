import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
const root = new URL('../', import.meta.url);
const svg = (await readFile(new URL('brand.svg', root), 'utf8')).trim();
const descriptor = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
const target = new URL(existsSync(new URL('src/client.js', root)) ? 'src/client.js' : 'client.js', root);
const source = await readFile(target, 'utf8');
const id = descriptor.name;
const label = descriptor.displayName;
const block = `    /* settings-icon:start */
    function installSettingsIcon(ctx) {
      if (typeof document === 'undefined' || typeof MutationObserver === 'undefined' || !ctx.effect) return;
      ctx.effect(() => {
        const mark = ${JSON.stringify(id)}, label = ${JSON.stringify(label)};
        const style = document.createElement('style');
        const selector = 'button[data-dsh-plugin-icon="' + mark + '"] svg';
        style.textContent = selector + '{width:16px;height:16px;flex-shrink:0;display:block;background:url("' + BRAND_ICON + '") center/contain no-repeat}' + selector + '>*{visibility:hidden}';
        document.head.appendChild(style);
        const update = () => {
          for (const button of document.querySelectorAll('[role="dialog"][data-shortcut-modal="settings"] nav button')) {
            if (button.textContent.trim() === label) button.setAttribute('data-dsh-plugin-icon', mark);
          }
        };
        const observer = new MutationObserver(update);
        observer.observe(document.body, { childList: true, subtree: true }); update();
        return () => { observer.disconnect(); style.remove(); for (const item of document.querySelectorAll('[data-dsh-plugin-icon="' + mark + '"]')) item.removeAttribute('data-dsh-plugin-icon'); };
      }, 'plugin settings glyph');
    }
    /* settings-icon:end */`;
const svgLine = /^    const BRAND_SVG = .*;$/m;
const iconBlock = /    \/\* settings-icon:start \*\/[\s\S]*?    \/\* settings-icon:end \*\//;
if (!svgLine.test(source) || !iconBlock.test(source)) throw new Error('Settings icon marker missing.');
const updated = source.replace(svgLine, () => '    const BRAND_SVG = ' + JSON.stringify(svg) + ';')
  .replace(iconBlock, () => block);
if (process.argv.includes('--check')) { if (updated !== source) throw new Error('Run node tools/sync-settings-icon.mjs.'); }
else await writeFile(target, updated, 'utf8');
