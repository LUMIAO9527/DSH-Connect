import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = dirname(fileURLToPath(import.meta.url));
const temporary = join(root, '../_wip/tests');
mkdirSync(temporary, { recursive: true });
const tests = readdirSync(join(root, 'tests')).filter(name => name.endsWith('.test.mjs')).map(name => join(root, 'tests', name));
const env = { ...process.env, TEMP: temporary, TMP: temporary, TMPDIR: temporary };
// Every fixture listens on loopback and reaches it under a made-up hostname.
// Node 24 honours NODE_USE_ENV_PROXY, so an ambient HTTP(S)_PROXY would tunnel
// those names to the developer's proxy and break the relay TLS cases.
for (const name of ['NODE_USE_ENV_PROXY', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete env[name];
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...tests], { cwd: root, stdio: 'inherit', env });
process.exit(result.status ?? 1);
