# Any MCP client

Specification: https://modelcontextprotocol.io/specification

| Setting | Value |
|---|---|
| Transport | Streamable HTTP (stateless; `POST` only, `GET` is `405`; no JSON-RPC batches from revision 2025-06-18) |
| URL, public tools or bearer token | `https://indianopinion.org/mcp` |
| URL, OAuth 2.1 | `https://indianopinion.org/mcp/oauth` |
| Protocol versions | 2026-07-28, and the 2025 initialize handshake for older clients |
| Server card | `https://indianopinion.org/.well-known/mcp/server-card.json` |

## Choose an auth mode

1. **None.** `get_today`, `search_briefs`, `get_brief`, `get_story`, `signup_start` and
   `signup_verify` work without credentials.
2. **Bearer token.** Call `signup_start` with an email, then `signup_verify` with the email and the
   6-digit code; it returns `ioa_...`, shown once. Send `Authorization: Bearer ioa_...` on every
   request to `/mcp`. The CLI does the same with `indianopinion login start` and `login verify`.
3. **OAuth 2.1.** Point the client at `/mcp/oauth`. Without a token it answers `401` with
   `WWW-Authenticate: Bearer resource_metadata="https://indianopinion.org/.well-known/oauth-protected-resource/mcp/oauth"`.
   Authorization server metadata is at
   `https://indianopinion.org/.well-known/oauth-authorization-server`. Supported: dynamic client
   registration (RFC 7591) for public clients (`none`) and confidential clients
   (`client_secret_basic`, `client_secret_post`); authorization code with PKCE `S256` (required);
   `resource` indicator; refresh tokens that rotate on use (access 1 hour, refresh 30 days);
   revocation (RFC 7009). Redirect URIs must be https, localhost (any port) or a private-use scheme. Scopes:
   `news:read account:read account:write`, enforced per tool (the
   [README](../README.md#scopes) has the table). Ask for all three to use every tool; a call outside the
   grant fails with `insufficient_scope`, and the connection has to be made again with that scope.

## Errors

A failed tool call has `isError: true` and no `structuredContent`. The text ends with `(error: <code>)`,
and the details (`error`, `status`, `retry_after`, `field`, `fields`, `allowed`, `scope`) are in
`_meta["org.indianopinion/error"]`.

## Clients that only speak stdio

Use the CLI as a bridge. Install it from GitHub first (it is not on the npm registry yet):
`npm i -g github:IndianOpinion/cli`. Then:

```json
{ "mcpServers": { "indianopinion": { "command": "indianopinion", "args": ["mcp"] } } }
```

After the first npm publish, `"command": "npx", "args": ["--yes", "indianopinion", "mcp"]` works
without a global install.

It forwards each message to `https://indianopinion.org/mcp` with the token stored by
`indianopinion login`, and stores the token when `signup_verify` succeeds.

## Check the connection

```sh
curl -s -X POST https://indianopinion.org/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Rate limits and the tool list are in the [README](../README.md).
