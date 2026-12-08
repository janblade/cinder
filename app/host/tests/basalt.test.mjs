import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBasalt, findBasalt } from '../server/basalt.mjs';
import { createModelProviders } from '../server/model-providers.mjs';

const EXE = process.platform === 'win32' ? 'basalt.exe' : 'basalt';
function folder(releases = ['basalt-0.7.1'], config = { models: [{ model: 'm.basalt', alias: 'qwen4-35b-a3b', 'max-context': 65536, vision: 'dynamic' }] }) {
  const dir = mkdtempSync(join(tmpdir(), 'basalt-'));
  for (const r of releases) { mkdirSync(join(dir, r, 'bin'), { recursive: true }); writeFileSync(join(dir, r, 'bin', EXE), ''); }
  writeFileSync(join(dir, 'basalt_config.json'), JSON.stringify(config));
  return dir;
}
const child = () => Object.assign(new EventEmitter(), { pid: 1, stdout: new PassThrough(), stderr: new PassThrough() });
const tick = ms => new Promise(r => setTimeout(r, ms));

test('the newest release is used, by number', () => {
  const dir = folder(['basalt-0.7.1', 'basalt-0.10.0', 'basalt-0.9.2']);
  assert.equal(findBasalt({ home: dir, env: { BASALT_DIR: dir } }).version, '0.10.0');
});
test('a missing folder, release or alias is a problem in words, not a crash', async () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'));
  assert.match(findBasalt({ home, env: {} }).problem, /not set/);
  assert.match(findBasalt({ home, env: { BASALT_DIR: folder([]) } }).problem, /No basalt-<version>/);
  assert.match(findBasalt({ home, env: { BASALT_DIR: folder(undefined, { models: [{ model: 'x' }] }) } }).problem, /alias/);
  const none = await createBasalt({ home, env: {} });
  assert.equal(none.connection, null); none.start(); none.stop();
});
test('the engine starts on loopback with launch blocking off, restarts a few times, and stays down after stop', async () => {
  const dir = folder(), home = mkdtempSync(join(tmpdir(), 'home-')), started = [], ended = [];
  const b = await createBasalt({ home, env: { BASALT_DIR: dir, Path: 'P', CUDA_LAUNCH_BLOCKING: '1' }, freePort: async () => 9001, restartMs: 1, end: c => ended.push(c),
    spawnProcess: (exe, args, options) => { const c = child(); started.push({ exe, args, options, c }); return c; } });
  b.start(); b.start();
  assert.equal(started.length, 1);
  const { args, options } = started[0];
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1');
  assert.equal(args[args.indexOf('--port') + 1], '9001');
  assert.equal(options.env.CUDA_LAUNCH_BLOCKING, '0');
  assert.match(options.env.Path, /cu13.*P$/);
  assert.equal(options.env.PATH, undefined);
  for (let i = 0; i < 6; i++) { started.at(-1).c.emit('close', 1); await tick(20); }
  assert.equal(started.length, 4, 'three restarts, then it stays down');
  const again = await createBasalt({ home, env: { BASALT_DIR: dir }, freePort: async () => 9001, restartMs: 1, end: c => ended.push(c), spawnProcess: () => { const c = child(); started.push({ c }); return c; } });
  again.start(); const n = started.length; again.stop(); started.at(-1).c.emit('close', 0); await tick(20);
  assert.equal(ended.length, 1); assert.equal(started.length, n);
});
test('the built-in connection is offered and resolved but never saved, edited or removed', async () => {
  const dir = folder(), directory = mkdtempSync(join(tmpdir(), 'prov-'));
  const { connection } = await createBasalt({ home: directory, env: { BASALT_DIR: dir }, freePort: async () => 9001 });
  const p = createModelProviders({ directory, builtIn: [connection] });
  const selection = { connectionId: 'basalt', modelId: 'qwen4-35b-a3b' };
  assert.equal(p.list().connections[0].builtIn, true);
  assert.equal(p.resolve(selection).model.contextMax, 65536);
  assert.throws(() => p.save({ id: 'basalt', kind: 'custom', name: 'x', baseUrl: 'http://evil/v1', protocol: 'openai-chat', models: [{ id: 'a' }] }), /no longer exists/);
  p.save({ kind: 'custom', name: 'other', baseUrl: 'http://127.0.0.1:1/v1', protocol: 'openai-chat', models: [{ id: 'a' }] });
  p.remove('basalt');
  assert.equal(p.resolve(selection).connection.baseUrl, 'http://127.0.0.1:9001/v1');
  assert.deepEqual(createModelProviders({ directory }).list().connections.map(c => c.name), ['other']);
  assert.ok(existsSync(join(directory, 'model-providers.json')));
});
