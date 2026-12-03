import upstream, { MailHub as UpstreamMailHub } from '../mail-worker/src/index.js';
import { dbInit } from '../mail-worker/src/init/init.js';
import { createMigrator, createWorker } from './runtime.mjs';
export * from '../mail-worker/src/index.js';

const build = __CLOUD_MAIL_BUILD__;

async function initialize(env) {
  const values = new Map();
  // Call the existing initializer in process; the JWT never enters a network URL.
  const response = await dbInit.init({
    env,
    req: { param: name => name === 'secret' ? env.jwt_secret : undefined },
    get: name => values.get(name),
    set: (name, value) => values.set(name, value),
    text: value => new Response(value),
  });
  if (response.status !== 200 || (await response.text()).trim() !== 'success') {
    throw new Error('Database initialization did not complete');
  }
}

export class MailHub extends UpstreamMailHub {
  constructor(ctx, env) {
    super(ctx, env);
    this.runMigration = createMigrator({ storage: ctx.storage, env, build, initialize });
  }

  async ensureDatabase() {
    return this.runMigration();
  }
}

export default createWorker(upstream, build);
