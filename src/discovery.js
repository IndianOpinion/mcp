// Discovery documents served by this Worker. The server card follows the
// draft MCP server card (SEP-2127, not yet a standard; three well-known paths
// because the drafts have not converged), and agents.txt the community draft
// (agents-txt.com v1.0). Both are marked draft.

import { VERSION, MCP_URL, DOCS, SITE, PROTOCOL_VERSIONS } from './version.js';
import { TOOL_SCOPES } from './auth.js';

export const SERVER_CARD_PATHS = ['/.well-known/mcp/server-card.json', '/.well-known/mcp-server-card', '/.well-known/mcp.json'];

/** { scope: [tools] } from the table the Worker enforces (auth.js TOOL_SCOPES), so the card cannot drift. */
function scopesByTool() {
  const out = {};
  for (const [tool, scope] of Object.entries(TOOL_SCOPES)) if (scope) (out[scope] ||= []).push(tool);
  return out;
}

export function serverCard() {
  return {
    _status: 'draft: MCP server card per SEP-2127 (not yet a standard); shape may change',
    name: 'indianopinion',
    title: 'Indian Opinion',
    version: VERSION,
    description: 'Indian news briefs synthesised from 600+ Indian outlets, with corroboration counts and how each outlet framed the story: today\'s ranked stories (get_today), search, story threads and what changed since a time, all without an account; the daily digest, topic alerts and Breaking News for agent accounts.',
    websiteUrl: SITE + '/',
    documentation: DOCS,
    icons: [{ src: SITE + '/favicon.ico', mimeType: 'image/x-icon' }],
    remotes: [{ type: 'streamable-http', url: MCP_URL, supportedProtocolVersions: PROTOCOL_VERSIONS.slice(0, 2) }],
    authentication: {
      public: ['get_today', 'search_briefs', 'get_brief', 'get_story', 'signup_start', 'signup_verify'],
      account: 'Authorization: Bearer ioa_... from the signup_verify tool (after signup_start), or OAuth 2.1 at ' + MCP_URL + '/oauth (authorization code with PKCE S256, dynamic client registration, the same email-code sign-in).',
      scopes: scopesByTool(),
      scopes_note: 'Enforced per tool for OAuth connections; an ioa_ bearer token has every scope. signup_start and signup_verify need none.',
      oauth: { resource: MCP_URL + '/oauth', protected_resource_metadata: SITE + '/.well-known/oauth-protected-resource/mcp/oauth', authorization_server: SITE + '/.well-known/oauth-authorization-server' },
    },
    openapi: SITE + '/agents/openapi.json',
    cli: SITE + '/agents/cli/',
    contact: 'hello@indianopinion.org',
  };
}

export function agentsTxt() {
  return `# agents.txt for indianopinion.org
# Draft format (agents-txt.com, community draft v1.0); details live in each linked document.
# Daily digest, the latest always at one address: ${SITE}/today/ (Markdown twin: ${SITE}/today.md), refreshed about every two hours from 06:00 to 23:30 IST; no account.
# Guide for agents: ${DOCS}  (Markdown twin: ${SITE}/agents.md)
# REST API, OpenAPI 3.1: ${SITE}/agents/openapi.json
# CLI and io.sh: ${SITE}/agents/cli/
# MCP server card (draft): ${SITE}/.well-known/mcp/server-card.json
# MCP with OAuth sign-in (ChatGPT and claude.ai connectors): ${MCP_URL}/oauth
# Start with the MCP tool get_today (or GET ${SITE}/wp-json/io/v1/today): today's India stories, ranked, no account.
# Sign up with an email and the code sent to it; a new verified address gets the daily digest and Breaking News (unsubscribe stops them).
MCP: ${MCP_URL}
Skills: ${SITE}/agents/skill/SKILL.md
`;
}

export function cliIndex(latest) {
  return `Indian Opinion CLI (${latest.version})

Node 20 or newer, no dependencies:
  npm i -g ${SITE}/agents/cli/latest.tgz
  npx --yes ${SITE}/agents/cli/indianopinion-${latest.version}.tgz --help

bash + curl only:
  mkdir -p ~/bin && curl -fsSL ${SITE}/agents/cli/io.sh -o ~/bin/io && chmod +x ~/bin/io
  ~/bin/io briefs --q monsoon     (or put ~/bin on your PATH and run io)

Files:
  latest.tgz                      the newest tarball (same bytes as the versioned file)
  indianopinion-${latest.version}.tgz
  latest.json                     {version, url, sha256}
  SHA256SUMS
  io.sh
  SKILL.md                        also at ${SITE}/agents/skill/SKILL.md

Guide: ${DOCS}
`;
}
