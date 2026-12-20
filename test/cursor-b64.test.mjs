// Search cursors are base64url JSON, decoded by b64urlDecode. The decoder must stay strict
// about UTF-8: a cursor whose bytes are not valid UTF-8 is corrupt or forged and decodes to
// null (the old escape/decodeURIComponent pair threw on it), never to JSON with U+FFFD in it.
// No network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { b64urlEncode, b64urlDecode } from '../src/render.js';

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');

test('cursor: non-ASCII round-trips, and the encoding is base64url without padding', () => {
  const obj = { native: 'abc', q: 'मुंबई मेट्रो', c: 'Café', o: 20 };
  const enc = b64urlEncode(obj);
  assert.doesNotMatch(enc, /[+/=]/);
  assert.equal(enc, Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url'));
  assert.deepEqual(b64urlDecode(enc), obj);
});

test('cursor: bytes that are not valid UTF-8 decode to null, not to replacement characters', () => {
  for (const bad of [
    [...Buffer.from('{"q":"'), 0xff, ...Buffer.from('"}')],
    [...Buffer.from('{"q":"'), 0xc3, ...Buffer.from('"}')], // a truncated two-byte sequence
    [...Buffer.from('{"q":"'), 0xed, 0xa0, 0x80, ...Buffer.from('"}')], // an encoded surrogate
  ]) assert.equal(b64urlDecode(b64url(bad)), null, Buffer.from(bad).toString('hex'));
  assert.equal(b64urlDecode('!!!not-base64!!!'), null);
  assert.equal(b64urlDecode(b64url(Buffer.from('not json'))), null);
});
