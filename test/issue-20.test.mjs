// IndianOpinion/mcp #20: an inverted since/until window returned an empty result
// that read like "no news matched". It is now a tool error naming both values,
// in the style of the malformed-date error, and no REST call is made. Worker in
// process against the REST stub; no network.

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
before(async () => { stub = await startStub({ briefsNative: true }); console.log = () => {}; });
after(async () => { console.log = origLog; await stub.close(); });

async function connect() {
  const env = { IO_API: stub.api, SITE: stub.url };
  const client = new Client({ name: 'io-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init = {}) => { const h = new Headers(init.headers || {}); h.set('Host', 'localhost'); return worker.fetch(new Request(url, { ...init, headers: h }), env, {}); },
  });
  await client.connect(transport);
  return client;
}
const textOf = (r) => (r.content || []).map((c) => c.text).join('\n');
const briefsCalls = () => stub.requests.filter((q) => q.path.endsWith('/briefs')).length;

test('#20: until earlier than or equal to since is refused before the REST call', async () => {
  const c = await connect();
  for (const [since, until] of [['2026-11-10T00:00:00Z', '2026-11-09T00:00:00Z'], ['2026-11-10T00:00:00Z', '2026-11-10T00:00:00Z'], ['2026-11-10T05:30:00+05:30', '2026-11-09T23:00:00Z']]) {
    const before = briefsCalls();
    const r = await c.callTool({ name: 'search_briefs', arguments: { since, until } });
    assert.ok(r.isError, `${since} .. ${until}: ${textOf(r)}`);
    assert.equal(textOf(r), `until must be later than since; you sent since "${since}" and until "${until}". Swap them or widen the window.`);
    assert.equal(briefsCalls(), before, 'no REST call for an impossible window');
  }
  // A real window still works, and a malformed date keeps its own message.
  let r = await c.callTool({ name: 'search_briefs', arguments: { since: '2026-10-01T00:00:00Z', until: '2026-10-03T00:00:00Z' } });
  assert.ok(!r.isError, textOf(r));
  r = await c.callTool({ name: 'search_briefs', arguments: { since: 'yesterday', until: '2026-10-03T00:00:00Z' } });
  assert.match(textOf(r), /^since must be an ISO 8601 time/);
  await c.close();
});
