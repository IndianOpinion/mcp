// REST client for the Indian Opinion API. The Worker is a thin adapter: every
// tool is one or two calls here, with the caller's own bearer token.

import { VERSION } from './version.js';

export class ApiError extends Error {
  constructor(status, body, retryAfter) {
    super((body && body.message) || `HTTP ${status}`);
    this.status = status;
    this.body = body || {};
    this.code = this.body.error || this.body.code || (status ? `http_${status}` : 'network');
    // The WordPress-shape `code` beside `error` (io_param_disabled, io_bad_cursor, io_today_off, ...).
    this.apiCode = typeof this.body.code === 'string' ? this.body.code : null;
    this.retryAfter = retryAfter ?? this.body.retry_after;
  }
}

/**
 * Optional hook for extra request headers on calls to the origin. The
 * production deployment uses it to attest the caller's address to the origin's
 * per-IP limits; that attestation is not part of the public source. Without
 * it, the origin sees the Worker's egress address.
 */
async function originHeaders(env, ctx) {
  return typeof env.__originHeaders === 'function' ? (await env.__originHeaders(ctx)) || {} : {};
}

export function makeClient(env, { token, clientIp } = {}) {
  const api = (env.IO_API || 'https://indianopinion.org/wp-json/io/v1').replace(/\/+$/, '');
  const fetchImpl = env.__fetch || fetch;

  async function call(method, path, { query, body, auth = false } = {}) {
    const url = new URL(api + path);
    if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    const headers = {
      Accept: 'application/json',
      'User-Agent': `io-mcp/${VERSION} (+https://indianopinion.org/agents/)`,
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth && token) headers.Authorization = `Bearer ${token}`;
    Object.assign(headers, await originHeaders(env, { clientIp, method, url }));
    let res;
    try {
      res = await fetchImpl(url.toString(), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    } catch (e) {
      // The runtime's own message (which can name hosts and internals) goes to the log, not the caller.
      console.log(JSON.stringify({ t: 'upstream_network', path: url.pathname, message: String(e && e.message).slice(0, 200) }));
      throw new ApiError(0, { error: 'network', message: 'Could not reach the Indian Opinion API.' });
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok || (data && data.ok === false)) {
      const ra = res.headers.get('Retry-After');
      throw new ApiError(res.status, data || { message: `HTTP ${res.status} from the API.` }, ra ? Number(ra) : undefined);
    }
    if (data === null) throw new ApiError(res.status, { error: 'bad_response', message: 'The API answered with something that is not JSON.' });
    return data;
  }

  /** Public page fetch on the site itself (used to turn an article URL into its id). */
  async function page(url) {
    const res = await fetchImpl(url, { headers: { Accept: 'text/html', 'User-Agent': `io-mcp/${VERSION} (+https://indianopinion.org/agents/)` }, redirect: 'follow' });
    if (!res.ok) throw new ApiError(res.status, { error: 'not_found', message: `That page answered HTTP ${res.status}.` });
    // A redirect that left the site is not read (the id is only ever taken from the site's own page).
    let host = null;
    try { host = res.url ? new URL(res.url).host : null; } catch { host = null; }
    if (host && host !== new URL(url).host) throw new ApiError(404, { error: 'not_found', message: 'That page redirects to another site.' });
    return res.text();
  }

  return { call, page, api };
}

// ---------------------------------------------------------------------------
// Upstream mapping (0.3.0). Every REST parameter and field name the 0.3.0 tools
// rely on is named here, so a rename on the origin is a change in this block
// only. The contract is io-core seo-ai.php of 3 December 2026 (GET /today; /briefs
// sort, view, updated_since, cluster_id, min_outlets; record fields importance,
// updated, sources[].outlet_name). Each reader tolerates a missing field (an
// origin from before that answers without them, and without /today) and never throws.
// ---------------------------------------------------------------------------

export const UPSTREAM = {
  todayPath: '/today',
  briefsPath: '/briefs',
  // Tool argument -> /briefs query parameter.
  briefsParams: {
    q: 'q', category: 'category', since: 'since', until: 'until', cursor: 'cursor', limit: 'limit',
    sort: 'sort', updated_since: 'updated_since', cluster_id: 'cluster_id', min_outlets: 'min_outlets', view: 'view',
  },
  compactView: 'compact',
  sorts: ['relevance', 'newest', 'oldest', 'importance', 'updated'],
  // The largest cluster_id the route accepts (1 to 10 digits).
  clusterMax: 9999999999,
  // 400 and 503 `code` values with their own handling.
  paramDisabled: 'io_param_disabled',
  badCursor: 'io_bad_cursor',
  // An unknown category, when the origin checks it (option io_briefs_category_strict): 400 with allowed[].
  unknownCategory: 'io_unknown_category',
  todayOff: 'io_today_off',
  todayUnavailable: 'io_today_unavailable',
  // until at or before since, when the origin checks it (option io_briefs_window_check): 400 on field until.
  invalidWindow: 'io_invalid_window',
  // A query parameter the route does not take (option io_rest_unknown_params=enforce): 400 naming the
  // field, with the accepted names in allowed. /today and /brief/{id} take none.
  unknownParam: 'io_unknown_param',
  // The query parameter names /briefs accepts under that option (io-core 85-io-reader-fixes.php
  // io_rf_rest_accepted). Every value of briefsParams must be one of them.
  briefsAccepted: ['q', 'category', 'since', 'until', 'updated_since', 'sort', 'view', 'cluster_id',
    'min_outlets', 'min_importance', 'limit', 'per_page', 'page', 'cursor'],
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const toNum = (v) => (isNum(v) ? v : (typeof v === 'string' && /^\d{1,15}(\.\d+)?$/.test(v) ? Number(v) : null));
const toStr = (v) => (typeof v === 'string' && v.trim() ? v : null);
const time = (v) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isNaN(t) ? null : t; };
const has = (b, k) => !!b && typeof b === 'object' && Object.prototype.hasOwnProperty.call(b, k);

/** /briefs query for the tool arguments `a` (undefined values are dropped by call()). */
export function briefsQuery(a) {
  const P = UPSTREAM.briefsParams;
  const q = {};
  for (const k of Object.keys(P)) if (a[k] !== undefined && a[k] !== null && a[k] !== '') q[P[k]] = a[k];
  return q;
}

/** Outlet domain -> display name, from sources[].outlet_name (the only place the origin sends it). */
export function outletNames(b) {
  const m = {};
  for (const s of [...(Array.isArray(b && b.sources) ? b.sources : []), ...(Array.isArray(b && b.stances) ? b.stances : [])]) {
    if (s && toStr(s.outlet) && toStr(s.outlet_name) && !m[s.outlet]) m[s.outlet] = s.outlet_name;
  }
  return m;
}

/** "The Hindu (thehindu.com)" when a display name is known, else the domain. */
export function outletLabel(domain, names) {
  const n = names && names[domain];
  return n && n !== domain ? `${n} (${domain})` : String(domain || '');
}

/**
 * The stances of a brief record, [{outlet, stance, note?}]. A full record carries stances[]
 * (one per outlet, with a note); a compact record has no stances, and each sources[] entry
 * carries its outlet's stance (or null) instead.
 */
export function recordStances(b) {
  if (Array.isArray(b && b.stances)) return b.stances;
  if (Array.isArray(b && b.sources)) return b.sources.filter((s) => s && toStr(s.stance)).map((s) => ({ outlet: s.outlet, stance: s.stance }));
  return [];
}

/**
 * The 0.3.0 fields of a brief record, read tolerantly:
 *   importance             0 to 100, null when the origin does not send it (or has it switched off)
 *   modified               ISO time or null: moves on every save, so it is never shown as the update time
 *   updated                the last real content update (ISO), null when there was none. The origin's
 *                          `updated` field; an origin without it gives modified, but only when its
 *                          updated_after_publish flag says there was an update
 *   updated_after_publish  the origin's flag, else whether `updated` is set
 *   cluster_id             number or null
 *   outlet_count           outlet_count, else corroboration, else the number of sources
 */
export function briefMeta(b) {
  const flag = b && typeof b.updated_after_publish === 'boolean' ? b.updated_after_publish : null;
  let updated;
  if (has(b, 'updated')) updated = toStr(b.updated);
  else updated = flag === true ? toStr(b.modified) : null;
  const uap = flag === true || updated !== null ? true : flag;
  return {
    importance: toNum(b && b.importance),
    modified: toStr(b && b.modified),
    updated,
    updated_after_publish: uap,
    cluster_id: toNum(b && b.cluster_id),
    outlet_count: toNum(b && b.outlet_count) ?? toNum(b && b.corroboration) ?? (Array.isArray(b && b.sources) ? b.sources.length : null),
  };
}

/**
 * Is a brief changed after time `t` (ms), and is that a new brief or an update? null when it is
 * neither. The origin answers updated_since on max(published, updated); an origin without the
 * `updated` field is read on modified, the closest it has.
 */
export function changeSince(b, t) {
  const pub = time(b && b.published);
  if (pub !== null && pub > t) return 'new';
  const upd = has(b, 'updated') ? time(b.updated) : time(b && b.modified);
  if (upd !== null && upd > t) return 'updated';
  return null;
}

/**
 * GET /today (200), normalised:
 *   { ok, date, date_label, timezone, updated, lead, closing_thought, count,
 *     items: [ { rank, tier, title, summary, section, outlet_count, stance_summary|null,
 *               brief_id, brief_title, url, md, json,
 *               outlet_count_basis?, story_outlet_count?, stance_counts? } ], web, md, permalink|null, license }
 * outlet_count_basis, story_outlet_count and stance_counts come with the origin option
 * io_today_brief_counts; without them outlet_count is the story's count (basis "story").
 * stance_summary is a line of text or null (the page prints it only for two or more outlets).
 * A missing rank is the position in the list; the origin's ranks may skip numbers (an item
 * whose brief was unpublished is left out and the others keep their rank).
 */
export function normToday(d) {
  const raw = d && Array.isArray(d.items) ? d.items : [];
  const items = raw.filter((x) => x && typeof x === 'object').map((x, i) => ({
    rank: toNum(x.rank) ?? i + 1,
    tier: toStr(x.tier),
    post_id: toNum(x.brief_id) ?? toNum(x.id) ?? toNum(x.post_id),
    title: toStr(x.title) || toStr(x.brief_title) || '(untitled)',
    brief_title: toStr(x.brief_title),
    summary: toStr(x.summary) || '',
    category: toStr(x.section),
    outlets_count: toNum(x.outlet_count),
    // What outlet_count counts. An origin without the field sends the whole story's outlets (every
    // outlet with a stance row for the cluster), so that is "story"; with io_today_brief_counts on
    // it sends "brief" (the brief's verified corroboration count, as GET /brief/{id}).
    outlet_count_basis: toStr(x.outlet_count_basis) || 'story',
    ...(has(x, 'story_outlet_count') ? { story_outlet_count: toNum(x.story_outlet_count) } : {}),
    ...(x.stance_counts && typeof x.stance_counts === 'object' && !Array.isArray(x.stance_counts)
      ? { stance_counts: Object.fromEntries(Object.entries(x.stance_counts).filter(([k, v]) => toStr(k) && isNum(v))) } : {}),
    stance_summary: toStr(x.stance_summary),
    url: toStr(x.url),
    md_url: toStr(x.md),
    json_url: toStr(x.json),
  }));
  items.sort((a, b) => a.rank - b.rank);
  return {
    date: toStr(d && d.date),
    date_label: toStr(d && d.date_label),
    updated: toStr(d && d.updated),
    lead: toStr(d && d.lead),
    closing_thought: toStr(d && d.closing_thought),
    web_url: toStr(d && d.web),
    md_url: toStr(d && d.md),
    permalink: toStr(d && d.permalink),
    license: toStr(d && d.license),
    items,
  };
}
