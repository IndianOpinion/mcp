// Tests for the 0.3.2 tool and transport fixes: IndianOpinion/mcp #43 to #50 and #27, and the
// source audit of December 2026 (cursor and date checks, list_breaking paging, breaking URLs in
// get_brief, OAuth wording after a refused token, output checks that never lose a credential,
// no raw exception text to a client). The upstream is the REST stub
// (test/stub-rest.mjs, shared with the CLI repo), with answers rewritten per test through env.__fetch where the live
// API differs from the stub. No network.
//   node --test test/

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';
import { TOOL_NAMES, OUTPUT_SCHEMAS, ERROR_META, errorText, UNEXPECTED } from '../src/tools.js';
import { ApiError } from '../src/client.js';
import { startStub, GOOD_TOKEN, GOOD_CODE, EMAIL } from './stub-rest.mjs';

let stub;
let logs = [];
const origLog = console.log;
before(async () => { stub = await startStub({ briefsNative: true }); console.log = (s) => { logs.push(String(s)); }; });
after(async () => { console.log = origLog; await stub.close(); });

const json = (status, obj, headers = {}) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...headers } });

/** A Today answer in the shape of public/agents/openapi.json (Today, TodayItem). */
function todayDoc(site, items) {
  return {
    ok: true, date: '2026-12-19', date_label: 'Saturday, 19 December 2026', timezone: 'Asia/Kolkata', updated: '2026-12-19T04:33:12Z',
    lead: 'The day in one paragraph.', closing_thought: 'Watch the fares.', count: items.length, web: `${site}/today/`, md: `${site}/today.md`, permalink: null,
    license: 'Summary and commentary (c) Indian Opinion, reusable with attribution.',
    items: items.map((x, i) => ({
      rank: i + 1, tier: i ? 'more' : 'lead', title: `Story ${x.id}`, summary: 'Two sentences. Second.', section: 'Governance',
      outlet_count: 12, stance_summary: '12 sources, 9 neutral, 3 sensationalist', brief_id: x.id, brief_title: `Brief ${x.id}`,
      url: `${site}/story-${x.id}/`, md: `${site}/story-${x.id}.md`, json: `${site}/wp-json/io/v1/brief/${x.id}`, ...x.extra,
    })),
  };
}

/**
 * env for the Worker over the stub. `rewrite(path, url, init)` may answer a request itself (return a
 * Response) or return undefined to let the stub answer; `edit(path, body)` may change a stub JSON answer.
 */
function envWith({ rewrite, edit } = {}) {
  const __fetch = async (url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname.replace('/wp-json/io/v1', '');
    if (rewrite) { const r = await rewrite(p, u, init); if (r) return r; }
    if (p === '/today') return json(200, todayDoc(stub.url, [{ id: 99812 }, { id: 99790 }]));
    const res = await fetch(url, init);
    if (!edit || !(res.headers.get('content-type') || '').includes('json')) return res;
    const body = await res.json();
    const out = edit(p, body, u) || body;
    return json(res.status, out);
  };
  return { IO_API: stub.api, SITE: stub.url, __fetch };
}

/** The live REST event: sources carry outlet and headline, no url (IndianOpinion/mcp #27). */
const liveEvent = (p, body) => {
  if (/^\/agent\/breaking\/\d+$/.test(p) && Array.isArray(body.sources)) body.sources = body.sources.map((s) => ({ outlet: s.outlet, headline: 'BSF reports a border incident' }));
  return body;
};

async function connect(env, { token, mode = 'legacy' } = {}) {
  const client = new Client({ name: 'io-test', version: '1.0.0' }, { versionNegotiation: { mode } });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init = {}) => { const h = new Headers(init.headers || {}); h.set('Host', 'localhost'); return worker.fetch(new Request(url, { ...init, headers: h }), env, {}); },
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  });
  await client.connect(transport);
  return client;
}
const textOf = (r) => (r.content || []).map((c) => c.text).join('\n');
const parsed = () => logs.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// ---------- #43: error results ----------

for (const mode of ['legacy', { pin: '2026-07-28' }]) {
  test(`#43 error results carry no structuredContent; the code is in _meta and in the text (${typeof mode === 'string' ? mode : mode.pin})`, async () => {
    const c = await connect(envWith(), { mode });
    const r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: '999999999' } });
    assert.ok(r.isError);
    assert.equal(r.structuredContent, undefined);
    assert.equal(r._meta[ERROR_META].error, 'io_not_found');
    assert.equal(r._meta[ERROR_META].status, 404);
    assert.match(textOf(r), /No such article\. \(error: io_not_found\)/);
    const d = await c.callTool({ name: 'get_digest', arguments: {} });
    assert.ok(d.isError);
    assert.equal(d.structuredContent, undefined);
    assert.equal(d._meta[ERROR_META].error, 'missing_token');
    assert.match(textOf(d), /needs an Indian Opinion agent token.*\(error: missing_token\)$/s);
    // A tool's own refusal (no REST call) has a code too.
    const s = await c.callTool({ name: 'get_story', arguments: {} });
    assert.equal(s._meta[ERROR_META].error, 'bad_input');
    assert.match(textOf(s), /\(error: bad_input\)$/);
    await c.close();
  });
}

// ---------- a refused token over OAuth ----------

test('a refused token: OAuth callers are told to reconnect the connector, header users to re-add the header', () => {
  const e = new ApiError(401, { error: 'invalid_token', message: 'That token is unknown or revoked.' });
  const oauth = errorText(e, 'get_account', { kind: 'bearer', via: 'oauth' });
  assert.match(oauth, /Reconnect the connector/);
  assert.doesNotMatch(oauth, /Authorization/);
  assert.match(errorText(e, 'get_account', { kind: 'bearer', via: 'token' }), /re-add this server with the new Authorization header/);
  assert.match(errorText(e, 'get_account'), /Authorization header/);
});

// ---------- no raw exception text to a client ----------

test('an unexpected exception reaches the client as a fixed message; its text goes to the log only', async () => {
  const broken = { ok: true, status: 200, url: '', headers: new Headers(), text: async () => { throw new TypeError('state.q.toLowerCase is not a function'); } };
  const env = envWith({ rewrite: (p) => (p === '/brief/99812' ? broken : undefined) });
  const c = await connect(env);
  logs = [];
  const r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: '99812' } });
  assert.ok(r.isError);
  assert.equal(textOf(r), UNEXPECTED);
  assert.equal(r._meta[ERROR_META].error, 'internal_error');
  assert.ok(parsed().some((l) => l.t === 'tool_exception' && /toLowerCase/.test(l.message)));
  await assert.rejects(c.readResource({ uri: 'indianopinion://brief/99812' }), (err) => {
    assert.doesNotMatch(String(err.message), /toLowerCase/);
    assert.match(String(err.message), /unexpected error/);
    return true;
  });
  // A network failure: the runtime's message is logged, never shown.
  const down = envWith({ rewrite: (p) => { if (p === '/brief/99790') throw new TypeError('connect ECONNREFUSED 10.0.0.7:443'); } });
  const c2 = await connect(down);
  const n = await c2.callTool({ name: 'get_brief', arguments: { id_or_url: '99790' } });
  assert.ok(n.isError);
  assert.doesNotMatch(textOf(n), /ECONNREFUSED|10\.0\.0\.7/);
  assert.match(textOf(n), /Could not reach the Indian Opinion API\./);
  await c.close(); await c2.close();
});

// ---------- output checks ----------

test('signup_verify and create_browser_link: unexpected types in pass-through fields never lose the token or link', async () => {
  const odd = (p, body) => {
    if (p === '/agent/verify') return { ...body, token_id: 1234, account: 'agent', browser_url: 7, token_type: null, preferences: [] };
    if (p === '/agent/browser-link') return { ...body, expires_in: '600', ok: 'yes', next: 'none' };
    return body;
  };
  const c = await connect(envWith({ edit: odd }));
  const v = await c.callTool({ name: 'signup_verify', arguments: { email: EMAIL, code: GOOD_CODE } });
  assert.ok(!v.isError, textOf(v));
  assert.equal(v.structuredContent.token, GOOD_TOKEN);
  assert.match(textOf(v), new RegExp(GOOD_TOKEN));
  await c.close();
  const a = await connect(envWith({ edit: odd }), { token: GOOD_TOKEN });
  const l = await a.callTool({ name: 'create_browser_link', arguments: {} });
  assert.ok(!l.isError, textOf(l));
  assert.match(l.structuredContent.browser_url, /browser\?t=onetime/);
  await a.close();
});

test('a success answer that fails its outputSchema is an unexpected_response error naming the field, and is logged', async () => {
  const bad = (p, body) => {
    if (p === '/agent/me') return { ...body, account: { ...body.account, id: 'abc' } };
    if (p === '/agent/verify') return { ...body, token: 42 };
    return body;
  };
  const c = await connect(envWith({ edit: bad }), { token: GOOD_TOKEN });
  logs = [];
  const r = await c.callTool({ name: 'get_account', arguments: {} });
  assert.ok(r.isError);
  assert.doesNotMatch(textOf(r), /Output validation error/);
  assert.match(textOf(r), /answered get_account without the fields this tool needs \(missing or wrong: account\.id\).*\(error: unexpected_response\)/);
  assert.equal(r.structuredContent, undefined);
  assert.deepEqual(r._meta[ERROR_META].fields, ['account.id']);
  assert.ok(parsed().some((l) => l.t === 'tool_output' && l.tool === 'get_account' && l.paths[0] === 'account.id'));
  // A credential answer that fails its schema still shows the minted value.
  const v = await c.callTool({ name: 'signup_verify', arguments: { email: EMAIL, code: GOOD_CODE } });
  assert.ok(v.isError);
  assert.match(textOf(v), /TOKEN .*: 42/);
  assert.match(textOf(v), /The token above was issued and works only once; keep it\./);
  assert.equal(v.structuredContent, undefined);
  assert.match(textOf(v), /missing or wrong: token/);
  assert.match(textOf(v), /^Signed in: account 1234/);
  assert.equal(v._meta[ERROR_META].token, 42);
  await c.close();
});

// ---------- #27: every tool against the stub ----------

const CALLS = [
  ['get_today', {}], ['search_briefs', { limit: 2 }], ['get_brief', { id_or_url: '99812', include: ['brief', 'analysis', 'coverage', 'sources'] }],
  ['get_story', { id_or_url: '99812' }], ['signup_start', { email: EMAIL }], ['signup_verify', { email: EMAIL, code: GOOD_CODE }],
  ['get_account', {}], ['update_preferences', { breaking: { threshold: 0.5 } }], ['list_topics', {}], ['follow_topic', { topic_id: 88 }],
  ['unfollow_topic', { topic_id: 88 }], ['get_digest', {}], ['list_breaking', {}], ['get_breaking_event', { event_id: 5531 }],
  ['unsubscribe', { what: 'digest' }], ['create_browser_link', {}], ['close_account', { confirm: true }],
];

test('every tool, called once against the stub with the live event shape, succeeds and its result passes its outputSchema', async () => {
  assert.deepEqual(CALLS.map(([n]) => n).sort(), [...TOOL_NAMES].sort());
  const c = await connect(envWith({ edit: liveEvent }), { token: GOOD_TOKEN });
  for (const [name, args] of CALLS) {
    const r = await c.callTool({ name, arguments: args });
    assert.ok(!r.isError, `${name}: ${textOf(r)}`);
    const v = OUTPUT_SCHEMAS[name].safeParse(r.structuredContent);
    assert.ok(v.success, `${name}: ${v.success || JSON.stringify(v.error.issues)}`);
  }
  await c.close();
  stub.state.closed = false;
});

test('#27 get_breaking_event: sources without url pass, and the text shows outlet and headline', async () => {
  const c = await connect(envWith({ edit: liveEvent }), { token: GOOD_TOKEN });
  const r = await c.callTool({ name: 'get_breaking_event', arguments: { event_id: 5531 } });
  assert.ok(!r.isError, textOf(r));
  assert.match(textOf(r), /^- thehindu\.com: BSF reports a border incident$/m);
  assert.doesNotMatch(textOf(r), /undefined/);
  await c.close();
});

// ---------- #44, #45, #48: the /mcp transport ----------

const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'probe', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };

/** One raw POST to /mcp; { status, msgs, text } with every JSON-RPC message of the answer. */
async function post(env, body, headers = {}) {
  const res = await worker.fetch(new Request('http://localhost/mcp', {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { Host: 'localhost', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'User-Agent': 'SentinelOracle/0.1 (probe)', ...headers },
  }), env, {});
  const text = await res.text();
  let msgs = [];
  const one = (() => { try { return JSON.parse(text); } catch { return undefined; } })();
  if (one !== undefined) msgs = Array.isArray(one) ? one : [one];
  else msgs = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
  return { status: res.status, msgs, text };
}

test('#44 schema failures are -32602 with one short line per field, never -32603 or a Zod dump', async () => {
  const env = envWith();
  const cases = [
    [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, {}, /^Invalid params: params\.protocolVersion: Invalid input: expected string, received undefined; params\.capabilities: /],
    [{ jsonrpc: '2.0', id: 2, method: 'prompts/get', params: { name: 'morning_briefing', arguments: { bogus: 1 } } }, { 'MCP-Protocol-Version': '2025-06-18' }, /^Invalid params: params\.arguments\.bogus: Invalid input: expected string, received number\.$/],
    [{ jsonrpc: '2.0', id: 3, method: 'resources/read', params: {} }, { 'MCP-Protocol-Version': '2025-06-18' }, /^Invalid params: params\.uri: /],
    [{ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { arguments: {} } }, { 'MCP-Protocol-Version': '2025-06-18' }, /^Invalid tools\/call request: params\.name: Invalid input: expected string, received undefined\.$/],
  ];
  for (const [body, headers, re] of cases) {
    const r = await post(env, body, headers);
    const m = r.msgs.find((x) => x.id === body.id);
    assert.equal(m.error.code, -32602, r.text);
    assert.match(m.error.message, re);
    assert.ok(!m.error.message.includes('\n') && !m.error.message.includes('"code"'), m.error.message);
  }
});

test('#44 fixInvalidParams leaves other answers alone', async () => {
  const { fixInvalidParams } = await import('../src/transport.js');
  const okLine = 'event: message\ndata: {"result":{},"jsonrpc":"2.0","id":1}\n\n';
  assert.equal(fixInvalidParams(okLine), okLine);
  const other = '{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"Something broke"}}';
  assert.equal(fixInvalidParams(other), other);
  const plain = '{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"Invalid params: the header names 2026-07-28: [x]"}}';
  assert.equal(fixInvalidParams(plain), plain);
});

test('#45 batches: refused (400, -32600) when the header names 2025-06-18 or later; a 2025-03-26 client (no header, or 2025-03-26) is answered', async () => {
  const env = envWith();
  const batch = [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'ping' }];
  for (const pv of ['2025-06-18', '2025-11-25', '2026-07-28']) {
    logs = [];
    const r = await post(env, batch, { 'MCP-Protocol-Version': pv });
    assert.equal(r.status, 400, pv);
    assert.equal(r.msgs[0].error.code, -32600);
    assert.match(r.msgs[0].error.message, new RegExp(`batching is not part of protocol revision ${pv}`));
    const line = parsed().find((l) => l.t === 'mcp_400');
    assert.equal(line.method, 'ping');
    assert.equal(line.batch, true);
    assert.equal(line.reason, 'batch');
  }
  for (const h of [{}, { 'MCP-Protocol-Version': '2025-03-26' }]) {
    const r = await post(env, batch, h);
    assert.equal(r.status, 200, JSON.stringify(h));
    assert.deepEqual(r.msgs.map((m) => m.id).sort(), [1, 2]);
  }
  // initialize inside a batch is refused under every revision (2025-03-26 forbids it too).
  const init = await post(env, [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }]);
  assert.equal(init.status, 400);
  assert.match(init.msgs[0].error.message, /initialize must be sent on its own/);
  // A single request is not touched.
  const one = await post(env, { jsonrpc: '2.0', id: 3, method: 'ping' }, { 'MCP-Protocol-Version': '2025-06-18' });
  assert.equal(one.status, 200);
});

test('#48 every 400 on /mcp logs one line with the request shape, never a credential, an IP, a header value or body content', async () => {
  const env = envWith();
  logs = [];
  const r = await post(env, { jsonrpc: '2.0', id: 9, method: 'tools/list', params: { secretish: 'hunter2' } },
    { 'MCP-Protocol-Version': '2026-07-28', 'CF-Connecting-IP': '203.0.113.9', 'Content-Type': 'application/json; charset=utf-8' });
  assert.equal(r.status, 400);
  const lines = parsed().filter((l) => l.t === 'mcp_400');
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0], {
    t: 'mcp_400', method: 'tools/list', pv: '2026-07-28', mcp_method_header: 'none', has_meta: false, accept: 'json+sse', ct: 'application/json',
    body: 'object', auth: 'none', session: false, ua: 'SentinelOracle/0.1', code: -32602, reason: 'missing_envelope',
  });
  // Caller-chosen values are classed, not copied: a made-up method, a header mismatch, a bearer secret.
  logs = [];
  const odd = await post(env, { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'get_today', arguments: {}, _meta: META } },
    { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'leak-me-please', Authorization: `Bearer ${GOOD_TOKEN}` });
  assert.equal(odd.status, 400);
  const l2 = parsed().find((l) => l.t === 'mcp_400');
  assert.equal(l2.mcp_method_header, 'other');
  assert.equal(l2.auth, 'bearer');
  assert.equal(l2.has_meta, true);
  assert.equal(l2.reason, 'header_body_mismatch');
  const all = logs.join('\n');
  for (const s of ['203.0.113.9', 'hunter2', 'secretish', 'leak-me-please', GOOD_TOKEN, GOOD_TOKEN.slice(4, 16)]) assert.ok(!all.includes(s), `log holds ${s}`);
  // A body that is not JSON.
  logs = [];
  const bad = await post(env, '{"jsonrpc": "2.0", "id": 1, "method": "ping"', { 'MCP-Protocol-Version': '2025-06-18' });
  assert.equal(bad.status, 400);
  const l3 = parsed().find((l) => l.t === 'mcp_400');
  assert.equal(l3.body, 'not_json');
  assert.equal(l3.method, 'none');
});

// ---------- #46: cursors, dates and ids ----------

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

test('#46 a cursor with a different filter is refused naming the field; the same filter, or the cursor alone, goes on', async () => {
  const c = await connect(envWith());
  const first = await c.callTool({ name: 'search_briefs', arguments: { q: 'b', limit: 1 } });
  const cur = first.structuredContent.next_cursor;
  assert.ok(cur, textOf(first));
  const changed = await c.callTool({ name: 'search_briefs', arguments: { q: 'monsoon', cursor: cur } });
  assert.ok(changed.isError);
  assert.match(textOf(changed), /q differs \(cursor: "b", now: "monsoon"\)/);
  assert.equal(changed._meta[ERROR_META].error, 'cursor_mismatch');
  assert.deepEqual(changed._meta[ERROR_META].fields, ['q']);
  const cat = await c.callTool({ name: 'search_briefs', arguments: { category: 'Politics', cursor: cur } });
  assert.match(textOf(cat), /category differs \(cursor: none, now: "Politics"\)/);
  const same = await c.callTool({ name: 'search_briefs', arguments: { q: 'B', cursor: cur, limit: 1 } });
  assert.ok(!same.isError, textOf(same));
  const alone = await c.callTool({ name: 'search_briefs', arguments: { cursor: cur, limit: 1 } });
  assert.ok(!alone.isError, textOf(alone));
  await c.close();
});

test('#46 every cursor field is checked like its argument: forged types, lengths, sorts and offsets are refused, never a raw error', async () => {
  const c = await connect(envWith());
  const forged = [
    { o: 0, q: 5 }, { q: 'x'.repeat(201) }, { c: 'y'.repeat(61) }, { s: 'yesterday' }, { s: '2026-02-30' }, { so: 'popular' },
    { k: 1e11 }, { mo: 101 }, { o: 500 }, { o: 1.5 }, { native: '' }, { native: 'a b' }, { native: { x: 1 } },
  ];
  const before = stub.requests.length;
  for (const f of forged) {
    const r = await c.callTool({ name: 'search_briefs', arguments: { cursor: b64(f) } });
    assert.ok(r.isError, JSON.stringify(f));
    assert.match(textOf(r), /not one this server issued/, JSON.stringify(f));
    assert.equal(r._meta[ERROR_META].error, 'bad_cursor');
    assert.doesNotMatch(textOf(r), /is not a function|TypeError/);
  }
  assert.equal(stub.requests.length, before, 'no forged cursor reached the API');
  // A cursor 0.3.1 wrote (native, filters, sort) still reads.
  const old = await c.callTool({ name: 'search_briefs', arguments: { cursor: b64({ native: 'native-99790', so: 'newest' }), limit: 1 } });
  assert.ok(!old.isError, textOf(old));
  await c.close();
});

test('since, until and updated_since must be ISO 8601 dates or date-times, and until must be later than since, also inside a cursor', async () => {
  const c = await connect(envWith());
  for (const bad of ['October 2', '2', '2026-10-02T25', 'Fri, 02 Oct 2026 00:00:00 GMT']) {
    const r = await c.callTool({ name: 'search_briefs', arguments: { since: bad } });
    assert.ok(r.isError, bad);
    assert.match(textOf(r), /since: must be an ISO 8601 date or date-time/, bad);
  }
  const feb = await c.callTool({ name: 'search_briefs', arguments: { until: '2026-02-30' } });
  assert.ok(feb.isError);
  assert.match(textOf(feb), /until must be an ISO 8601 date or date-time .* \(a real calendar day\); you sent "2026-02-30"/);
  for (const good of ['2026-10-01', '2026-10-01T00:00:00Z', '2026-10-01T05:30+05:30', '2026-10-01 00:00:00', '2026-10-01T00:00:00.123Z']) {
    const r = await c.callTool({ name: 'search_briefs', arguments: { since: good, limit: 1 } });
    assert.ok(!r.isError, `${good}: ${textOf(r)}`);
  }
  const inv = await c.callTool({ name: 'search_briefs', arguments: { since: '2026-10-02T00:00:00Z', until: '2026-10-01T00:00:00Z' } });
  assert.ok(inv.isError);
  assert.match(textOf(inv), /until must be later than since; you sent since "2026-10-02T00:00:00Z" and until "2026-10-01T00:00:00Z"/);
  assert.equal(inv._meta[ERROR_META].error, 'invalid_window');
  const eq = await c.callTool({ name: 'search_briefs', arguments: { since: '2026-10-02', until: '2026-10-02T00:00:00Z' } });
  assert.ok(eq.isError, 'an empty window is refused too');
  const cur = await c.callTool({ name: 'search_briefs', arguments: { cursor: b64({ native: 'native-99790', s: '2026-10-02', u: '2026-10-01' }) } });
  assert.ok(cur.isError);
  assert.equal(cur._meta[ERROR_META].error, 'invalid_window');
  await c.close();
});

test('ids are capped at 12 digits in every tool (and the cluster number at 10, as the API takes it)', async () => {
  const c = await connect(envWith(), { token: GOOD_TOKEN });
  for (const [name, args] of [
    ['get_brief', { id_or_url: 1e13 }], ['get_brief', { id_or_url: 2 ** 53 + 2 }], ['get_story', { cluster_id: 1e11 }], ['get_story', { id_or_url: 1e13 }],
    ['follow_topic', { topic_id: 1e13 }], ['unfollow_topic', { topic_id: 2 ** 53 }], ['get_breaking_event', { event_id: 1e12 + 1 }],
  ]) {
    const r = await c.callTool({ name, arguments: args });
    assert.ok(r.isError, `${name} ${JSON.stringify(args)}`);
    assert.match(textOf(r), /Input validation error/, name);
  }
  const s = await c.callTool({ name: 'get_brief', arguments: { id_or_url: '1234567890123' } });
  assert.match(textOf(s), /is not a post id/);
  await c.close();
});

// ---------- #47: unknown category, empty answers, unknown story ----------

test('#47 an unknown category: the origin\'s 400 with the section list, or an empty answer that names category; no get_brief hint on an empty answer', async () => {
  const strict = envWith({ rewrite: (p, u) => {
    if (p === '/briefs' && u.searchParams.get('category') === 'Quantum Astrology') {
      return json(400, { ok: false, error: 'invalid_field', field: 'category', message: 'category "Quantum Astrology" is not a section of this site. Use one of the allowed names (or its slug).', allowed: ['India', 'Politics', 'Sports'], code: 'io_unknown_category', data: { status: 400 } });
    }
  } });
  let c = await connect(strict);
  let r = await c.callTool({ name: 'search_briefs', arguments: { q: 'india', category: 'Quantum Astrology' } });
  assert.ok(r.isError);
  assert.match(textOf(r), /is not a section of this site.*\(error: invalid_field, code: io_unknown_category, field: category, allowed: \["India","Politics","Sports"\]\)\. Call again with one of the allowed section names, or without category\./s);
  assert.deepEqual(r._meta[ERROR_META].allowed, ['India', 'Politics', 'Sports']);
  assert.equal(r._meta[ERROR_META].code, 'io_unknown_category');
  await c.close();
  const lax = envWith({ rewrite: (p, u) => {
    if (p === '/briefs' && u.searchParams.get('category')) return json(200, { count: 0, page: 1, per_page: 10, next_cursor: null, sort: 'newest', items: [] });
  } });
  c = await connect(lax);
  r = await c.callTool({ name: 'search_briefs', arguments: { q: 'india', category: 'Quantum Astrology' } });
  assert.ok(!r.isError);
  assert.match(textOf(r), /No published briefs matched for "india" in Quantum Astrology\..*category must be a section name/s);
  assert.doesNotMatch(textOf(r), /get_brief/);
  r = await c.callTool({ name: 'search_briefs', arguments: { q: 'zzzz' } });
  assert.match(textOf(r), /No published briefs matched/);
  assert.doesNotMatch(textOf(r), /get_brief|category must/);
  await c.close();
});

test('#47 get_story for an unknown story number is a not-found error, like get_brief for an unknown id', async () => {
  const env = envWith({ rewrite: (p, u) => {
    if (p === '/briefs' && u.searchParams.get('cluster_id') === '987654') return json(200, { count: 0, page: 1, per_page: 10, next_cursor: null, sort: 'newest', items: [] });
  } });
  const c = await connect(env);
  const s = await c.callTool({ name: 'get_story', arguments: { cluster_id: 987654 } });
  assert.ok(s.isError);
  assert.match(textOf(s), /No published briefs in story 987654\. Check the number/);
  assert.equal(s._meta[ERROR_META].error, 'not_found');
  assert.equal(s._meta[ERROR_META].status, 404);
  await c.close();
});

// ---------- #49: get_brief id forms ----------

test('#49 "1 outlet"; a numeric id; a /brief/<id>/ address is the id; another 404 page says to pass the bare id', async () => {
  const one = (p, body) => { if (p === '/brief/99790') { body.corroboration = 1; } return body; };
  const c = await connect(envWith({ edit: one }));
  const n = await c.callTool({ name: 'get_brief', arguments: { id_or_url: 99790 } });
  assert.ok(!n.isError, textOf(n));
  assert.match(textOf(n), /\| corroboration: 1 outlet \|/);
  const three = await c.callTool({ name: 'get_brief', arguments: { id_or_url: 99812 } });
  assert.match(textOf(three), /\| corroboration: 3 outlets \|/);
  const before = stub.requests.length;
  const p = await c.callTool({ name: 'get_brief', arguments: { id_or_url: `${stub.url}/brief/99812/` } });
  assert.ok(!p.isError, textOf(p));
  assert.equal(p.structuredContent.post_id, 99812);
  assert.ok(!stub.requests.slice(before).some((x) => x.path === '/brief/99812/'), 'no page fetch for /brief/<id>/');
  const miss = await c.callTool({ name: 'get_brief', arguments: { id_or_url: `${stub.url}/no-such-page/` } });
  assert.ok(miss.isError);
  assert.match(textOf(miss), /answered HTTP 404: it is not an article address\. Pass the post id as a bare number/);
  assert.equal(miss._meta[ERROR_META].status, 404);
  await c.close();
});

test('a Breaking News event URL is never read as a post id: resolved to its post with an account token, else refused naming get_breaking_event', async () => {
  const url = `${stub.api}/agent/breaking/5531`;
  let c = await connect(envWith());
  const before = stub.requests.length;
  let r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: url } });
  assert.ok(r.isError);
  assert.match(textOf(r), /5531 is an event id, not a post id\. To read it, call get_breaking_event with event_id 5531/);
  assert.equal(r._meta[ERROR_META].error, 'breaking_event_url');
  assert.ok(!stub.requests.slice(before).some((x) => x.path.endsWith('/brief/5531')), 'the event id was not fetched as a post');
  await c.close();
  c = await connect(envWith(), { token: GOOD_TOKEN });
  r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: url } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(r.structuredContent.post_id, 99790, 'the event\'s post, not post 5531');
  r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: `${stub.api}/agent/breaking/5599` } });
  assert.ok(r.isError);
  assert.match(textOf(r), /No Breaking News event 5599/);
  await c.close();
});

// ---------- list_breaking pages ----------

test('list_breaking pages with cursor, sends limit, counts the whole window, and never says "raise limit" at the maximum', async () => {
  const c = await connect(envWith(), { token: GOOD_TOKEN });
  const before = stub.requests.length;
  const p1 = await c.callTool({ name: 'list_breaking', arguments: { limit: 1 } });
  assert.ok(!p1.isError, textOf(p1));
  const q1 = new URLSearchParams(stub.requests.slice(before).find((x) => x.path.endsWith('/breaking/recent')).search);
  assert.equal(q1.get('limit'), '1');
  assert.equal(p1.structuredContent.events.length, 1);
  assert.equal(p1.structuredContent.total_events, 2, 'the window, not the page');
  assert.equal(p1.structuredContent.total_exact, true);
  const cur = p1.structuredContent.next_cursor;
  assert.ok(cur);
  assert.match(textOf(p1), /Window .*: 2 events in all\. This page: 1 candidates/);
  assert.match(textOf(p1), /More: call list_breaking with cursor ".+" \(or raise limit, 25 at most a page\)\./);
  const p2 = await c.callTool({ name: 'list_breaking', arguments: { cursor: cur, limit: 1 } });
  assert.ok(!p2.isError, textOf(p2));
  assert.deepEqual(p2.structuredContent.events.map((e) => e.event_id), [5532]);
  assert.equal(p2.structuredContent.next_cursor, null);
  const q2 = new URLSearchParams(stub.requests.filter((x) => x.path.endsWith('/breaking/recent')).at(-1).search);
  assert.equal(q2.get('cursor'), 'brk-c2');
  const mism = await c.callTool({ name: 'list_breaking', arguments: { cursor: cur, days: 3 } });
  assert.ok(mism.isError);
  assert.match(textOf(mism), /days differs \(cursor: 7, now: 3\)/);
  const bad = await c.callTool({ name: 'list_breaking', arguments: { cursor: b64({ c: 'x', d: 9, w: false }) } });
  assert.equal(bad._meta[ERROR_META].error, 'bad_cursor');
  await c.close();
});

test('at limit 25 with more to come the text says to page on, not to raise limit; only_would_send says what it counts', async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ event_id: 9000 + i, post_id: 99790, headline: `E${i}`, would_send: i % 2 === 0, composites: {}, scores: {}, your_score: 0.5, delivery: null, url: 'u' }));
  // An origin without paging: the whole window in one answer, no next_cursor, no window_total.
  const env = envWith({ rewrite: (p) => (p === '/agent/breaking/recent' ? json(200, { ok: true, rule: { composite: 'mean', threshold: 0.5, max_per_day: 5, on: true }, events: many, next: [] }) : undefined) });
  const c = await connect(env, { token: GOOD_TOKEN });
  const r = await c.callTool({ name: 'list_breaking', arguments: { limit: 25 } });
  assert.equal(r.structuredContent.events.length, 25);
  assert.doesNotMatch(textOf(r), /raise limit/);
  assert.match(textOf(r), /More: call list_breaking with cursor "[^"]+"\.$/m);
  const r2 = await c.callTool({ name: 'list_breaking', arguments: { cursor: r.structuredContent.next_cursor } });
  assert.deepEqual(r2.structuredContent.events.map((e) => e.event_id), [9025, 9026, 9027, 9028, 9029]);
  const w = await c.callTool({ name: 'list_breaking', arguments: { limit: 10, only_would_send: true } });
  assert.equal(w.structuredContent.events.length, 5);
  assert.equal(w.structuredContent.total_exact, false);
  assert.match(textOf(w), /Only the events the rule would send: 5 on this page; at least 5 in the window, more may be on later pages\./);
  await c.close();
});

test('the tune_breaking prompt pages through the window or states its sample', async () => {
  const c = await connect(envWith());
  const p = await c.getPrompt({ name: 'tune_breaking', arguments: { target_per_day: '2' } });
  const t = p.messages[0].content.text;
  assert.match(t, /until next_cursor is null/);
  assert.match(t, /how many of total_events your estimate rests on/);
  await c.close();
});

// ---------- #50: get_today counts, both origin shapes ----------

test('#50 today without outlet_count_basis: the count is outlets on the story, never corroboration, and the basis is explicit', async () => {
  const c = await connect(envWith());
  const r = await c.callTool({ name: 'get_today', arguments: {} });
  assert.ok(!r.isError, textOf(r));
  const t = textOf(r);
  assert.match(t, /Counts: "outlets on the story" is every outlet that reported the story .*get_brief gives the brief's verified corroboration count and its own section/);
  assert.match(t, /1\. \[lead\] Story 99812\nGovernance \| 12 outlets on the story \| framing: 12 sources, 9 neutral, 3 sensationalist/);
  assert.doesNotMatch(t, /corroborat\w* (count )?: ?12|12 outlets \|/);
  const it = r.structuredContent.items[0];
  assert.equal(it.outlets_count, 12, 'the field keeps its name and value');
  assert.equal(it.outlet_count_basis, 'story');
  assert.ok(!('story_outlet_count' in it) && !('stance_counts' in it));
  assert.ok(OUTPUT_SCHEMAS.get_today.safeParse(r.structuredContent).success);
  const { tools } = await c.listTools();
  assert.match(tools.find((x) => x.name === 'get_today').description, /"story" \(every outlet that reported the whole story, not a corroboration count\)/);
  await c.close();
});

test('#50 today with outlet_count_basis "brief": the brief\'s count in get_brief\'s words, with story_outlet_count and stance_counts; another basis is named', async () => {
  const doc = todayDoc(stub.url, [
    { id: 99812, extra: { outlet_count: 6, outlet_count_basis: 'brief', story_outlet_count: 12, stance_counts: { 'neutral-report': 4, sensationalist: 2 }, section: 'Governance' } },
    { id: 99790, extra: { outlet_count: 1, outlet_count_basis: 'brief', story_outlet_count: 1, stance_counts: { 'neutral-report': 1 }, stance_summary: null } },
    { id: 99770, extra: { outlet_count: 4, outlet_count_basis: 'cluster-v2' } },
  ]);
  const c = await connect(envWith({ rewrite: (p) => (p === '/today' ? json(200, doc) : undefined) }));
  const r = await c.callTool({ name: 'get_today', arguments: {} });
  assert.ok(!r.isError, textOf(r));
  const t = textOf(r);
  assert.match(t, /1\. \[lead\] Story 99812\nGovernance \| corroboration: 6 outlets \(12 outlets on the story\) \| framing: neutral-report 4, sensationalist 2/);
  assert.match(t, /2\. \[more\] Story 99790\nGovernance \| corroboration: 1 outlet \| framing: neutral-report 1/);
  assert.match(t, /3\. \[more\] Story 99770\nGovernance \| 4 outlets \(counted by cluster-v2\)/);
  const [a, b, x] = r.structuredContent.items;
  assert.deepEqual([a.outlets_count, a.outlet_count_basis, a.story_outlet_count, a.stance_counts], [6, 'brief', 12, { 'neutral-report': 4, sensationalist: 2 }]);
  assert.equal(b.story_outlet_count, 1);
  assert.equal(x.outlet_count_basis, 'cluster-v2');
  assert.ok(OUTPUT_SCHEMAS.get_today.safeParse(r.structuredContent).success);
  // A list where every item is the brief's count needs no story caveat.
  const allBrief = todayDoc(stub.url, [{ id: 99812, extra: { outlet_count: 6, outlet_count_basis: 'brief' } }]);
  const c2 = await connect(envWith({ rewrite: (p) => (p === '/today' ? json(200, allBrief) : undefined) }));
  assert.doesNotMatch(textOf(await c2.callTool({ name: 'get_today', arguments: {} })), /Counts: "outlets on the story"/);
  await c.close(); await c2.close();
});
