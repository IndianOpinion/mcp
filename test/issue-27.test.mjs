// IndianOpinion/mcp #27: get_breaking_event failed output validation for every
// event with sources, because its outputSchema required sources[].url and the
// REST route gives each source as outlet and headline only. The stub now answers
// the real shape. Source fields may also be null. A REST answer that lacks a field
// the tool's own text needs (a token, a link, an event id) is a clear error, not a
// successful call that prints "undefined", except that a token or sign-in link
// the API has minted is never lost to a shape problem elsewhere in the answer.
// Output schemas follow public/agents/openapi.json: passed-through fields it
// documents as optional are optional. An error result carries no structuredContent
// (#43): its details, the minted value too, are in _meta. No network.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';
import { OUTPUT_SCHEMAS, errorDetails } from '../src/tools.js';
import { sourceLine } from '../src/render.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const stubPath = [path.join(HERE, 'stub-rest.mjs'), path.join(HERE, '..', '..', 'io-cli', 'test', 'stub-rest.mjs')].find((f) => fs.existsSync(f));
const { startStub, GOOD_TOKEN } = await import(pathToFileURL(stubPath).href);

const origLog = console.log;
let stub;
before(async () => { stub = await startStub(); console.log = () => {}; });
after(async () => { console.log = origLog; await stub.close(); });

async function connect(token, api = stub.api, site = stub.url) {
  const env = { IO_API: api, SITE: site };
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
  assert.equal(sourceLine({ outlet: null, headline: null, url: null }), '- unnamed outlet');
  assert.equal(sourceLine({ outlet: 'ndtv.com', headline: null, url: 'https://www.ndtv.com/b' }), '- ndtv.com <https://www.ndtv.com/b>');
  assert.equal(sourceLine(null), '- unnamed outlet');
});

// A REST server that answers each route with a fixed body, to stand in for an API
// whose answers have drifted from the documented shape.
async function driftServer(routes) {
  const srv = http.createServer((req, res) => {
    const route = req.url.replace(/^\/wp-json\/io\/v1/, '').split('?')[0];
    const body = routes[`${req.method} ${route}`];
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body || { code: 'not_found', message: 'No route.', data: { status: 404 } }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const site = `http://127.0.0.1:${srv.address().port}`;
  return { site, api: `${site}/wp-json/io/v1`, close: () => new Promise((r) => srv.close(r)) };
}

const ev = (over = {}) => ({ event_id: 7, post_id: 70, headline: 'H', url: 'https://example.org/7/', md_url: null, would_send: false, your_score: 0.1, composites: {}, scores: {}, delivery: null, ...over });

test('#27: null source fields are accepted and rendered without "null" or "undefined"', async () => {
  const d = await driftServer({
    'GET /agent/breaking/7': { ok: true, ...ev(), sources: [{ outlet: 'thehindu.com', headline: null }, { outlet: null, headline: 'Only a headline', url: null }], next: [] },
  });
  try {
    const c = await connect(GOOD_TOKEN, d.api, d.site);
    const r = await c.callTool({ name: 'get_breaking_event', arguments: { event_id: 7 } });
    assert.ok(!r.isError, textOf(r));
    const t = textOf(r);
    assert.match(t, /^- thehindu\.com$/m);
    assert.match(t, /^- unnamed outlet: Only a headline$/m);
    assert.doesNotMatch(t.split('Sources:')[1], /undefined|null/);
    await c.close();
  } finally { await d.close(); }
});

test('#27: a REST answer without a field the tool needs is a clear error, never "undefined"', async () => {
  const d = await driftServer({
    'POST /agent/verify': { ok: true, account: { id: 1, kind: 'agent', new_account: true }, next: [] },
    'POST /agent/browser-link': { ok: true, expires_in: 600, next: [] },
    'GET /agent/breaking/recent': { ok: true, rule: {}, summary: {}, events: [ev(), ev({ event_id: undefined, headline: undefined })], next: [] },
    'GET /agent/breaking/8': { ok: true, ...ev({ event_id: undefined }), next: [] },
  });
  const cases = [
    ['signup_verify', { email: 'a@example.org', code: '123456' }, /token/, /signup_start for a new code/],
    ['create_browser_link', {}, /browser_url/],
    ['list_breaking', {}, /events\.1\.event_id, events\.1\.headline/],
    ['get_breaking_event', { event_id: 8 }, /event_id/],
  ];
  try {
    const c = await connect(GOOD_TOKEN, d.api, d.site);
    for (const [name, args, ...want] of cases) {
      const r = await c.callTool({ name, arguments: args });
      const t = textOf(r);
      assert.equal(r.isError, true, `${name} must fail: ${t}`);
      assert.doesNotMatch(t, /undefined/, name);
      assert.match(t, new RegExp(`answered ${name} without the fields this tool needs`), name);
      for (const w of want) assert.match(t, w, name);
      assert.equal(r.structuredContent, undefined, name);
      assert.equal(errorDetails(r).error, 'unexpected_response', name);
    }
    await c.close();
  } finally { await d.close(); }
});

test('#27: fields the text depends on stay required in the outputSchemas', () => {
  assert.equal(OUTPUT_SCHEMAS.signup_verify.safeParse({}).success, false, 'token');
  assert.equal(OUTPUT_SCHEMAS.create_browser_link.safeParse({}).success, false, 'browser_url');
  assert.equal(OUTPUT_SCHEMAS.list_breaking.safeParse({ events: [{}], total_events: 1 }).success, false, 'event_id, headline');
  assert.equal(OUTPUT_SCHEMAS.get_breaking_event.safeParse({ headline: 'h' }).success, false, 'event_id');
  // Sources: every field optional and nullable.
  assert.equal(OUTPUT_SCHEMAS.get_breaking_event.safeParse({ event_id: 1, headline: 'h', sources: [{}, { outlet: null, headline: null, url: null }] }).success, true);
  assert.equal(OUTPUT_SCHEMAS.get_brief.safeParse({ ok: true, post_id: 1, title: 't', url: 'u', md_url: null, json_url: 'j', outlets_count: null, framing: {}, cite: 'c', license: null, sources: [{ outlet: 'o', url: null }] }).success, true);
});

test('#27: signup_verify keeps the token when an optional field has an unexpected type', async () => {
  const d = await driftServer({
    'POST /agent/verify': { ok: true, token: 'ioa_minted_once', token_id: 42, account: 'agent', browser_url: 5, preferences: { digest: 'on' }, next: 'me' },
    'POST /agent/browser-link': { ok: true, browser_url: 'https://indianopinion.test/browser?t=once', expires_in: '600', next: [{ rel: 7 }] },
  });
  try {
    const c = await connect(GOOD_TOKEN, d.api, d.site);
    let r = await c.callTool({ name: 'signup_verify', arguments: { email: 'a@example.org', code: '123456' } });
    assert.ok(!r.isError, textOf(r));
    assert.match(textOf(r), /TOKEN \(secret, shown once.*\): ioa_minted_once$/m);
    assert.doesNotMatch(textOf(r), /undefined/);
    assert.equal(r.structuredContent.token, 'ioa_minted_once');
    for (const k of ['token_id', 'account', 'browser_url', 'preferences']) assert.equal(k in r.structuredContent, false, `${k} of the wrong type is dropped`);
    r = await c.callTool({ name: 'create_browser_link', arguments: {} });
    assert.ok(!r.isError, textOf(r));
    assert.match(textOf(r), /: https:\/\/indianopinion\.test\/browser\?t=once/);
    assert.equal(r.structuredContent.browser_url, 'https://indianopinion.test/browser?t=once');
    assert.equal('expires_in' in r.structuredContent, false);
    await c.close();
  } finally { await d.close(); }
});

test('#27: a minted value of the wrong type is still shown, in an error that says what happened', async () => {
  const d = await driftServer({
    'POST /agent/verify': { ok: true, token: 123456789, next: [] },
    'POST /agent/browser-link': { ok: true, browser_url: { href: 'https://indianopinion.test/browser?t=x' }, next: [] },
  });
  try {
    const c = await connect(GOOD_TOKEN, d.api, d.site);
    let r = await c.callTool({ name: 'signup_verify', arguments: { email: 'a@example.org', code: '123456' } });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /TOKEN .*: 123456789/);
    assert.match(textOf(r), /The token above was issued and works only once; keep it\./);
    assert.equal(r.structuredContent, undefined);
    assert.equal(errorDetails(r).error, 'unexpected_response');
    assert.equal(errorDetails(r).token, 123456789);
    r = await c.callTool({ name: 'create_browser_link', arguments: {} });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /The link above was issued and works only once/);
    assert.deepEqual(errorDetails(r).browser_url, { href: 'https://indianopinion.test/browser?t=x' });
    await c.close();
  } finally { await d.close(); }
});

test('#27: fields the API documents as optional are optional, and the text leaves them out', async () => {
  const d = await driftServer({
    'GET /agent/me': { ok: true, account: { email_masked: 'a*@example.org' }, preferences: { digest: { on: true }, breaking: { on: false } }, next: [{ method: 'GET' }] },
    'PATCH /agent/preferences': { ok: true, preferences: { digest: { on: true, format: 'json' } }, next: [] },
    'POST /agent/topics': { created: true, subscription: { topic_id: 9, name: 'ISRO', tier: 'daily' }, next: [] },
    'GET /agent/breaking/recent': { ok: true, rule: { on: true, composite: 'mean', threshold: 0.5, max_per_day: 5 }, window: { days: 7 }, summary: {}, events: [ev({ delivery: {}, composites: { min: 0.1, mean: 0.2, geo: 0.2, breaking: 0.3 } })], next: [] },
    'GET /brief/5': { id: 5, title: 'T', url: 'https://indianopinion.test/t/', published: '2026-12-01T00:00:00Z', corroboration: 2, stances: [{ stance: 'neutral-report' }], sources: [{ outlet: 'a.in', url: null }, { url: 'https://b.in/x' }] },
  });
  try {
    const c = await connect(GOOD_TOKEN, d.api, d.site);
    for (const [name, args] of [['get_account', {}], ['update_preferences', { digest: { format: 'json' } }], ['follow_topic', { text: 'ISRO' }], ['list_breaking', {}], ['get_brief', { id_or_url: '5', include: ['coverage', 'sources'] }]]) {
      const r = await c.callTool({ name, arguments: args });
      assert.ok(!r.isError, `${name}: ${textOf(r)}`);
      assert.doesNotMatch(textOf(r), /undefined|null/, name);
    }
    await c.close();
  } finally { await d.close(); }
});
