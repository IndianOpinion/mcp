// Helpers for the /mcp transport (src/index.js): request and answer shapes that the
// SDK handler leaves to the server.

// The 2025 handshake (initialize, then requests without per-request _meta) answers a request as
// one SSE event, and the SDK refuses a POST whose Accept lacks either type with a bare 406. The
// status and JSON-RPC shape stay as they are; the message says exactly what to send.
export const ACCEPT_HELP = 'Not Acceptable: send the header "Accept: application/json, text/event-stream" (both types) with every POST; the answer to a request is one SSE event, "data: {...}". A client that speaks MCP 2026-07-28 (header MCP-Protocol-Version: 2026-07-28 and the per-request _meta) gets plain JSON instead.';

// ---------------------------------------------------------------------------
// JSON-RPC batches (IndianOpinion/mcp #45). Protocol revision 2025-03-26 required a server to
// accept a batch; 2025-06-18 removed batching, and later revisions do not have it. A request says
// its revision in the MCP-Protocol-Version header, and a request without that header is read as
// 2025-03-26, as the spec tells a server to do (2025-03-26 clients never send the header). So a
// batch is refused only when the header names a later revision; a 2025-03-26 client keeps
// working. A batch holding initialize is refused under every revision (2025-03-26 forbids it).
// ---------------------------------------------------------------------------

export const BATCH_REVISION = '2025-03-26';
const REVISION_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The parsed JSON body, or undefined when it is not JSON. */
export function parseBody(text) {
  if (!text || !String(text).trim()) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

/** The refusal message for a batch body under protocol header `pv`, or null to let it through. */
export function batchRefusal(body, pv) {
  if (!Array.isArray(body)) return null;
  if (body.some((m) => m && typeof m === 'object' && m.method === 'initialize')) {
    return 'Invalid Request: initialize must be sent on its own, not inside a JSON-RPC batch. Send one JSON-RPC message per POST.';
  }
  if (pv === null || pv === undefined || pv === '' || pv === BATCH_REVISION) return null;
  const named = REVISION_RE.test(pv) ? `protocol revision ${pv}` : 'the protocol revision in your MCP-Protocol-Version header';
  return `Invalid Request: JSON-RPC batching is not part of ${named} (MCP removed it in 2025-06-18; only 2025-03-26 had it). Send one JSON-RPC message per POST.`;
}

// ---------------------------------------------------------------------------
// Invalid params (IndianOpinion/mcp #44). The SDK answers a request whose params fail its own
// request schema (initialize without protocolVersion, a prompt argument that is not a string,
// resources/read without uri) with -32603 Internal error and the pretty-printed Zod issue list as
// the message, and some -32602 answers end in the same list ("Invalid tools/call request: [...]").
// Each is rewritten to -32602 Invalid params with one short line per issue. The answer is one
// JSON object or SSE events ("data: {...}"); anything else is returned unchanged.
// ---------------------------------------------------------------------------

function zodIssues(text) {
  let issues;
  try { issues = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(issues) || !issues.length) return null;
  if (!issues.every((i) => i && typeof i === 'object' && Array.isArray(i.path) && typeof i.message === 'string')) return null;
  return issues;
}

function shortIssues(issues) {
  const parts = issues.slice(0, 5).map((i) => `${i.path.map(String).join('.') || '(params)'}: ${i.message}`.slice(0, 160));
  return parts.join('; ') + (issues.length > 5 ? `; and ${issues.length - 5} more` : '');
}

/** One JSON-RPC message with a Zod dump as its error, rewritten; null when it is not one. */
export function fixMessage(o) {
  if (!o || typeof o !== 'object' || !o.error || typeof o.error.message !== 'string') return null;
  const { code, message } = o.error;
  if (code === -32603) {
    const issues = zodIssues(message);
    if (!issues) return null;
    return { ...o, error: { code: -32602, message: `Invalid params: ${shortIssues(issues)}.` } };
  }
  if (code === -32602) {
    const at = message.indexOf(': [');
    if (at < 0) return null;
    const issues = zodIssues(message.slice(at + 2));
    if (!issues) return null;
    return { ...o, error: { ...o.error, message: `${message.slice(0, at)}: ${shortIssues(issues)}.` } };
  }
  return null;
}

/** The answer body with every such error rewritten. */
export function fixInvalidParams(raw) {
  const text = String(raw);
  if (!text.includes('-3260')) return text;
  const one = parseBody(text);
  if (one !== undefined) {
    if (Array.isArray(one)) {
      const fixed = one.map((m) => fixMessage(m) || m);
      return fixed.some((m, i) => m !== one[i]) ? JSON.stringify(fixed) : text;
    }
    const f = fixMessage(one);
    return f ? JSON.stringify(f) : text;
  }
  return text.split('\n').map((line) => {
    if (!line.startsWith('data:')) return line;
    const o = parseBody(line.slice(5));
    const f = o === undefined ? null : fixMessage(o);
    return f ? `data: ${JSON.stringify(f)}` : line;
  }).join('\n');
}

/** The first JSON-RPC error { code, message } in an answer body, or null. */
export function firstError(text) {
  const t = String(text || '');
  const candidates = [t, ...t.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5))];
  for (const c of candidates) {
    const o = parseBody(c);
    const list = Array.isArray(o) ? o : [o];
    for (const m of list) if (m && typeof m === 'object' && m.error && typeof m.error === 'object') return m.error;
  }
  return null;
}

// ---------------------------------------------------------------------------
// One log line per 400 on /mcp (IndianOpinion/mcp #48), with the request's shape and nothing a
// caller wrote: the method only when it is an MCP method name (else "other"), the protocol header
// only when it looks like a revision, media types without parameters, Accept and Authorization as
// classes (never the credential), the body as a class (never its content), the User-Agent product
// token, and the reason as a fixed class of the error message (the message itself can repeat
// caller input). No IP: the request log already has it.
// ---------------------------------------------------------------------------

const MCP_METHODS_KNOWN = new Set([
  'initialize', 'ping', 'server/discover', 'tools/list', 'tools/call', 'prompts/list', 'prompts/get', 'resources/list', 'resources/read',
  'resources/templates/list', 'resources/subscribe', 'resources/unsubscribe', 'completion/complete', 'logging/setLevel', 'subscriptions/listen',
  'tasks/get', 'tasks/list', 'tasks/result', 'tasks/cancel', 'notifications/initialized', 'notifications/cancelled', 'notifications/progress',
  'notifications/roots/list_changed', 'notifications/message',
]);

const REASONS = [
  [/batch/i, 'batch'],
  [/per-request envelope|_meta/i, 'missing_envelope'],
  [/headers? and body disagree|Mcp-Method|Mcp-Name/i, 'header_body_mismatch'],
  [/protocol ?version|protocol revision|unsupported/i, 'protocol_version'],
  [/session/i, 'session'],
  [/parse error|not valid JSON|invalid JSON/i, 'parse_error'],
  [/initiali[sz]/i, 'initialize'],
  [/invalid request/i, 'invalid_request'],
  [/invalid params/i, 'invalid_params'],
];

export function reasonClass(message) {
  const m = String(message || '');
  if (!m) return 'none';
  for (const [re, k] of REASONS) if (re.test(m)) return k;
  return 'other';
}

function methodClass(m) {
  if (m === undefined) return 'none';
  return typeof m === 'string' && MCP_METHODS_KNOWN.has(m) ? m : 'other';
}

/** The log record for a 400 on /mcp: request shape only. */
export function shape400(request, body, error) {
  const h = (k) => request.headers.get(k);
  const pv = h('MCP-Protocol-Version');
  const media = (v) => { if (!v) return 'none'; const t = v.split(';')[0].trim().toLowerCase(); return /^[a-z0-9.+-]{1,40}\/[a-z0-9.+-]{1,60}$/.test(t) ? t : 'other'; };
  const accept = (h('Accept') || '').toLowerCase();
  const auth = h('Authorization');
  let bodyClass; let method; let hasMeta = false;
  if (body === undefined) bodyClass = 'not_json';
  else if (Array.isArray(body)) { bodyClass = `array:${body.length}`; method = body.length && body[0] && typeof body[0] === 'object' ? body[0].method : undefined; }
  else if (body && typeof body === 'object') { bodyClass = 'object'; method = body.method; hasMeta = !!(body.params && typeof body.params === 'object' && '_meta' in body.params); }
  else bodyClass = `json_${body === null ? 'null' : typeof body}`;
  const mh = h('Mcp-Method');
  const ua = (h('User-Agent') || '').split(/\s/)[0].replace(/[^A-Za-z0-9._/-]/g, '').slice(0, 40);
  return {
    t: 'mcp_400',
    method: methodClass(method),
    batch: Array.isArray(body) || undefined,
    pv: pv === null ? 'none' : (REVISION_RE.test(pv) ? pv : 'other'),
    mcp_method_header: mh === null ? 'none' : methodClass(mh),
    has_meta: hasMeta,
    accept: [accept.includes('application/json') && 'json', accept.includes('text/event-stream') && 'sse', accept.includes('*/*') && 'any'].filter(Boolean).join('+') || 'none',
    ct: media(h('Content-Type')),
    body: bodyClass,
    auth: auth === null ? 'none' : (/^\s*bearer\s/i.test(auth) ? 'bearer' : 'other'),
    session: request.headers.has('Mcp-Session-Id'),
    ua: ua || 'none',
    code: error && Number.isInteger(error.code) ? error.code : null,
    reason: reasonClass(error && error.message),
  };
}
