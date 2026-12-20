// The Workers runtime (workerd) reads every named export of the entry module as an
// entrypoint: each must be a function (a class) or an object of handler functions. A
// plain value, such as a string, stops `wrangler dev` and a deploy from starting:
//   Incorrect type for map entry 'ACCEPT_HELP': the provided value is not of type
//   'function or ExportedHandler'.
//   node --test test/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as entry from '../src/index.js';
import { INSTRUCTIONS, buildServer } from '../src/server.js';
import { ACCEPT_HELP } from '../src/transport.js';

/** What workerd accepts for one export of the entry module, or why not. */
function workerdRefuses(name, value) {
  if (typeof value === 'function') return null;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const bad = Object.entries(value).filter(([, v]) => typeof v !== 'function').map(([k]) => k);
    return bad.length ? `${name} is an object with non-function members ${bad.join(', ')}` : null;
  }
  return `${name} is a ${value === null ? 'null' : typeof value}, not a function or ExportedHandler`;
}

test('every export of the entry module is acceptable to workerd', () => {
  const refused = Object.entries(entry).map(([k, v]) => workerdRefuses(k, v)).filter(Boolean);
  assert.deepEqual(refused, []);
  assert.equal(typeof entry.default.fetch, 'function');
});

test('the entry module exports only its fetch handler; the server and transport helpers live beside it', () => {
  assert.deepEqual(Object.keys(entry), ['default']);
  assert.match(INSTRUCTIONS, /call get_today first/);
  assert.equal(typeof buildServer, 'function');
  assert.match(ACCEPT_HELP, /^Not Acceptable/);
});
