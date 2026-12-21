// Tests for 0.3.3: the follow answer's new_topic and stories_7d (IndianOpinion/mcp #39, origin option
// io_agent_follow_new_topic), the /briefs window check (option io_briefs_window_check, code
// io_invalid_window) and unknown query parameters on /briefs, /today and /brief/{id} (option
// io_rest_unknown_params=enforce, code io_unknown_param). The upstream is the REST stub
// (stub-rest.mjs); answers the stub does not give are rewritten per test through env.__fetch.
// No network.
//   node --test test/

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';
import { OUTPUT_SCHEMAS, ERROR_META, followText } from '../src/tools.js';
import { UPSTREAM } from '../src/client.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const stubPath = [path.join(HERE, 'stub-rest.mjs'), path.join(HERE, '..', '..', 'io-cli', 'test', 'stub-rest.mjs')].find((f) => fs.existsSync(f));
const { startStub, GOOD_TOKEN } = await import(pathToFileURL(stubPath).href);

let stub;
const origLog = console.log;
before(async () => { stub = await startStub({ briefsNative: true, briefsStrict: true }); console.log = () => {}; });
after(async () => { console.log = origLog; await stub.close(); });

const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

/** env over the stub; `rewrite(path, url)` may answer a request itself. Every REST request is recorded in `seen`. */
function envWith({ rewrite, seen } = {}) {
  const __fetch = async (url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname.replace('/wp-json/io/v1', '');
    if (seen) seen.push(u);
    if (rewrite) { const r = await rewrite(p, u); if (r) return r; }
    if (p === '/today') {
      return json(200, {
        ok: true, date: '2026-12-21', date_label: 'Monday, 21 December 2026', updated: '2026-12-21T04:00:00Z', lead: 'Lead.', count: 1,
        items: [{ rank: 1, tier: 'lead', title: 'Story', summary: 'Two sentences. Second.', section: 'India', outlet_count: 3, stance_summary: null,
          brief_id: 99812, url: `${stub.url}/story-99812/`, md: `${stub.url}/story-99812.md`, json: `${stub.api}/brief/99812` }],
      });
    }
    return fetch(url, init);
  };
  return { IO_API: stub.api, SITE: stub.url, __fetch };
}

async function connect(env, { token } = {}) {
  const client = new Client({ name: 'io-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init = {}) => { const h = new Headers(init.headers || {}); h.set('Host', 'localhost'); return worker.fetch(new Request(url, { ...init, headers: h }), env, {}); },
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  });
  await client.connect(transport);
  return client;
}
const textOf = (r) => (r.content || []).map((c) => c.text).join('\n');
const meta = (r) => (r._meta && r._meta[ERROR_META]) || {};

// ---------- #39: new_topic and stories_7d ----------

test('#39 followText: the exact text for an existing topic, a new topic with stories, and a new topic with none', () => {
  const sub = (topic_id, name) => ({ topic_id, name, tier: 'daily', state: 'active' });
  assert.equal(followText({ created: true, subscription: sub(88, 'Supreme Court of India'), new_topic: false, stories_7d: 31 }, { topic_id: 88 }),
    'Now following Supreme Court of India (topic_id 88, daily). It joins the daily roundup at the digest hour. This is an existing topic, with 31 stories in the last 7 days.');
  assert.equal(followText({ created: true, subscription: sub(9001, 'ISRO'), new_topic: true, stories_7d: 9 }, { text: 'ISRO' }),
    'No existing topic matched "ISRO", so a new one was made: now following ISRO (topic_id 9001, daily). It joins the daily roundup at the digest hour. It has 9 stories in the last 7 days. Tell the user a new topic was made. To undo it, call unfollow_topic with topic_id 9001 (that stops its alerts; the topic itself stays on the site).');
  assert.equal(followText({ created: true, subscription: sub(9002, 'Bengalore metr'), new_topic: true, stories_7d: 0 }, { text: 'Bengalore metr' }),
    'No existing topic matched "Bengalore metr", so a new one was made: now following Bengalore metr (topic_id 9002, daily). It joins the daily roundup at the digest hour. Warning: it has no stories in the last 7 days, so alerts may never arrive. Check the spelling, or call list_topics to pick an existing topic. Tell the user a new topic was made. To undo it, call unfollow_topic with topic_id 9002 (that stops its alerts; the topic itself stays on the site).');
  // Option off: the 0.3.2 text, word for word.
  assert.equal(followText({ created: true, subscription: { ...sub(88, 'Supreme Court of India'), tier: 'instant' } }),
    'Now following Supreme Court of India (topic_id 88, instant). An email goes when a matching brief is published, up to 3 a day.');
  assert.equal(followText({ created: false, subscription: sub(412, 'Bengaluru Metro') }), 'Already following Bengaluru Metro (topic_id 412); nothing changed.');
  assert.equal(followText({ created: false, subscription: sub(412, 'Bengaluru Metro'), new_topic: false, stories_7d: 1 }),
    'Already following Bengaluru Metro (topic_id 412); nothing changed. This is an existing topic, with 1 story in the last 7 days.');
  // A new topic still in moderation review (the origin's resolve status review: subscription state pending).
  assert.match(followText({ created: true, subscription: { ...sub(9003, 'X'), state: 'pending' }, new_topic: true, stories_7d: 0 }, { text: 'X' }),
    /so a new one was made: .* The new topic is waiting for review \(state pending\)\. Warning: /);
});

test('#39 follow_topic over MCP: existing topic, new topic with stories, new topic with none, then unfollow the new one', async () => {
  stub.state.followNewTopic = true;
  const c = await connect(envWith(), { token: GOOD_TOKEN });
  let r = await c.callTool({ name: 'follow_topic', arguments: { topic_id: 88 } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(r.structuredContent.new_topic, false);
  assert.equal(r.structuredContent.stories_7d, 31);
  assert.match(textOf(r), /^Now following Supreme Court of India \(topic_id 88, daily\)\. .* This is an existing topic, with 31 stories in the last 7 days\./);
  assert.doesNotMatch(textOf(r), /new one was made/);

  // Text that starts a known topic's name follows that topic: not new.
  r = await c.callTool({ name: 'follow_topic', arguments: { text: 'Delhi Metro' } });
  assert.equal(r.structuredContent.new_topic, false);
  assert.match(textOf(r), /This is an existing topic, with 4 stories/);

  r = await c.callTool({ name: 'follow_topic', arguments: { text: 'ISRO' } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(r.structuredContent.new_topic, true);
  assert.equal(r.structuredContent.stories_7d, 9);
  const isro = r.structuredContent.subscription.topic_id;
  assert.match(textOf(r), new RegExp(`^No existing topic matched "ISRO", so a new one was made: now following ISRO \\(topic_id ${isro}, daily\\)\\.`));
  assert.match(textOf(r), /It has 9 stories in the last 7 days\./);
  assert.match(textOf(r), new RegExp(`call unfollow_topic with topic_id ${isro} `));
  assert.match(textOf(r), /\nNext: list_topics, unfollow_topic$/);

  r = await c.callTool({ name: 'follow_topic', arguments: { text: 'Bengalore metr', tier: 'instant' } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(r.structuredContent.new_topic, true);
  assert.equal(r.structuredContent.stories_7d, 0);
  const made = r.structuredContent.subscription.topic_id;
  assert.match(textOf(r), /Warning: it has no stories in the last 7 days, so alerts may never arrive\./);

  // The same text again follows the topic made a moment ago: not new, nothing changed.
  r = await c.callTool({ name: 'follow_topic', arguments: { text: 'Bengalore metr' } });
  assert.equal(r.structuredContent.new_topic, false);
  assert.match(textOf(r), new RegExp(`^Already following Bengalore metr \\(topic_id ${made}\\); nothing changed\\. This is an existing topic, with 0 stories`));

  // The undo the text names works on a topic made by this very call.
  r = await c.callTool({ name: 'unfollow_topic', arguments: { topic_id: made } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(r.structuredContent.removed, true);
  assert.match(textOf(r), new RegExp(`^Stopped following topic ${made}\\.`));
  r = await c.callTool({ name: 'list_topics', arguments: {} });
  assert.ok(!r.structuredContent.following.some((t) => t.topic_id === made), 'unfollowed');
  assert.ok(r.structuredContent.following.some((t) => t.topic_id === isro), 'the other new topic stays followed');
  await c.close();
});

test('#39 option off: the follow answer has neither field and the text is the 0.3.2 one', async () => {
  stub.state.followNewTopic = false;
  try {
    const c = await connect(envWith(), { token: GOOD_TOKEN });
    let r = await c.callTool({ name: 'follow_topic', arguments: { text: 'Kerala floods' } });
    assert.ok(!r.isError, textOf(r));
    assert.ok(!('new_topic' in r.structuredContent) && !('stories_7d' in r.structuredContent));
    const id = r.structuredContent.subscription.topic_id;
    assert.equal(textOf(r), `Now following Kerala floods (topic_id ${id}, daily). It joins the daily roundup at the digest hour.\nNext: list_topics, unfollow_topic`);
    r = await c.callTool({ name: 'follow_topic', arguments: { topic_id: 412 } });
    assert.equal(textOf(r), 'Already following Bengaluru Metro (topic_id 412); nothing changed.');
    await c.close();
  } finally {
    stub.state.followNewTopic = true;
  }
});

test('#39 output schema: new_topic and stories_7d are optional, typed, and listed in tools/list', async () => {
  const s = OUTPUT_SCHEMAS.follow_topic;
  assert.ok(s.safeParse({ created: true }).success, 'both absent');
  assert.ok(s.safeParse({ created: true, new_topic: true, stories_7d: 0 }).success);
  assert.ok(s.safeParse({ created: true, new_topic: false, stories_7d: null }).success);
  assert.ok(!s.safeParse({ created: true, new_topic: 'yes' }).success);
  assert.ok(!s.safeParse({ created: true, stories_7d: '3' }).success);
  const c = await connect(envWith());
  const { tools } = await c.listTools();
  const f = tools.find((t) => t.name === 'follow_topic');
  assert.ok(f.outputSchema.properties.new_topic && f.outputSchema.properties.stories_7d);
  assert.ok(!(f.outputSchema.required || []).includes('new_topic'));
  assert.match(f.description, /check new_topic in the answer and tell the user/);
  assert.match(f.description, /unfollow_topic/);
  await c.close();
});

test('#39 a wrong-typed new_topic from the API is a clear unexpected_response, not a half answer', async () => {
  const env = envWith({ rewrite: (p) => (p === '/agent/topics' ? json(201, { ok: true, created: true, subscription: { topic_id: 5, name: 'X', tier: 'daily' }, new_topic: 'yes', next: [] }) : undefined) });
  const c = await connect(env, { token: GOOD_TOKEN });
  const r = await c.callTool({ name: 'follow_topic', arguments: { topic_id: 5 } });
  assert.ok(r.isError);
  assert.equal(meta(r).error, 'unexpected_response');
  assert.deepEqual(meta(r).fields, ['new_topic']);
  await c.close();
});

test('#39 watch_topic: list_topics first, then report new_topic and stories_7d and offer the undo', async () => {
  const c = await connect(envWith());
  const g = await c.getPrompt({ name: 'watch_topic', arguments: { topic: 'Bengaluru metro' } });
  const t = g.messages[0].content.text;
  assert.match(t, /^Call list_topics first\./);
  assert.match(t, /otherwise call follow_topic with text "Bengaluru metro" and tier "instant"/);
  assert.match(t, /Check new_topic in the answer: when it is true, tell me that no existing topic matched, so a new one was made/);
  assert.match(t, /stories_7d/);
  assert.match(t, /unfollow_topic/);
  await c.close();
});

// ---------- query parameters the origin refuses ----------

/** The names io-core's io_rf_rest_accepted() gives for /briefs, from the snapshot when this checkout has it. */
function phpAccepted() {
  const f = path.join(HERE, '..', '..', 'system', 'wp-content', 'mu-plugins', '85-io-reader-fixes.php');
  if (!fs.existsSync(f)) return null;
  const m = fs.readFileSync(f, 'utf8').match(/#\^\/io\/v1\/briefs\/\?\$#[^{]*\{\s*return array\(([^;]*)\);/);
  return m ? [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]) : null;
}

test('every /briefs parameter the Worker can send is one the origin accepts', (t) => {
  for (const name of Object.values(UPSTREAM.briefsParams)) assert.ok(UPSTREAM.briefsAccepted.includes(name), name);
  const php = phpAccepted();
  if (!php) { t.skip('io-core snapshot not in this checkout'); return; }
  assert.deepEqual([...UPSTREAM.briefsAccepted].sort(), [...php].sort(), 'UPSTREAM.briefsAccepted follows io_rf_rest_accepted()');
});

test('the public tools and the brief resource send no parameter the strict origin refuses', async () => {
  const seen = [];
  const c = await connect(envWith({ seen }));
  const calls = [
    ['get_today', {}],
    ['search_briefs', { q: 'metro', limit: 2 }],
    ['search_briefs', { category: 'India', since: '2026-09-01T00:00:00Z', until: '2026-12-01T00:00:00Z', updated_since: '2026-09-01', sort: 'newest', min_outlets: 2, cluster_id: 7, limit: 3 }],
    ['get_brief', { id_or_url: 99812, include: ['brief', 'analysis', 'coverage', 'sources'] }],
    ['get_brief', { id_or_url: `${stub.url}/story-99812/` }],
    ['get_story', { id_or_url: 99812 }],
    ['get_story', { cluster_id: 7 }],
  ];
  for (const [name, args] of calls) {
    const r = await c.callTool({ name, arguments: args });
    assert.ok(!r.isError, `${name} ${JSON.stringify(args)}: ${textOf(r)}`);
  }
  const first = await c.callTool({ name: 'search_briefs', arguments: { limit: 1 } });
  assert.ok(first.structuredContent.next_cursor, 'a cursor to follow');
  const page2 = await c.callTool({ name: 'search_briefs', arguments: { cursor: first.structuredContent.next_cursor } });
  assert.ok(!page2.isError, textOf(page2));
  await c.readResource({ uri: 'indianopinion://brief/99812' });
  await c.close();
  const rest = seen.filter((u) => u.pathname.startsWith('/wp-json/io/v1/'));
  assert.ok(rest.some((u) => u.pathname.endsWith('/briefs')) && rest.some((u) => /\/brief\/\d+$/.test(u.pathname)) && rest.some((u) => u.pathname.endsWith('/today')));
  for (const u of rest) {
    const names = [...u.searchParams.keys()];
    if (u.pathname.endsWith('/briefs')) for (const n of names) assert.ok(UPSTREAM.briefsAccepted.includes(n), `${u.pathname}${u.search}: ${n}`);
    if (/\/(today|brief\/\d+)$/.test(u.pathname)) assert.deepEqual(names, [], `${u.pathname}${u.search}`);
  }
});

test('a REST io_invalid_window is a clean tool error with its code in _meta', async () => {
  // The Worker checks the window itself; an origin that still refuses one (a value read
  // differently at the edge) answers 400 io_invalid_window, as the live route does.
  const env = envWith({
    rewrite: (p) => (p === '/briefs' ? json(400, {
      ok: false, error: 'invalid_field', field: 'until', code: 'io_invalid_window', data: { status: 400 }, docs: `${stub.url}/agents/`,
      message: 'until must be later than since; you sent since "2026-12-20T00:00:00Z" and until "2026-12-19T00:00:00Z". Swap them or widen the window.',
    }) : undefined),
  });
  const c = await connect(env);
  const r = await c.callTool({ name: 'search_briefs', arguments: { since: '2026-12-20T00:00:00Z' } });
  assert.ok(r.isError);
  assert.ok(!('structuredContent' in r) || r.structuredContent === undefined);
  assert.equal(meta(r).error, 'invalid_field');
  assert.equal(meta(r).code, 'io_invalid_window');
  assert.equal(meta(r).field, 'until');
  assert.equal(meta(r).status, 400);
  assert.match(textOf(r), /^until must be later than since; .* \(error: invalid_field, code: io_invalid_window, field: until\)\. Call again with until later than since, or without one of them\.$/);
  await c.close();
});

test('a REST io_unknown_param is a clean tool error with its code in _meta, on /briefs, /today and /brief/{id}', async () => {
  const unknown = (route, field, allowed) => json(400, {
    ok: false, error: 'invalid_field', field, allowed, code: 'io_unknown_param', data: { status: 400 }, docs: `${stub.url}/agents/`,
    message: `${field} is not a parameter of ${route}.${allowed.length ? ` Accepted: ${allowed.join(', ')}.` : ' This route takes no query parameters.'}`,
  });
  const env = envWith({
    rewrite: (p) => {
      if (p === '/briefs') return unknown('/io/v1/briefs', 'view', ['q', 'limit']);
      if (p === '/today') return unknown('/io/v1/today', 'lang', []);
      if (p.startsWith('/brief/')) return unknown(`/io/v1${p}`, 'lang', []);
      return undefined;
    },
  });
  const c = await connect(env);
  for (const [name, args, field] of [['search_briefs', { q: 'metro' }, 'view'], ['get_today', {}, 'lang'], ['get_brief', { id_or_url: 99812 }, 'lang'], ['get_story', { cluster_id: 7 }, 'view']]) {
    const r = await c.callTool({ name, arguments: args });
    assert.ok(r.isError, name);
    assert.equal(meta(r).error, 'invalid_field', name);
    assert.equal(meta(r).code, 'io_unknown_param', name);
    assert.equal(meta(r).field, field, name);
    assert.ok(Array.isArray(meta(r).allowed), name);
    assert.match(textOf(r), /code: io_unknown_param/, name);
    assert.match(textOf(r), /a fault on the server, not in your input/, name);
  }
  await c.close();
});

test('the strict stub itself refuses what the origin refuses (so the tests above prove something)', async () => {
  let r = await fetch(`${stub.api}/briefs?limit=1&lang=en`);
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, 'io_unknown_param');
  r = await fetch(`${stub.api}/brief/99812?view=compact`);
  assert.equal((await r.json()).code, 'io_unknown_param');
  r = await fetch(`${stub.api}/briefs?since=2026-12-20T00:00:00Z&until=2026-12-19T00:00:00Z`);
  const b = await r.json();
  assert.equal(r.status, 400);
  assert.equal(b.code, 'io_invalid_window');
  r = await fetch(`${stub.api}/briefs?limit=1&_fields=id`);
  assert.equal(r.status, 200, 'WordPress reserved names pass');
});

// ---------- openapi.json ----------

test('openapi.json: the follow answer fields and the new 400 codes on the routes that give them', () => {
  const oa = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'public', 'agents', 'openapi.json'), 'utf8'));
  const fr = oa.components.schemas.FollowResult.properties;
  assert.equal(fr.new_topic.type, 'boolean');
  assert.equal(fr.stories_7d.type, 'integer');
  assert.ok(!(oa.components.schemas.FollowResult.required || []).includes('new_topic'));
  const codes = oa.components.responses.BriefsBadRequest.content['application/json'].schema.allOf[1].properties.code.enum;
  for (const c of ['io_invalid_window', 'io_unknown_param']) assert.ok(codes.includes(c), c);
  for (const route of ['/today', '/brief/{id}']) {
    const r400 = oa.paths[route].get.responses['400'];
    assert.ok(r400, `${route} 400`);
    const resp = r400.$ref ? oa.components.responses[r400.$ref.split('/').pop()] : r400;
    assert.match(JSON.stringify(resp), /io_unknown_param/, route);
  }
  assert.equal(oa.paths['/briefs'].get.responses['400'].$ref, '#/components/responses/BriefsBadRequest');
});
