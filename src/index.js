// io-mcp: the Indian Opinion MCP server and agent discovery files.
//
// Routes (apex, zone indianopinion.org):
//   /mcp                     MCP, Streamable HTTP, 2026-07-28 stateless plus the legacy handshake
//   /mcp/oauth               the same server with OAuth required (the URL for ChatGPT and claude.ai connectors)
//   /mcp/v1                  a JSON 404 that names /mcp (registries probe it)
//   /.well-known/oauth-*, /oauth/*  OAuth 2.1 authorization server (src/oauth.js)
//   /.well-known/mcp/server-card.json, /.well-known/mcp-server-card, /.well-known/mcp.json  server card (draft)
//   /agents.txt              agents.txt (draft)
//   /agents/openapi.json     OpenAPI 3.1 of the REST API (static asset)
//   /agents/cli/*            CLI tarballs, io.sh, SKILL.md (static assets)
//   /agents/skill/SKILL.md   the skill file (static asset)
// Anything else that reaches this Worker through a route (for example a post
// slug starting with "mcp") goes on to the WordPress origin unchanged.
//
// This Worker holds no application logic: tools forward to the REST API
// (env.IO_API) with the caller's own bearer token.
//
// The default export is this module's only export. The Workers runtime reads every
// named export of the entry module as an entrypoint and will not start if one is a
// plain value, so the server lives in src/server.js and the transport helpers in
// src/transport.js (test/entry-exports.test.mjs checks this).

import { createMcpHandler } from 'agents/mcp/server';
import { localhostAllowedHostnames } from '@modelcontextprotocol/server';
import { resolveAuth, invalidTokenResponse, authRequiredResponse } from './auth.js';
import { handleOAuth, capBody, OAUTH_MCP_PATH } from './oauth.js';
import { buildServer } from './server.js';
import { ACCEPT_HELP, parseBody, batchRefusal, fixInvalidParams, firstError, shape400 } from './transport.js';
import { serverCard, agentsTxt, cliIndex, SERVER_CARD_PATHS } from './discovery.js';
import { VERSION, DOCS } from './version.js';

// CORS for the discovery files and static assets: public documents, any origin may read them.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Expose-Headers': 'WWW-Authenticate',
  'Access-Control-Max-Age': '86400',
  'X-Content-Type-Options': 'nosniff',
};
const MAX_BODY = 16 * 1024;
// The MCP endpoint answers POST only (the transport is stateless: GET /mcp, the SSE stream, is 405).
const MCP_METHODS = 'POST, OPTIONS';

// Browser origins that may call the MCP endpoint. This is a guard against DNS rebinding and
// against a web page driving a local or signed-in client, so preflight and the real request apply
// the same list: an origin outside it gets no CORS grant at preflight and a 403 on the request.
// A request without Origin (every non-browser client) is not affected.
function mcpOrigins(url) {
  const allowed = ['indianopinion.org', 'www.indianopinion.org', ...localhostAllowedHostnames()];
  if (url.hostname.endsWith('.workers.dev')) allowed.push(url.hostname);
  return { hosts: allowed, origins: [...allowed, 'claude.ai', 'chatgpt.com', 'chat.openai.com'] };
}
function originAllowed(origin, list) {
  if (origin === null || origin === '') return true;
  try {
    const u = new URL(origin);
    return (u.protocol === 'https:' || u.protocol === 'http:') && list.includes(u.hostname);
  } catch { return false; }
}
/** CORS headers for one MCP response: the caller's origin reflected when it is allowed, never '*'. */
function mcpCors(origin, ok) {
  const h = {
    'Access-Control-Allow-Headers': CORS['Access-Control-Allow-Headers'],
    'Access-Control-Allow-Methods': MCP_METHODS,
    'Access-Control-Expose-Headers': 'WWW-Authenticate',
    'Access-Control-Max-Age': '86400',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Origin',
  };
  if (origin && ok) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

function text(body, status = 200, type = 'text/plain; charset=utf-8', extra = {}) {
  return new Response(body, { status, headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=300', ...CORS, ...extra } });
}

function jsonRpcError(status, code, message, headers = {}) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } }), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
}

async function serveMcp(request, env, ctx) {
  const url = new URL(request.url);
  const clientIp = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
  const { hosts, origins } = mcpOrigins(url);
  const origin = request.headers.get('Origin');
  const okOrigin = originAllowed(origin, origins);
  const cors = mcpCors(origin, okOrigin);
  if (request.method === 'OPTIONS') {
    // Preflight agrees with the request: no grant for an origin the request would refuse.
    return new Response(null, { status: okOrigin ? 204 : 403, headers: cors });
  }
  if (!okOrigin) return jsonRpcError(403, -32000, `Invalid Origin: browser pages on that origin may not call this server.`, cors);
  if (request.method !== 'POST') {
    const help = `This is the Indian Opinion MCP server (Streamable HTTP). Point an MCP client at ${url.origin}/mcp; POST JSON-RPC here.\nGuide: ${DOCS}\n`;
    if (request.method === 'GET' && !(request.headers.get('Accept') || '').includes('text/event-stream')) {
      return new Response(help, { status: 405, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', Allow: MCP_METHODS, ...cors } });
    }
    // The transport is stateless: no SSE stream (GET), no session to DELETE.
    return jsonRpcError(405, -32000, `Method not allowed: POST JSON-RPC to ${url.origin}/mcp.`, { Allow: MCP_METHODS, ...cors });
  }
  if (env.RL_IP) {
    try {
      const r = await env.RL_IP.limit({ key: `ip:${clientIp}` });
      if (!r.success) return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Rate limited: 120 requests a minute per IP. Retry after 60 seconds.' } }), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '60', ...cors } });
    } catch { /* limiter outage: carry on */ }
  }
  // Cap the bytes actually read: Content-Length alone lets a chunked body of any size through.
  const capped = await capBody(request, MAX_BODY);
  if (!capped) return new Response('Request body too large (16 KB at most).\n', { status: 413, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...cors } });
  request = capped;
  const mcpPath = url.pathname;
  const logicalPath = mcpPath.replace(/\/+$/, '');   // /mcp/ is /mcp, /mcp/oauth/ is /mcp/oauth
  const auth = await resolveAuth(request, env);
  if (auth.kind === 'invalid') return invalidTokenResponse(auth.reason, cors, url.origin, logicalPath);
  if (auth.kind === 'none' && logicalPath === OAUTH_MCP_PATH) return authRequiredResponse(cors, url.origin, OAUTH_MCP_PATH);

  // The body (16 KB at most, already read) for the batch rule and the shape of a 400 log line.
  let body;
  try { body = parseBody(await request.clone().text()); } catch { body = undefined; }
  const refusal = batchRefusal(body, request.headers.get('MCP-Protocol-Version'));
  if (refusal) {
    const error = { code: -32600, message: refusal };
    console.log(JSON.stringify(shape400(request, body, error)));
    return jsonRpcError(400, error.code, error.message, cors);
  }

  const handler = createMcpHandler(() => buildServer(env, auth, clientIp), {
    route: mcpPath,
    allowedHostnames: hosts,
    allowedOriginHostnames: origins,
    corsOptions: { origin: '*', headers: CORS['Access-Control-Allow-Headers'], methods: MCP_METHODS, exposeHeaders: 'WWW-Authenticate', maxAge: 86400 },
    // A rejected request is logged by its fixed tag only: the SDK's message can repeat what the
    // caller sent (a method name, a header value). Other errors are the server's own.
    onerror: (e) => {
      const m = String(e && e.message);
      const tag = /^Rejected inbound request \(([a-z0-9-]{1,60})\)/.exec(m);
      console.log(JSON.stringify(tag ? { t: 'mcp_error', rejected: tag[1] } : { t: 'mcp_error', message: m.slice(0, 200) }));
    },
  });
  const res = await handler(request, env, ctx);
  if (res.status === 406 && request.method === 'POST') return notAcceptable(res, cors);
  const headers = withMcpCors(res.headers, cors, res.status);
  const type = (res.headers.get('Content-Type') || '').toLowerCase();
  if (!res.body || !(type.includes('json') || type.includes('event-stream'))) {
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
  // The answer to one request is one small message (the transport is stateless, and the stream
  // ends with it), so it is read whole: an SDK schema failure becomes -32602 with a short message
  // (IndianOpinion/mcp #44), and a 400 is logged with the request's shape (#48).
  const text = fixInvalidParams(await res.text());
  if (res.status === 400) console.log(JSON.stringify(shape400(request, body, firstError(text))));
  headers.delete('Content-Length');
  return new Response(text, { status: res.status, statusText: res.statusText, headers });
}

/** The handler's own CORS headers ('*') replaced by this request's. */
function withMcpCors(headers, cors, status) {
  const h = new Headers(headers);
  for (const k of [...h.keys()]) if (k.toLowerCase().startsWith('access-control-')) h.delete(k);
  for (const [k, v] of Object.entries(cors)) h.set(k, v);
  h.set('Cache-Control', 'no-store');
  if (status === 405) h.set('Allow', MCP_METHODS);
  return h;
}

async function notAcceptable(res, cors) {
  let id = null;
  try { const j = await res.json(); if (j && j.id !== undefined) id = j.id; } catch { /* keep null */ }
  const h = withMcpCors(res.headers, cors, 406);
  h.set('Content-Type', 'application/json');
  h.delete('Content-Length');
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: ACCEPT_HELP } }), { status: 406, headers: h });
}

async function serveAsset(request, env, path) {
  if (!env.ASSETS) return text('Not found\n', 404);
  const res = await env.ASSETS.fetch(new Request(new URL(path, request.url), { method: 'GET' }));
  if (!res.ok) return text(`Not found. See ${DOCS}\n`, 404);
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) h.set(k, v);
  if (path.endsWith('.sh')) h.set('Content-Type', 'text/x-shellscript; charset=utf-8');
  if (path.endsWith('.md')) h.set('Content-Type', 'text/markdown; charset=utf-8');
  if (path.endsWith('SHA256SUMS')) h.set('Content-Type', 'text/plain; charset=utf-8');
  if (path.endsWith('.tgz')) h.set('Content-Type', 'application/gzip');
  if (path.endsWith('.json')) h.set('Content-Type', 'application/json; charset=utf-8');
  h.set('Cache-Control', /latest|SHA256SUMS|openapi|SKILL|io\.sh/.test(path) ? 'public, max-age=300' : 'public, max-age=86400');
  h.set('X-Content-Type-Options', 'nosniff');
  return new Response(request.method === 'HEAD' ? null : res.body, { status: 200, headers: h });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    const onApex = !(url.hostname.endsWith('.workers.dev') || localhostAllowedHostnames().includes(url.hostname));

    if (p === '/mcp' || p === '/mcp/' || p === OAUTH_MCP_PATH || p === OAUTH_MCP_PATH + '/') return serveMcp(request, env, ctx);
    // Registries probe /mcp/v1; without this it fell through to a WordPress HTML 404.
    if (p === '/mcp/v1' || p.startsWith('/mcp/v1/')) {
      const endpoint = onApex ? 'https://indianopinion.org/mcp' : `${url.origin}/mcp`;
      return new Response(JSON.stringify({ error: 'not_found', message: `No MCP endpoint here. The Indian Opinion MCP server is at ${endpoint} (Streamable HTTP; ${endpoint}/oauth for OAuth connectors).`, mcp: endpoint, docs: DOCS }) + '\n',
        { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...CORS } });
    }
    const oauth = await handleOAuth(request, env);
    if (oauth) return oauth;

    const isGet = request.method === 'GET' || request.method === 'HEAD';
    if (request.method === 'OPTIONS' && (SERVER_CARD_PATHS.includes(p) || p === '/agents.txt' || p.startsWith('/agents/'))) return new Response(null, { status: 204, headers: CORS });
    if (isGet && SERVER_CARD_PATHS.includes(p)) return text(JSON.stringify(serverCard(), null, 2) + '\n', 200, 'application/json; charset=utf-8');
    if (isGet && p === '/agents.txt') return text(agentsTxt());
    if (isGet && p === '/agents/openapi.json') return serveAsset(request, env, p);
    if (isGet && (p === '/agents/cli' || p === '/agents/cli/')) {
      let latest = { version: VERSION };
      try { const r = await env.ASSETS.fetch(new Request(new URL('/agents/cli/latest.json', request.url))); if (r.ok) latest = await r.json(); } catch { /* keep default */ }
      return text(cliIndex(latest));
    }
    if (isGet && /^\/agents\/(cli|skill)\/[A-Za-z0-9._-]+$/.test(p)) return serveAsset(request, env, p);
    if (isGet && p === '/agents/skill/' ) return serveAsset(request, env, '/agents/skill/SKILL.md');
    if (!onApex && isGet && (p === '/' || p === '/health')) {
      return text(JSON.stringify({ ok: true, name: 'io-mcp', version: VERSION, mcp: `${url.origin}/mcp`, docs: DOCS }) + '\n', 200, 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
    }
    // Not ours: on the apex hand it to the WordPress origin untouched; elsewhere 404.
    if (onApex) return fetch(request);
    return text(`Not found. MCP: ${url.origin}/mcp  Guide: ${DOCS}\n`, 404);
  },
};
