import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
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
  assert.equal(none.connection, null); await none.start(); none.stop();
  assert.match((await none.state()).problem, /not set/);
});
test('the engine starts on loopback with launch blocking off, restarts a few times, and stays down after stop', async () => {
  const dir = folder(), home = mkdtempSync(join(tmpdir(), 'home-')), started = [], ended = [];
  const b = await createBasalt({ home, env: { BASALT_DIR: dir, Path: 'P', STRATA_SHUTDOWN_TOKEN: 't', CUDA_LAUNCH_BLOCKING: '1' }, freePort: async () => 9001, restartMs: 1, end: c => ended.push(c),
    spawnProcess: (exe, args, options) => { const c = child(); started.push({ exe, args, options, c }); return c; } });
  await Promise.all([b.start(), b.start()]);
  assert.equal(started.length, 1);
  const { args, options } = started[0];
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1');
  assert.equal(args[args.indexOf('--port') + 1], '9001');
  assert.equal(options.env.CUDA_LAUNCH_BLOCKING, '0');
  assert.match(options.env.Path, /cu13.*P$/);
  assert.equal(options.env.PATH, undefined);
  assert.equal(options.env.STRATA_SHUTDOWN_TOKEN, undefined);
  for (let i = 0; i < 6; i++) { started.at(-1).c.emit('close', 1); await tick(20); }
  assert.equal(started.length, 4, 'three restarts, then it stays down');
  assert.match((await b.state()).problem, /Basalt stopped/);
  const again = await createBasalt({ home, env: { BASALT_DIR: dir }, freePort: async () => 9001, restartMs: 1, end: c => ended.push(c), spawnProcess: () => { const c = child(); started.push({ c }); return c; } });
  await again.start(); const n = started.length; again.stop(); started.at(-1).c.emit('close', 0); await tick(20);
  assert.equal(ended.length, 1); assert.equal(started.length, n);
});
test('the built-in connection is offered and resolved but never saved, edited or removed', async () => {
  const dir = folder(), directory = mkdtempSync(join(tmpdir(), 'prov-'));
  const { connection } = await createBasalt({ home: directory, env: { BASALT_DIR: dir } });
  connection.baseUrl = 'http://127.0.0.1:9001/v1';
  const p = createModelProviders({ directory, builtIn: [connection] });
  const selection = { connectionId: 'basalt', modelId: 'qwen4-35b-a3b' };
  assert.equal(p.list().connections[0].builtIn, true);
  assert.equal(p.resolve(selection).model.contextMax, 65536);
  assert.equal(p.resolve({ connectionId: 'basalt', modelId: 'old-alias' }).model.id, 'qwen4-35b-a3b');
  assert.throws(() => p.save({ id: 'basalt', kind: 'custom', name: 'x', baseUrl: 'http://evil/v1', protocol: 'openai-chat', models: [{ id: 'a' }] }), /no longer exists/);
  p.save({ kind: 'custom', name: 'other', baseUrl: 'http://127.0.0.1:1/v1', protocol: 'openai-chat', models: [{ id: 'a' }] });
  p.remove('basalt');
  assert.equal(p.resolve(selection).connection.baseUrl, 'http://127.0.0.1:9001/v1');
  assert.deepEqual(createModelProviders({ directory }).list().connections.map(c => c.name), ['other']);
  assert.ok(existsSync(join(directory, 'model-providers.json')));
});
test('a new context size is written to the config, restarts the server once, and is refused while an answer is written', async () => {
  const dir = folder(), home = mkdtempSync(join(tmpdir(), 'home-')), started = []; let busy = true, told = 0;
  const b = await createBasalt({ home, env: { BASALT_DIR: dir }, freePort: async () => 9001 + started.length, restartMs: 1, changed: () => told++, end: c => setImmediate(() => c.emit('close', 1)),
    fetchImpl: async () => ({ json: async () => ({ status: 'ok', busy }) }), spawnProcess: () => { const c = child(); started.push(c); return c; } });
  await b.start();
  const saved = () => JSON.parse(readFileSync(join(dir, 'basalt_config.json'), 'utf8')).models[0];
  await assert.rejects(b.setContext('qwen4-35b-a3b', 131072), /still being written/);
  await assert.rejects(b.setContext('qwen4-35b-a3b', 5), /listed/);
  assert.equal(saved()['max-context'], 65536); assert.equal(started.length, 1);
  busy = false; await b.setContext('qwen4-35b-a3b', 131072); await tick(20);
  assert.equal(saved()['max-context'], 131072); assert.equal(saved().vision, 'dynamic');
  assert.equal(started.length, 2); assert.equal(b.connection.models[0].contextMax, 131072); assert.match(b.connection.baseUrl, /:9002\/v1$/); assert.ok(told >= 2);
  b.stop();
});
