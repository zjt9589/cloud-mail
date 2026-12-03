import assert from 'node:assert/strict';
import test from 'node:test';
import { createMigrator, createWorker, verifySchema } from '../runtime.mjs';

const build = { commit: 'a'.repeat(40), version: 'v3.6.1', upstream: 'b'.repeat(40), migration: 'schema-one', schema: { tables: [{ name: 'email', columns: ['email_id', 'sender_email'] }], indexes: ['idx_email'] } };

function fixture() {
  const values = new Map();
  const state = { columns: ['email_id', 'sender_email'], indexes: ['idx_email'], cache: 'ready', initialized: 0, written: 0, coordinated: 0 };
  const env = {
    jwt_secret: 'test-value-not-a-real-secret',
    db: { prepare: sql => ({ sql, first: async () => ({ 1: 1 }) }), batch: async queries => queries.map(q => ({ results: (q.sql.startsWith('PRAGMA') ? state.columns : state.indexes).map(name => ({ name })) })) },
    kv: { get: async () => state.cache },
  };
  const storage = { get: async key => values.get(key), put: async (key, value) => { values.set(key, value); state.written++; } };
  const initialize = async () => { state.initialized++; };
  return { state, env, storage, initialize, values };
}

test('concurrent upgrade requests initialize once and persist success', async () => {
  const f = fixture();
  const ensure = createMigrator({ ...f, build });
  const results = await Promise.all([ensure(), ensure(), ensure()]);
  assert.equal(f.state.initialized, 1);
  assert.equal(f.state.written, 1);
  assert(results.every(r => r.migration === build.migration));
  const afterRestart = createMigrator({ ...f, build });
  await afterRestart();
  assert.equal(f.state.initialized, 1);
});

test('a new migration fingerprint runs initializer; missing cache repairs same fingerprint', async () => {
  const f = fixture();
  f.values.set('cloud-mail:schema', build.migration);
  f.state.cache = null;
  await createMigrator({ ...f, build, initialize: async () => { f.state.initialized++; f.state.cache = 'ready'; } })();
  assert.equal(f.state.initialized, 1);
  await createMigrator({ ...f, build: { ...build, migration: 'schema-two' } })();
  assert.equal(f.state.initialized, 2);
});

test('failed initialization never writes success and can retry', async () => {
  const f = fixture();
  let fail = true;
  const ensure = createMigrator({ ...f, build, initialize: async () => { if (fail) throw new Error('temporary failure'); } });
  await assert.rejects(ensure(), /temporary/);
  assert.equal(f.state.written, 0);
  fail = false;
  await ensure();
  assert.equal(f.state.written, 1);
});

test('a live coordinator repairs cache lost after a previous successful migration', async () => {
  const f = fixture();
  const ensure = createMigrator({ ...f, build, initialize: async () => { f.state.initialized++; f.state.cache = 'ready'; } });
  await ensure();
  f.state.cache = null;
  await ensure();
  assert.equal(f.state.initialized, 2);
  assert.equal(f.state.cache, 'ready');
});

test('swallowed SQL errors cannot hide missing columns or indexes', async () => {
  for (const field of ['columns', 'indexes']) {
    const f = fixture();
    f.state[field] = [];
    await assert.rejects(createMigrator({ ...f, build })(), /incomplete/);
    assert.equal(f.state.written, 0);
  }
});

test('schema identifiers are validated before building SQL', async () => {
  const f = fixture();
  await assert.rejects(verifySchema(f.env.db, { tables: [{ name: 'email; DROP TABLE user', columns: [] }], indexes: [] }), /identifier/);
});

test('health returns exact commit, uses no-store, and delegates HTTP, mail and cron', async () => {
  const f = fixture();
  f.env.ws = { getByName: name => { assert.equal(name, 'cloud-mail:production-schema'); return { ensureDatabase: async () => { f.state.coordinated++; return { migration: build.migration }; } }; } };
  const calls = [];
  const upstream = { fetch: (...args) => { calls.push(['fetch', ...args]); return new Response('upstream'); }, email: (...args) => calls.push(['email', ...args]), scheduled: (...args) => calls.push(['scheduled', ...args]), queue: () => 'queue retained' };
  const worker = createWorker(upstream, build);
  const response = await worker.fetch(new Request('https://example.test/api/health'), f.env, {});
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.commit, build.commit);
  assert.equal(body.status, 'ok');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const req = new Request('https://example.test/realtime');
  const ctx = {};
  assert.equal(await (await worker.fetch(req, f.env, ctx)).text(), 'upstream');
  const message = {};
  await worker.email(message, f.env, ctx);
  await worker.scheduled({ cron: '0 * * * *' }, f.env, ctx);
  assert.equal(f.state.coordinated, 1);
  assert.equal(calls[0][1], req);
  assert.equal(calls[1][1], message);
  assert.equal(calls[2][1].cron, '0 * * * *');
  assert.equal(worker.queue(), 'queue retained');
});

test('unready runtime returns 503 without exposing an upstream error or calling app', async () => {
  const f = fixture();
  f.env.ws = { getByName: () => ({ ensureDatabase: async () => { throw new Error('sensitive-internal-url-and-token'); } }) };
  const worker = createWorker({ fetch: () => assert.fail('should not delegate') }, build);
  const response = await worker.fetch(new Request('https://example.test/api/health'), f.env, {});
  assert.equal(response.status, 503);
  assert(!JSON.stringify(await response.json()).includes('sensitive-internal'));
});

test('wrong coordinator version and missing cache cannot pass health', async () => {
  for (const mismatch of [true, false]) {
    const f = fixture();
    f.state.cache = null;
    f.env.ws = { getByName: () => ({ ensureDatabase: async () => ({ migration: mismatch ? 'old' : build.migration }) }) };
    const response = await createWorker({}, build).fetch(new Request('https://example.test/api/health'), f.env, {});
    assert.equal(response.status, 503);
  }
});

test('health rechecks the coordinator and recovers after cached readiness becomes stale', async () => {
  const f = fixture();
  f.env.ws = { getByName: () => ({ ensureDatabase: async () => { f.state.coordinated++; f.state.cache = 'ready'; return { migration: build.migration }; } }) };
  const worker = createWorker({}, build);
  const request = () => new Request('https://example.test/api/health');
  assert.equal((await worker.fetch(request(), f.env, {})).status, 200);
  f.state.cache = null;
  assert.equal((await worker.fetch(request(), f.env, {})).status, 503);
  assert.equal((await worker.fetch(request(), f.env, {})).status, 200);
  assert.equal(f.state.coordinated, 2);
});
