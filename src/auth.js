// The one place a request's credentials are read. Three answers: no
// credential (public tools only), an `ioa_` bearer token, which the Worker
// never validates itself (it forwards the token to the REST agent API, the only
// judge of whether it is live), and, since phase 2, an OAuth access token
// (`iot_...`) issued by src/oauth.js. An OAuth token resolves to the ioa_ token
// it was minted for, so tool code sees the same { kind: 'bearer' } either way.
//
// Scopes. Every OAuth access token stands for a full-scope ioa_ token, so the
// origin cannot tell a news:read grant from an account:write one: the Worker is
// the only place the granted scope can be enforced. TOOL_SCOPES and
// RESOURCE_SCOPES declare what each tool and resource needs; missingScope()
// is checked before any of them runs. A raw ioa_ token keeps full scope.

import { lookupAccessToken, challenge, sha256hex, validResource, SCOPES } from './oauth.js';

const IOA = /^ioa_([A-Za-z0-9]{6,64})_([A-Za-z0-9_-]{8,256})$/;
const IOT = /^iot_[A-Za-z0-9_-]{30,80}$/;

/** The scope each tool needs. null: needs none (sign-up works before any account exists). */
export const TOOL_SCOPES = {
  get_today: 'news:read',
  search_briefs: 'news:read',
  get_brief: 'news:read',
  get_story: 'news:read',
  signup_start: null,
  signup_verify: null,
  get_account: 'account:read',
  list_topics: 'account:read',
  get_digest: 'account:read',
  list_breaking: 'account:read',
  get_breaking_event: 'account:read',
  update_preferences: 'account:write',
  follow_topic: 'account:write',
  unfollow_topic: 'account:write',
  unsubscribe: 'account:write',
  create_browser_link: 'account:write',
  close_account: 'account:write',
};
/** The scope each resource needs, by registered resource name. */
export const RESOURCE_SCOPES = { about: null, brief: 'news:read', digest: 'account:read' };

/**
 * The scope `auth` lacks for `name` (a tool, or a resource with kind 'resource'), or null.
 * Only OAuth credentials are limited: no credential is handled by each tool's own token check,
 * and a raw ioa_ token has full scope. A name that is not declared needs account:write, so a new
 * tool that nobody classified fails closed.
 */
export function missingScope(auth, name, kind = 'tool') {
  if (!auth || auth.kind !== 'bearer' || auth.via !== 'oauth') return null;
  const table = kind === 'resource' ? RESOURCE_SCOPES : TOOL_SCOPES;
  const need = Object.prototype.hasOwnProperty.call(table, name) ? table[name] : 'account:write';
  if (!need) return null;
  return (auth.scopes || []).includes(need) ? null : need;
}

/** The message for a call refused for want of a scope. */
export function scopeMessage(name, need) {
  return `${name} needs the ${need} scope, which this connection was not granted. Reconnect the connector (remove it and add it again) and grant ${need}; ask for the scope "${SCOPES.join(' ')}" to use every tool.`;
}

/**
 * resolveAuth(request, env) -> one of
 *   { kind: 'none' }
 *   { kind: 'bearer', token, tokenId, scopes, via, rateKey }
 *       token is the raw ioa_ string; via 'token' or 'oauth'. tokenId is the public half of the
 *       ioa_ token: for via 'token' it is parsed from a string nobody has checked yet, so it is
 *       for logs only. rateKey is derived from the whole secret (see below).
 *   { kind: 'invalid', reason }                       a credential was sent but is not usable
 * Never log `token`. `tokenId` is the public half and is safe to log.
 *
 * rateKey: the per-token rate limit bucket is keyed on a hash of the full ioa_ secret, not on the
 * public token id. Keyed on the id, anyone could send "ioa_<someone's id>_garbage" and use up
 * that token's quota; keyed on the secret, only a holder of the token can charge its bucket. A
 * made-up token gets a bucket of its own, which costs nothing: the origin refuses it, and the
 * per-IP limit (RL_IP) still applies to every request. An OAuth token and the raw ioa_ token it
 * stands for share one bucket.
 */
export async function resolveAuth(request, env = {}) {
  const h = request.headers.get('Authorization');
  if (!h || !h.trim()) return { kind: 'none' };
  const m = h.trim().match(/^Bearer\s+(.+)$/i);
  if (!m) return { kind: 'invalid', reason: 'Authorization must be "Bearer ioa_..." or an OAuth access token.' };
  const token = m[1].trim();
  if (IOT.test(token)) {
    const rec = await lookupAccessToken(env, token);
    if (!rec) return { kind: 'invalid', reason: 'That OAuth access token is unknown, revoked or expired. Refresh it or connect again.' };
    // Audience (RFC 8707): a token bound to a resource must be presented to that server on the
    // same origin. A token minted without a resource (or by a release that did not record one)
    // has no binding to check.
    if (rec.resource && !validResource(new URL(request.url).origin, rec.resource)) {
      return { kind: 'invalid', reason: 'That OAuth access token was issued for another server.' };
    }
    // Records written before scopes were enforced always carry scope; if one does not, it was
    // granted the default, which is every scope.
    const scopes = rec.scope === undefined ? [...SCOPES] : String(rec.scope).split(' ').filter(Boolean);
    return { kind: 'bearer', token: rec.ioa, tokenId: rec.token_id, scopes, via: 'oauth', rateKey: await rateKeyFor(rec.ioa) };
  }
  const t = token.match(IOA);
  if (!t) return { kind: 'invalid', reason: 'That is not an Indian Opinion agent token (they start with ioa_).' };
  // Scopes are enforced by the REST API; phase 1 tokens carry the defaults.
  return { kind: 'bearer', token, tokenId: t[1], scopes: [...SCOPES], via: 'token', rateKey: await rateKeyFor(token) };
}

async function rateKeyFor(secret) {
  return (await sha256hex('rl|' + secret)).slice(0, 32);
}

/** 401 for a credential that is not usable. With an origin it carries the RFC 9728 resource_metadata. */
export function invalidTokenResponse(reason, cors, origin, mcpPath = '/mcp') {
  return new Response(JSON.stringify({
    jsonrpc: '2.0', id: null,
    error: { code: -32001, message: `${reason} Remove the header to use the public tools, or sign up at https://indianopinion.org/agents/.` },
  }), {
    status: 401,
    headers: {
      'Content-Type': 'application/json',
      'WWW-Authenticate': origin ? challenge(origin, mcpPath, 'invalid_token') : 'Bearer realm="indianopinion.org", error="invalid_token"',
      'Cache-Control': 'no-store',
      ...cors,
    },
  });
}

/** 401 for no credential on the OAuth endpoint: the challenge that starts a connector's OAuth flow. */
export function authRequiredResponse(cors, origin, mcpPath) {
  return new Response(JSON.stringify({
    jsonrpc: '2.0', id: null,
    error: { code: -32001, message: 'Sign in to use this endpoint (OAuth). For the public tools without an account use /mcp.' },
  }), {
    status: 401,
    headers: { 'Content-Type': 'application/json', 'WWW-Authenticate': challenge(origin, mcpPath), 'Cache-Control': 'no-store', ...cors },
  });
}
