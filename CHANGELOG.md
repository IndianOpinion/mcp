# Changelog

All notable changes to the Indian Opinion MCP server (the Worker at https://indianopinion.org/mcp).
`VERSION` in `src/version.js` is the version in `serverInfo`, the server card and the health
document; it is bumped with every deployable change. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.3.3] - 2026-12-21

Follows three REST changes of 21 December 2026, each behind an origin option: the follow answer says when
free text made a new topic (`io_agent_follow_new_topic`), `/briefs` refuses an empty or inverted window
(`io_briefs_window_check`), and `/briefs`, `/today` and `/brief/{id}` refuse unknown query parameters
(`io_rest_unknown_params`). Works the same against an origin with all three off. Still 17 tools.

### Added

- `follow_topic` passes through `new_topic` and `stories_7d` (both optional in its output schema) and says
  which case it was (#39): "No existing topic matched ..., so a new one was made" with the topic's stories
  in the last 7 days, a warning when there are none that alerts may never arrive, and how to undo it
  (`unfollow_topic` with the topic id; the subscription is removed, the topic itself stays). Following an
  existing topic says so, with its count. Without the fields the text is unchanged.
- OpenAPI: `new_topic` and `stories_7d` on the follow answer; `io_invalid_window` and `io_unknown_param`
  among the `/briefs` 400 codes; a 400 `io_unknown_param` on `/today` and `/brief/{id}`.

### Changed

- The `follow_topic` description and the `watch_topic` prompt tell the model to check `new_topic` and
  report it with `stories_7d`, and to follow a matching `list_topics` key rather than free text;
  `watch_topic` calls `list_topics` first.
- A REST 400 `io_invalid_window` or `io_unknown_param` is a tool error with the code in
  `_meta["org.indianopinion/error"]` and its own advice; an unknown parameter is reported as a fault on
  the server, since the tools' inputs are strict. The Worker sends `/briefs` only parameters the origin
  accepts, and none to `/today` or `/brief/{id}`; a test runs every public tool against a strict origin.
- The test stub can answer the follow fields (on by default, `followNewTopic: false` for the old shape)
  and refuse unknown parameters and an inverted window (`briefsStrict: true`).

## [0.3.2] - 2026-12-20

Scopes are now enforced, error results follow the 2025-06-18 rule on structured results, and the fixes
from the public repository's issues and from a source audit of December 2026 are in. Needs no REST change;
two new origin options (`io_briefs_category_strict`, `io_today_brief_counts`, both off by default) are
read when the origin sends what they add.

### Security

- OAuth scopes are enforced per tool and per resource. `news:read` covers `get_today`, `search_briefs`,
  `get_brief` and `get_story`; `account:read` covers `get_account`, `list_topics`, `get_digest`,
  `list_breaking`, `get_breaking_event` and the digest resource; `account:write` covers every tool that
  changes the account. A call outside the grant is refused with `insufficient_scope` naming the scope; a
  tool nobody classified needs `account:write`. `signup_start` and `signup_verify` need none, and a raw
  `ioa_` bearer token keeps every scope. The server card lists the tools under each scope.
- The consent page leads with the host the app returns to; the name the app chose for itself is cleaned,
  cut short and marked unverified, and the page says what the requested scope allows. The name sent to the
  origin with the sign-up is cleaned, capped and prefixed.
- The sign-in page's CSP `form-action` names exactly the redirect target, so loopback and private-use
  scheme redirects work; an `http://[::1]` redirect gets a page with a link, as CSP cannot name it.
- Token endpoint: the client is checked before a replayed code or refresh token is acted on, so another
  client holding a leaked one cannot end the grant; a replayed code also revokes the origin token; new
  registrations are held to their registered `grant_types`; `resource` is checked; the access token's
  audience is checked; loopback redirects accept any port (RFC 8252 7.3). A client registration is renewed
  when used (at most once a week) instead of expiring 180 days after it was made. Records written by 0.3.1
  keep working.
- Request bodies are capped at 16 KB on the bytes read, with or without `Content-Length`, on `/mcp` and on
  every OAuth POST.
- The per-token rate limit is keyed on a hash of the whole token, so a forged token id cannot spend
  another token's allowance.
- CORS on `/mcp`: the preflight grants exactly the origins the request accepts (with `Vary: Origin`), no
  longer advertises GET, and every 405 carries `Allow`.
- An exception that is not an API answer, and a network failure reaching the API, reach the caller as a
  fixed message; the runtime's own text goes to the log only.
- Responses that carry the CORS headers (the discovery files, the 405 and 413 answers, the rate-limit answer and
  the OAuth JSON endpoints) also send `X-Content-Type-Options: nosniff`, as the static assets and sign-in pages
  already did (#23).

### Added

- Listing manifests for agent directories: `.grok-plugin/plugin.json`, `.mcp.json` and `gemini-extension.json`
  point Grok, MCP clients that read `.mcp.json`, and Gemini CLI at `https://indianopinion.org/mcp`.
- `list_breaking` takes `cursor` and answers `next_cursor`, so the whole 1 to 7 day window can be read;
  `total_events` counts the window (with `only_would_send` it is what is known so far and `total_exact` is
  false), and the page's own counts are labelled as the page's. The `tune_breaking` prompt pages to the end.
- `get_today` says what its outlet count counts (#50): `outlet_count_basis` is `story` (every outlet on the
  whole story, not a corroboration count; the default) or `brief` (the brief's verified corroboration count,
  with the origin option `io_today_brief_counts`), with `story_outlet_count` and `stance_counts` passed
  through. The text reads "N outlets on the story" or "corroboration: N outlets".
- `/mcp/oauth/` is served as `/mcp/oauth`; `/mcp/v1` answers a JSON 404 that names
  `https://indianopinion.org/mcp` instead of a WordPress page.
- One `mcp_400` log line per 400 on `/mcp`, with the request's shape and a fixed reason class; never a
  credential, address, header value or body content (#48).

### Changed

- An error result carries no `structuredContent`: every tool has an `outputSchema` for its successful answer,
  and a client that validates `structuredContent` whenever it is present rejected the error. The details
  (`error` code, `status`, `retry_after`, `field`, `allowed`, `scope`) are in
  `_meta["org.indianopinion/error"]`, and the text ends with `(error: <code>)` (#43).
- A request whose params fail the SDK's schema answers -32602 with one short line per field instead of
  -32603 and a pretty-printed issue list (#44).
- A JSON-RPC batch is refused with 400 and -32600 under protocol revision 2025-06-18 or later; a batch that
  holds `initialize` is refused under every revision (#45).
- After a refused token, a caller signed in through OAuth is told to reconnect the connector rather than to
  set a header.
- The search cursor's base64url helpers use `TextEncoder` and a strict `TextDecoder` instead of the deprecated
  `escape` and `unescape`; a cursor whose bytes are not valid UTF-8 is still refused (#23).
- `.gitignore` also ignores `*.tgz` and the `.vscode/` and `.idea/` folders (#23), and editor swap and backup files
  (`*.swp`, `*.swo`, `*~`) (#22).
- wrangler 4.176.0 and patched transitive dependencies; `npm audit` reports none.

### Fixed

- `search_briefs` resumed with a cursor and a conflicting argument fails with error `cursor_mismatch`,
  `status` 400 and `fields` listing every argument that conflicts; an argument left out inherits the cursor,
  the same value or the same instant written another way is no conflict, and neither is the sort the page
  was answered in by default (cursors now record it). `limit` may change (#46).
- `search_briefs` given a cursor this server did not issue fails with error `bad_cursor`, `status` 400 and
  `field` `cursor`; every field read from a cursor is checked like its argument, and a bad one is refused
  rather than dropped (#46).
- `npm run dev` starts from a clean checkout: the entry module `src/index.js` exports only its handler (the
  server and its instructions moved to `src/server.js`, the transport helpers to `src/transport.js`), as
  workerd refused the `INSTRUCTIONS` and `ACCEPT_HELP` strings as entrypoints. A test checks every named
  export of the entry module (#17).
- The committed `public/agents/skill/SKILL.md` (served at `/agents/skill/SKILL.md`) can no longer drift from
  the CLI unseen: `npm run check:skill` compares it with the CLI checkout's `skill/SKILL.md` and writes nothing,
  and CI runs it before `npm run build:cli` (which overwrites the copy) against the latest CLI release instead
  of the CLI's main branch.
- `search_briefs` with only `since` or `until` no longer says "nothing was filtered": the header names the window
  ("The 3 latest briefs published after ... (no q or category given, so only the date window was applied)", or
  "The 5 top briefs by importance, published after ..." with a sort), a search by `q`, `category`, `cluster_id`,
  `min_outlets` or `updated_since` names the window next to those filters, and an empty window says no briefs
  were published in it. The disclaimer stays for a call with no filter at all (#18).
- `since`, `until` and `updated_since` must be ISO 8601 dates or times on a real calendar day and clock
  (`2026-10-02`, `2026-10-02T05:30:00Z`, an offset allowed); the format is part of the input schema, so `since:
  "1"` is refused there, and `2026-02-30` or `T24:00` by the tool, naming the value. An empty or inverted
  window (`until` at or before `since`) is refused with `invalid_window` before any REST call, also when the
  window comes from a cursor (#20).
- The `explain_framing_gap` prompt sends a story given as a URL, article slug or post id straight to `get_brief`
  (the forms `get_brief` takes), with a search as the fallback, instead of a keyword search that matched nothing.
  Words still search first, with a hint to try other keywords when nothing matches (#21).
- The "Next:" line of `list_topics` and `follow_topic` names the `follow_topic` and `unfollow_topic` tools instead
  of "POST follow", "POST follow_suggestion" and "DELETE unfollow", which were neither tools nor REST routes. The
  text line and `structuredContent.next` now share one rel-to-tool table, and a test checks that every tool it
  names exists (#25).
- Brief headers label their two numbers: "corroboration: 2 outlets | framing across 3 sources: ..." instead of
  "2 outlets | framing: ...". Corroboration counts independent outlets and the tally counts every source with a
  framing label, so they differ when an outlet is not counted as independent, and the old wording read as a
  contradiction. Same wording in `get_brief`, `search_briefs`, `get_story`, `get_digest` and the digest resource;
  `get_today` uses "corroboration: N outlets" for a brief's count and "N outlets on the story" for the story's.
  One outlet is "1 outlet". The number shown is unchanged (#26).
- `get_breaking_event` no longer fails output validation for every event with sources: its `outputSchema`
  required `sources[].url`, but the REST route gives each source as outlet and headline only. Sources (of
  `get_breaking_event` and `get_brief`) are now `{outlet, headline, url}` with every field optional and
  nullable; the text lists each outlet with its headline when there is one (inside an `<article-data>` block, as
  outlet text) and points to `get_brief` for the links (#27).
- Output schemas follow `public/agents/openapi.json`: passed-through fields it documents as optional are optional
  (preference fields, account `id` and `kind`, `follow_topic` `ok`, `get_brief` coverage `outlet`, Breaking News
  `delivery.status` and window bounds, `next[].rel`), and the text leaves out a part the API did not give instead
  of printing "undefined". The field an answer is about (a brief's id, title and url, an event's id and
  headline, the token, the sign-in link) stays required (#27).
- A REST answer of the wrong shape is now an error that names the fields (`error: "unexpected_response"`, with
  `fields`) instead of the SDK's bare output validation error. `signup_verify` and `create_browser_link` never
  lose the token or sign-in link the API has just minted: a field of the wrong type beside it is dropped from
  `structuredContent`, and if the token or link itself has the wrong type, the error still shows it (#27).
- An unknown `category`: the origin's 400 `io_unknown_category` (origin option `io_briefs_category_strict`) is
  shown with the section names it allows; from an origin that does not check it, an empty answer says
  `category` must be a section name. An empty answer no longer suggests `get_brief`. `get_story` for an
  unknown story number is a `not_found` error (#47).
- `get_brief`: "1 outlet"; `id_or_url` also takes a JSON number; a `/brief/<id>/` address is read as the
  id; another 404 page says to pass the bare id. A Breaking News event URL is no longer read as a post id:
  with an account token it resolves to the event's brief, else the answer points to `get_breaking_event`
  (#49).
- Ids are capped at 12 digits in every tool, and `get_story`'s `cluster_id` at 10 digits, as the API takes
  them.
- OpenAPI: `BreakingEvent.sources` items are described as `{outlet, headline}` (#27); `TodayItem` documents
  `outlet_count_basis`, `story_outlet_count` and `stance_counts`; `io_unknown_category` is in the `/briefs`
  400 codes; the cursor parameter says how the MCP tool treats a conflicting argument (#46).

## [0.3.1] - 2026-12-15

Small fixes from a week of tool-call logs: most failed calls were agents sending an article slug or a
story number as text, and the log said only that a call failed, not why. No new tool, no REST change.

### Changed

- `get_brief` and `get_story`: `id_or_url` also takes a bare article slug (`supreme-court-urges-more-nia-ndps-special-courts`,
  slashes around it allowed), read as `/<slug>/` on the site, and an `indianopinion.org/...` URL without
  `https://`. Words that are none of these get a hint naming all three forms.
- `get_story` and `search_briefs`: `cluster_id` may be a string of digits (`"299268"`). The advertised
  schema still says integer; anything that is not digits is refused as before.
- The tool log line gains `err` (the error code of a failed call: `missing_token`, `rate_limited`, the
  REST code, or `bad_input` for a refused argument) and `status` (the origin's HTTP status). Never the
  message text or the caller's arguments.

## [0.3.0] - 2026-12-03

An agent without an account can now get a ranked answer to "what matters in India today", follow one
story, and ask what changed since a time. Needs the 3 December 2026 REST additions on the origin
(`GET /today`; `/briefs` `sort`, `updated_since`, `cluster_id`, `view`, `min_outlets`; `importance` and
`sources[].outlet_name`); against an origin without them every tool still answers, and says what it
could not do.

### Added

- `get_today` (public): today's ranked India stories from `GET /today`, each with rank, tier, outlet count,
  stance summary, the `brief_id` for `get_brief`, and links. A clear tool error for 404 `rest_no_route` and
  for 503 `io_today_unavailable` or `io_today_off` (with the Retry-After time).
- `get_story` (public): every brief on one running story, oldest to newest, from a brief id or URL or a
  `cluster_id`, with the latest named.
- `search_briefs`: `sort` (relevance, newest, oldest, importance, updated; the answer reports the sort the
  origin applied), `updated_since` (results flagged new or updated), `cluster_id` (at most 10 digits) and
  `min_outlets`; results show `importance`, the real update time (`updated`, never `modified`) and the
  story number, and a capped ranking window is said. Asks the origin for `view=compact` and reads the
  framing from `sources[].stance` (compact records have no `stances`). `io_param_disabled` and
  `io_bad_cursor` are clear tool errors; cursors are type-checked as untrusted input and may be up to
  4,000 characters (400 cut off a cursor carrying a long `q`).
- `src/client.js` `UPSTREAM` and readers (`briefMeta`, `normToday`, `outletNames`, `recordStances`):
  every REST name the new tools use, in one place, written to the io-core contract of 3 December 2026.
  `ApiError.apiCode` carries the origin's `code` beside `error`.

### Changed

- `search_briefs` description: `q` is whole-word and phrase matching, ranked by relevance; it no longer
  says every word must appear.
- `get_brief`: published and updated times, whether it was updated after publication, `importance`, the
  story number, and each outlet as display name and domain with its framing by default.
- The instructions, the about resource, `morning_briefing` and `brief_my_human` start from `get_today`;
  the server card lists six public tools; agents.txt names `get_today`.
- A 2025-handshake POST without both Accept types still answers 406, now with a message that gives the
  exact `Accept` header (and says 2026-07-28 requests get plain JSON).
- `/agents/openapi.json`: `GET /today` (its real shape and the 503 `TodayUnavailable` codes), the new
  `/briefs` parameters, defaults and fields (`sort`, `view`, `window`, `BriefCompact`, `updated`,
  `importance`, `sources[].outlet_name`), the 400 codes io_invalid_param, io_param_disabled and
  io_bad_cursor, ETag and 304, `min_importance` marked as the older name of `min_outlets`, `x-mcp-tools` on `/briefs`; `info.version` 2026-12-03, with a note that
  `GET /agent` reports the agent account contract date (2026-10-02), which is set by io-core.
- `get_brief` and `get_story` refuse a numeric id over 12 digits; the article page fetched to resolve a URL
  is not read if it redirected to another host.
- server.json description: "Indian news briefs synthesised from 600+ Indian outlets, ranked daily, with
  framing and sources." (the 0.2.3 figure kept).
- `VERSION` 0.3.0 (`serverInfo`, server card, health, `server.json`, `package.json`).

## [0.2.3] - 2026-12-03

### Changed

- The server description (README, server card, registry entry) says the briefs are synthesised from 600+ Indian outlets instead of "many outlets". 631 distinct outlets fed the briefs published from 4 November to 3 December 2026. Directories had been writing their own figure ("50+").

## [0.2.2] - 2026-11-06

### Security

- zod 4.6.7 (was 4.6.5): GHSA-mrhx-c7xc-m3w5, memory exhaustion while validating oversized constrained collections (high, fixed in 4.6.6). The Worker validates every tool call's arguments with zod.

### Changed

- `/agents/cli/` serves the indianopinion CLI 0.2.2 (`latest.tgz`, `latest.json`, `SHA256SUMS`, `io.sh`, `SKILL.md`), built from the IndianOpinion/cli v0.2.2 tag and byte-identical to the release asset. 0.2.2 fixes `io.sh <command> --help` (exits 0) and `io.sh` with no arguments (exits 2), among others.

## [0.2.1] - 2026-10-22

### Changed

- `search_briefs` without `q` or a category says it returned the latest briefs unfiltered, not search results (#16).
- Sign-up copy names tools, not REST routes: `signup_start` and `signup_verify` `structuredContent.next` list `{rel, tool}`, REST messages that name `/agent/start` or `/agent/verify` are reworded to the tools, and the server card's account line cites the `signup_verify` tool (#13).
- The instructions say tools return at most 25 a call and that the REST API and the CLI page up to 100 (IndianOpinion/cli#23).
- `npm run check` and `npm run dev` use `wrangler.example.toml` when there is no `wrangler.toml`, so both run from a clean checkout (#5).
- README: 2026-07-28 is spoken per request, without `initialize`; an `initialize` negotiates 2025-11-25 (#15).

## [0.2.0] - 2026-10-19

### Added

- `close_account` (tool 15): closes the account through `POST /agent/close` with `confirm: true`.
  Every token is revoked, every email stops and sign-in is disabled. It is deactivation, not deletion,
  and the answer says so with the retention statement (#3).
- An `outputSchema` per tool describing its `structuredContent` (#7).
- `wrangler` as a pinned devDependency and `engines` (Node 20 or newer), so `npm run dev` and
  `npm run check` work from a clean checkout (#5).
- `CHANGELOG.md`.

### Changed

- Capabilities advertise `listChanged: false` for tools, prompts and resources: the transport is
  stateless and cannot deliver list-changed notifications (#9).
- `resources/read` failures are JSON-RPC errors: malformed ids and dates and missing briefs or digests
  are "resource not found" (-32602), a missing token is -32001. A typo such as `brief/5010x77` no
  longer reads another article (#6).
- Tool error text reads "message (error: code, field: ...). Fix" with the space restored, and a 404
  hint that fits the tool (#8).
- Sign-up tools, instructions and the about resource say that verifying a new address switches on the
  daily digest and Breaking News, and that `unsubscribe` with `all` stops both (#10).
- `list_breaking` says when the API's window holds more events than one page.
- `VERSION` 0.2.0, so `serverInfo` and the server card identify this build (#11).

### Fixed

- `search_briefs`: following `next_cursor` never skips a brief at a page boundary, even when the
  origin answers more items than asked for.
- The CLI install line in the `/agents/cli/` index creates `~/bin` first.

## [0.1.0] - 2026-10-17

First deployed version: 14 tools, 5 prompts, 3 resources, discovery files and OAuth 2.1.
