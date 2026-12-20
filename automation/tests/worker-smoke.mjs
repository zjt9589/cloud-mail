import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import test from 'node:test';

// Run from mail-worker after Wrangler's dry run, using its own Miniflare version.
const require = createRequire(resolve('package.json'));
const { Miniflare, convertV4MiniflareOptions } = createRequire(require.resolve('wrangler'))('miniflare');
const config = require('./.wrangler/automation/wrangler.json');
const bundle = resolve(process.argv[2] ?? '.wrangler/automation/bundle');

test('the bundled Worker starts with empty D1 and KV and serves the login page APIs', async t => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    scriptPath: join(bundle, 'worker-entry.js'),
    compatibilityDate: config.compatibility_date,
    cf: false,
    d1Databases: ['db'],
    kvNamespaces: ['kv'],
    durableObjects: { ws: { className: 'MailHub', useSQLite: true } },
    bindings: { domain: ['example.test'], jwt_secret: crypto.randomUUID() },
  }));
  t.after(() => mf.dispose());

  async function get(path) {
    const response = await mf.dispatchFetch(`https://example.test/api/${path}`);
    assert.equal(response.status, 200, `${path} returned HTTP ${response.status}`);
    return response.json();
  }
  const health = await get('health');
  assert.equal(health.database, 'ready');
  assert.equal(health.cache, 'ready');
  assert.equal((await get('my/loginUserInfo')).code, 401);
  const configResponse = await get('setting/websiteConfig');
  assert.equal(configResponse.code, 200);
  assert.equal(typeof configResponse.data.title, 'string');
});
