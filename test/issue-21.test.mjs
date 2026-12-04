// IndianOpinion/mcp #21: explain_framing_gap told the model to keyword-search
// whatever it was given, so a pasted story URL (or post id) dead-ended at an empty
// search. A URL or id now goes straight to get_brief, which takes either; words
// still search first. Worker in process against the REST stub; no network.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const stubPath = [path.join(HERE, 'stub-rest.mjs'), path.join(HERE, '..', '..', 'io-cli', 'test', 'stub-rest.mjs')].find((f) => fs.existsSync(f));
const { startStub } = await import(pathToFileURL(stubPath).href);

const origLog = console.log;
let stub;
before(async () => { stub = await startStub(); console.log = () => {}; });
after(async () => { console.log = origLog; await stub.close(); });

async function connect() {
  const env = { IO_API: stub.api, SITE: stub.url };
  const client = new Client({ name: 'io-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init = {}) => { const h = new Headers(init.headers || {}); h.set('Host', 'localhost'); return worker.fetch(new Request(url, { ...init, headers: h }), env, {}); },
  });
  await client.connect(transport);
  return client;
}
const textOf = (r) => (r.content || []).map((c) => c.text).join('\n');
const promptText = async (c, story) => (await c.getPrompt({ name: 'explain_framing_gap', arguments: { story } })).messages[0].content.text;

test('#21: explain_framing_gap sends a URL or post id straight to get_brief', async () => {
  const c = await connect();
  const url = `${stub.url}/story-99812/`;
  for (const story of [url, ` ${url} `, '99812']) {
    const t = await promptText(c, story);
    assert.match(t, new RegExp(`^Call get_brief with id_or_url "${story.trim().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}" and include \\["brief", "analysis", "coverage", "sources"\\]\\.`), t);
    assert.doesNotMatch(t, /search_briefs/);
  }
  // The step the prompt names works for that URL.
  const r = await c.callTool({ name: 'get_brief', arguments: { id_or_url: url, include: ['brief', 'analysis', 'coverage', 'sources'] } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(r.structuredContent.post_id, 99812);
  await c.close();
});

test('#21: keywords still search first, with a fallback when nothing matches', async () => {
  const c = await connect();
  const t = await promptText(c, 'Bengaluru metro');
  assert.match(t, /^Call search_briefs with q "Bengaluru metro" and pick the best match, then get_brief with include/);
  assert.match(t, /If the search finds nothing, try fewer or different keywords/);
  const { prompts } = await c.listPrompts();
  const arg = prompts.find((p) => p.name === 'explain_framing_gap').arguments.find((a) => a.name === 'story');
  assert.match(arg.description, /URL or post id/);
  await c.close();
});
