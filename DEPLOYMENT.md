# This fork's automatic production updates

Production: `cloud-mail` at `https://mysu7.us.ci`.

## Daily upstream updates

`Sync cloud-mail upstream` runs at 22:17 UTC (06:17 the following day in
Asia/Shanghai). GitHub may delay scheduled runs. It also has a manual Run workflow
button. Its source is `maillab/cloud-mail`, branch `main`.

The workflow merges a new upstream commit into the current `main`, retains this
fork's `.github/workflows`, `automation`, `DEPLOYMENT.md` and `docs/superpowers`,
and updates `automation/upstream.json`. Before pushing, it tests the automation,
builds the frontend and Worker, and starts the bundle with local D1 and KV to
check health, anonymous login status and website settings. With no upstream changes it
finishes without a new commit or deployment. The `verify_chain` manual option
creates one clearly named validation commit only when explicitly selected.

An application merge conflict, new destructive migration, incompatible binding,
or failed build stops before pushing. Review the failed run, resolve that update,
then run the workflow again. The destructive-SQL check is conservative, not a
general proof that arbitrary upstream code cannot delete data. The configured
upstream is trusted application code and has the same runtime permissions as the
mail service.

The v3.7 index cleanup was reviewed separately: `automation/sync.py` accepts
only the three exact index drops in `mail-worker/src/init/init.js`. The name
and subject indexes were non-unique. The old user email index is superseded
by `idx_user_email_unique_nocase`. New index drops still require review.

## Production publishing

Cloudflare Workers Builds stays connected to `zjt9589/cloud-mail`, branch `main`,
root `/mail-worker`. Build variables are `PNPM_VERSION=11.29.0` and
`NODE_VERSION=24`; these are non-sensitive tool settings. The deployment command
is:

```sh
python3 ../automation/prepare.py && pnpm exec wrangler deploy --config .wrangler/automation/wrangler.json
```

`prepare.py` reads the current upstream `mail-worker/wrangler.toml`, combines it
with `automation/production.json`, and writes ignored generated configuration.
This retains new upstream resources while preserving the original D1 database
`email` (`db`), KV (`kv`), custom domain, disabled workers.dev/previews, and
`keep_vars = true`. Runtime `admin`, `domain`, `jwt_secret` stay in Cloudflare;
their values must not be added to this repository or GitHub variables.

The configuration uses `automation/worker-entry.mjs` to wrap the upstream entry
without editing it. It preserves HTTP, email, scheduled and realtime handlers.
The existing `MailHub` class coordinates schema initialization through a dedicated
internal Durable Object instance. The coordinator awaits `dbInit.init({ env })`
and then `settingService.refresh({ env })` to populate KV. The initializer no
longer returns an HTTP response or refreshes the settings cache itself.

Initialization runs once per changed schema fingerprint (or missing settings
cache). It verifies every declared table/column and required index before storing
success. Concurrent requests share initialization; failures cannot record a
successful migration. Schema changes that fail leave the service reporting 503
and the verification workflow red; there is no automatic database rollback.

## What a green verification means

`Build and verify cloud-mail production` runs on main changes and can be called
manually. The sync workflow also calls it explicitly because GITHUB_TOKEN pushes
do not automatically start other Actions workflows. It rebuilds the selected exact
commit, then waits up to 15 minutes for `/api/health` to report that commit with D1,
KV and schema ready. It checks the homepage, a JavaScript asset, and
`/api/setting/websiteConfig` including its application success code.

The public health response exposes only commit/version/schema identifiers and
readiness. It does not expose secrets, users, email content or account settings.
These checks do not send mail, log in with an administrator password, or validate
external OAuth and sending providers. Authentication, real delivery and attachment
tests remain separate checks.

GitHub checks and Cloudflare deployment are distinct: a red check does not roll
back a Worker that was already published. Inspect both the Actions run and the
Cloudflare build/version before intervening. Existing deployment versions remain
available, but reverting code may require a schema compatibility review.

Local validation:

```sh
python -m unittest discover -s automation/tests -p 'test_*.py'
node --test automation/tests/*.test.mjs
python automation/prepare.py
cd mail-worker
pnpm install --frozen-lockfile
pnpm exec wrangler deploy --config .wrangler/automation/wrangler.json --dry-run --outdir "$PWD/.wrangler/automation/bundle"
node ../automation/tests/worker-smoke.mjs
```

The initial 2026-12-03 sync preserved both fork and upstream histories and uses
v3.6.1 application code. `automation/upstream.json` tracks the latest automated
upstream merge. Upstream update instructions:
https://doc.skymail.ink/deployment/update.html
