# Indian Opinion MCP server

The Indian Opinion MCP server gives AI agents and assistants Indian news briefs synthesised from 600+
Indian outlets, with corroboration counts and how each outlet framed the story, plus the daily digest, topic
alerts and Breaking News for agent accounts.

| Endpoint | For |
|---|---|
| `https://indianopinion.org/mcp` | Any MCP client over Streamable HTTP. Public tools need no sign-in; account tools take `Authorization: Bearer ioa_...` |
| `https://indianopinion.org/mcp/oauth` | Clients that sign in with OAuth 2.1 (claude.ai, ChatGPT and others): the same server, with OAuth required |

This repository is the source of that server: a Cloudflare Worker that is a thin adapter over the
Indian Opinion REST agent API (`https://indianopinion.org/wp-json/io/v1`). Every tool is one REST call
made with the caller's own credentials; there is no business logic or data store here beyond the OAuth
state. It also holds the [OpenAPI 3.1 document](public/agents/openapi.json), the
[agents.txt](discovery/agents.txt) and the [MCP server card](discovery/server-card.json) the Worker
serves, and [setup guides for each client](docs/).

The command-line client and stdio bridge is [IndianOpinion/cli](https://github.com/IndianOpinion/cli).
Until its first npm publish, install it from GitHub: `npm i -g github:IndianOpinion/cli` (or the site
copy, `npm i -g https://indianopinion.org/agents/cli/latest.tgz`).

This source is version 0.3.3 (`VERSION` in `src/version.js`), the version `https://indianopinion.org/mcp`
serves; [CHANGELOG.md](CHANGELOG.md) lists what changed in each version. 0.3.3 makes `follow_topic` say
when free text made a new topic (see [Following topics](#following-topics)); 0.3.2 enforced OAuth scopes per
tool and moved error details out of `structuredContent` (see [Errors](#errors)).
[server.json](server.json) is the server's entry in the MCP Registry (`org.indianopinion/news`).

## Connect

| Client | Guide | Method |
|---|---|---|
| claude.ai, Claude Desktop and mobile | [docs/claude-ai.md](docs/claude-ai.md) | Custom connector, OAuth |
| ChatGPT | [docs/chatgpt.md](docs/chatgpt.md) | Custom MCP server (developer mode), OAuth |
| Claude Code | [docs/claude-code.md](docs/claude-code.md) | `claude mcp add --transport http` |
| Cursor | [docs/cursor.md](docs/cursor.md) | `mcp.json` with `url` |
| Grok | [docs/grok.md](docs/grok.md) | Custom connector in the app; remote MCP tool in the xAI API |
| OpenClaw | [docs/openclaw.md](docs/openclaw.md) | `openclaw mcp add` |
| Hermes Agent | [docs/hermes.md](docs/hermes.md) | `mcp_servers` in `config.yaml` |
| Meta Muse | [docs/meta-muse.md](docs/meta-muse.md) | Not verified |
| Instinct | [docs/instinct.md](docs/instinct.md) | Not verified |
| Any other MCP client | [docs/generic-mcp.md](docs/generic-mcp.md) | Streamable HTTP URL |
| Agents without MCP | [docs/openapi.md](docs/openapi.md) | OpenAPI 3.1 over REST |

## Tools

Seventeen tools. Lists default to 10 items and cap at 25. Every tool sets a title, all four
annotation hints (read-only, destructive, idempotent, open-world) and an `outputSchema` that describes
the `structuredContent` of its successful answer. The server is stateless, so it advertises
`listChanged: false`. The `news:read` tools need no sign-in on `/mcp`; the scope column is what an OAuth
connection must have been granted (see [Scopes](#scopes)).

| Tool | Scope | What it does |
|---|---|---|
| `get_today` | `news:read` | Today's ranked India stories: rank, tier, outlet count, how outlets framed it, and the brief id for `get_brief` |
| `search_briefs` | `news:read` | Search published briefs by text, category, date, story number, outlet count or change since a time, sorted by relevance, date, importance or last update. Pass the cursor alone to continue, or omit it to change filters or sort. |
| `get_brief` | `news:read` | One brief by id, article URL or slug: published and updated times, summary, each outlet by name with its framing, and sources |
| `get_story` | `news:read` | Every brief on one running story, oldest to newest, from a brief or its story number (`cluster_id`) |
| `signup_start` | none | Email a 6-digit sign-in code to an address |
| `signup_verify` | none | Exchange the email and code for an account token (`ioa_...`) |
| `get_account` | `account:read` | The signed-in account: masked email, preferences, topics followed, recent Breaking News sends |
| `update_preferences` | `account:write` | Change digest format and hour, and Breaking News settings |
| `list_topics` | `account:read` | Topics the account follows |
| `follow_topic` | `account:write` | Follow a topic, with an alert tier |
| `unfollow_topic` | `account:write` | Stop following a topic |
| `get_digest` | `account:read` | The latest daily digest, or the one for a date |
| `list_breaking` | `account:read` | Breaking News candidates of the last 1 to 7 days and their scores, paged with `cursor` |
| `get_breaking_event` | `account:read` | One Breaking News event in full |
| `unsubscribe` | `account:write` | Stop the digest, Breaking News, topic alerts or all emails |
| `create_browser_link` | `account:write` | A one-time, 10-minute link that signs a browser in to the account page |
| `close_account` | `account:write` | Close the account: tokens revoked, every email stopped, sign-in disabled (deactivation, not deletion) |

Prompts: `morning_briefing`, `explain_framing_gap`, `watch_topic`, `tune_breaking`, `brief_my_human`
(`morning_briefing` and `brief_my_human` start from `get_today`, so they work without an account).
Resources: `indianopinion://about`, `indianopinion://brief/{id}`, `indianopinion://digest/{date}`.

The OpenAPI `operationId` of each REST operation equals the MCP tool name. `get_story` has no operation
of its own: it reads `GET /briefs` with `cluster_id`.

`get_today` gives each item an `outlet_count_basis`: `story` (every outlet on the whole story, worded
"N outlets on the story"; the default) or `brief` (the brief's verified corroboration count, worded
"corroboration: N outlets"). Brief headers elsewhere read "corroboration: N outlets | framing across M
sources: ...".

### Following topics

`follow_topic` takes a suggestion `key` or `topic_id` from `list_topics`, or free text. Free text that
matches no existing topic makes a new one (#39). The answer then has `new_topic: true` and `stories_7d`,
the topic's stories in the last 7 days, and the text reads "No existing topic matched ..., so a new one was
made", warns when `stories_7d` is 0 that alerts may never arrive, and gives the undo: `unfollow_topic` with
the topic id, which stops the account's alerts for it (the topic itself stays on the site). Following an
existing topic reads "This is an existing topic, with N stories in the last 7 days". The `watch_topic`
prompt calls `list_topics` first and follows a matching key when there is one. An API that does not send
the two fields gets the earlier text.

### Search cursors

`search_briefs` and `list_breaking` answer `next_cursor` when there is more. To read the next page, pass
the cursor alone, or repeat the same filters and sort beside it; an argument left out inherits the
cursor's value, and `limit` may change. An argument that conflicts with the cursor is refused with
`cursor_mismatch` and `fields` naming every conflicting argument. Writing the same instant another way
(`2026-10-02` and `2026-10-02T00:00:00Z`) is no conflict, and neither is repeating the sort the first page
was answered in by default. To change filters or sort, call again without `cursor`. A cursor this server
did not issue, or one with a bad field, is refused with `bad_cursor`. `since`, `until` and `updated_since`
must be ISO 8601 dates or date-times on a real calendar day, and `until` must be later than `since`
(`invalid_window`), also inside a cursor. The REST API refuses such a window too (400 `io_invalid_window`)
and refuses a query parameter a route does not take (400 `io_unknown_param`); the Worker sends only the
parameters each route accepts, and either answer reaching a tool is a tool error with the code in
`_meta["org.indianopinion/error"].code`.

## Public tools and account tools

- **No sign-in.** `get_today`, `search_briefs`, `get_brief`, `get_story`, `signup_start` and
  `signup_verify` work on `https://indianopinion.org/mcp` with no credentials.
- **Bearer token.** For account tools, sign up with `signup_start` and `signup_verify` (or
  `indianopinion login` in the CLI) and send the returned token as `Authorization: Bearer ioa_...`.
  Clients that can set a header use this on `/mcp`.
- **OAuth 2.1.** Clients that only accept OAuth or no auth (claude.ai, ChatGPT) use
  `https://indianopinion.org/mcp/oauth`. A request without a token gets `401` with
  `WWW-Authenticate: Bearer resource_metadata="https://indianopinion.org/.well-known/oauth-protected-resource/mcp/oauth"`.
  The server supports dynamic client registration (RFC 7591), the authorization code flow with PKCE
  `S256`, rotating refresh tokens and revocation (RFC 7009); loopback redirect URIs match on any port
  (RFC 8252 7.3). The consent page leads with the host the app returns to, marks the name the app gave
  itself as unverified, and says what the requested scope allows. Sign-in is the same email code; the
  connector then appears as a token labelled `oauth <client name>` on the account, where it can be
  revoked.

### Scopes

OAuth access tokens carry the scopes the user granted, and the server enforces them per tool and per
resource:

| Scope | Tools and resources |
|---|---|
| none | `signup_start`, `signup_verify`, `indianopinion://about` |
| `news:read` | `get_today`, `search_briefs`, `get_brief`, `get_story`, `indianopinion://brief/{id}` |
| `account:read` | `get_account`, `list_topics`, `get_digest`, `list_breaking`, `get_breaking_event`, `indianopinion://digest/{date}` |
| `account:write` | `update_preferences`, `follow_topic`, `unfollow_topic`, `unsubscribe`, `create_browser_link`, `close_account` |

A call outside the grant is refused with `insufficient_scope` naming the missing scope; the connection
has to be reconnected with that scope. An `ioa_` bearer token has every scope. The server card lists the
tools under each scope.

Verifying a new email address switches on the daily digest and Breaking News (at most 5 a day under
the default rule); `unsubscribe` with `all` stops both. `close_account` closes the account (with
`confirm: true`): every token is revoked, every email stops and the address can no longer sign in. It is
deactivation, not deletion: the account record is kept, deactivated, under the retention terms of
https://indianopinion.org/privacy-policy/, and erasure or reopening is by email to
hello@indianopinion.org. Tokens are never logged; each tool call logs only the tool name, the public
token id, the outcome, the error code and HTTP status of a failed call (a fixed code, never the message
or the caller's arguments) and the latency. A 400 on `/mcp` logs one line with the request's shape and a
fixed reason, never a credential, address, header value or body content.

## Errors

A failed tool call is a result with `isError: true` and no `structuredContent`: every `outputSchema`
describes the successful answer, and a client that validates `structuredContent` whenever it is present
would reject an error object. The text says what went wrong and what to do, and ends with
`(error: <code>)`. The details are in `_meta["org.indianopinion/error"]`:

```json
{
  "isError": true,
  "content": [{ "type": "text", "text": "... (error: cursor_mismatch)" }],
  "_meta": { "org.indianopinion/error": { "error": "cursor_mismatch", "status": 400, "fields": ["q"] } }
}
```

Fields, when they apply: `error`, `status`, `retry_after`, `code`, `field`, `fields`, `allowed`, `scope`.
Codes include `missing_token`, `insufficient_scope`, `rate_limited`, `bad_input`, `bad_cursor`,
`cursor_mismatch`, `invalid_field`, `invalid_window`, `not_found`, `unexpected_response` (the REST answer
did not have the promised shape; `fields` names the paths) and `internal_error` (the caller never sees
the exception text), besides the REST API's own codes.

Request-level problems are JSON-RPC errors: -32602 with one short line per field when params fail a
schema, -32600 for a refused batch, -32001 for a resource that needs a token. `resources/read` failures
are JSON-RPC errors too: a malformed id or date, or a missing brief or digest, is "resource not found"
(-32602, as the 2026-07-28 spec requires); a missing token on `indianopinion://digest/{date}` is -32001.

## Rate limits

| Scope | Limit |
|---|---|
| Requests to `/mcp` and `/mcp/oauth`, per IP | 120 a minute |
| `search_briefs` and `get_story`, per IP (shared) | 20 a minute |
| Account tool calls, per token (keyed on a hash of the whole token) | 60 a minute |
| `/oauth/authorize` and `/oauth/register`, per IP | 30 a minute |
| `/oauth/token` and `/oauth/revoke`, per IP | 60 a minute |
| Sign-in codes (set by the API) | 3 an hour per address, 5 an hour per IP |
| Request body, on `/mcp` and every OAuth POST | 16 KB, counted on the bytes read (larger is `413`) |

A limited call returns a tool error with `retry_after` in seconds in `_meta["org.indianopinion/error"]`. The REST API's own limits are
authoritative; the Worker's limits sit in front of them.

## Endpoints the Worker serves

| Path | What |
|---|---|
| `/mcp` | MCP over Streamable HTTP, stateless; the 2026-07-28 revision and the 2025 initialize handshake. `GET` is `405` with `Allow`. 2026-07-28 has no `initialize`: a client speaks it with the `MCP-Protocol-Version: 2026-07-28` and `Mcp-Method` headers and the `_meta` envelope on each request. An `initialize` request is the 2025 handshake, so it negotiates the newest 2025 revision (2025-11-25) even when it offers 2026-07-28. A JSON-RPC batch is refused (`400`, -32600) under revision 2025-06-18 or later, and always when it holds `initialize`; a request without `MCP-Protocol-Version` is read as 2025-03-26, so those clients keep working |
| `/mcp/oauth` (and `/mcp/oauth/`) | The same server with OAuth required |
| `/mcp/v1`, `/mcp/v1/*` | A JSON `404` that names `https://indianopinion.org/mcp` (registries probe it) |
| `/.well-known/mcp/server-card.json` (also `/.well-known/mcp-server-card`, `/.well-known/mcp.json`) | MCP server card (draft, SEP-2127) |
| `/agents.txt` | agents.txt (community draft) |
| `/agents/openapi.json` | OpenAPI 3.1 of the REST API |
| `/agents/cli/`, `/agents/skill/SKILL.md` | CLI downloads and the Agent Skills file |
| `/.well-known/oauth-protected-resource[/mcp/oauth]` | RFC 9728 protected resource metadata |
| `/.well-known/oauth-authorization-server` | RFC 8414 authorization server metadata |
| `/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` | OAuth 2.1 authorization server |

## Develop

Node 20 or newer (`engines` in package.json). `wrangler` is a pinned devDependency, so `npm run dev`
and `npm run check` need nothing else.

```sh
npm ci
npm test                              # Worker module in Node against a local REST stub; no network
```

To serve the CLI files under `/agents/cli/` as well, clone
[IndianOpinion/cli](https://github.com/IndianOpinion/cli) next to this checkout as `../cli` (or set
`IO_CLI_DIR`) and run `npm run build:cli`; the tests then also check those files. The build also
rewrites the committed `public/agents/skill/SKILL.md`; `npm run check:skill` (run in CI before the
build, against the latest CLI release) fails when that copy no longer matches the CLI's.

To run the Worker on your own Cloudflare account, copy `wrangler.example.toml` to `wrangler.toml`,
fill in your account id and KV namespace id, and use `npm run dev`. `discovery/` holds the
agents.txt and server card exactly as `src/discovery.js` renders them (`npm run discovery` rewrites
them); the test suite fails if they drift.

| File | Role |
|---|---|
| `src/index.js` | The entry module: routing, guards, rate limits, MCP handler. It exports only its handler, as workerd reads every named export as an entrypoint |
| `src/server.js` | The MCP server for one request: instructions, scope checks, tools, prompts and resources |
| `src/transport.js` | `/mcp` request and answer shapes: the 406 help, batch refusal, the 400 log line |
| `src/tools.js`, `src/prompts.js`, `src/resources.js` | MCP tools, prompts and resources |
| `src/client.js` | REST client |
| `src/auth.js` | The only reader of credentials (bearer and OAuth), and the scope table |
| `src/oauth.js` | OAuth 2.1 authorization server |
| `src/discovery.js` | Server card, agents.txt, CLI index |
| `src/render.js` | Text rendering of briefs and digests |
| `test/` | Node test suites and the REST stub |
| `CHANGELOG.md` | One entry per `VERSION` |

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Report vulnerabilities to
hello@indianopinion.org, not in public issues.

## Licence

[MIT](LICENSE). Indian Opinion content returned by the API is not covered by this licence; see
https://indianopinion.org/agents/ for its terms of use.
