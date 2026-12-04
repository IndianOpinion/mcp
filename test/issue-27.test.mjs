// IndianOpinion/mcp #27: get_breaking_event failed output validation for every
// event with sources, because its outputSchema required sources[].url and the
// REST route gives each source as outlet and headline only. The stub now answers
// the real shape. Also pins the rule stated above OUTPUT_SCHEMAS in src/tools.js:
// fields passed through from the REST API are optional. No network.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';
import { OUTPUT_SCHEMAS } from '../src/tools.js';
import { sourceLine } from '../src/render.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const stubPath = [path.join(HERE, 'stub-rest.mjs'), path.join(HERE, '..', '..', 'io-cli', 'test', 'stub-rest.mjs')].find((f) => fs.existsSync(f));
const { startStub, GOOD_TOKEN } = await import(pathToFileURL(stubPath).href);

const origLog = console.log;
let stub;
before(async () => { stub = await startStub(); console.log = () => {}; });
after(async () => { console.log = origLog; await stub.close(); });

async function connect(token) {
  const env = { IO_API: stub.api, SITE: stub.url };
  const client = new Client({ name: 'io-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init = {}) => { const h = new Headers(init.headers || {}); h.set('Host', 'localhost'); return worker.fetch(new Request(url, { ...init, headers: h }), env, {}); },
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}
const textOf = (r) => (r.content || []).map((c) => c.text).join('\n');

test('#27: get_breaking_event succeeds when sources have outlet and headline but no url', async () => {
  const c = await connect(GOOD_TOKEN);
  const r = await c.callTool({ name: 'get_breaking_event', arguments: { event_id: 5531 } });
  assert.ok(!r.isError, textOf(r));
  assert.deepEqual(r.structuredContent.sources.map((s) => Object.keys(s).sort()), [['headline', 'outlet'], ['headline', 'outlet']]);
  const t = textOf(r);
  assert.doesNotMatch(t, /undefined/);
  assert.match(t, /- thehindu\.com: BSF reports incident on the Punjab border/);
  assert.match(t, /<article-data>\n- thehindu\.com/, 'source headlines are third-party text and sit in an article-data block');
  assert.match(t, /call get_brief with id_or_url "99790" and include \["sources"\]/);
  await c.close();
});

test('#27: a source line shows only the parts the API gave', () => {
  assert.equal(sourceLine({ outlet: 'ndtv.com', url: 'https://www.ndtv.com/b' }), '- ndtv.com <https://www.ndtv.com/b>');
  assert.equal(sourceLine({ outlet: 'ndtv.com', headline: 'H' }), '- ndtv.com: H');
  assert.equal(sourceLine({}), '- unnamed outlet');
});

test('#27: fields passed through from the REST API are optional in every outputSchema', () => {
  // Each payload holds only what the Worker builds itself; everything else is left out,
  // as an API answer may do. Each must still validate.
  const minimal = {
    get_brief: { ok: true, post_id: 1, title: 't', url: 'u', md_url: null, json_url: 'j', outlets_count: null, framing: {}, cite: 'c', license: null, coverage: [{ outlet: 'o' }], sources: [{ outlet: 'o' }] },
    signup_start: {},
    signup_verify: { account: {}, preferences: { digest: {}, breaking: {} } },
    get_account: { account: {}, preferences: { digest: {}, breaking: {} } },
    update_preferences: { preferences: { digest: {}, breaking: {} } },
    list_topics: { suggested: [{}] },
    follow_topic: { options: [{}] },
    unfollow_topic: {},
    get_digest: { stories: [{}], total_stories: 1, truncated: false },
    list_breaking: { window: {}, events: [{}], total_events: 1 },
    get_breaking_event: { sources: [{ outlet: 'o', headline: 'h' }, {}] },
    unsubscribe: {},
    create_browser_link: {},
  };
  for (const [tool, payload] of Object.entries(minimal)) {
    const res = OUTPUT_SCHEMAS[tool].safeParse(payload);
    assert.ok(res.success, `${tool}: ${res.success ? '' : JSON.stringify(res.error.issues.map((i) => i.path.join('.')))}`);
  }
  // What the Worker builds stays required.
  assert.equal(OUTPUT_SCHEMAS.close_account.safeParse({}).success, false);
  assert.equal(OUTPUT_SCHEMAS.search_briefs.safeParse({ ok: true }).success, false);
  assert.equal(OUTPUT_SCHEMAS.get_digest.safeParse({ stories: [] }).success, false);
});
