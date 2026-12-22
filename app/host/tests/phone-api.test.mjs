/**
 * The phone routes of the share listener (/cinder/v1/*) and the Basalt routing of plain /v1, against a real host started from source with its own profile,
 * its own ports and a stand-in Basalt engine (a copy of node named basalt, running tests/fixtures/standin-basalt-serve.cjs). Nothing of an installed app is touched.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const delay = ms => new Promise(r => setTimeout(r, ms));
async function freePort() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
const KEY = 'sk-strata-test-key';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let home, basaltDir, host, app, share, events, seen = '';
const bearer = (key = KEY) => ({ authorization: `Bearer ${key}` });
const jsonHeaders = (key = KEY) => ({ ...bearer(key), 'content-type': 'application/json' });
const phone = (path, init = {}) => fetch(`${share}/cinder/v1/${path}`, init);
const post = (path, body, key) => phone(path, { method: 'POST', headers: jsonHeaders(key), body: JSON.stringify(body) });
const requests = async () => (await readFile(join(basaltDir, 'requests.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
async function sse(res) {
  const out = [];
  let buffer = '';
  for await (const chunk of res.body) {
    buffer += Buffer.from(chunk).toString('utf8');
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
      const name = /^event: (.*)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
      if (name) out.push({ name, data: JSON.parse(data) });
    }
  }
  return out;
}

test.before(async () => {
  home = await mkdtemp(join(tmpdir(), 'cinder-phone-'));
  basaltDir = join(home, 'basalt');
  const release = join(basaltDir, 'basalt-9.0.0');
  await mkdir(join(release, 'bin'), { recursive: true });
  const exe = join(release, 'bin', process.platform === 'win32' ? 'basalt.exe' : 'basalt');
  await copyFile(process.execPath, exe); await chmod(exe, 0o755);
  await copyFile(join(root, 'tests', 'fixtures', 'standin-basalt-serve.cjs'), join(release, 'serve'));
  await writeFile(join(basaltDir, 'basalt_config.json'), JSON.stringify({ models: [{ model: 'm.basalt', alias: 'qwen4-35b-a3b', 'max-context': 65536 }, { model: 'n.basalt', alias: 'small-one', 'max-context': 8192 }] }));
  const appPort = await freePort(), sharePort = await freePort();
  const env = {
    ...process.env, STRATA_HOME: home, STRATA_MODELS_DIR: join(home, 'models'), STRATA_PORT: String(appPort), STRATA_SHARE_PORT: String(sharePort),
    STRATA_TUNNEL_PORT: String(await freePort()), STRATA_REAL_ENGINE: '1', BASALT_DIR: basaltDir,
    STRATA_SETTINGS_FILE: join(home, 'app-settings.json'), STRATA_COMPONENTS_DIR: join(home, 'components'),
    LOCALAPPDATA: join(home, 'Local'), APPDATA: join(home, 'Roaming'), XDG_DATA_HOME: join(home, 'xdg-data'), XDG_STATE_HOME: join(home, 'xdg-state'), XDG_CONFIG_HOME: join(home, 'xdg-config'),
  };
  host = spawn(process.execPath, ['server/index.mjs'], { cwd: root, stdio: 'ignore', env });
  host.exit = new Promise(r => host.once('exit', r));
  app = `http://127.0.0.1:${appPort}`;
  let up = false;
  for (let i = 0; i < 200 && !up; i++) { try { up = (await fetch(`${app}/api/health`)).ok; } catch { await delay(100); } }
  assert.ok(up, 'host started');
  share = `http://127.0.0.1:${sharePort}`;
  const patched = await fetch(`${app}/api/serving`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: KEY }) });
  assert.equal(patched.status, 200);
  const shared = await fetch(`${app}/api/serving/share`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
  assert.equal(shared.status, 200);
  // The stand-in engine takes a moment to listen.
  for (let i = 0; i < 100; i++) { const r = await fetch(`${share}/v1/models`, { headers: bearer() }).catch(() => null); if (r?.ok && (await r.json()).data.some(m => m.id === 'qwen4-35b-a3b' && m.loaded)) break; await delay(100); }
  // The PC window's event stream.
  events = new AbortController();
  fetch(`${app}/api/events`, { signal: events.signal }).then(async res => { for await (const c of res.body) seen += Buffer.from(c).toString('utf8'); }).catch(() => {});
});
test.after(async () => {
  events?.abort();
  host?.kill('SIGKILL'); await host?.exit;
  await rm(home, { recursive: true, force: true }).catch(() => {});
});

test('the share listener answers Basalt: /v1/models lists its models and a chat completion reaches the engine (strata_* fields dropped)', async () => {
  const models = await (await fetch(`${share}/v1/models`, { headers: bearer() })).json();
  const own = models.data.filter(m => m.owned_by === 'basalt');
  assert.deepEqual(own.map(m => m.id), ['qwen4-35b-a3b', 'small-one']);
  assert.equal(own[0].loaded, true);
  assert.ok(own[0].name);
  const res = await fetch(`${share}/v1/chat/completions`, { method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ model: 'small-one', stream: true, strata_mcp: true, messages: [{ role: 'user', content: 'hi v1' }] }) });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Hello/); assert.match(text, /\[DONE\]/);
  const seenByEngine = (await requests()).find(r => r.messages?.at(-1)?.content === 'hi v1');
  assert.ok(seenByEngine, 'the engine got the request');
  assert.equal(seenByEngine.model, 'small-one');
  assert.equal('strata_mcp' in seenByEngine, false);
  assert.equal((await fetch(`${share}/v1/models`)).status, 401, 'plain /v1 still needs the key while one is set');
});

test('/cinder/v1 needs the key: 401 without one, with a wrong one, and when no key is set at all; plain /v1 may run keyless then', async () => {
  assert.equal((await phone('hello')).status, 401);
  assert.equal((await phone('hello', { headers: bearer('sk-wrong') })).status, 401);
  assert.equal((await phone('chats')).status, 401);
  assert.equal((await phone('chats', { method: 'POST', body: '{}' })).status, 401);
  const ok = await phone('hello', { headers: bearer() });
  assert.equal(ok.status, 200);
  const hello = await ok.json();
  assert.equal(hello.app, 'cinder');
  assert.ok(hello.version);
  assert.deepEqual(hello.models.map(m => [m.id, m.loaded]), [['qwen4-35b-a3b', true], ['small-one', true]]);
  // not on the app's own port
  const own = await fetch(`${app}/cinder/v1/hello`, { headers: bearer() });
  assert.equal((await own.text()).includes('"app":"cinder"'), false, 'the phone routes exist on the share listener only');

  const removed = await fetch(`${app}/api/serving`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: null }) });
  assert.equal(removed.status, 200);
  try {
    assert.equal((await fetch(`${share}/v1/models`)).status, 200, 'plain /v1 is allowed without a key');
    assert.equal((await phone('hello')).status, 401, '/cinder is not');
    assert.equal((await phone('hello', { headers: bearer('') })).status, 401);
    assert.equal((await phone('chats', { headers: { 'x-api-key': '' } })).status, 401);
  } finally {
    await fetch(`${app}/api/serving`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: KEY }) });
  }
});

test('chat ids are checked: path characters and reserved names are refused before any file is touched', async () => {
  for (const id of ['..%2Fevil', 'a.b', '%E0%A4%A', 'con', 'index', 'a%5Cb', 'x'.repeat(200), '%00', 'a%2F..%2Fb']) {
    for (const [method, suffix] of [['GET', ''], ['POST', '/send'], ['POST', '/stop']]) {
      const res = await phone(`chats/${id}${suffix}`, { method, headers: jsonHeaders(), ...(method === 'POST' ? { body: JSON.stringify({ message: 'x' }) } : {}) });
      assert.equal(res.status, 400, `${method} ${id}${suffix}`);
    }
  }
  assert.equal((await phone('chats/s_missing', { headers: bearer() })).status, 404);
  assert.equal((await post('chats/s_missing/send', { message: 'x' })).status, 404);
  assert.equal((await phone('nothing', { headers: bearer() })).status, 404);
});

test('a small route refuses a big body (413) and one that is not JSON (400)', async () => {
  // The host stops reading at the limit: the answer is a 413, or the connection is closed on a sender that is still writing; either way nothing is stored.
  const before = (await (await phone('chats', { headers: bearer() })).json()).length;
  const big = await phone('chats', { method: 'POST', headers: { ...jsonHeaders(), connection: 'close' }, body: JSON.stringify({ model: 'x'.repeat(200_000) }) }).then(r => r.status, () => 'closed');
  assert.ok(big === 413 || big === 'closed', String(big));
  assert.equal((await (await phone('chats', { headers: bearer() })).json()).length, before);
  const bad = await phone('chats', { method: 'POST', headers: jsonHeaders(), body: '{nope' });
  assert.equal(bad.status, 400);
  assert.equal((await post('chats', { model: 'no-such-model' })).status, 400);
});

test('new chat, send streams start / reasoning / delta / done, the messages land in the chat store, the PC is told, and tools are off whatever the chat was set to', async () => {
  const created = await post('chats', { model: 'small-one' });
  assert.equal(created.status, 200);
  const { id } = await created.json();
  assert.match(id, /^s_/);
  assert.deepEqual(await (await phone(`chats/${id}`, { headers: bearer() })).json(), { id, title: 'New conversation', model: 'small-one', messages: [], answering: false });

  // The PC window had set this chat to the agent with tools: the phone turn must ignore that.
  const file = await (await fetch(`${app}/api/chats/${id}`, { headers: { 'x-strata-client': 'ui' } })).json();
  const agentic = { ...file.session, preferences: { ...file.session.preferences, mode: 'agent', useTools: true, agent: true, access: 'full' } };
  assert.equal((await fetch(`${app}/api/chats/${id}`, { method: 'PUT', headers: { 'x-strata-client': 'ui', 'content-type': 'application/json' }, body: JSON.stringify(agentic) })).status, 200);

  seen = '';
  const res = await post(`chats/${id}/send`, { message: 'Say hello', model: 'qwen4-35b-a3b', thinking: 'high' });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const got = await sse(res);
  const names = got.map(e => e.name);
  assert.equal(names[0], 'start');
  assert.ok(got[0].data.requestId);
  assert.ok(names.includes('reasoning'));
  assert.equal(got.filter(e => e.name === 'delta').map(e => e.data.text).join(''), 'Hello from the stand-in');
  assert.equal(got.find(e => e.name === 'reasoning').data.text, 'Thinking it over. ');
  assert.equal(names.at(-1), 'done');
  assert.equal(got.at(-1).data.tokensOut, 5);
  assert.ok('tps' in got.at(-1).data);
  assert.equal(names.includes('error'), false);

  const chat = await (await phone(`chats/${id}`, { headers: bearer() })).json();
  assert.equal(chat.title, 'Say hello');
  assert.equal(chat.model, 'qwen4-35b-a3b');
  assert.deepEqual(chat.messages.map(m => [m.role, m.text]), [['user', 'Say hello'], ['assistant', 'Hello from the stand-in']]);
  assert.equal(chat.messages[1].reasoning, 'Thinking it over. ');
  assert.ok(chat.messages.every(m => typeof m.at === 'string'));
  // the same file the PC window reads
  const stored = (await (await fetch(`${app}/api/chats/${id}`, { headers: { 'x-strata-client': 'ui' } })).json()).session;
  assert.equal(stored.messages.length, 2);
  assert.equal(stored.messages[1].role, 'assistant');
  assert.equal(stored.messages[1].content, 'Hello from the stand-in');
  // the PC window's event stream got 'chats' events for this chat, from the phone
  for (let i = 0; i < 30 && !new RegExp(`event: chats\\ndata: [^\\n]*"id":"${id}"[^\\n]*cinder-phone`).test(seen); i++) await delay(50);
  assert.match(seen, new RegExp(`event: chats\\ndata: [^\\n]*"id":"${id}"[^\\n]*cinder-phone`));
  // the engine was asked as a plain chat: no tools, no tool switch, the model and level asked for, the stored turns replayed as text
  const asked = (await requests()).find(r => r.messages?.some(m => m.role === 'user' && /Say hello/.test(JSON.stringify(m.content))));
  assert.ok(asked);
  assert.equal(asked.model, 'qwen4-35b-a3b');
  for (const forbidden of ['tools', 'tool_choice', 'strata_mcp', 'functions']) assert.equal(forbidden in asked, false, forbidden);
  assert.equal(asked.chat_template_kwargs?.enable_thinking, true);
  assert.ok(Object.keys(asked).every(k => !/^strata_/.test(k)));

  // listed, newest first, with the title and model
  const list = await (await phone('chats', { headers: bearer() })).json();
  assert.equal(list[0].id, id);
  assert.equal(list[0].title, 'Say hello');
  assert.equal(list[0].model, 'qwen4-35b-a3b');
  assert.ok(list[0].updatedAt);

  // a second turn replays the first as history
  await sse(await post(`chats/${id}/send`, { message: 'And again', model: 'qwen4-35b-a3b' }));
  const second = (await requests()).findLast(r => /And again/.test(JSON.stringify(r.messages.at(-1).content)));
  assert.deepEqual(second.messages.filter(m => m.role !== 'system').map(m => m.role), ['user', 'assistant', 'user']);
});

test('send validates its body and keeps one turn per chat', async () => {
  const { id } = await (await post('chats', {})).json();
  assert.equal((await post(`chats/${id}/send`, {})).status, 400);
  assert.equal((await post(`chats/${id}/send`, { message: '   ' })).status, 400);
  assert.equal((await post(`chats/${id}/send`, { message: 'x', model: 'nope' })).status, 400);
  assert.equal((await post(`chats/${id}/send`, { message: 'x', thinking: '../../etc' })).status, 400);
  assert.equal((await post(`chats/${id}/send`, { message: 'x', images: ['data:text/html;base64,AAAA'] })).status, 400);
  assert.equal((await post(`chats/${id}/send`, { message: 'x', images: 'nope' })).status, 400);
  assert.equal((await post(`chats/${id}/send`, { message: 'x', images: [PNG, PNG, PNG, PNG, PNG] })).status, 400);
  assert.deepEqual((await (await phone(`chats/${id}`, { headers: bearer() })).json()).messages, [], 'a refused send leaves the chat as it was');
});

test('a picture goes to the engine as an image part and comes back with the chat', async () => {
  const { id } = await (await post('chats', {})).json();
  const got = await sse(await post(`chats/${id}/send`, { message: 'What is this? PICTURE', images: [PNG] }));
  assert.equal(got.at(-1).name, 'done');
  const asked = (await requests()).findLast(r => /PICTURE/.test(JSON.stringify(r.messages.at(-1).content)));
  const parts = asked.messages.at(-1).content;
  assert.ok(Array.isArray(parts));
  assert.ok(parts.some(p => p.type === 'image_url' && p.image_url.url === PNG));
  const chat = await (await phone(`chats/${id}`, { headers: bearer() })).json();
  assert.deepEqual(chat.messages[0].images, [PNG]);
});

test('stop ends a running answer and keeps what was written', async () => {
  const { id } = await (await post('chats', {})).json();
  const res = await post(`chats/${id}/send`, { message: 'SLOW please' });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  let text = '';
  while (!text.includes('tick1')) { const { value, done } = await reader.read(); assert.equal(done, false); text += Buffer.from(value).toString('utf8'); }
  assert.equal((await post(`chats/${id}/send`, { message: 'second at once' })).status, 409, 'one turn per chat');
  const stopped = await post(`chats/${id}/stop`, {});
  assert.deepEqual(await stopped.json(), { stopped: true });
  for (;;) { const { done, value } = await reader.read(); if (value) text += Buffer.from(value).toString('utf8'); if (done) break; }
  for (let i = 0; i < 50; i++) { if ((await (await phone(`chats/${id}`, { headers: bearer() })).json()).messages.length === 2) break; await delay(50); }
  const chat = await (await phone(`chats/${id}`, { headers: bearer() })).json();
  assert.equal(chat.messages.length, 2);
  assert.match(chat.messages[1].text, /^tick0 /);
  assert.deepEqual(await (await post(`chats/${id}/stop`, {})).json(), { stopped: false });
});

test('a phone that disconnects mid-stream does not stop the turn: it finishes, is saved, and GET shows answering meanwhile', async () => {
  const { id } = await (await post('chats', {})).json();
  const ctl = new AbortController();
  const res = await phone(`chats/${id}/send`, { method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ message: 'SLOW gone' }), signal: ctl.signal });
  const reader = res.body.getReader();
  let text = '';
  while (!text.includes('tick1')) { const { value, done } = await reader.read(); assert.equal(done, false); text += Buffer.from(value).toString('utf8'); }
  ctl.abort();
  await reader.cancel().catch(() => {});
  await delay(400);
  const mid = await (await phone(`chats/${id}`, { headers: bearer() })).json();
  assert.equal(mid.answering, true);
  assert.equal((await post(`chats/${id}/send`, { message: 'again' })).status, 409);
  for (let i = 0; i < 200; i++) { if ((await (await phone(`chats/${id}`, { headers: bearer() })).json()).answering === false) break; await delay(100); }
  const done = await (await phone(`chats/${id}`, { headers: bearer() })).json();
  assert.equal(done.answering, false);
  assert.equal(done.messages.length, 2);
  assert.match(done.messages[1].text, /tick100 $/, 'the whole answer, not a cut one');
  assert.deepEqual(await (await post(`chats/${id}/stop`, {})).json(), { stopped: false });
});

test('hint "music" or "svg" adds a per-turn instruction for the model that is not stored as the user\'s text; other hints are refused', async () => {
  const { id } = await (await post('chats', {})).json();
  assert.equal((await post(`chats/${id}/send`, { message: 'x', hint: 'shell' })).status, 400);
  assert.equal((await post(`chats/${id}/send`, { message: 'x', hint: 5 })).status, 400);
  for (const [hint, marker] of [['music', /```abc/], ['svg', /```svg/]]) {
    const got = await sse(await post(`chats/${id}/send`, { message: `Make a thing ${hint}`, hint }));
    assert.equal(got.at(-1).name, 'done');
    const asked = (await requests()).findLast(r => new RegExp(`Make a thing ${hint}`).test(JSON.stringify(r.messages.at(-1).content)));
    assert.match(asked.messages.at(-1).content, marker);
  }
  const chat = await (await phone(`chats/${id}`, { headers: bearer() })).json();
  assert.deepEqual(chat.messages.filter(m => m.role === 'user').map(m => m.text), ['Make a thing music', 'Make a thing svg']);
});
