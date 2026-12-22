import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBasalt, findBasalt } from '../server/basalt.mjs';
import { CATALOG, createDownloads } from '../server/basalt-models.mjs';
import { createHash } from 'node:crypto';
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
  const dir = folder(), started = []; let busy = true, told = 0;
  const b = await fake(dir, { started, busy: () => busy, changed: () => told++ });
  await b.start();
  await assert.rejects(b.setSettings('qwen4-35b-a3b', { context: '131072' }), /still working/);
  assert.equal(saved(dir)[0]['max-context'], 65536); assert.equal(started.length, 1);
  busy = false; await assert.rejects(b.setSettings('qwen4-35b-a3b', { context: '5' }), /listed/);
  await b.setSettings('qwen4-35b-a3b', { context: '131072' }); await tick(20);
  assert.equal(saved(dir)[0]['max-context'], 131072); assert.equal(saved(dir)[0].vision, 'dynamic');
  assert.equal(started.length, 2); assert.equal(b.connection.models[0].contextMax, 131072); assert.match(b.connection.baseUrl, /:9002\/v1$/); assert.ok(told >= 2);
  b.stop();
});
const saved = dir => JSON.parse(readFileSync(join(dir, 'basalt_config.json'), 'utf8')).models;
const fake = (dir, { started = [], busy = () => false, changed, answering, loading = () => false, refuse = false } = {}) => createBasalt({ home: mkdtempSync(join(tmpdir(), 'home-')), env: { BASALT_DIR: dir }, freePort: async () => 9001 + started.length, restartMs: 1, changed, answering, end: c => setImmediate(() => c.emit('close', 1)),
  hardware: async () => ({ vramGb: 16, ramGb: 64 }), fetchImpl: async (url, o = {}) => ({ ok: !(o.method && refuse), status: 409, json: async () => ({ data: [], busy: busy(), error: { message: 'a request is running' }, models: [{ status: { value: loading() ? 'loading' : 'unloaded' } }] }) }), spawnProcess: () => { const c = child(); started.push(c); return c; } });

test('a model can become the default without a restart, and be deleted with its file; the last one and a foreign file stay', async () => {
  const gemma = CATALOG.find(m => m.id === 'gemma-4-12b');
  const dir = folder(undefined, { models: [{ model: 'm.basalt', alias: 'mine' }, { model: `models/${gemma.file}`, alias: gemma.id }] }), started = [];
  mkdirSync(join(dir, 'models')); const file = join(dir, 'models', gemma.file); writeFileSync(file, 'x');
  const b = await fake(dir, { started }); await b.start();
  await b.setDefault(gemma.id);
  assert.deepEqual(saved(dir).map(m => m.alias), [gemma.id, 'mine']); assert.equal(started.length, 1); assert.equal(b.connection.models[0].name, 'Gemma 4 12B');
  assert.equal((await b.state()).models.find(m => m.id === 'mine').deletesFile, false);
  await b.remove(gemma.id);
  assert.deepEqual(saved(dir).map(m => m.alias), ['mine']); assert.equal(existsSync(file), false); assert.equal(started.length, 2);
  const s = await b.state();
  assert.match(s.models.find(m => m.id === 'gemma-4-31b').blocked, /32 GB/); assert.equal(s.models.find(m => m.id === gemma.id).blocked, null);
  await assert.rejects(b.download('gemma-4-31b'), /32 GB/);
  b.stop();
});

const data = Buffer.alloc(300_000, 7), item = { id: 'a', name: 'A', file: 'a.basalt', size: data.length, sha256: createHash('sha256').update(data).digest('hex'), url: 'https://x/a' };
const ended = async d => { for (let i = 0; i < 400 && d.list().active; i++) await tick(5); return d.list().items[0]; };
test('a download that breaks off resumes where it ended, is checked, and only then installed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-')), ranges = [], got = [];
  const fetchImpl = async (_, { headers }) => {
    const from = Number(/\d+/.exec(headers.range ?? '0')[0]); ranges.push(from);
    const broken = ranges.length === 1;
    const body = new ReadableStream({ async start(c) { c.enqueue(new Uint8Array(data.subarray(from, broken ? 100_000 : undefined))); await tick(30); if (broken) c.error(new Error('lost')); else c.close(); } });
    return new Response(body, { status: from ? 206 : 200, headers: from ? { 'content-range': `bytes ${from}-${data.length - 1}/${data.length}` } : {} });
  };
  const d = createDownloads({ dir, catalog: [item], installed: async m => got.push(m.id), fetchImpl, freeBytes: () => 1e12, retryMs: 1 });
  d.start('a'); assert.throws(() => d.start('a'), /already/);
  assert.equal((await ended(d)).state, 'done');
  assert.deepEqual(ranges, [0, 100_000]); assert.deepEqual(got, ['a']);
  assert.deepEqual(readFileSync(join(dir, 'a.basalt')), data); assert.equal(existsSync(join(dir, 'a.basalt.part')), false);
});
test('a damaged file is deleted, a full drive is refused, pause keeps the part and cancel removes it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-')), got = [], part = join(dir, 'a.basalt.part'), options = { dir, catalog: [item], installed: async () => got.push(1), freeBytes: () => 1e12, retryMs: 1 };
  const bad = createDownloads({ ...options, fetchImpl: async () => new Response(Buffer.alloc(data.length, 8)) });
  bad.start('a'); const row = await ended(bad);
  assert.equal(row.state, 'failed'); assert.match(row.error, /damaged/); assert.equal(existsSync(part), false); assert.equal(got.length, 0);
  assert.throws(() => createDownloads({ ...options, freeBytes: () => 1e9 }).start('a'), /Not enough space/);
  const slow = (_, { signal }) => Promise.resolve(new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1000)); signal.addEventListener('abort', () => c.error(signal.reason)); } })));
  const d = createDownloads({ ...options, fetchImpl: slow });
  d.start('a'); await tick(60); await d.pause('a');
  assert.equal(d.list().items[0].state, 'paused'); assert.equal(existsSync(part), true);
  assert.equal(createDownloads(options).list().items[0].state, 'paused', 'a part from an earlier run can be resumed');
  await d.cancel('a'); assert.equal(existsSync(part), false); assert.equal(d.list().items.length, 0);
});
test('no restart while the app is answering or a model loads; a file another entry uses is neither offered nor deleted; a leftover file can be', async () => {
  const gemma = CATALOG.find(m => m.id === 'gemma-4-12b'), ink = CATALOG.find(m => m.id === 'inkling-2-mini');
  const dir = folder(undefined, { models: [{ model: 'm.basalt', alias: 'qwen4-35b-a3b' }, { model: `models/${gemma.file}`, alias: 'my-gemma' }] });
  mkdirSync(join(dir, 'models')); for (const m of [gemma, ink]) writeFileSync(join(dir, 'models', m.file), 'x');
  let answering = true, loading = false; const started = [];
  const b = await fake(dir, { started, answering: () => answering, loading: () => loading }); await b.start();
  await assert.rejects(b.setSettings('qwen4-35b-a3b', { context: '131072' }), /still working/);
  answering = false; loading = true; await assert.rejects(b.setSettings('qwen4-35b-a3b', { context: '131072' }), /still working/);
  loading = false;
  const s = await b.state();
  assert.equal(s.models.some(m => m.id === gemma.id), false); assert.equal(s.models.find(m => m.id === ink.id).onDisk, true);
  await assert.rejects(b.remove(gemma.id), /Another entry/); assert.ok(existsSync(join(dir, 'models', gemma.file)));
  await b.remove(ink.id); assert.equal(existsSync(join(dir, 'models', ink.file)), false); assert.equal(started.length, 1);
  b.stop();
});
test('settings take listed values only, keep the rest of the entry, and a file the person added is never deleted', async () => {
  const dir = folder(undefined, { models: [{ model: 'models/q', alias: 'qwen4-35b-a3b', 'max-context': 65536, kv: 'k8v4', 'resident-budget-gib': 10, custom: 1 }] }), own = join(dir, 'My Model.basalt'); writeFileSync(own, 'x');
  const b = await fake(dir); await b.start();
  const shown = async key => (await b.state()).models[0].settings.find(f => f.key === key);
  assert.equal((await shown('kv')).value, 'k8v4'); assert.equal((await shown('drafting')).value, 'dflash2');
  await b.setSettings('qwen4-35b-a3b', { drafting: 'off', ram: '', idle: '1800', temperature: '0', vram: '4096' });
  assert.deepEqual(saved(dir)[0], { model: 'models/q', alias: 'qwen4-35b-a3b', 'max-context': 65536, kv: 'k8v4', custom: 1, spec: 0, 'idle-unload': 1800, temperature: 0, 'vram-reserve-mib': 4096 });
  await b.setSettings('qwen4-35b-a3b', { drafting: 'mtp' }); assert.equal(saved(dir)[0].spec, undefined); assert.equal(saved(dir)[0].drafter, 'mtp');
  await assert.rejects(b.setSettings('qwen4-35b-a3b', { temperature: '9', context: '16384' }), /listed/); await assert.rejects(b.setSettings('qwen4-35b-a3b', { 'shared-expert-arena': 'x' }), /listed/);
  assert.equal(saved(dir)[0]['max-context'], 65536);
  await assert.rejects(b.addFile('x.basalt'), /full path/); await assert.rejects(b.addFile(join(dir, 'a.gguf')), /basalt file/); await assert.rejects(b.addFile(join(dir, 'no.basalt')), /does not exist/);
  await b.addFile(`"${own}"`); assert.equal(saved(dir)[1].alias, 'my-model'); await assert.rejects(b.addFile(own), /already/);
  await b.remove('my-model'); assert.ok(existsSync(own)); assert.equal(saved(dir).length, 1);
  b.stop();
});
test('load and unload go to Basalt, and its refusal is said', async () => {
  const b = await fake(folder(), { answering: () => true }); await b.start();
  await b.unload('qwen4-35b-a3b'); await b.load('qwen4-35b-a3b'); await tick(10); b.stop();   // an agent that waits for the person does not block them
  const no = await fake(folder(), { refuse: true }); await no.start();
  await assert.rejects(no.unload('qwen4-35b-a3b'), /request is running/);
  await no.load('qwen4-35b-a3b'); await tick(10); assert.match((await no.state()).models[0].error, /request is running/); no.stop();
});

test('the state names the engine console only while the server answers, at the port it runs on', async () => {
  const dir = folder();
  const b = await fake(dir);
  assert.equal((await b.state()).console, null);
  await b.start();
  assert.equal((await b.state()).console, 'http://127.0.0.1:9001/');
  b.stop();
});
