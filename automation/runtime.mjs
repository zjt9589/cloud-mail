const SETTING_CACHE = 'setting:';
const COORDINATOR = 'cloud-mail:production-schema';

function identifier(value) {
  if (!/^\w+$/.test(value)) throw new Error('Unsupported schema identifier');
  return `"${value}"`;
}

export async function verifySchema(db, schema) {
  const results = await db.batch([
    ...schema.tables.map(table => db.prepare(`PRAGMA table_info(${identifier(table.name)})`)),
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'"),
  ]);
  for (const [index, table] of schema.tables.entries()) {
    const columns = new Set(results[index]?.results?.map(row => row.name));
    if (table.columns.some(name => !columns.has(name))) throw new Error('Database schema is incomplete');
  }
  const indexes = new Set(results.at(-1)?.results?.map(row => row.name));
  if (schema.indexes.some(name => !indexes.has(name))) throw new Error('Database indexes are incomplete');
}

// A dedicated instance of the existing MailHub class serializes upgrades across isolates.
export function createMigrator({ storage, env, build, initialize }) {
  let running;
  async function migrate() {
    if (!env.db || !env.kv || !env.jwt_secret) throw new Error('Required runtime configuration is missing');
    const installed = await storage.get('cloud-mail:schema');
    const cache = await env.kv.get(SETTING_CACHE);
    if (installed !== build.migration || !cache) {
      await initialize(env);
    }
    await verifySchema(env.db, build.schema);
    if (!await env.kv.get(SETTING_CACHE)) throw new Error('Settings cache is not ready');
    await storage.put('cloud-mail:schema', build.migration);
    return { migration: build.migration };
  }
  return () => {
    if (!running) running = migrate().finally(() => { running = undefined; });
    return running;
  };
}

export function createWorker(upstream, build) {
  let ready;
  function ensure(env) {
    if (!ready) {
      ready = Promise.resolve().then(async () => {
        if (!env.ws) throw new Error('Upgrade coordinator is unavailable');
        const result = await env.ws.getByName(COORDINATOR).ensureDatabase();
        if (result?.migration !== build.migration) throw new Error('Upgrade coordinator version does not match');
      }).catch(error => { ready = undefined; throw error; });
    }
    return ready;
  }
  function health(payload, status) {
    return Response.json({
      commit: build.commit,
      version: build.version,
      upstream: build.upstream,
      migration: build.migration,
      ...payload,
    }, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  }
  return {
    ...upstream,
    async fetch(request, env, ctx) {
      const isHealth = new URL(request.url).pathname === '/api/health';
      try {
        await ensure(env);
        if (isHealth) {
          await env.db.prepare('SELECT 1').first();
          if (!await env.kv.get(SETTING_CACHE)) throw new Error('Settings cache is unavailable');
          return health({ status: 'ok', database: 'ready', cache: 'ready' }, 200);
        }
      } catch {
        ready = undefined;
        // Never expose upstream errors or runtime secrets through this public endpoint.
        console.error('cloud-mail production schema is not ready');
        if (isHealth) return health({ status: 'not_ready', database: 'unavailable', cache: 'unknown' }, 503);
        return new Response('Service upgrade is not ready. Please retry shortly.', { status: 503, headers: { 'retry-after': '10' } });
      }
      return upstream.fetch(request, env, ctx);
    },
    async email(message, env, ctx) {
      await ensure(env);
      return upstream.email(message, env, ctx);
    },
    async scheduled(event, env, ctx) {
      await ensure(env);
      return upstream.scheduled(event, env, ctx);
    },
  };
}
