// Small formatting helpers shared by tools, resources and prompts. Text is
// compact Markdown for the model; the full record goes in structuredContent.

import { briefMeta, recordStances } from './client.js';

// The REST API's `next` rels, as the MCP tool that does the same step. One map for
// the "Next:" text line and for structuredContent.next (toolNext in tools.js), so
// the two cannot drift. A rel missing here is printed as "METHOD rel", which over
// MCP names nothing an agent can call (#13, #25).
export const REL_TO_TOOL = {
  start: 'signup_start', verify: 'signup_verify', me: 'get_account', account: 'get_account', preferences: 'update_preferences',
  topics: 'list_topics', follow: 'follow_topic', follow_suggestion: 'follow_topic', unfollow: 'unfollow_topic',
  digest: 'get_digest', breaking: 'list_breaking', articles: 'search_briefs',
  unsubscribe: 'unsubscribe', 'browser-link': 'create_browser_link',
};

export function nextLine(next) {
  if (!Array.isArray(next) || next.length === 0) return '';
  const names = [];
  for (const n of next) {
    if (!n || !n.rel) continue;
    const t = REL_TO_TOOL[n.rel] || `${n.method || 'GET'} ${n.rel}`;
    if (!names.includes(t)) names.push(t);
  }
  return names.length ? `\nNext: ${names.join(', ')}` : '';
}

// A full stop after one of these words does not end a sentence: "Rs. 95",
// "Mr. Modi", "No. 3". Matched case-insensitively against the word just
// before the stop; a single capital letter (an initial, "A. P. J.") too.
const ABBREV = /^(?:rs|re|inr|mr|mrs|ms|dr|prof|sr|jr|st|no|nos|vs|lt|col|gen|gov|govt|hon|maj|capt|sgt|insp|supt|inc|ltd|co|corp|pvt|approx|est|fig|vol|e\.g|i\.e|etc|u\.s|u\.k)$/i;

/**
 * Split text into sentences. A sentence ends at . ! or ? (with any closing
 * quotes or brackets) followed by whitespace or the end of the text, so never
 * inside a number ("95.10", "10,258.5"), and not after an abbreviation.
 * 17 October 2026: the old one-line regex, /[^.!?]+[.!?]+(\s|$)/g,
 * could not match a sentence that held a decimal point, so the match
 * restarted after the point and silently dropped everything before it:
 * "Rs 95.10 crore" came out as "10 crore".
 */
export function sentences(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const out = [];
  const re = /[.!?]+["'’”)\]]*(?=\s|$)/g;
  let start = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    const end = m.index + m[0].length;
    if (m[0].replace(/["'’”)\]]+$/, '') === '.') {
      const word = (s.slice(start, m.index).match(/(\S+)$/) || ['', ''])[1].replace(/^["'‘“(\[]+/, '');
      if (ABBREV.test(word) || /^[A-Z]$/.test(word)) continue;
    }
    out.push(s.slice(start, end).trim());
    start = end;
  }
  const rest = s.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/** First two sentences, at most about 400 characters. */
export function summary(text, max = 400) {
  if (!text) return '';
  let out = sentences(text).slice(0, 2).join(' ').trim();
  if (out.length > max) out = out.slice(0, max - 1).replace(/\s+\S*$/, '') + '...';
  return out;
}

export function framingCounts(stances) {
  const c = {};
  for (const s of stances || []) if (s && s.stance) c[s.stance] = (c[s.stance] || 0) + 1;
  return c;
}

export function framingText(counts) {
  const e = Object.entries(counts || {});
  return e.length ? e.map(([k, v]) => `${k} ${v}`).join(', ') : 'none recorded';
}

/** "1 outlet", "3 outlets", "? outlets". */
export function outletsText(n) {
  return `${n ?? '?'} outlet${n === 1 ? '' : 's'}`;
}

/**
 * The outlet count and the framing tally, labelled so they cannot be read as one number (#26).
 * Corroboration counts the independent outlets that reported the story; the tally counts every
 * source with a framing label, which can include an outlet that is not counted as independent.
 * "corroboration: 2 outlets | framing across 3 sources: ...". The count is shown as given.
 */
export function corroborationText(outletsCount) {
  return `corroboration: ${outletsText(outletsCount)}`;
}

export function countsText(outletsCount, framing) {
  const n = Object.values(framing || {}).reduce((a, v) => a + (Number(v) || 0), 0);
  return `${corroborationText(outletsCount)} | ${n ? `framing across ${n} source${n === 1 ? '' : 's'}: ${framingText(framing)}` : 'framing: none recorded'}`;
}

/** A brief record from /io/v1/brief or /briefs, reduced for a list. `change` is "new" or "updated" when asked for. */
export function compactBrief(b, api, change) {
  const id = b.id ?? b.post_id;
  const m = briefMeta(b);
  const out = {
    post_id: id,
    title: typeof b.title === 'string' ? b.title : '(untitled)',
    url: b.url,
    md_url: b.md || b.md_url || null,
    json_url: b.json_url || `${api}/brief/${id}`,
    published: b.published || null,
    modified: m.modified,
    updated: m.updated,
    updated_after_publish: m.updated_after_publish,
    category: b.section || b.category || null,
    outlets_count: b.corroboration ?? b.outlets_count ?? m.outlet_count,
    importance: m.importance,
    cluster_id: m.cluster_id,
    framing: b.framing_labels || (b.framing && typeof b.framing === 'object' && !Array.isArray(b.framing) ? b.framing : framingCounts(recordStances(b))),
    summary: b.summary || summary(b.brief),
  };
  if (change !== undefined) out.change = change;
  return out;
}

/** One source as a list line: the outlet, then its headline and link when the API gives them (#27). */
export function sourceLine(s, label = (o) => o) {
  const src = s && typeof s === 'object' ? s : {};
  const outlet = src.outlet ? label(src.outlet) : 'unnamed outlet';
  return `- ${outlet}${src.headline ? `: ${src.headline}` : ''}${src.url ? ` <${src.url}>` : ''}`;
}

/** "published T" plus "updated T" when the brief had a real update after publication (never `modified`). */
export function timesText(b) {
  const parts = [b.published ? `published ${b.published}` : ''];
  if (b.updated) parts.push(`updated ${b.updated}`);
  else if (b.updated_after_publish) parts.push('updated after publication');
  return parts.filter(Boolean).join(', ');
}

export function briefListText(items, header) {
  const lines = [header];
  items.forEach((b, i) => {
    const flag = b.change ? `[${b.change}] ` : '';
    lines.push(`\n${i + 1}. ${flag}${b.title}`);
    const extra = [
      b.importance !== null && b.importance !== undefined ? `importance: ${b.importance}` : '',
      b.cluster_id ? `story: ${b.cluster_id}` : '',
    ].filter(Boolean).map((x) => ` | ${x}`).join('');
    lines.push(`${b.category || 'Uncategorised'} | ${timesText(b)} | ${countsText(b.outlets_count, b.framing)}${extra}`);
    lines.push(`url: ${b.url}  md_url: ${b.md_url || 'n/a'}  json_url: ${b.json_url}`);
    if (b.summary) lines.push(`summary: ${b.summary}`);
  });
  return lines.join('\n');
}

export function b64urlEncode(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(str) {
  try {
    const b = str.replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(b);
    const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    // fatal: bytes that are not valid UTF-8 throw (so the cursor is refused), as decodeURIComponent did.
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

// What get_today's count means when the origin counts the whole story (IndianOpinion/mcp #50).
export const TODAY_STORY_BASIS = 'Counts: "outlets on the story" is every outlet that reported the story when the list was built (background and dropped reports included), and the section is the story\'s. It is not the corroboration count: get_brief gives the brief\'s verified corroboration count and its own section, which can be lower or different. Cite get_brief\'s count for a brief.';

/**
 * The outlet count of one Today item, worded for its basis. "brief" is the brief's verified count
 * and is labelled as get_brief labels it ("corroboration: N outlets", #26); "story" (also an item
 * without a basis, as an origin without io_today_brief_counts sends it) is the whole story's count
 * and is never called corroboration.
 */
export function todayCount(s) {
  const n = s.outlets_count;
  const basis = s.outlet_count_basis ?? 'story';
  if (basis === 'brief') {
    const story = s.story_outlet_count !== undefined && s.story_outlet_count !== null && s.story_outlet_count !== n ? ` (${outletsText(s.story_outlet_count)} on the story)` : '';
    return `${corroborationText(n)}${story}`;
  }
  if (basis === 'story') return `${outletsText(n)} on the story`;
  return `${outletsText(n)} (counted by ${String(basis).slice(0, 40)})`;
}

/** The ranked Today list (normToday shape) as Markdown, for get_today. */
export function todayMarkdown(t, items) {
  const list = items || t.items;
  const lines = [`# Today in India${t.date_label || t.date ? `, ${t.date_label || t.date}` : ''}: ranked by Indian Opinion`];
  if (t.updated) lines.push(`ranking built: ${t.updated}`);
  if (list.some((s) => s.outlet_count_basis !== 'brief')) lines.push(TODAY_STORY_BASIS);
  if (t.lead) lines.push('', `Lead: ${t.lead}`);
  list.forEach((s) => {
    lines.push('', `${s.rank}. ${s.tier ? `[${s.tier}] ` : ''}${s.title}`);
    const framing = s.stance_counts && Object.keys(s.stance_counts).length ? framingText(s.stance_counts) : (s.stance_summary || 'no framing summary (one outlet, or none recorded)');
    lines.push(`${s.category || 'Uncategorised'} | ${todayCount(s)} | framing: ${framing}`);
    lines.push(`url: ${s.url || 'n/a'}  md_url: ${s.md_url || 'n/a'}${s.post_id ? `  get_brief id: ${s.post_id}` : ''}`);
    if (s.summary) lines.push(`summary: ${s.summary}`);
  });
  if (t.closing_thought) lines.push('', `Closing thought: ${t.closing_thought}`);
  if (t.web_url) lines.push('', `web: ${t.web_url}${t.md_url ? `  md: ${t.md_url}` : ''}`);
  return lines.join('\n');
}

/** The digest document as Markdown (used by get_digest and the digest resource). */
export function digestMarkdown(d, items) {
  const lines = [`# Indian Opinion digest ${d.date}`, '', d.lead ? `Lead: ${d.lead}` : '', `stories: ${(d.stories || []).length}`, `web: ${d.web_url || ''}`];
  (items || d.stories || []).forEach((s, i) => {
    lines.push('', `${i + 1}. ${s.title}`);
    lines.push(`category: ${s.category || ''} | ${countsText(s.outlets_count, s.framing_labels)}`);
    lines.push(`url: ${s.url}  md_url: ${s.md_url || ''}`);
    if (s.summary) lines.push(`summary: ${s.summary}`);
  });
  return lines.filter((l) => l !== null).join('\n');
}
