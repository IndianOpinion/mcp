// IndianOpinion/mcp #26: the brief header printed "2 outlets | framing: neutral-report 2,
// sensationalist 1", two numbers from different sets that read as a contradiction.
// Corroboration counts independent outlets; the framing tally counts every source with
// a label. The header now labels both. Worker in process against the REST stub; no network.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';
import { countsText, corroborationText, briefListText, digestMarkdown, todayMarkdown } from '../src/render.js';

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
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  });
  await client.connect(transport);
  return client;
}
const textOf = (r) => (r.content || []).map((c) => c.text).join('\n');

test('#26: get_brief labels corroboration and the framing tally separately', async () => {
  const c = await connect();
  let r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: '954304', include: ['coverage'] } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(r.structuredContent.outlets_count, 2);
  assert.equal(r.structuredContent.coverage.length, 3);
  assert.match(textOf(r).split('\n')[1], /\| corroboration: 2 outlets \| framing across 3 sources: neutral-report 1, pro-government 1, government-critical 1$/);
  r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: '99812' } });
  assert.match(textOf(r).split('\n')[1], /\| corroboration: 3 outlets \| framing across 3 sources: /);
  await c.close();
});

test('#26: search results and the digest use the same labels', async () => {
  let c = await connect();
  const r = await c.callTool({ name: 'search_briefs', arguments: { limit: 1 } });
  assert.match(textOf(r), /\| corroboration: 3 outlets \| framing across 3 sources: /);
  await c.close();
  c = await connect(GOOD_TOKEN);
  const d = await c.callTool({ name: 'get_digest', arguments: { limit: 1 } });
  assert.match(textOf(d), /^category: India \| corroboration: 3 outlets \| framing across 3 sources: /m);
  assert.doesNotMatch(textOf(d), /\| outlets: /);
  await c.close();
});

test('#26: countsText edge cases', () => {
  assert.equal(countsText(1, { 'neutral-report': 1 }), 'corroboration: 1 outlet | framing across 1 source: neutral-report 1');
  assert.equal(countsText(null, {}), 'corroboration: ? outlets | framing: none recorded');
  assert.equal(countsText(undefined, undefined), 'corroboration: ? outlets | framing: none recorded');
  assert.match(briefListText([{ title: 'T', outlets_count: 2, framing: { a: 2, b: 1 } }], 'h'), /corroboration: 2 outlets \| framing across 3 sources: a 2, b 1/);
  assert.match(digestMarkdown({ date: 'd', stories: [{ title: 'T', outlets_count: 0, framing_labels: {} }] }), /corroboration: 0 outlets \| framing: none recorded/);
  // get_today has a framing summary, not a tally: the brief's count is labelled the same way,
  // singular for one. A count of the whole story (outlet_count_basis "story", or none given:
  // #50) is not a corroboration count and is never labelled as one.
  assert.equal(corroborationText(1), 'corroboration: 1 outlet');
  assert.match(todayMarkdown({ items: [] }, [{ rank: 1, title: 'T', outlets_count: 1, outlet_count_basis: 'brief', stance_summary: null }]), /\| corroboration: 1 outlet \| framing: no framing summary/);
  assert.match(todayMarkdown({ items: [] }, [{ rank: 1, title: 'T', outlets_count: 1, stance_summary: null }]), /\| 1 outlet on the story \| framing: no framing summary/);
});
