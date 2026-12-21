// IndianOpinion/mcp #20: an inverted since/until window returned an empty result
// that read like "no news matched". It is now a tool error naming both values,
// in the style of the malformed-date error, and no REST call is made, also when
// the window comes from a cursor. since, until and updated_since must be ISO 8601
// dates or times: Date.parse alone let "1" through to the origin as it was.
// In this server the date format is part of each tool's input schema, so a bad
// date is refused by the schema check with the field's name; an error result keeps
// its details in _meta (#43), and a cursor is server-issued, so any bad field in
// one is refused as bad_cursor.
// Worker in process against the REST stub; no network.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.js';
import { isIsoTime, errorDetails } from '../src/tools.js';
import { b64urlEncode } from '../src/render.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const stubPath = [path.join(HERE, 'stub-rest.mjs'), path.join(HERE, '..', '..', 'io-cli', 'test', 'stub-rest.mjs')].find((f) => fs.existsSync(f));
const { startStub } = await import(pathToFileURL(stubPath).href);

const origLog = console.log;
let stub;
before(async () => { stub = await startStub({ briefsNative: true }); console.log = () => {}; });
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
const briefsCalls = () => stub.requests.filter((q) => q.path.endsWith('/briefs')).length;

test('#20: until earlier than or equal to since is refused before the REST call', async () => {
  const c = await connect();
  for (const [since, until] of [['2026-11-10T00:00:00Z', '2026-11-09T00:00:00Z'], ['2026-11-10T00:00:00Z', '2026-11-10T00:00:00Z'], ['2026-11-10T05:30:00+05:30', '2026-11-09T23:00:00Z']]) {
    const before = briefsCalls();
    const r = await c.callTool({ name: 'search_briefs', arguments: { since, until } });
    assert.ok(r.isError, `${since} .. ${until}: ${textOf(r)}`);
    assert.equal(textOf(r), `until must be later than since; you sent since "${since}" and until "${until}". Swap them or widen the window. (error: invalid_window)`);
    assert.equal(r.structuredContent, undefined);
    assert.deepEqual(errorDetails(r), { ok: false, error: 'invalid_window', status: 400, field: 'until' });
    assert.equal(briefsCalls(), before, 'no REST call for an impossible window');
  }
  // A real window still works, and a malformed date keeps its own message.
  let r = await c.callTool({ name: 'search_briefs', arguments: { since: '2026-10-01T00:00:00Z', until: '2026-10-03T00:00:00Z' } });
  assert.ok(!r.isError, textOf(r));
  r = await c.callTool({ name: 'search_briefs', arguments: { since: 'yesterday', until: '2026-10-03T00:00:00Z' } });
  assert.match(textOf(r), /since: must be an ISO 8601 date or date-time/);
  await c.close();
});

test('#20: since, until and updated_since must be ISO 8601 dates or times, never forwarded raw', async () => {
  const c = await connect();
  // The schema checks the shape; the handler checks the calendar day and the clock, naming the value.
  for (const [field, value, byHandler] of [['since', '1'], ['until', '2026'], ['since', '2026-02-30', true], ['until', '2026-10-02T24:00:00Z', true], ['updated_since', '1'], ['updated_since', 'last tuesday']]) {
    const before = briefsCalls();
    const r = await c.callTool({ name: 'search_briefs', arguments: { [field]: value } });
    assert.ok(r.isError, `${field} ${value}: ${textOf(r)}`);
    assert.equal(r.structuredContent, undefined);
    if (byHandler) {
      assert.match(textOf(r), new RegExp(`^${field} must be an ISO 8601 date or date-time .*; you sent "${value}"\\.`));
      assert.deepEqual(errorDetails(r), { ok: false, error: 'invalid_field', status: 400, field });
    } else {
      assert.match(textOf(r), new RegExp(`${field}: must be an ISO 8601 date or date-time`));
    }
    assert.equal(briefsCalls(), before, 'no REST call for a value that is not a date');
  }
  for (const value of ['2026-10-01', '2026-10-01T05:30', '2026-10-01T05:30:00.5+05:30']) {
    const r = await c.callTool({ name: 'search_briefs', arguments: { since: value } });
    assert.ok(!r.isError, `${value}: ${textOf(r)}`);
  }
  await c.close();
});

test('#20: a cursor carrying an inverted window or a bad date is refused the same way', async () => {
  const c = await connect();
  for (const [cur, re] of [
    [b64urlEncode({ native: 'x', s: '2026-11-10T00:00:00Z', u: '2026-11-09T00:00:00Z' }), /^until must be later than since/],
    [b64urlEncode({ native: 'x', s: '1' }), /^That cursor is not one this server issued/],
  ]) {
    const before = briefsCalls();
    const r = await c.callTool({ name: 'search_briefs', arguments: { cursor: cur } });
    assert.ok(r.isError, textOf(r));
    assert.match(textOf(r), re);
    assert.equal(briefsCalls(), before);
  }
  await c.close();
});

test('#20: isIsoTime', () => {
  for (const v of ['2026-10-02', '2024-02-29', '2026-10-02T00:00:00Z', '2026-10-02T05:30', '2026-10-02 10:00:00', '2026-10-02T11:00:00.123+05:30', '2026-10-02T11:00:00+0530']) assert.equal(isIsoTime(v), true, v);
  for (const v of ['1', '2026', '2026-1-2', '2025-02-29', '2026-13-01', '2026-10-02T24:00:00Z', '2026-10-02T10:00:00+25:00', '2026-10-02T10Z', 'yesterday', '', null, 20261002]) assert.equal(isIsoTime(v), false, String(v));
});
