import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export async function verifyProduction({ origin, commit, fetcher = fetch, timeoutMs = 15 * 60_000, pollMs = 10_000, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, log = console.log }) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('An exact Git commit is required');
  const base = new URL(origin);
  if (base.protocol !== 'https:') throw new Error('Production verification requires HTTPS');
  const started = now();
  let last = 'No health response';
  let previous;
  while (now() - started < timeoutMs) {
    try {
      const response = await fetcher(new URL('/api/health', base), { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000) });
      const health = await response.json();
      last = `HTTP ${response.status}; commit ${/^[0-9a-f]{40}$/.test(health.commit) ? health.commit : 'unknown'}; status ${health.status === 'ok' ? 'ok' : 'not ready'}`;
      if (response.ok && health.status === 'ok' && health.commit === commit && health.database === 'ready' && health.cache === 'ready') {
        const homepage = await fetcher(new URL('/', base), { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000) });
        const html = await homepage.text();
        if (!homepage.ok || !/<html\b/i.test(html)) throw new Error('Production homepage failed');
        const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map(match => new URL(match[1], base)).filter(url => url.origin === base.origin && url.pathname.startsWith('/assets/'));
        if (!scripts.length) throw new Error('Production frontend bundle is missing');
        const asset = await fetcher(scripts[0], { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000) });
        if (!asset.ok || !/javascript/.test(asset.headers.get('content-type') ?? '')) throw new Error('Production frontend bundle failed');
        const config = await fetcher(new URL('/api/setting/websiteConfig', base), { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000) });
        const body = await config.json();
        if (!config.ok || body.code !== 200 || !body.data || typeof body.data.title !== 'string') throw new Error('Production configuration API failed');
        const result = { ...health, homepage: homepage.status, frontend: asset.status, configuration: config.status, businessCode: body.code };
        log(`Production verified: ${commit}, ${health.version}; database, KV, homepage, frontend and configuration API ready`);
        return result;
      }
    } catch (error) {
      // Network and upstream response details may contain sensitive URLs; do not log them.
      last = error.message?.startsWith('Production ') ? error.message : 'Health request failed or deployment is not ready';
    }
    if (last !== previous) log(`Waiting for production: ${last}`);
    previous = last;
    await sleep(Math.min(pollMs, Math.max(0, timeoutMs - (now() - started))));
  }
  throw new Error(`Production verification timed out for ${commit}: ${last}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const commit = process.argv[2];
  const result = await verifyProduction({ origin: 'https://mysu7.us.ci', commit });
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `Production serves exact commit \`${result.commit}\` (${result.version}). Database upgrade, D1/KV readiness, homepage, frontend asset and configuration API passed.\n`);
  }
}
