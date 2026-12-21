// 0.3.2: OAuth and transport fixes. Scope enforcement, an honest consent page, a per-request
// CSP form-action, client TTL renewal, code replay revoking the origin token, client checks
// before replay handling, grant types, audience and loopback ports, body caps on bytes read,
// the per-token rate limit key, CORS that agrees with the Origin allowlist, and routing of
// /mcp/oauth/ and /mcp/v1. Records written by 0.3.1 (no v, no touched, used-code markers without
// a sealed record) keep working.
//   node --test test/

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';
import { TOOL_SCOPES, RESOURCE_SCOPES } from '../src/auth.js';
import { TOOL_NAMES } from '../src/tools.js';
import { serverCard } from '../src/discovery.js';
import { INSTRUCTIONS } from '../src/server.js';
import { startStub, GOOD_TOKEN, GOOD_CODE, EMAIL } from './stub-rest.mjs';

const ORIGIN = 'http://localhost';
const REDIRECT = 'https://connector.example/api/mcp/auth_callback';
const ALL = 'news:read account:read account:write';

function memKV() {
  const m = new Map();
  let puts = 0;
  return {
    m,
    get puts() { return puts; },
    async get(k) { const v = m.get(k); if (!v) return null; if (v.exp && v.exp < Date.now()) { m.delete(k); return null; } return v.val; },
    async put(k, val, opts = {}) {
      assert.ok(!opts.expirationTtl || opts.expirationTtl >= 60, 'KV TTL must be at least 60 s');
      puts++;
      m.set(k, { val, exp: opts.expirationTtl ? Date.now() + opts.expirationTtl * 1000 : 0 });
    },
    async delete(k) { m.delete(k); },
  };
}

let stub;
const origLog = console.log;
before(async () => { stub = await startStub(); console.log = () => {}; });
after(async () => { console.log = origLog; await stub.close(); });

const newEnv = (extra = {}) => ({ IO_API: stub.api, SITE: stub.url, OAUTH_KV: memKV(), ...extra });
function call(env, path, init = {}, host = 'localhost') {
  const headers = new Headers(init.headers || {});
  headers.set('Host', host);
  if (!headers.has('CF-Connecting-IP')) headers.set('CF-Connecting-IP', '203.0.113.7');
  const base = host === 'localhost' ? ORIGIN : `https://${host}`;
  return worker.fetch(new Request(base + path, { ...init, headers }), env, {});
}
const form = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });
const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
const csp = (r) => r.headers.get('Content-Security-Policy');
const formAction = (r) => (csp(r).match(/form-action ([^;]+);/) || [])[1];

async function registerClient(env, body = {}) {
  const r = await call(env, '/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Example Connector', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', ...body }) });
  assert.equal(r.status, 201);
  return r.json();
}

/** GET the authorize page, post the email, post the code. Returns every response. */
async function authorize(env, client, { challenge, redirect = REDIRECT, scope = ALL, resource = `${ORIGIN}/mcp/oauth`, code = GOOD_CODE } = {}) {
  const q = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: redirect, state: 'st', code_challenge: challenge, code_challenge_method: 'S256', scope });
  if (resource) q.set('resource', resource);
  const page1 = await call(env, `/oauth/authorize?${q}`);
  if (page1.status !== 200) return { page1 };
  const html1 = await page1.text();
  const req = html1.match(/name="req" value="([^"]+)"/)[1];
  const page2 = await call(env, '/oauth/authorize', form({ req, step: 'email', email: EMAIL }));
  const html2 = await page2.text();
  const done = await call(env, '/oauth/authorize', form({ req, step: 'code', code }));
  const loc = done.headers.get('Location');
  return { page1, html1, page2, html2, done, location: loc ? new URL(loc) : null };
}

async function token(env, params, headers = {}) {
  const init = form(params);
  Object.assign(init.headers, headers);
  const r = await call(env, '/oauth/token', init);
  return { status: r.status, body: await r.json() };
}

async function flow(env, { scope = ALL, client, register = {} } = {}) {
  client = client || await registerClient(env, register);
  const { verifier, challenge } = pkce();
  const a = await authorize(env, client, { challenge, scope });
  assert.equal(a.done.status, 302);
  const code = a.location.searchParams.get('code');
  const t = await token(env, { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: REDIRECT });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  return { client, tokens: t.body, code, verifier };
}

const listBody = { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' };
const withBearer = (t, extra = {}) => ({ ...listBody, headers: { ...listBody.headers, Authorization: `Bearer ${t}`, ...extra } });

async function mcp(env, path, bearer) {
  const client = new Client({ name: 'scope-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}${path}`), {
    fetch: (url, init = {}) => { const h = new Headers(init.headers || {}); h.set('Host', 'localhost'); return worker.fetch(new Request(url, { ...init, headers: h }), env, {}); },
    requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
  });
  await client.connect(transport);
  return client;
}
const textOf = (r) => r.content.map((c) => c.text).join('\n');

// ---------- 1. scopes ----------

test('every tool and resource declares a scope; undeclared names fail closed', () => {
  assert.deepEqual(Object.keys(TOOL_SCOPES).sort(), [...TOOL_NAMES].sort());
  for (const s of Object.values(TOOL_SCOPES)) assert.ok(s === null || ['news:read', 'account:read', 'account:write'].includes(s));
  for (const t of ['update_preferences', 'follow_topic', 'unfollow_topic', 'unsubscribe', 'create_browser_link', 'close_account']) assert.equal(TOOL_SCOPES[t], 'account:write', t);
  for (const t of ['get_account', 'list_topics', 'get_digest', 'list_breaking', 'get_breaking_event']) assert.equal(TOOL_SCOPES[t], 'account:read', t);
  assert.equal(RESOURCE_SCOPES.digest, 'account:read');
});

test('the server card and the instructions state the scopes as they are enforced', () => {
  const { scopes } = serverCard().authentication;
  for (const [tool, scope] of Object.entries(TOOL_SCOPES)) {
    if (scope) assert.ok(scopes[scope].includes(tool), `${tool} under ${scope}`);
    else assert.ok(!Object.values(scopes).flat().includes(tool), `${tool} needs no scope`);
  }
  assert.match(INSTRUCTIONS, /news:read for get_today, search_briefs, get_brief and get_story; account:read .*; account:write/);
  assert.match(INSTRUCTIONS, /_meta\["org\.indianopinion\/error"\]/);
});

test('a news:read OAuth token cannot read or change the account; news tools still work', async () => {
  const env = newEnv();
  const { tokens } = await flow(env, { scope: 'news:read' });
  assert.equal(tokens.scope, 'news:read');
  const c = await mcp(env, '/mcp/oauth', tokens.access_token);
  const before = stub.requests.length;
  for (const [name, args, need] of [['update_preferences', { breaking: { threshold: 0.4 } }, 'account:write'], ['create_browser_link', {}, 'account:write'], ['close_account', { confirm: true }, 'account:write'], ['get_account', {}, 'account:read'], ['get_digest', {}, 'account:read']]) {
    const r = await c.callTool({ name, arguments: args });
    assert.ok(r.isError, name);
    // Error details are in _meta, not structuredContent (IndianOpinion/mcp #43); the text names the code.
    assert.equal(r.structuredContent, undefined, name);
    assert.equal(r._meta['org.indianopinion/error'].error, 'insufficient_scope', name);
    assert.equal(r._meta['org.indianopinion/error'].scope, need, name);
    assert.match(textOf(r), /\(error: insufficient_scope\)/);
    assert.match(textOf(r), new RegExp(`needs the ${need} scope`));
    assert.match(textOf(r), /Reconnect/);
  }
  assert.ok(!stub.requests.slice(before).some((x) => /\/agent\//.test(x.path)), 'no account call reached the origin');
  const s = await c.callTool({ name: 'search_briefs', arguments: {} });
  assert.ok(!s.isError, textOf(s));
  // The digest resource follows the same rule.
  await assert.rejects(c.readResource({ uri: 'indianopinion://digest/latest' }), /account:read/);
  await c.close();
});

test('an account:read token reads the account but cannot change it or read news', async () => {
  const env = newEnv();
  const { tokens } = await flow(env, { scope: 'account:read' });
  const c = await mcp(env, '/mcp/oauth', tokens.access_token);
  const ok = await c.callTool({ name: 'get_account', arguments: {} });
  assert.ok(!ok.isError, textOf(ok));
  const d = await c.readResource({ uri: 'indianopinion://digest/latest' });
  assert.ok(d.contents[0].text.length > 0);
  const w = await c.callTool({ name: 'update_preferences', arguments: { breaking: { threshold: 0.4 } } });
  assert.equal(w._meta['org.indianopinion/error'].error, 'insufficient_scope');
  const n = await c.callTool({ name: 'search_briefs', arguments: {} });
  assert.equal(n._meta['org.indianopinion/error'].scope, 'news:read');
  await c.close();
});

test('a raw ioa_ token keeps full scope; a full OAuth grant can write', async () => {
  const env = newEnv();
  const raw = await mcp(env, '/mcp', GOOD_TOKEN);
  const r = await raw.callTool({ name: 'update_preferences', arguments: { breaking: { threshold: 0.4 } } });
  assert.ok(!r.isError, textOf(r));
  await raw.close();
  const { tokens } = await flow(env);
  const c = await mcp(env, '/mcp/oauth', tokens.access_token);
  const w = await c.callTool({ name: 'update_preferences', arguments: { breaking: { threshold: 0.4 } } });
  assert.ok(!w.isError, textOf(w));
  await c.close();
});

test('the consent page describes the scope asked for', async () => {
  const env = newEnv();
  const client = await registerClient(env);
  const ro = await authorize(env, client, { challenge: pkce().challenge, scope: 'news:read' });
  assert.match(ro.html1, /read Indian Opinion briefs and stories/);
  assert.match(ro.html1, /It will not be able to change anything/);
  assert.doesNotMatch(ro.html1, /change your preferences/);
  const rw = await authorize(env, client, { challenge: pkce().challenge });
  assert.match(rw.html1, /change your preferences and followed topics, unsubscribe you, open a signed-in browser link and close your account/);
  assert.match(rw.html2, /change your preferences/, 'the code page repeats it');
});

// ---------- 2. client_name ----------

test('the consent page leads with the redirect host; a client-chosen name is cleaned, cut and unverified', async () => {
  const env = newEnv();
  const evil = '<b>Indian Opinion</b>\u202e\u0007 Official\u200b Sign-In "quoted" ' + 'x'.repeat(200);
  const client = await registerClient(env, { client_name: evil, redirect_uris: ['https://attacker.example/cb'] });
  assert.ok(!/[<>\u202e\u0007\u200b"]/.test(client.client_name), client.client_name);
  assert.ok([...client.client_name].length <= 60);
  const before = stub.requests.length;
  const a = await authorize(env, client, { challenge: pkce().challenge, redirect: 'https://attacker.example/cb' });
  assert.match(a.html1, /<h1>Connect <span class="target">attacker\.example<\/span> to Indian Opinion<\/h1>/);
  const shown = a.html1.match(/It calls itself "([^"]*)"/)[1];
  assert.ok([...shown].length <= 40, shown);
  assert.doesNotMatch(shown, /<|\u202e|\u0007|\u200b|&lt;/);
  assert.match(a.html1, /so that name is unverified/);
  const start = stub.requests.slice(before).find((x) => x.path.endsWith('/agent/start'));
  const body = JSON.parse(start.body);
  assert.match(body.agent_name, /^MCP connector \(unverified name\): /);
  assert.ok([...body.agent_name].length <= 80);
  assert.doesNotMatch(body.agent_name, /[<>\u202e\u0007\u200b]/);
  assert.match(body.purpose, /returning to attacker\.example/);
});

test('a 0.3.1 client record with a raw name is still cleaned on the page and at the origin', async () => {
  const env = newEnv();
  const client = await registerClient(env);
  const key = `c:${client.client_id}`;
  const rec = JSON.parse(env.OAUTH_KV.m.get(key).val);
  delete rec.v;
  rec.client_name = 'Connector\u202e\u0085 ' + 'y'.repeat(78);
  await env.OAUTH_KV.put(key, JSON.stringify(rec), { expirationTtl: 3600 });
  const before = stub.requests.length;
  const a = await authorize(env, client, { challenge: pkce().challenge });
  assert.doesNotMatch(a.html1, /\u202e|\u0085/);
  const body = JSON.parse(stub.requests.slice(before).find((x) => x.path.endsWith('/agent/start')).body);
  assert.ok([...body.agent_name].length <= 80);
  assert.doesNotMatch(body.agent_name, /\u202e|\u0085/);
});

// ---------- 3. CSP form-action ----------

for (const [label, redirect, expected, final] of [
  ['https', REDIRECT, "'self' https://connector.example", 'redirect'],
  ['127.0.0.1', 'http://127.0.0.1:33418/callback', "'self' http://127.0.0.1:33418", 'redirect'],
  ['localhost', 'http://localhost/callback', "'self' http://localhost:80", 'redirect'],
  ['[::1]', 'http://[::1]:9000/callback', "'self'", 'link'],
  ['custom scheme', 'cursor://anysphere.cursor-retrieval/oauth/callback', "'self' cursor:", 'redirect'],
  ['reverse-DNS scheme', 'com.example.app:/oauth2redirect', "'self' com.example.app:", 'redirect'],
]) {
  test(`CSP form-action names exactly the ${label} redirect target, and the redirect works`, async () => {
    const env = newEnv();
    const client = await registerClient(env, { redirect_uris: [redirect] });
    const p = pkce();
    const a = await authorize(env, client, { challenge: p.challenge, redirect });
    assert.equal(a.page1.status, 200);
    assert.equal(formAction(a.page1), expected);
    assert.equal(formAction(a.page2), expected, 'the code form, whose response redirects');
    for (const r of [a.page1, a.page2]) {
      assert.doesNotMatch(csp(r), /form-action[^;]*(https: |https:;|\*)/, 'no wildcard sources');
      assert.match(csp(r), /frame-ancestors 'none'/);
    }
    let code;
    if (final === 'redirect') {
      assert.equal(a.done.status, 302);
      assert.ok(a.location.href.startsWith(redirect), a.location.href);
      code = a.location.searchParams.get('code');
    } else {
      // CSP cannot express an IPv6 literal, so the last step is a page with a link, not a 302.
      assert.equal(a.done.status, 200);
      assert.equal(formAction(a.done), "'self'");
      const html = await a.done.text();
      const href = html.match(/<a href="([^"]+)">Return to/)[1].replace(/&amp;/g, '&');
      const u = new URL(href);
      assert.equal(u.origin + u.pathname, 'http://[::1]:9000/callback');
      code = u.searchParams.get('code');
    }
    const t = await token(env, { grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: client.client_id, redirect_uri: redirect });
    assert.equal(t.status, 200, JSON.stringify(t.body));
  });
}

// ---------- 4. client TTL ----------

test('the client registration is renewed on token use, at most once a week; 0.3.1 records too', async () => {
  const env = newEnv();
  const client = await registerClient(env);
  const key = `c:${client.client_id}`;
  // A 0.3.1 record: no v, no touched, created 30 days ago, 150 days left.
  const rec = JSON.parse(env.OAUTH_KV.m.get(key).val);
  delete rec.v;
  rec.created -= 30 * 86400;
  await env.OAUTH_KV.put(key, JSON.stringify(rec), { expirationTtl: 150 * 86400 });
  const oldExp = env.OAUTH_KV.m.get(key).exp;
  const { tokens } = await flow(env, { client });
  const renewed = JSON.parse(env.OAUTH_KV.m.get(key).val);
  assert.ok(Math.abs(renewed.touched - Date.now() / 1000) < 5, 'touched stamped');
  assert.ok(env.OAUTH_KV.m.get(key).exp > oldExp + 29 * 86400 * 1000, 'TTL back to 180 days');
  assert.equal(renewed.v, undefined, 'the record keeps its 0.3.1 shape otherwise');
  // A second use within the week does not write the client record again.
  const val = env.OAUTH_KV.m.get(key).val;
  const r = await token(env, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id });
  assert.equal(r.status, 200);
  assert.equal(env.OAUTH_KV.m.get(key).val, val);
});

// ---------- 5 and 6. replay ----------

test('a replayed code revokes the origin token as well as the KV grant', async () => {
  const env = newEnv();
  const { client, tokens, code, verifier } = await flow(env);
  const before = stub.requests.length;
  const again = await token(env, { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id });
  assert.equal(again.body.error, 'invalid_grant');
  assert.match(again.body.error_description, /already used/);
  assert.ok(stub.requests.slice(before).some((r) => r.method === 'DELETE' && /agent\/tokens\/3f9c2a71b0de/.test(r.path)), 'origin token revoked');
  assert.equal((await call(env, '/mcp/oauth', withBearer(tokens.access_token))).status, 401);
});

test('another client holding a leaked code or refresh token cannot kill the grant', async () => {
  const env = newEnv();
  const { client, tokens, code, verifier } = await flow(env);
  const other = await registerClient(env);
  const before = stub.requests.length;
  const c1 = await token(env, { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: other.client_id });
  assert.equal(c1.body.error, 'invalid_grant');
  assert.match(c1.body.error_description, /another client/);
  // The owner's own replay without the right verifier does not kill it either.
  const c2 = await token(env, { grant_type: 'authorization_code', code, code_verifier: pkce().verifier, client_id: client.client_id });
  assert.equal(c2.body.error, 'invalid_grant');
  assert.equal((await call(env, '/mcp/oauth', withBearer(tokens.access_token))).status, 200, 'grant alive after foreign code replay');
  // Rotate, then let another client present the rotated refresh token.
  const r1 = await token(env, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id });
  assert.equal(r1.status, 200);
  const foreign = await token(env, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: other.client_id });
  assert.equal(foreign.body.error, 'invalid_grant');
  assert.match(foreign.body.error_description, /another client/);
  assert.ok(!stub.requests.slice(before).some((r) => r.method === 'DELETE'), 'nothing revoked at the origin');
  assert.equal((await call(env, '/mcp/oauth', withBearer(r1.body.access_token))).status, 200, 'grant alive after foreign refresh replay');
  const r2 = await token(env, { grant_type: 'refresh_token', refresh_token: r1.body.refresh_token, client_id: client.client_id });
  assert.equal(r2.status, 200);
});

test('a used-code marker written by 0.3.1 (no sealed record) is refused without killing the grant', async () => {
  const env = newEnv();
  const { client, tokens, code, verifier } = await flow(env);
  const key = [...env.OAUTH_KV.m.keys()].find((k) => k.startsWith('ac:'));
  const marker = JSON.parse(env.OAUTH_KV.m.get(key).val);
  await env.OAUTH_KV.put(key, JSON.stringify({ grant_id: marker.grant_id, used: true }), { expirationTtl: 60 });
  const again = await token(env, { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id });
  assert.equal(again.body.error, 'invalid_grant');
  assert.equal((await call(env, '/mcp/oauth', withBearer(tokens.access_token))).status, 200);
});

// ---------- 7. grant types, audience, loopback ports ----------

test('registered grant_types are enforced; a 0.3.1 client record is not held to them', async () => {
  const env = newEnv();
  const { client, tokens } = await flow(env, { register: { grant_types: ['authorization_code'] } });
  assert.equal(tokens.refresh_token, undefined, 'no refresh token for a client that did not register the grant');
  const r = await token(env, { grant_type: 'refresh_token', refresh_token: 'ior_' + 'a'.repeat(43), client_id: client.client_id });
  assert.equal(r.body.error, 'unauthorized_client');
  const onlyRefresh = await registerClient(env, { grant_types: ['refresh_token'] });
  const c = await token(env, { grant_type: 'authorization_code', code: 'ioz_x', code_verifier: pkce().verifier, client_id: onlyRefresh.client_id });
  assert.equal(c.body.error, 'unauthorized_client');

  // Legacy: same registration, but the record has no v (written by 0.3.1) and holds a refresh token.
  const legacy = await registerClient(env, { grant_types: ['authorization_code'] });
  const key = `c:${legacy.client_id}`;
  const rec = JSON.parse(env.OAUTH_KV.m.get(key).val);
  delete rec.v;
  await env.OAUTH_KV.put(key, JSON.stringify(rec), { expirationTtl: 3600 });
  const lf = await flow(env, { client: legacy });
  assert.ok(lf.tokens.refresh_token);
  const lr = await token(env, { grant_type: 'refresh_token', refresh_token: lf.tokens.refresh_token, client_id: legacy.client_id });
  assert.equal(lr.status, 200);
});

test('the access token audience is checked; the token endpoint checks resource', async () => {
  const env = newEnv();
  const { tokens } = await flow(env);
  // Bound to http://localhost/mcp/oauth: refused on another origin, accepted on both paths here.
  let r = await call(env, '/mcp/oauth', withBearer(tokens.access_token), 'io-mcp.example.workers.dev');
  assert.equal(r.status, 401);
  assert.match((await r.json()).error.message, /issued for another server/);
  assert.equal((await call(env, '/mcp/oauth', withBearer(tokens.access_token))).status, 200);
  assert.equal((await call(env, '/mcp', withBearer(tokens.access_token))).status, 200);
  // A token with no resource (not asked for, or a 0.3.1 record) has no binding to check.
  const client = await registerClient(env);
  const p = pkce();
  const a = await authorize(env, client, { challenge: p.challenge, resource: '' });
  const code = a.location.searchParams.get('code');
  const bad = await token(env, { grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: client.client_id, resource: 'https://other.example/mcp' });
  assert.equal(bad.body.error, 'invalid_target');
  const good = await token(env, { grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: client.client_id });
  assert.equal(good.status, 200);
  r = await call(env, '/mcp/oauth', withBearer(good.body.access_token), 'io-mcp.example.workers.dev');
  assert.equal(r.status, 200);
});

test('loopback redirects accept any port (RFC 8252 7.3); nothing else is loosened', async () => {
  const env = newEnv();
  const client = await registerClient(env, { redirect_uris: ['http://127.0.0.1:33418/callback', 'http://[::1]/cb', REDIRECT] });
  const p = pkce();
  const a = await authorize(env, client, { challenge: p.challenge, redirect: 'http://127.0.0.1:51123/callback' });
  assert.equal(a.page1.status, 200);
  assert.equal(a.location.origin, 'http://127.0.0.1:51123');
  const t = await token(env, { grant_type: 'authorization_code', code: a.location.searchParams.get('code'), code_verifier: p.verifier, client_id: client.client_id, redirect_uri: 'http://127.0.0.1:51123/callback' });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal((await authorize(env, client, { challenge: p.challenge, redirect: 'http://[::1]:4000/cb' })).page1.status, 200);
  for (const bad of ['http://127.0.0.1:51123/other', 'http://localhost:33418/callback', 'https://connector.example:8443/api/mcp/auth_callback', 'http://127.0.0.1:33418/callback?x=1']) {
    const r = (await authorize(env, client, { challenge: p.challenge, redirect: bad })).page1;
    assert.equal(r.status, 400, bad);
    assert.equal(r.headers.get('Location'), null);
  }
});

// ---------- 8. body caps ----------

function chunked(text, size = 4096) {
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  return new ReadableStream({ pull(c) { if (i >= bytes.length) return c.close(); c.enqueue(bytes.slice(i, i + size)); i += size; } });
}

test('bodies are capped on the bytes read, without Content-Length, on /mcp and every OAuth POST', async () => {
  const env = newEnv();
  const big = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' + ' '.repeat(40000);
  let r = await call(env, '/mcp', { method: 'POST', duplex: 'half', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: chunked(big) });
  assert.equal(r.status, 413);
  // A small chunked body still works.
  r = await call(env, '/mcp', { method: 'POST', duplex: 'half', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: chunked(listBody.body, 8) });
  assert.equal(r.status, 200);
  r = await call(env, '/oauth/register', { method: 'POST', duplex: 'half', headers: { 'Content-Type': 'application/json' }, body: chunked(JSON.stringify({ redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', pad: 'p'.repeat(40000) })) });
  assert.equal(r.status, 413);
  for (const path of ['/oauth/token', '/oauth/revoke', '/oauth/authorize']) {
    r = await call(env, path, { method: 'POST', duplex: 'half', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: chunked('grant_type=x&pad=' + 'p'.repeat(20000)) });
    assert.equal(r.status, 413, path);
  }
});

// ---------- 9. rate limit key ----------

test('the per-token bucket is keyed on the whole secret, so a forged token id cannot spend it', async () => {
  const keys = [];
  const env = newEnv({ RL_TOKEN: { async limit({ key }) { keys.push(key); return { success: true }; } } });
  const forged = 'ioa_3f9c2a71b0de_' + 'g'.repeat(30);
  for (const t of [GOOD_TOKEN, GOOD_TOKEN, forged]) {
    const c = await mcp(env, '/mcp', t);
    await c.callTool({ name: 'get_account', arguments: {} });
    await c.close();
  }
  assert.equal(keys.length, 3);
  assert.equal(keys[0], keys[1], 'one bucket per token');
  assert.notEqual(keys[2], keys[0], 'a forged token with the same id gets its own bucket');
  for (const k of keys) assert.ok(!k.includes('3f9c2a71b0de'), k);
  // The OAuth token for the same ioa_ token shares the bucket.
  const { tokens } = await flow(env);
  const c = await mcp(env, '/mcp/oauth', tokens.access_token);
  await c.callTool({ name: 'get_account', arguments: {} });
  await c.close();
  assert.equal(keys[3], keys[0]);
});

// ---------- 10. CORS ----------

test('preflight and request agree on the Origin allowlist; no GET advertised; 405s carry Allow', async () => {
  const env = newEnv();
  const pre = (origin, path = '/mcp') => call(env, path, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } });
  let r = await pre('https://evil.example');
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
  assert.match(r.headers.get('Vary'), /Origin/);
  r = await call(env, '/mcp', { ...listBody, headers: { ...listBody.headers, Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
  for (const path of ['/mcp', '/mcp/oauth']) {
    r = await pre('https://www.indianopinion.org', path);
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'https://www.indianopinion.org');
    assert.match(r.headers.get('Vary'), /Origin/);
    assert.equal(r.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
  }
  r = await call(env, '/mcp', { ...listBody, headers: { ...listBody.headers, Origin: 'https://www.indianopinion.org' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'https://www.indianopinion.org');
  assert.match(r.headers.get('Vary'), /Origin/);
  assert.equal(r.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
  // No Origin (a non-browser client): served as before.
  assert.equal((await call(env, '/mcp', listBody)).status, 200);
  for (const [method, accept] of [['GET', 'text/event-stream'], ['GET', 'text/html'], ['DELETE', 'application/json'], ['PUT', 'application/json']]) {
    r = await call(env, '/mcp', { method, headers: { Accept: accept } });
    assert.equal(r.status, 405, `${method} ${accept}`);
    assert.equal(r.headers.get('Allow'), 'POST, OPTIONS', `${method} ${accept}`);
  }
  r = await call(env, '/oauth/authorize', { method: 'PUT' });
  assert.equal(r.status, 405);
  assert.equal(r.headers.get('Allow'), 'GET, POST');
  for (const p of ['/oauth/token', '/oauth/register', '/oauth/revoke', '/.well-known/oauth-authorization-server']) {
    r = await call(env, p, { method: p.startsWith('/.well') ? 'POST' : 'GET' });
    assert.equal(r.status, 405, p);
    assert.ok(r.headers.get('Allow'), p);
  }
});

// ---------- 11. routing ----------

test('/mcp/oauth/ is the OAuth endpoint; /mcp/v1 is a JSON 404 naming /mcp', async () => {
  const env = newEnv();
  let r = await call(env, '/mcp/oauth/', listBody);
  assert.equal(r.status, 401);
  assert.match(r.headers.get('WWW-Authenticate'), /resource_metadata="http:\/\/localhost\/\.well-known\/oauth-protected-resource\/mcp\/oauth"/);
  const { tokens } = await flow(env);
  assert.equal((await call(env, '/mcp/oauth/', withBearer(tokens.access_token))).status, 200);
  const realFetch = globalThis.fetch;
  let passed = null;
  globalThis.fetch = async (req) => { passed = req.url; return new Response('<html>origin 404</html>', { status: 404 }); };
  try {
    for (const p of ['/mcp/v1', '/mcp/v1/', '/mcp/v1/sse']) {
      r = await call(env, p, { method: 'GET' }, 'indianopinion.org');
      assert.equal(r.status, 404, p);
      assert.match(r.headers.get('Content-Type'), /application\/json/);
      const j = await r.json();
      assert.equal(j.mcp, 'https://indianopinion.org/mcp');
      assert.match(j.message, /https:\/\/indianopinion\.org\/mcp/);
    }
    assert.equal(passed, null, 'nothing went to the WordPress origin');
  } finally { globalThis.fetch = realFetch; }
});
