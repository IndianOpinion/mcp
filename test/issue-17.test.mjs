// IndianOpinion/mcp #17: `npm run dev` must boot. In the module Worker format
// workerd treats every named export of the entry module as an entrypoint and
// refuses to start when one is not a function, class or handler object ("Incorrect
// type for map entry 'ACCEPT_HELP': the provided value is not of type 'function or
// ExportedHandler'"). `npm test` and `npm run check` (a dry run) never start
// workerd, so this test pins the rule. No network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as entry from '../src/index.js';

test('#17: the entry module exports only the default handler and functions or classes', () => {
  assert.equal(typeof entry.default, 'object');
  assert.equal(typeof entry.default.fetch, 'function');
  for (const [name, value] of Object.entries(entry)) {
    if (name === 'default') continue;
    assert.equal(typeof value, 'function', `named export ${name} of src/index.js is a ${typeof value}; workerd refuses to start with it`);
  }
});
