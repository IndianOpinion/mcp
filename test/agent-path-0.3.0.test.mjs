// Tests for 0.3.0 (3 December 2026): get_today, get_story, the new search_briefs filters and
// sorts, cite-ready get_brief, the 406 wording and the discovery text. The upstream is a mock
// fetch (env.__fetch) in two shapes: "new" (the 3 December REST additions) and "old" (the live
// origin before them: no /today, new /briefs parameters ignored, no importance or outlet_name).
// No network.
//   node --test test/

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';
import { TOOL_NAMES, PUBLIC_TOOLS, SEARCH_TOOLS, errorDetails } from '../src/tools.js';
import { normToday, briefMeta, changeSince, briefsQuery, outletNames, outletLabel, UPSTREAM } from '../src/client.js';
import { serverCard, agentsTxt } from '../src/discovery.js';
import { b64urlDecode } from '../src/render.js';

const SITE = 'https://indianopinion.test';
const API = `${SITE}/wp-json/io/v1`;
const origLog = console.log;
before(() => { console.log = () => {}; });
after(() => { console.log = origLog; });

function brief(id, cluster, published, extra = {}) {
  const outlets = extra.outlets || 3;
  return {
    id, url: `${SITE}/brief-${id}/`, md: `${SITE}/brief-${id}.md`, title: `Brief ${id}`,
    brief: `Brief ${id} first sentence about the metro. Second sentence of ${id}. A third one.`,
    analysis: 'Outlets agree on facts.',
    published, modified: extra.modified || published,
    // The real update time (io_post_real_update_ts), null when none; modified moves on every save.
    updated: extra.updated || null,
    language: 'en', section: extra.section || 'India', keywords: extra.keywords || ['Metro'],
    corroboration: outlets, importance: extra.importance ?? 50,
    sources: [
      { url: 'https://www.thehindu.com/a', outlet: 'thehindu.com', outlet_name: 'The Hindu', outlet_key: 'thehindu.com', paywalled: false, fulltext_read: true, background: false },
      { url: 'https://www.ndtv.com/b', outlet: 'ndtv.com', outlet_name: 'NDTV', outlet_key: 'ndtv.com', paywalled: false, fulltext_read: true, background: false },
      { url: 'https://example.in/c', outlet: 'example.in', outlet_name: 'example.in', outlet_key: null, paywalled: null, fulltext_read: null, background: null },
    ],
    stances: [
      { outlet: 'thehindu.com', stance: 'neutral-report', note: 'Straight account' },
      { outlet: 'ndtv.com', stance: 'pro-government' },
    ],
    license: 'Reusable with attribution.', citation_anchor: `${SITE}/brief-${id}/#story-in-brief`, index_state: 'index',
    qa_state: 'verified', image: 'x.jpg', outlet_count: outlets, updated_after_publish: !!extra.updated, cluster_id: cluster,
  };
}

const BRIEFS = [
  // 503 was re-saved at 05:00 (modified) with no real update: updated stays null.
  brief(503, 777, '2026-12-03T03:00:00Z', { importance: 40, modified: '2026-12-03T05:00:00Z' }),
  brief(601, 888, '2026-12-02T20:00:00Z', { importance: 90, outlets: 7, section: 'Politics', keywords: ['Parliament'] }),
  brief(502, 777, '2026-12-02T05:00:00Z', { updated: '2026-12-03T04:00:00Z', modified: '2026-12-03T04:30:00Z', importance: 70 }),
  brief(501, 777, '2026-12-01T05:00:00Z', { importance: 20, outlets: 2 }),
  brief(400, null, '2026-11-30T05:00:00Z', { importance: 10 }),
];

/** GET /today as io_briefs_today_rest answers it (3 December 2026). */
const TODAY = {
  ok: true, date: '2026-12-03', date_label: 'Thursday, 3 December 2026', timezone: 'Asia/Kolkata', updated: '2026-12-03T06:30:00Z',
  lead: 'A busy day for the metro.', closing_thought: 'Watch the fares.', count: 3,
  items: [
    { rank: 2, tier: 'more', title: 'Second story', summary: 'Two. Sentences.', section: 'Politics', outlet_count: 4, stance_summary: 'Three outlets report it straight; one is supportive.', brief_id: 601, brief_title: 'Brief 601', url: `${SITE}/brief-601/`, md: `${SITE}/brief-601.md`, json: `${API}/brief/601` },
    { rank: 1, tier: 'lead', title: 'Lead story', summary: 'One. Two.', section: 'India', outlet_count: 6, stance_summary: 'mostly neutral; one critical', brief_id: 503, brief_title: 'Brief 503', url: `${SITE}/brief-503/`, md: `${SITE}/brief-503.md`, json: `${API}/brief/503` },
    // rank 3 was unpublished: the origin leaves it out and the others keep their rank.
    { rank: 4, tier: 'useful', title: 'Useful story', summary: 'Exam dates.', section: 'India', outlet_count: 1, stance_summary: null, brief_id: 400, brief_title: 'Brief 400', url: `${SITE}/brief-400/`, md: `${SITE}/brief-400.md`, json: `${API}/brief/400` },
  ],
  web: `${SITE}/today/`, md: `${SITE}/today.md`, permalink: null, license: 'Summary and commentary (c) Indian Opinion, reusable with attribution. Facts belong to the linked sources.',
};

/** The live origin before 3 December 2026: no importance, updated or outlet_name (it already has outlet_count and updated_after_publish). */
const strip = (b) => { const c = { ...b }; delete c.importance; delete c.updated; c.sources = c.sources.map(({ outlet_name, ...x }) => x); return c; };

/** io_brief_compact: no stances; each source carries its outlet's stance or null. */
function compactOf(b) {
  const st = Object.fromEntries(b.stances.map((x) => [x.outlet, x.stance]));
  const out = {};
  for (const k of ['id', 'url', 'md', 'title', 'published', 'modified', 'updated', 'updated_after_publish', 'section', 'language', 'importance', 'outlet_count', 'corroboration', 'brief', 'analysis']) out[k] = b[k] ?? null;
  out.sources = b.sources.map((x) => ({ outlet: x.outlet, outlet_name: x.outlet_name, url: x.url, stance: st[x.outlet] ?? null }));
  for (const k of ['license', 'citation_anchor', 'cluster_id', 'index_state']) out[k] = b[k] ?? null;
  return out;
}

const SORTS = ['relevance', 'newest', 'oldest', 'importance', 'updated'];
const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const dec = (c) => { try { return JSON.parse(Buffer.from(c, 'base64url').toString()); } catch { return null; } };

/**
 * A mock upstream. mode: "new" (the 3 December contract, io-core seo-ai.php), "old" (the live origin
 * before it: no /today, new /briefs parameters ignored, no importance, updated or outlet_name) or
 * "lossy" (compact records without text or framing). off: kill switches turned off.
 */
function upstream(mode = 'new', { today = TODAY, off = [], windowSize = 400 } = {}) {
  const requests = [];
  const json = (status, obj, headers = {}) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  const noRoute = () => json(404, { code: 'rest_no_route', message: 'No route was found matching the URL and request method.', data: { status: 404 } });
  const bad = (field, message, allowed, code = 'io_invalid_param') => json(400, { ok: false, error: 'invalid_field', field, message, ...(allowed !== undefined ? { allowed } : {}), code, data: { status: 400 }, docs: 'https://indianopinion.org/agents/' });
  const unavailable = (message, code) => json(503, { ok: false, error: 'unavailable', message, code, data: { status: 503 }, docs: 'https://indianopinion.org/agents/' }, { 'Retry-After': '300' });
  const on = (k) => !off.includes(k);
  const changed = (b) => Math.max(Date.parse(b.published), b.updated ? Date.parse(b.updated) : 0);
  const fetchImpl = async (url) => {
    const u = new URL(url);
    requests.push(u);
    const p = u.pathname.replace('/wp-json/io/v1', '');
    if (u.pathname === '/brief-502/') return new Response(`<link rel="alternate" type="application/json" href="${API}/brief/502" />`, { status: 200 });
    if (p === '/today') {
      if (mode === 'old') return noRoute();
      if (!on('io_briefs_today_route')) return unavailable('The today route is switched off for now. Read /today.md instead.', 'io_today_off');
      if (!today) return unavailable('No ranked selection for today has been built yet. Try again later, or read /wp-json/io/v1/briefs.', 'io_today_unavailable');
      return json(200, today);
    }
    const one = p.match(/^\/brief\/(\d+)$/);
    if (one) {
      const b = BRIEFS.find((x) => x.id === Number(one[1]));
      if (!b) return json(404, { code: 'io_not_found', message: 'No such article.' });
      return json(200, mode === 'old' ? strip(b) : b);
    }
    if (p !== '/briefs') return noRoute();
    const g = (k) => u.searchParams.get(k);
    const limit = Number(g('limit') || 20);
    if (!/^\d{1,6}$/.test(String(limit)) || limit < 1 || limit > 100) return bad('limit', 'limit must be a whole number from 1 to 100.', [1, 100]);
    let items = [...BRIEFS];
    if (g('since')) items = items.filter((b) => Date.parse(b.published) > Date.parse(g('since')));
    if (mode === 'old') {
      items = items.map(strip).slice(0, limit);
      return json(200, { count: items.length, page: 1, per_page: limit, next_cursor: items.length === limit ? 'NATIVECURSOR' : null, items });
    }
    // io_briefs_query_args, in its order.
    const sortIn = (g('sort') || '').toLowerCase();
    if (sortIn && !SORTS.includes(sortIn)) return bad('sort', `sort must be one of ${SORTS.join(', ')}.`, SORTS);
    if (sortIn === 'importance' && !on('io_briefs_importance')) return bad('sort', 'sort=importance is switched off for now; call without it.', SORTS.filter((x) => x !== 'importance'), 'io_param_disabled');
    let view = (g('view') || 'full').toLowerCase();
    if (!['full', 'compact'].includes(view)) return bad('view', 'view must be full or compact.', ['full', 'compact']);
    if (view === 'compact' && !on('io_briefs_compact_view')) view = 'full';
    let us = null;
    if (g('updated_since')) {
      if (!on('io_briefs_change_feed')) return bad('updated_since', 'updated_since is switched off for now; call without it.', undefined, 'io_param_disabled');
      us = Date.parse(g('updated_since'));
      if (Number.isNaN(us)) return bad('updated_since', 'updated_since must be an ISO 8601 time.', 'ISO 8601');
    }
    if (sortIn === 'updated' && !on('io_briefs_change_feed')) return bad('sort', 'sort=updated is switched off for now; call without it.', SORTS.filter((x) => x !== 'updated'), 'io_param_disabled');
    let cluster = 0;
    if (g('cluster_id')) {
      if (!on('io_briefs_cluster_filter')) return bad('cluster_id', 'cluster_id is switched off for now; call without it.', undefined, 'io_param_disabled');
      if (!/^\d{1,10}$/.test(g('cluster_id')) || Number(g('cluster_id')) < 1) return bad('cluster_id', 'cluster_id must be a positive whole number, the cluster_id of a brief.');
      cluster = Number(g('cluster_id'));
    }
    const mo = g('min_outlets') ?? g('min_importance');
    let cur = null;
    if (g('cursor')) {
      cur = dec(g('cursor'));
      if (!cur || typeof cur.n !== 'number') return bad('cursor', 'That cursor is not one this route issued. Call again without cursor.', undefined, 'io_bad_cursor');
    }
    const q = (g('q') || '').trim();
    const csort = cur ? (cur.s || 'newest') : '';
    let sort;
    if (!sortIn) sort = csort || (q ? 'relevance' : us !== null ? 'updated' : cluster ? 'oldest' : 'newest');
    else {
      sort = sortIn;
      if (cur && csort !== sort) return bad('cursor', `That cursor was issued for sort=${csort}. Send the same sort, or call again without cursor.`, undefined, 'io_bad_cursor');
    }
    if (sort === 'relevance' && !q) sort = 'newest';
    const ranked = !!q || ['relevance', 'importance', 'updated'].includes(sort) || us !== null;
    if (cluster) items = items.filter((b) => b.cluster_id === cluster);
    if (mo) items = items.filter((b) => b.corroboration >= Number(mo));
    if (g('category')) items = items.filter((b) => b.section.toLowerCase() === g('category').toLowerCase());
    if (g('until')) items = items.filter((b) => Date.parse(b.published) < Date.parse(g('until')));
    const words = q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const score = (b) => (words.every((w) => b.title.toLowerCase().split(/\W+/).includes(w)) ? 300 : words.every((w) => b.brief.toLowerCase().split(/\W+/).includes(w)) ? 100 : 0);
    if (q) items = items.filter((b) => score(b) > 0);
    if (us !== null) items = items.filter((b) => changed(b) > us);
    const key = { relevance: score, importance: (b) => b.importance, updated: changed, newest: (b) => Date.parse(b.published), oldest: (b) => -Date.parse(b.published) }[sort];
    items.sort((x, y) => key(y) - key(x) || Date.parse(y.published) - Date.parse(x.published));
    const window = ranked ? { candidates: items.length, matched: items.length, capped: items.length >= windowSize, size: windowSize } : null;
    const from = cur ? cur.n : 0;
    const page = items.slice(from, from + limit);
    const more = items.length > from + limit;
    const next = more ? enc(sort === 'newest' ? { n: from + limit } : { s: sort, n: from + limit }) : null;
    const body = { count: page.length, page: cur ? null : 1, per_page: limit, next_cursor: next, sort };
    if (view === 'compact') body.view = 'compact';
    if (window) body.window = window;
    if (view === 'compact' && mode === 'lossy') body.items = page.map(({ id, title, url, published }) => ({ id, title, url, published }));
    else body.items = view === 'compact' ? page.map(compactOf) : page;
    return json(200, body);
  };
  return { requests, env: { IO_API: API, SITE, __fetch: fetchImpl } };
}

async function connect(env) {
  const client = new Client({ name: 'io-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init = {}) => { const h = new Headers(init.headers || {}); h.set('Host', 'localhost'); return worker.fetch(new Request(url, { ...init, headers: h }), env, {}); },
  });
  await client.connect(transport);
  return client;
}
const textOf = (r) => (r.content || []).map((c) => c.text).join('\n');

test('tools/list: get_today first, get_story after get_brief, both public and read-only', async () => {
  const { env } = upstream();
  const c = await connect(env);
  const { tools } = await c.listTools();
  assert.deepEqual(tools.map((t) => t.name), TOOL_NAMES);
  assert.equal(tools[0].name, 'get_today');
  for (const n of ['get_today', 'get_story']) {
    const t = tools.find((x) => x.name === n);
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.annotations.destructiveHint, false);
    assert.ok(PUBLIC_TOOLS.has(n));
  }
  assert.ok(SEARCH_TOOLS.has('get_story'));
  const sb = tools.find((t) => t.name === 'search_briefs');
  for (const k of ['sort', 'updated_since', 'cluster_id', 'min_outlets', 'q', 'category', 'since', 'until', 'limit', 'cursor']) assert.ok(sb.inputSchema.properties[k], `search_briefs ${k}`);
  assert.deepEqual(sb.inputSchema.properties.sort.enum, ['relevance', 'newest', 'oldest', 'importance', 'updated']);
  assert.equal(sb.inputSchema.properties.cluster_id.maximum, 9999999999);
  assert.doesNotMatch(sb.inputSchema.properties.q.description, /every word must appear|double quotes|section/);
  assert.match(sb.inputSchema.properties.q.description, /whole words/);
  assert.match(sb.description, /best match comes first/);
  await c.close();
});

test('get_today: the real /today answer, in rank order, with tier, outlets, stance summary and links, no token', async () => {
  const { env, requests } = upstream();
  const c = await connect(env);
  const r = await c.callTool({ name: 'get_today', arguments: {} });
  assert.ok(!r.isError, textOf(r));
  const s = r.structuredContent;
  assert.equal(s.date, '2026-12-03');
  assert.equal(s.date_label, 'Thursday, 3 December 2026');
  assert.equal(s.lead, 'A busy day for the metro.');
  assert.equal(s.web_url, `${SITE}/today/`);
  assert.equal(s.md_url, `${SITE}/today.md`);
  assert.deepEqual(s.items.map((x) => x.rank), [1, 2, 4], 'the origin ranks are kept, gaps included');
  assert.deepEqual(s.items.map((x) => x.post_id), [503, 601, 400], 'brief_id is the post id');
  assert.equal(s.items[0].tier, 'lead');
  assert.equal(s.items[2].tier, 'useful');
  assert.equal(s.items[0].outlets_count, 6);
  assert.equal(s.items[0].stance_summary, 'mostly neutral; one critical');
  assert.equal(s.items[2].stance_summary, null);
  assert.equal(s.items[0].md_url, `${SITE}/brief-503.md`);
  assert.equal(s.items[0].json_url, `${API}/brief/503`);
  assert.equal(s.total_items, 3);
  assert.equal(s.truncated, false);
  const t = textOf(r);
  assert.match(t, /^# Today in India, Thursday, 3 December 2026/);
  // 0.3.2 (#50): an origin without outlet_count_basis counts the whole story, and says so.
  assert.match(t, /1\. \[lead\] Lead story\nIndia \| 6 outlets on the story \| framing: mostly neutral; one critical/);
  assert.match(t, /4\. \[useful\] Useful story\nIndia \| 1 outlet on the story \| framing: no framing summary/);
  assert.match(t, /url: https:\/\/indianopinion\.test\/brief-503\/  md_url: .*brief-503\.md  get_brief id: 503/);
  assert.match(t, /Closing thought: Watch the fares\./);
  assert.ok(t.indexOf('Lead story') < t.indexOf('Second story'));
  assert.ok(requests.find((x) => x.pathname.endsWith('/today')), 'GET /today');
  const r2 = await c.callTool({ name: 'get_today', arguments: { limit: 1 } });
  assert.equal(r2.structuredContent.items.length, 1);
  assert.equal(r2.structuredContent.truncated, true);
  assert.match(textOf(r2), /2 more: call get_today with limit 3/);
  await c.close();
});

test('get_today: clear errors for the old origin, io_today_unavailable, io_today_off and an empty list', async () => {
  let c = await connect(upstream('old').env);
  let r = await c.callTool({ name: 'get_today', arguments: {} });
  assert.ok(r.isError);
  assert.match(textOf(r), /no ranked list for today/);
  assert.match(textOf(r), /search_briefs with since set to 24 hours ago/);
  assert.match(textOf(r), /rest_no_route/);
  assert.doesNotMatch(textOf(r), /agent account API/);
  await c.close();
  c = await connect(upstream('new', { today: null }).env);
  r = await c.callTool({ name: 'get_today', arguments: {} });
  assert.ok(r.isError);
  assert.match(textOf(r), /No ranked list for today has been built yet \(error: unavailable, code: io_today_unavailable\)\. Do not retry for 300 s\./);
  // 0.3.2 (#43): an error result carries no structuredContent; its details are in _meta.
  assert.equal(r.structuredContent, undefined);
  assert.equal(r._meta['org.indianopinion/error'].retry_after, 300);
  assert.equal(r._meta['org.indianopinion/error'].code, 'io_today_unavailable');
  await c.close();
  c = await connect(upstream('new', { off: ['io_briefs_today_route'] }).env);
  r = await c.callTool({ name: 'get_today', arguments: {} });
  assert.ok(r.isError);
  assert.match(textOf(r), /switched off .*io_today_off/);
  await c.close();
  c = await connect(upstream('new', { today: { ok: true, date: '2026-12-03', items: [] } }).env);
  r = await c.callTool({ name: 'get_today', arguments: {} });
  assert.ok(r.isError);
  assert.match(textOf(r), /has no stories yet/);
  await c.close();
});

test('normToday reads the real keys and tolerates missing ones', () => {
  const t = normToday(TODAY);
  assert.deepEqual(t.items.map((x) => [x.rank, x.post_id, x.category, x.outlets_count]), [[1, 503, 'India', 6], [2, 601, 'Politics', 4], [4, 400, 'India', 1]]);
  assert.equal(t.web_url, `${SITE}/today/`);
  assert.equal(t.permalink, null);
  const u = normToday({ items: [{ id: '7', title: 'B' }, { title: 'A', stance_summary: { x: 1 } }, null] });
  assert.equal(u.items.length, 2);
  assert.deepEqual(u.items.map((x) => x.rank), [1, 2]);
  assert.equal(u.items[0].post_id, 7);
  assert.equal(u.items[1].post_id, null);
  assert.equal(u.items[1].stance_summary, null, 'a non-string stance_summary is dropped');
  assert.equal(u.items[1].tier, null);
  assert.deepEqual(normToday(null).items, []);
  assert.deepEqual(normToday({ items: 'nope' }).items, []);
});

test('client mapping helpers: briefsQuery, briefMeta prefers updated over modified, changeSince, outlet names', () => {
  assert.deepEqual(briefsQuery({ q: 'x', sort: 'importance', updated_since: '2026-12-01T00:00:00Z', cluster_id: 5, min_outlets: 2, view: 'compact', since: undefined, cursor: '' }),
    { q: 'x', sort: 'importance', updated_since: '2026-12-01T00:00:00Z', cluster_id: 5, min_outlets: 2, view: 'compact' });
  assert.equal(UPSTREAM.todayPath, '/today');
  // The new origin: a re-save moves modified, not updated.
  let m = briefMeta({ published: '2026-12-01T00:00:00Z', modified: '2026-12-01T02:00:00Z', updated: null, updated_after_publish: false, corroboration: 4 });
  assert.deepEqual(m, { importance: null, modified: '2026-12-01T02:00:00Z', updated: null, updated_after_publish: false, cluster_id: null, outlet_count: 4 });
  m = briefMeta({ published: '2026-12-01T00:00:00Z', modified: '2026-12-02T09:00:00Z', updated: '2026-12-02T08:00:00Z', importance: 61 });
  assert.equal(m.updated, '2026-12-02T08:00:00Z');
  assert.equal(m.updated_after_publish, true);
  assert.equal(m.importance, 61);
  // The old origin: no updated field; modified stands in only when its flag says there was an update.
  assert.equal(briefMeta({ updated_after_publish: true, published: '2026-12-01T00:00:00Z', modified: '2026-12-02T00:00:00Z' }).updated, '2026-12-02T00:00:00Z');
  assert.equal(briefMeta({ updated_after_publish: false, published: '2026-12-01T00:00:00Z', modified: '2026-12-02T00:00:00Z' }).updated, null);
  assert.equal(briefMeta({ published: '2026-12-01T00:00:00Z', modified: '2026-12-02T00:00:00Z' }).updated_after_publish, null);
  assert.equal(briefMeta({}).outlet_count, null);
  assert.equal(briefMeta(null).importance, null);
  const t = Date.parse('2026-12-02T00:00:00Z');
  assert.equal(changeSince({ published: '2026-12-03T00:00:00Z', updated: null }, t), 'new');
  assert.equal(changeSince({ published: '2026-12-01T00:00:00Z', updated: '2026-12-03T00:00:00Z' }, t), 'updated');
  assert.equal(changeSince({ published: '2026-12-01T00:00:00Z', modified: '2026-12-03T00:00:00Z', updated: null }, t), null, 'a re-save is not a change');
  assert.equal(changeSince({ published: '2026-12-01T00:00:00Z', modified: '2026-12-03T00:00:00Z' }, t), 'updated', 'old origin: modified');
  const names = outletNames(BRIEFS[0]);
  assert.deepEqual(names, { 'thehindu.com': 'The Hindu', 'ndtv.com': 'NDTV', 'example.in': 'example.in' });
  assert.equal(outletLabel('thehindu.com', names), 'The Hindu (thehindu.com)');
  assert.equal(outletLabel('example.in', names), 'example.in');
});

test('search_briefs: new parameters reach the API, one compact request, framing from sources[].stance', async () => {
  const { env, requests } = upstream();
  const c = await connect(env);
  const r = await c.callTool({ name: 'search_briefs', arguments: { q: 'metro', sort: 'importance', cluster_id: 777, min_outlets: 2, limit: 5 } });
  assert.ok(!r.isError, textOf(r));
  const calls = requests.filter((x) => x.pathname.endsWith('/briefs'));
  assert.equal(calls.length, 1, 'compact records are enough: no second, full request');
  const q = calls[0].searchParams;
  assert.equal(q.get('q'), 'metro');
  assert.equal(q.get('sort'), 'importance');
  assert.equal(q.get('cluster_id'), '777');
  assert.equal(q.get('min_outlets'), '2');
  assert.equal(q.get('view'), 'compact');
  assert.equal(q.get('limit'), '5');
  const s = r.structuredContent;
  assert.equal(s.sort, 'importance');
  assert.deepEqual(s.window, { candidates: 3, matched: 3, capped: false, size: 400 });
  assert.deepEqual(s.items.map((x) => x.post_id), [502, 503, 501]);
  assert.equal(s.items[0].importance, 70);
  assert.equal(s.items[0].cluster_id, 777);
  assert.equal(s.items[0].updated, '2026-12-03T04:00:00Z');
  assert.equal(s.items[0].updated_after_publish, true);
  assert.equal(s.items[1].updated, null, '503 was only re-saved');
  assert.deepEqual(s.items[0].framing, { 'neutral-report': 1, 'pro-government': 1 });
  assert.ok(s.items[0].summary.startsWith('Brief 502 first sentence'));
  const t = textOf(r);
  assert.match(t, /^3 briefs for "metro" in story 777 with at least 2 outlets\. Sorted by importance\./);
  assert.match(t, /published 2026-12-02T05:00:00Z, updated 2026-12-03T04:00:00Z \| corroboration: 3 outlets \| framing across 2 sources: neutral-report 1, pro-government 1 \| importance: 70 \| story: 777/);
  assert.match(t, /Brief 503\nIndia \| published 2026-12-03T03:00:00Z \| corroboration/, 'modified is never shown as an update');
  assert.doesNotMatch(t, /did not apply|Ranked within/);
  assert.match(t, /get_story/);
  await c.close();
});

test('search_briefs: the origin default sorts are reported, oldest is accepted, a capped window is said', async () => {
  const { env } = upstream('new', { windowSize: 2 });
  const c = await connect(env);
  let r = await c.callTool({ name: 'search_briefs', arguments: { cluster_id: 777 } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(r.structuredContent.sort, 'oldest');
  assert.deepEqual(r.structuredContent.items.map((x) => x.post_id), [501, 502, 503]);
  assert.match(textOf(r), /Sorted by oldest\./);
  r = await c.callTool({ name: 'search_briefs', arguments: { sort: 'oldest', limit: 2 } });
  assert.deepEqual(r.structuredContent.items.map((x) => x.post_id), [400, 501]);
  assert.match(textOf(r), /^The 2 top briefs by oldest/);
  r = await c.callTool({ name: 'search_briefs', arguments: { q: 'metro' } });
  assert.equal(r.structuredContent.sort, 'relevance');
  assert.equal(r.structuredContent.window.capped, true);
  assert.match(textOf(r), /Ranked within the newest 2 briefs that pass the other filters/);
  r = await c.callTool({ name: 'search_briefs', arguments: { sort: 'relevance' } });
  assert.equal(r.structuredContent.sort, 'newest');
  assert.match(textOf(r), /Sorted by newest: relevance needs q\./);
  r = await c.callTool({ name: 'search_briefs', arguments: { limit: 2 } });
  assert.match(textOf(r), /^The 2 latest briefs/);
  assert.doesNotMatch(textOf(r), /Sorted by/);
  await c.close();
});

test('search_briefs: a repeated default sort and equivalent filters can resume a current cursor', async (t) => {
  const { env, requests } = upstream();
  const c = await connect(env);
  t.after(() => c.close());
  const search = (args) => c.callTool({ name: 'search_briefs', arguments: args });
  const first = await search({ updated_since: '2026-12-02T12:00:00Z', limit: 1 });
  const cursor = first.structuredContent.next_cursor;
  assert.ok(cursor);
  const before = requests.length;
  const conflict = await search({ cursor, sort: 'newest' });
  assert.equal(conflict.isError, true);
  assert.match(textOf(conflict), /sort/);
  assert.equal(errorDetails(conflict).error, 'cursor_mismatch');
  assert.deepEqual(errorDetails(conflict).fields, ['sort']);
  assert.equal(requests.length, before);
  const next = await search({ cursor, updated_since: '2026-12-02T13:00:00+01:00', sort: 'updated', limit: 2 });
  assert.ok(!next.isError, textOf(next));
  assert.equal(next.structuredContent.sort, 'updated');
  assert.equal(next.structuredContent.items[0].post_id, 503);
});

test('search_briefs: updated_since uses the real update time, flags new or updated, and the cursor keeps every filter', async () => {
  const { env, requests } = upstream();
  const c = await connect(env);
  let r = await c.callTool({ name: 'search_briefs', arguments: { updated_since: '2026-12-02T12:00:00Z', limit: 2 } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(r.structuredContent.sort, 'updated');
  assert.deepEqual(r.structuredContent.items.map((x) => [x.post_id, x.change]), [[502, 'updated'], [503, 'new']]);
  r = await c.callTool({ name: 'search_briefs', arguments: { updated_since: '2026-12-02T12:00:00Z', sort: 'updated', limit: 10 } });
  assert.match(textOf(r), /3 briefs changed since 2026-12-02T12:00:00Z\. 2 new, 1 updated\. Sorted by updated\./);
  assert.match(textOf(r), /\[updated\] Brief 502/);
  assert.match(textOf(r), /\[new\] Brief 503/);
  // 503 was re-saved at 05:00 (modified) but not updated: it is not a change after 03:30.
  r = await c.callTool({ name: 'search_briefs', arguments: { updated_since: '2026-12-03T03:30:00Z' } });
  assert.deepEqual(r.structuredContent.items.map((x) => [x.post_id, x.change]), [[502, 'updated']]);
  r = await c.callTool({ name: 'search_briefs', arguments: { sort: 'importance', min_outlets: 2, cluster_id: 777, limit: 1 } });
  const cur = r.structuredContent.next_cursor;
  assert.ok(cur);
  const dc = b64urlDecode(cur);
  assert.deepEqual({ so: dc.so, k: dc.k, mo: dc.mo }, { so: 'importance', k: 777, mo: 2 });
  const before = requests.length;
  r = await c.callTool({ name: 'search_briefs', arguments: { cursor: cur, limit: 1 } });
  assert.deepEqual(r.structuredContent.items.map((x) => x.post_id), [503]);
  const q = requests.slice(before).find((x) => x.pathname.endsWith('/briefs')).searchParams;
  assert.equal(q.get('cursor'), dc.native);
  assert.equal(q.get('sort'), 'importance');
  assert.equal(q.get('cluster_id'), '777');
  assert.equal(q.get('min_outlets'), '2');
  r = await c.callTool({ name: 'search_briefs', arguments: { updated_since: 'last tuesday' } });
  assert.ok(r.isError);
  // 0.3.2: refused by the input schema (an ISO 8601 date or date-time), before the tool runs.
  assert.match(textOf(r), /updated_since: must be an ISO 8601 date or date-time/);
  r = await c.callTool({ name: 'search_briefs', arguments: { sort: 'popular' } });
  assert.ok(r.isError, 'an unknown sort is refused');
  r = await c.callTool({ name: 'search_briefs', arguments: { cluster_id: 1e11 } });
  assert.ok(r.isError, 'a cluster_id over 10 digits is refused before the API');
  r = await c.callTool({ name: 'search_briefs', arguments: { sort: 'importance' } });
  assert.match(textOf(r), /^The 5 top briefs by importance/);
  await c.close();
});

test('search_briefs: io_bad_cursor, io_param_disabled and forged cursors give clear tool errors, never a throw', async () => {
  let c = await connect(upstream().env);
  const native = Buffer.from(JSON.stringify({ s: 'importance', n: 1 })).toString('base64url');
  const forged = Buffer.from(JSON.stringify({ native, so: 'newest' })).toString('base64url');
  let r = await c.callTool({ name: 'search_briefs', arguments: { cursor: forged } });
  assert.ok(r.isError);
  assert.match(textOf(r), /code: io_bad_cursor/);
  assert.match(textOf(r), /Call again without cursor/);
  for (const bad of ['!!!', Buffer.from('[1,2]').toString('base64url'), Buffer.from('null').toString('base64url')]) {
    r = await c.callTool({ name: 'search_briefs', arguments: { cursor: bad } });
    assert.ok(r.isError);
    assert.match(textOf(r), /not one this server issued/);
  }
  r = await c.callTool({ name: 'search_briefs', arguments: { cursor: Buffer.from(JSON.stringify({ q: { x: 1 }, k: 'abc', so: 'evil', o: -5 })).toString('base64url') } });
  // 0.3.2: a cursor field of the wrong type is refused, not dropped (every field is checked like its argument).
  assert.ok(r.isError, 'wrong types in a cursor are refused');
  assert.match(textOf(r), /not one this server issued/);
  await c.close();
  c = await connect(upstream('new', { off: ['io_briefs_importance', 'io_briefs_change_feed'] }).env);
  r = await c.callTool({ name: 'search_briefs', arguments: { sort: 'importance' } });
  assert.ok(r.isError);
  assert.match(textOf(r), /code: io_param_disabled, field: sort/);
  assert.match(textOf(r), /switched sort off for now; call again without it/);
  r = await c.callTool({ name: 'search_briefs', arguments: { updated_since: '2026-12-02T00:00:00Z' } });
  assert.match(textOf(r), /code: io_param_disabled, field: updated_since/);
  await c.close();
  c = await connect(upstream('new', { off: ['io_briefs_compact_view'] }).env);
  r = await c.callTool({ name: 'search_briefs', arguments: { limit: 2 } });
  assert.ok(!r.isError, 'compact switched off: full records are used as they are');
  assert.deepEqual(r.structuredContent.items[0].framing, { 'neutral-report': 1, 'pro-government': 1 });
  await c.close();
});

test('search_briefs: compact records that lose the text are fetched again in full', async () => {
  const { env, requests } = upstream('lossy');
  const c = await connect(env);
  const r = await c.callTool({ name: 'search_briefs', arguments: { limit: 2 } });
  assert.ok(!r.isError, textOf(r));
  const calls = requests.filter((x) => x.pathname.endsWith('/briefs'));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].searchParams.get('view'), 'compact');
  assert.equal(calls[1].searchParams.get('view'), null);
  assert.ok(r.structuredContent.items[0].summary.length > 10);
  assert.equal(r.structuredContent.items[0].framing['neutral-report'], 1);
  await c.close();
});

test('search_briefs against the old origin: ignored filters are applied here and the answer says so', async () => {
  const { env } = upstream('old');
  const c = await connect(env);
  let r = await c.callTool({ name: 'search_briefs', arguments: { cluster_id: 777, limit: 10 } });
  assert.ok(!r.isError, textOf(r));
  assert.deepEqual(r.structuredContent.items.map((x) => x.post_id), [503, 502, 501]);
  assert.match(textOf(r), /did not apply cluster_id itself/);
  r = await c.callTool({ name: 'search_briefs', arguments: { min_outlets: 5 } });
  assert.deepEqual(r.structuredContent.items.map((x) => x.post_id), [601]);
  r = await c.callTool({ name: 'search_briefs', arguments: { q: 'brief', sort: 'importance' } });
  assert.match(textOf(r), /did not apply sort "importance"/);
  assert.doesNotMatch(textOf(r), /Sorted by/);
  r = await c.callTool({ name: 'search_briefs', arguments: { sort: 'newest', limit: 2 } });
  assert.doesNotMatch(textOf(r), /did not apply sort/, 'newest is what the old origin does anyway');
  r = await c.callTool({ name: 'search_briefs', arguments: { limit: 2 } });
  assert.ok(!r.isError);
  assert.equal(r.structuredContent.items[0].importance, null);
  assert.equal(r.structuredContent.sort, 'newest');
  assert.match(textOf(r), /^The 2 latest briefs/);
  await c.close();
});

test('get_brief: the real update time, outlet names with domains by default, sources behind include', async () => {
  const { env } = upstream();
  const c = await connect(env);
  let r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: '502' } });
  assert.ok(!r.isError, textOf(r));
  const s = r.structuredContent;
  assert.equal(s.modified, '2026-12-03T04:30:00Z');
  assert.equal(s.updated, '2026-12-03T04:00:00Z');
  assert.equal(s.updated_after_publish, true);
  assert.equal(s.importance, 70);
  assert.equal(s.cluster_id, 777);
  assert.deepEqual(s.coverage[0], { outlet: 'thehindu.com', outlet_name: 'The Hindu', framing: 'neutral-report', note: 'Straight account' });
  assert.equal(s.sources, undefined, 'sources stay behind include');
  assert.deepEqual(s.outlets.map((o) => o.outlet_name), ['The Hindu', 'NDTV', 'example.in']);
  let t = textOf(r);
  assert.match(t, /published 2026-12-02T05:00:00Z \| updated 2026-12-03T04:00:00Z \| importance: 70 \| corroboration: 3 outlets \| framing across 2 sources: /);
  assert.match(t, /- The Hindu \(thehindu\.com\): neutral-report \(Straight account\)/);
  assert.match(t, /- NDTV \(ndtv\.com\): pro-government/);
  assert.match(t, /story: 777 \(get_story/);
  r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: '503', include: ['sources'] } });
  t = textOf(r);
  assert.match(t, /not updated since publication/, 'a re-save (modified) is not an update');
  assert.equal(r.structuredContent.updated, null);
  assert.match(t, /outlets: The Hindu \(thehindu\.com\), NDTV \(ndtv\.com\), example\.in/);
  assert.match(t, /- The Hindu \(thehindu\.com\) <https:\/\/www\.thehindu\.com\/a>/);
  for (const bad of ['https://evil.example/brief-502/', `https://indianopinion.test.evil.example/brief-502/`, 'https://indianopinion.test@evil.example/x/', 'https://indianopinion.test:8443/x/', 'file:///etc/passwd', '1234567890123', '0']) {
    r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: bad } });
    assert.ok(r.isError, bad);
  }
  await c.close();
  const old = await connect(upstream('old').env);
  r = await old.callTool({ name: 'get_brief', arguments: { id_or_url: '502' } });
  assert.ok(!r.isError, textOf(r));
  assert.match(textOf(r), /- thehindu\.com: neutral-report/);
  assert.equal(r.structuredContent.importance, null);
  assert.equal(r.structuredContent.updated_after_publish, true, 'the old origin flag');
  assert.equal(r.structuredContent.updated, '2026-12-03T04:30:00Z', 'old origin: modified stands in when the flag is set');
  await old.close();
});

test('get_story: by brief id, URL or cluster_id, oldest first with the latest named', async () => {
  const { env, requests } = upstream();
  const c = await connect(env);
  let r = await c.callTool({ name: 'get_story', arguments: { id_or_url: '501' } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(r.structuredContent.cluster_id, 777);
  assert.deepEqual(r.structuredContent.items.map((x) => x.post_id), [501, 502, 503]);
  assert.equal(r.structuredContent.latest.post_id, 503);
  const q = requests.filter((x) => x.pathname.endsWith('/briefs')).pop().searchParams;
  assert.equal(q.get('cluster_id'), '777');
  assert.equal(q.get('sort'), 'newest');
  assert.match(textOf(r), /^Story 777: 3 briefs, oldest first\.\nLatest: Brief 503/);
  r = await c.callTool({ name: 'get_story', arguments: { id_or_url: `${SITE}/brief-502/` } });
  assert.equal(r.structuredContent.cluster_id, 777);
  r = await c.callTool({ name: 'get_story', arguments: { cluster_id: 777, limit: 2 } });
  assert.deepEqual(r.structuredContent.items.map((x) => x.post_id), [502, 503]);
  assert.equal(r.structuredContent.truncated, true);
  assert.match(textOf(r), /older ones: search_briefs with cursor/);
  r = await c.callTool({ name: 'get_story', arguments: { id_or_url: '400' } });
  assert.ok(!r.isError);
  assert.equal(r.structuredContent.cluster_id, null);
  assert.deepEqual(r.structuredContent.items.map((x) => x.post_id), [400]);
  assert.match(textOf(r), /not part of a tracked running story/);
  r = await c.callTool({ name: 'get_story', arguments: {} });
  assert.ok(r.isError);
  r = await c.callTool({ name: 'get_story', arguments: { id_or_url: '501', cluster_id: 777 } });
  assert.ok(r.isError);
  r = await c.callTool({ name: 'get_story', arguments: { id_or_url: 'https://example.com/x/' } });
  assert.ok(r.isError);
  assert.match(textOf(r), /get_story only reads indianopinion\.org/);
  r = await c.callTool({ name: 'get_story', arguments: { id_or_url: '999' } });
  assert.ok(r.isError);
  assert.match(textOf(r), /Check the id, URL or cluster_id/);
  await c.close();
});

test('get_story with cluster_id switched off on the origin: the brief given, with a note; a cluster_id alone is a clear error', async () => {
  const c = await connect(upstream('new', { off: ['io_briefs_cluster_filter'] }).env);
  let r = await c.callTool({ name: 'get_story', arguments: { id_or_url: '501' } });
  assert.ok(!r.isError, textOf(r));
  assert.deepEqual(r.structuredContent.items.map((x) => x.post_id), [501]);
  assert.match(textOf(r), /Story threads are switched off on the API for now/);
  r = await c.callTool({ name: 'get_story', arguments: { cluster_id: 777 } });
  assert.ok(r.isError);
  assert.match(textOf(r), /code: io_param_disabled, field: cluster_id/);
  await c.close();
});

test('get_story against the old origin: only briefs of the story, with a note'
, async () => {
  const c = await connect(upstream('old').env);
  const r = await c.callTool({ name: 'get_story', arguments: { id_or_url: '502' } });
  assert.ok(!r.isError, textOf(r));
  assert.deepEqual(r.structuredContent.items.map((x) => x.post_id), [501, 502, 503]);
  assert.equal(r.structuredContent.next_cursor, null);
  assert.match(textOf(r), /did not filter by story itself/);
  await c.close();
});

test('instructions, prompts, the about resource and discovery name get_today first', async () => {
  const c = await connect(upstream().env);
  const ins = c.getInstructions();
  assert.ok(ins.indexOf('get_today') < ins.indexOf('search_briefs'));
  assert.match(ins, /get_today, search_briefs, get_brief and get_story need no account/);
  let g = await c.getPrompt({ name: 'morning_briefing', arguments: {} });
  assert.match(g.messages[0].content.text, /^Call get_today/);
  g = await c.getPrompt({ name: 'brief_my_human', arguments: {} });
  assert.match(g.messages[0].content.text, /^Call get_today/);
  const rr = await c.readResource({ uri: 'indianopinion://about' });
  assert.match(rr.contents[0].text, /## Start here\n\n- get_today/);
  await c.close();
  assert.deepEqual(serverCard().authentication.public.slice(0, 4), ['get_today', 'search_briefs', 'get_brief', 'get_story']);
  assert.equal(serverCard().version, '0.3.2');
  assert.match(agentsTxt(), /get_today/);
});

test('406: a POST without both Accept types is told exactly which header to send', async () => {
  const { env } = upstream();
  for (const accept of ['application/json', 'text/event-stream', null]) {
    const h = { Host: 'localhost', 'Content-Type': 'application/json' };
    if (accept) h.Accept = accept;
    const r = await worker.fetch(new Request('http://localhost/mcp', {
      method: 'POST', headers: h,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'c', version: '0' } } }),
    }), env, {});
    assert.equal(r.status, 406, String(accept));
    const j = await r.json();
    assert.equal(j.jsonrpc, '2.0');
    assert.equal(j.error.code, -32000);
    assert.match(j.error.message, /Accept: application\/json, text\/event-stream/);
    assert.equal(r.headers.get('cache-control'), 'no-store');
  }
});
