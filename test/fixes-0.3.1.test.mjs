// Tests for 0.3.1 (15 December 2026): get_brief and get_story take a bare article slug,
// cluster_id may come as a string of digits, and the tool log line names the error code
// of a failed call (never its text). The upstream is a mock fetch (env.__fetch). No network.
//   node --test test/

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';

const SITE = 'https://indianopinion.test';
const API = `${SITE}/wp-json/io/v1`;

const B = (id, cluster) => ({
  id, url: `${SITE}/story-${id}-slug/`, title: `Brief ${id}`, brief: `Brief ${id} text. Second sentence.`,
  analysis: 'Outlets agree.', published: '2026-12-14T05:00:00Z', modified: '2026-12-14T05:00:00Z', updated: null,
  language: 'en', section: 'India', keywords: [], corroboration: 3, importance: 50, cluster_id: cluster,
  sources: [{ url: 'https://www.thehindu.com/a', outlet: 'thehindu.com', outlet_name: 'The Hindu', stance: 'neutral-report' }],
  stances: [{ outlet: 'thehindu.com', stance: 'neutral-report' }], outlet_count: 3,
});
const BRIEFS = [B(702, 4242), B(701, 4242)];

let logs = [];
const origLog = console.log;
before(() => { console.log = (s) => { logs.push(String(s)); }; });
after(() => { console.log = origLog; });

function env() {
  const requests = [];
  const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
  const __fetch = async (url) => {
    const u = new URL(url);
    requests.push(u);
    const page = u.pathname.match(/^\/story-(\d+)-slug\/$/);
    if (page) return new Response(`<link rel="alternate" type="application/json" href="${API}/brief/${page[1]}" />`, { status: 200 });
    if (!u.pathname.startsWith('/wp-json/')) return new Response('not found', { status: 404 });
    const p = u.pathname.replace('/wp-json/io/v1', '');
    const one = p.match(/^\/brief\/(\d+)$/);
    if (one) {
      const b = BRIEFS.find((x) => x.id === Number(one[1]));
      return b ? json(200, b) : json(404, { code: 'io_not_found', message: 'No such article.' });
    }
    if (p === '/briefs') {
      const c = Number(u.searchParams.get('cluster_id') || 0);
      const items = c ? BRIEFS.filter((b) => b.cluster_id === c) : BRIEFS;
      return json(200, { count: items.length, page: 1, per_page: 20, next_cursor: null, items });
    }
    return json(404, { code: 'rest_no_route', message: 'No route.' });
  };
  return { requests, env: { IO_API: API, SITE, __fetch } };
}

async function connect(e) {
  const client = new Client({ name: 'io-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init = {}) => { const h = new Headers(init.headers || {}); h.set('Host', 'localhost'); return worker.fetch(new Request(url, { ...init, headers: h }), e, {}); },
  });
  await client.connect(transport);
  return client;
}
const textOf = (r) => (r.content || []).map((c) => c.text).join('\n');
const toolLogs = () => logs.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((l) => l && l.t === 'tool');

test('get_brief takes a bare slug, with or without slashes', async () => {
  const { env: e, requests } = env();
  const c = await connect(e);
  for (const slug of ['story-702-slug', '/story-702-slug/']) {
    const r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: slug } });
    assert.ok(!r.isError, textOf(r));
    assert.match(textOf(r), /Brief 702/);
  }
  assert.ok(requests.some((u) => u.pathname === '/story-702-slug/'), 'the slug is read as /<slug>/ on the site');
});

test('get_story takes a bare slug, and cluster_id as a string of digits', async () => {
  const c = await connect(env().env);
  const bySlug = await c.callTool({ name: 'get_story', arguments: { id_or_url: 'story-701-slug' } });
  assert.ok(!bySlug.isError, textOf(bySlug));
  assert.equal(bySlug.structuredContent.cluster_id, 4242);
  const byText = await c.callTool({ name: 'get_story', arguments: { cluster_id: '4242' } });
  assert.ok(!byText.isError, textOf(byText));
  assert.equal(byText.structuredContent.count, 2);
});

test('search_briefs takes cluster_id as a string of digits', async () => {
  const c = await connect(env().env);
  const r = await c.callTool({ name: 'search_briefs', arguments: { cluster_id: '4242' } });
  assert.ok(!r.isError, textOf(r));
});

test('cluster_id that is not digits is still refused, and the schema still says integer', async () => {
  const c = await connect(env().env);
  const r = await c.callTool({ name: 'get_story', arguments: { cluster_id: 'abc' } }).catch((err) => ({ isError: true, content: [{ text: String(err) }] }));
  assert.ok(r.isError);
  const { tools } = await c.listTools();
  for (const name of ['get_story', 'search_briefs']) {
    const prop = tools.find((t) => t.name === name).inputSchema.properties.cluster_id;
    assert.equal(prop.type, 'integer', `${name} cluster_id: ${JSON.stringify(prop)}`);
  }
});

test('words that are neither id, slug nor URL get the widened hint', async () => {
  const c = await connect(env().env);
  const r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: 'Ladakh reviews Kargil' } });
  assert.ok(r.isError);
  assert.match(textOf(r), /neither a post id, an article slug nor a URL/);
});

test('the tool log line carries an error code on failure and none on success, never caller text', async () => {
  logs = [];
  const c = await connect(env().env);
  await c.callTool({ name: 'get_brief', arguments: { id_or_url: 'story-702-slug' } });
  await c.callTool({ name: 'get_story', arguments: {} });
  await c.callTool({ name: 'get_account', arguments: {} });
  await c.callTool({ name: 'get_brief', arguments: { id_or_url: '999' } });
  const [okLine, noArgs, noToken, notFound] = toolLogs();
  assert.equal(okLine.ok, true);
  assert.equal(okLine.err, undefined);
  assert.deepEqual([noArgs.tool, noArgs.ok, noArgs.err], ['get_story', false, 'bad_input']);
  assert.deepEqual([noToken.tool, noToken.err], ['get_account', 'missing_token']);
  assert.equal(notFound.ok, false);
  assert.equal(notFound.status, 404);
  assert.ok(!logs.join('\n').includes('story-702-slug'), 'arguments never reach the log');
});
