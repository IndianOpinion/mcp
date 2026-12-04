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
