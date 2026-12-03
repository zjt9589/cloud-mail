# This fork's production deployment

Production Worker: `cloud-mail` at `https://mysu7.us.ci`.

Cloudflare Workers Builds is connected to `zjt9589/cloud-mail`, production branch
`main`, root directory `/mail-worker`, deployment command `npx wrangler deploy`.
Pushing `main` starts the production build in Cloudflare.

Both package manifests pin `pnpm@11.29.0`, matching the CI build. Cloudflare's
build image reads this field instead of falling back to its pnpm 9 default.

GitHub Actions builds the frontend and performs a Wrangler deployment dry run.
It does not publish a second copy of the Worker and needs no Cloudflare or JWT
secrets. Its success confirms the bundle builds; verify the Cloudflare build and
active production version separately.

Keep the existing D1 (`db`, database `email`), KV (`kv`), custom domain and
`keep_vars = true` settings in `mail-worker/wrangler.toml` when syncing upstream.
The existing runtime variables, including `admin`, `domain` and `jwt_secret`,
remain in Cloudflare. Do not commit their values or change the JWT secret during
an ordinary update. The upstream `ws` Durable Object and its migration are
required for realtime notifications from v3.6.0 onward.

After a successful code deployment, follow the upstream database update step
using the existing runtime JWT secret. Check for `success`, then verify the
database schema, website configuration API and authenticated UI. Do not log the
initialization URL or the secret. Upstream instructions:
https://doc.skymail.ink/deployment/update.html

The 2026-12-03 sync uses upstream main `77f6337a063f17a517ddcfab34696a33a92b5310`
(v3.6.1 application code plus version display and page metadata). The previous
fork tree matches upstream `b62deec`; the merge retains both Git histories.
