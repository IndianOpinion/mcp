# Changelog

All notable changes to the Indian Opinion MCP server (the Worker at https://indianopinion.org/mcp).
`VERSION` in `src/version.js` is the version in `serverInfo`, the server card and the health
document; it is bumped with every deployable change. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Listing manifests for agent directories: `.grok-plugin/plugin.json`, `.mcp.json` and `gemini-extension.json`
  point Grok, MCP clients that read `.mcp.json`, and Gemini CLI at `https://indianopinion.org/mcp`.

### Fixed

- `search_briefs` resumed with a cursor and a conflicting argument fails with `structuredContent.error`
  `cursor_mismatch`, `status` 400 and `fields` listing every argument that conflicts, so a client can branch on
  the code instead of reading the message (#46).
- `search_briefs` given a cursor this server did not issue fails with `structuredContent.error` `bad_cursor`,
  `status` 400 and `field` `cursor`, instead of an error with no code (#46).
- `npm run dev` starts from a clean checkout: `src/index.js` no longer exports the `INSTRUCTIONS` and `ACCEPT_HELP`
  strings (or `buildServer`), which workerd refused as entrypoints ("Incorrect type for map entry 'ACCEPT_HELP'"). A
  test now checks that every named export of the entry module is a function, the only kind workerd accepts beside
  the default handler (#17).
- The committed `public/agents/skill/SKILL.md` (served at `/agents/skill/SKILL.md`) can no longer drift from
  the CLI unseen: `npm run check:skill` compares it with the CLI checkout's `skill/SKILL.md` and writes nothing,
  and CI runs it before `npm run build:cli` (which overwrites the copy) against the latest CLI release instead
  of the CLI's main branch.
- `search_briefs` with only `since` or `until` no longer says "nothing was filtered": the header names the window
  ("The 3 latest briefs published after ... (no q or category given, so only the date window was applied)", or
  "The 5 top briefs by importance, published after ..." with a sort), a search by `q`, `category`, `cluster_id`,
  `min_outlets` or `updated_since` names the window next to those filters, and an empty window says no briefs
  were published in it. The disclaimer stays for a call with no filter at all (#18).
- `search_briefs` refuses an empty or inverted window (`until` at or before `since`) with a tool error naming both
  values, before any REST call, including when the window comes from a cursor. `since`, `until` and
  `updated_since` must be ISO 8601 dates or times (`2026-10-02`, `2026-10-02T05:30:00Z`, an offset allowed):
  `since: "1"` or `2026-02-30` was read leniently and forwarded raw, and is now refused the same way (#20).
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
  `get_today` says "corroboration: N outlets" beside its framing summary. One outlet is "1 outlet". The number
  shown is unchanged (#26).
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
- OpenAPI: `BreakingEvent.sources` items are described as `{outlet, headline}` (#27).

### Changed

- Responses that carry the CORS headers (the discovery files, the 405 and 413 answers, the rate-limit answer and
  the OAuth JSON endpoints) also send `X-Content-Type-Options: nosniff`, as the static assets and sign-in pages
  already did (#23).
- The search cursor's base64url helpers use `TextEncoder` and a strict `TextDecoder` instead of the deprecated
  `escape` and `unescape`; a cursor whose bytes are not valid UTF-8 is still refused (#23).
- `.gitignore` also ignores `*.tgz` and the `.vscode/` and `.idea/` folders (#23), and editor swap and backup files
  (`*.swp`, `*.swo`, `*~`) (#22).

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
