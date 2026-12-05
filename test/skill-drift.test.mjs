// public/agents/skill/SKILL.md is a committed copy of the CLI's skill/SKILL.md, written by
// `npm run build:cli`. A build overwrites it silently, so drift went unseen. `--check` (npm run
// check:skill) compares the two and writes nothing; CI runs it against the latest CLI release
// before the build. No network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'build-cli-assets.mjs');
const COMMITTED = path.join(ROOT, 'public', 'agents', 'skill', 'SKILL.md');

function fakeCli(skill, version = '9.9.9') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'io-fake-cli-'));
  fs.mkdirSync(path.join(dir, 'skill'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'indianopinion', version, engines: { node: '>=20' } }));
  fs.writeFileSync(path.join(dir, 'skill', 'SKILL.md'), skill);
  return dir;
}
const check = (cli) => spawnSync(process.execPath, [SCRIPT, '--check'], { env: { PATH: process.env.PATH, IO_CLI_DIR: cli }, encoding: 'utf8' });

test('--check passes when the committed SKILL.md is the CLI one, and writes nothing', () => {
  const before = fs.readFileSync(COMMITTED, 'utf8');
  const cli = fakeCli(before);
  const r = check(cli);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /matches the CLI 9\.9\.9/);
  assert.equal(fs.readFileSync(COMMITTED, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(cli, 'indianopinion-9.9.9.tgz')), false, 'no npm pack');
});

test('--check fails with a clear message when the CLI skill file has moved on', () => {
  const before = fs.readFileSync(COMMITTED, 'utf8');
  const r = check(fakeCli(before.replace('`topics list`', '`topics list --limit N`')));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /public\/agents\/skill\/SKILL\.md is stale/);
  assert.match(r.stderr, /CLI 9\.9\.9/);
  assert.match(r.stderr, /npm run build:cli/);
  assert.equal(fs.readFileSync(COMMITTED, 'utf8'), before, 'the committed copy is left alone');
});
