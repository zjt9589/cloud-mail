import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyProduction } from '../verify-production.mjs';

const commit = 'a'.repeat(40);
const health = { status: 'ok', commit, version: 'v3.6.1', database: 'ready', cache: 'ready' };

function runFixture(handler) {
  let time = 0;
  return { origin: 'https://example.test', commit, timeoutMs: 50, pollMs: 10, now: () => time, sleep: async ms => { time += ms; }, log: () => {}, fetcher: async url => {
    const path = new URL(url).pathname;
    const override = handler?.(path);
    if (override) return override;
    if (path === '/api/health') return Response.json(health);
    if (path === '/') return new Response('<html><script src="/assets/app.js"></script></html>');
    if (path.startsWith('/assets/')) return new Response('/* app */', { headers: { 'content-type': 'application/javascript' } });
    return Response.json({ code: 200, data: { title: 'Cloud Mail' } });
  } };
}

test('waits past previous production then verifies exact commit and frontend/business API', async () => {
  let calls = 0;
  const result = await verifyProduction(runFixture(path => path === '/api/health' && ++calls === 1 ? Response.json({ ...health, commit: 'b'.repeat(40) }) : null));
  assert.equal(result.commit, commit);
  assert.equal(result.configuration, 200);
  assert.equal(result.businessCode, 200);
  assert.equal(result.frontend, 200);
  assert.equal(calls, 2);
});

test('old production and 503 never pass', async () => {
  for (const response of [() => Response.json({ ...health, commit: 'b'.repeat(40) }), () => Response.json({ status: 'not_ready' }, { status: 503 })]) {
    await assert.rejects(verifyProduction(runFixture(path => path === '/api/health' ? response() : null)), /timed out/);
  }
});

test('configuration business error and missing asset fail even with HTTP 200 health', async () => {
  for (const handler of [path => path.includes('websiteConfig') ? Response.json({ code: 502 }) : null, path => path.startsWith('/assets/') ? new Response('missing', { status: 404 }) : null, path => path === '/' ? new Response('<html>no bundle</html>') : null]) {
    await assert.rejects(verifyProduction(runFixture(handler)), /timed out/);
  }
});

test('a SPA fallback cannot masquerade as health or JavaScript', async () => {
  for (const handler of [path => path === '/api/health' ? new Response('<html>SPA</html>') : null, path => path.startsWith('/assets/') ? new Response('<html>SPA</html>', { headers: { 'content-type': 'text/html' } }) : null]) {
    await assert.rejects(verifyProduction(runFixture(handler)), /timed out/);
  }
});

test('only an exact commit and HTTPS origin are accepted', async () => {
  await assert.rejects(verifyProduction({ ...runFixture(), commit: 'main' }), /exact/);
  await assert.rejects(verifyProduction({ ...runFixture(), origin: 'http://example.test' }), /HTTPS/);
});
