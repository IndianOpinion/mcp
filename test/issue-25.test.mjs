// IndianOpinion/mcp #25: the "Next:" line of list_topics and follow_topic named
// "POST follow", "POST follow_suggestion" and "DELETE unfollow", which are neither
// MCP tools nor REST routes. The stub answers the rels the live route sends.
// No network.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';
import { TOOL_NAMES, toolNext } from '../src/tools.js';
import { nextLine, REL_TO_TOOL } from '../src/render.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const stubPath = [path.join(HERE, 'stub-rest.mjs'), path.join(HERE, '..', '..', 'io-cli', 'test', 'stub-rest.mjs')].find((f) => fs.existsSync(f));
const { startStub, GOOD_TOKEN } = await import(pathToFileURL(stubPath).href);

const origLog = console.log;
let stub;
before(async () => { stub = await startStub(); console.log = () => {}; });
after(async () => { console.log = origLog; await stub.close(); });

async function connect(token) {
  const env = { IO_API: stub.api, SITE: stub.url };
  const client = new Client({ name: 'io-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init = {}) => { const h = new Headers(init.headers || {}); h.set('Host', 'localhost'); return worker.fetch(new Request(url, { ...init, headers: h }), env, {}); },
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}
const textOf = (r) => (r.content || []).map((c) => c.text).join('\n');
const nextOf = (t) => (t.match(/\nNext: (.*)$/) || [])[1];

test('#25: list_topics and follow_topic name the follow_topic and unfollow_topic tools', async () => {
  const c = await connect(GOOD_TOKEN);
  let r = await c.callTool({ name: 'list_topics', arguments: {} });
  assert.ok(!r.isError, textOf(r));
  assert.equal(nextOf(textOf(r)), 'follow_topic');
  r = await c.callTool({ name: 'follow_topic', arguments: { text: 'ISRO', tier: 'daily' } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(nextOf(textOf(r)), 'list_topics, unfollow_topic');
  await c.close();
});

test('#25: every rel in the map names a real tool, and both renderings use it', () => {
  for (const [rel, tool] of Object.entries(REL_TO_TOOL)) assert.ok(TOOL_NAMES.includes(tool), `${rel} -> ${tool}`);
  const next = [{ rel: 'start', method: 'POST' }, { rel: 'follow', method: 'POST' }, { rel: 'unfollow', method: 'DELETE' }];
  assert.equal(nextLine(next), '\nNext: signup_start, follow_topic, unfollow_topic');
  assert.deepEqual(toolNext(next), [{ rel: 'start', tool: 'signup_start' }, { rel: 'follow', tool: 'follow_topic' }, { rel: 'unfollow', tool: 'unfollow_topic' }]);
  // An unknown rel still shows as METHOD rel rather than being dropped.
  assert.equal(nextLine([{ rel: 'tokens', method: 'GET' }]), '\nNext: GET tokens');
});
