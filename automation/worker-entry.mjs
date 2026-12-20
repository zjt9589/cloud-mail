import upstream, { MailHub as UpstreamMailHub } from '../mail-worker/src/index.js';
import { dbInit } from '../mail-worker/src/init/init.js';
import settingService from '../mail-worker/src/service/setting-service.js';
import { createMigrator, createWorker } from './runtime.mjs';
export * from '../mail-worker/src/index.js';

const build = __CLOUD_MAIL_BUILD__;

async function initialize(env) {
  // Match upstream's settings bootstrap: init now resolves without an HTTP response.
  const context = { env };
  await dbInit.init(context);
  await settingService.refresh(context);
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
