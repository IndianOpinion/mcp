// IndianOpinion/mcp #18: search_briefs said "nothing was filtered" when only a
// date window (since, until) was given, although the window was applied. The
// header now names the window. Worker in process against the REST stub (both
// the native-cursor route and the older one); no network.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const stubPath = [path.join(HERE, 'stub-rest.mjs'), path.join(HERE, '..', '..', 'io-cli', 'test', 'stub-rest.mjs')].find((f) => fs.existsSync(f));
const { startStub } = await import(pathToFileURL(stubPath).href);

const origLog = console.log;
let stub;
let nativeStub;
before(async () => { stub = await startStub(); nativeStub = await startStub({ briefsNative: true }); console.log = () => {}; });
after(async () => { console.log = origLog; await stub.close(); await nativeStub.close(); });

async function connect(s) {
  const env = { IO_API: s.api, SITE: s.url };
  const client = new Client({ name: 'io-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init = {}) => { const h = new Headers(init.headers || {}); h.set('Host', 'localhost'); return worker.fetch(new Request(url, { ...init, headers: h }), env, {}); },
  });
  await client.connect(transport);
  return client;
}
const textOf = (r) => (r.content || []).map((c) => c.text).join('\n');
const firstLine = (r) => textOf(r).split('\n')[0];

for (const [label, get] of [['older route', () => stub], ['native cursor route', () => nativeStub]]) {
  test(`#18: a date window alone is named in the header, never "nothing was filtered" (${label})`, async () => {
    const c = await connect(get());
    let r = await c.callTool({ name: 'search_briefs', arguments: { since: '2026-10-01T12:00:00Z' } });
    assert.ok(!r.isError, textOf(r));
    assert.ok(r.structuredContent.count > 0);
    assert.equal(firstLine(r), `The ${r.structuredContent.count} latest brief${r.structuredContent.count === 1 ? '' : 's'} published after 2026-10-01T12:00:00Z (no q or category given, so only the date window was applied).`);

    r = await c.callTool({ name: 'search_briefs', arguments: { since: '2026-10-01T00:00:00Z', until: '2026-10-02T00:00:00Z' } });
    assert.ok(!r.isError, textOf(r));
    assert.doesNotMatch(textOf(r), /nothing was filtered/);
    assert.match(firstLine(r), /published after 2026-10-01T00:00:00Z and before 2026-10-02T00:00:00Z/);

    r = await c.callTool({ name: 'search_briefs', arguments: { since: '2030-01-01T00:00:00Z' } });
    assert.equal(r.structuredContent.count, 0);
    assert.match(firstLine(r), /^No briefs were published after 2030-01-01T00:00:00Z\./);

    // No filter at all keeps the #16 disclaimer; a text filter with a window names both.
    r = await c.callTool({ name: 'search_briefs', arguments: {} });
    assert.match(firstLine(r), /nothing was filtered; this is not a search result/);
    r = await c.callTool({ name: 'search_briefs', arguments: { q: 'metro', since: '2026-10-01T00:00:00Z' } });
    assert.match(firstLine(r), /^1 brief for "metro", published after 2026-10-01T00:00:00Z\.$/);
    await c.close();
  });
}

// An origin with the 3 December 2026 additions answers the sort it applied; the header names the
// order and the window together, and every other filter next to the window.
function current() {
  const items = [1, 2].map((id) => ({
    id, url: `https://indianopinion.test/b-${id}/`, title: `Brief ${id}`, brief: 'One. Two.', section: 'India',
    published: `2026-12-0${id}T05:00:00Z`, corroboration: 3, importance: 50, cluster_id: 777, stances: [{ outlet: 'a.in', stance: 'neutral-report' }],
  }));
  return async (url) => {
    const u = new URL(url);
    const sort = u.searchParams.get('sort') || 'newest';
    return new Response(JSON.stringify({ items, next_cursor: null, sort }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}
async function connectMock() {
  const env = { IO_API: 'https://indianopinion.test/wp-json/io/v1', SITE: 'https://indianopinion.test', __fetch: current() };
  const client = new Client({ name: 'io-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init = {}) => { const h = new Headers(init.headers || {}); h.set('Host', 'localhost'); return worker.fetch(new Request(url, { ...init, headers: h }), env, {}); },
  }));
  return client;
}

test('#18: a sorted window, and the 0.3.0 filters, name the window too', async () => {
  const c = await connectMock();
  let r = await c.callTool({ name: 'search_briefs', arguments: { sort: 'importance', since: '2026-12-01T00:00:00Z' } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(firstLine(r), 'The 2 top briefs by importance, published after 2026-12-01T00:00:00Z (no q or category given, so only the date window was applied). Sorted by importance.');
  r = await c.callTool({ name: 'search_briefs', arguments: { sort: 'importance' } });
  assert.match(firstLine(r), /^The 2 top briefs by importance \(no q or category given, so nothing was filtered; add since to bound the window\)/);
  r = await c.callTool({ name: 'search_briefs', arguments: { cluster_id: 777, min_outlets: 2, until: '2026-12-05T00:00:00Z' } });
  assert.match(firstLine(r), /^2 briefs in story 777 with at least 2 outlets, published before 2026-12-05T00:00:00Z\./);
  r = await c.callTool({ name: 'search_briefs', arguments: { updated_since: '2026-11-30T00:00:00Z', since: '2026-11-01T00:00:00Z' } });
  assert.match(firstLine(r), /^2 briefs changed since 2026-11-30T00:00:00Z, published after 2026-11-01T00:00:00Z\. 2 new, 0 updated\./);
  assert.doesNotMatch(textOf(r), /nothing was filtered/);
  await c.close();
});
