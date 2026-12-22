/**
 * The video job routes (/cinder/v1/video/*) against a real host from source with its own profile and ports, a stand-in Basalt engine and a real ffmpeg
 * (CINDER_FFMPEG, else H:/SDK/ffmpeg, else PATH; the tests are skipped when none is found). Real tiny renders, checked with ffprobe.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { findFfmpeg } from '../server/phone-video.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const tools = findFfmpeg({ env: process.env });
const skip = tools ? false : 'ffmpeg is not installed';
const delay = ms => new Promise(r => setTimeout(r, ms));
async function freePort() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
const KEY = 'sk-strata-test-key';
const UPLOAD_MAX = 2_000_000, CAP = 1_500_000;

let home, host, app, share, source;
const bearer = (key = KEY) => ({ authorization: `Bearer ${key}` });
const phone = (path, init = {}) => fetch(`${share}/cinder/v1/${path}`, { ...init, headers: { ...bearer(), ...(init.headers ?? {}) } });
const post = (path, body) => phone(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const dataDir = () => join(home, 'data', 'phone-video');
const probe = file => JSON.parse(execFileSync(tools.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { encoding: 'utf8' }));
async function upload(bytes, { type = 'video/mp4', name = 'clip.mp4' } = {}) {
  return phone('video/upload', { method: 'POST', headers: { 'content-type': type, 'x-file-name': encodeURIComponent(name) }, body: bytes });
}
async function finish(jobId) {
  for (let i = 0; i < 600; i++) {
    const job = await (await phone(`video/jobs/${jobId}`)).json();
    if (['done', 'failed', 'cancelled'].includes(job.state)) return job;
    await delay(100);
  }
  assert.fail('the job did not finish');
}

test.before(async () => {
  if (skip) return;
  home = await mkdtemp(join(tmpdir(), 'cinder-video-'));
  const basaltDir = join(home, 'basalt'), release = join(basaltDir, 'basalt-9.0.0');
  await mkdir(join(release, 'bin'), { recursive: true });
  const exe = join(release, 'bin', process.platform === 'win32' ? 'basalt.exe' : 'basalt');
  await copyFile(process.execPath, exe); await chmod(exe, 0o755);
  await copyFile(join(root, 'tests', 'fixtures', 'standin-basalt-serve.cjs'), join(release, 'serve'));
  await writeFile(join(basaltDir, 'basalt_config.json'), JSON.stringify({ models: [{ model: 'm.basalt', alias: 'qwen4-35b-a3b', 'max-context': 65536 }] }));
  // a 4 second 1280x720 clip with a test picture and a sine tone
  const src = join(home, 'source.mp4');
  execFileSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '40', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '48k', '-shortest', src]);
  source = await readFile(src);
  assert.ok(source.length < 900_000, `the test clip is ${source.length} bytes`);
  const appPort = await freePort(), sharePort = await freePort();
  const env = {
    ...process.env, STRATA_HOME: home, STRATA_MODELS_DIR: join(home, 'models'), STRATA_PORT: String(appPort), STRATA_SHARE_PORT: String(sharePort),
    STRATA_TUNNEL_PORT: String(await freePort()), STRATA_REAL_ENGINE: '1', BASALT_DIR: basaltDir,
    CINDER_FFMPEG: join(tools.ffmpeg, '..'), CINDER_VIDEO_ENCODER: 'x264', CINDER_VIDEO_UPLOAD_MAX: String(UPLOAD_MAX), CINDER_VIDEO_STORAGE_CAP: String(CAP),
    STRATA_SETTINGS_FILE: join(home, 'app-settings.json'), STRATA_COMPONENTS_DIR: join(home, 'components'),
    LOCALAPPDATA: join(home, 'Local'), APPDATA: join(home, 'Roaming'), XDG_DATA_HOME: join(home, 'xdg-data'), XDG_STATE_HOME: join(home, 'xdg-state'), XDG_CONFIG_HOME: join(home, 'xdg-config'),
  };
  host = spawn(process.execPath, ['server/index.mjs'], { cwd: root, stdio: 'ignore', env });
  host.exit = new Promise(r => host.once('exit', r));
  app = `http://127.0.0.1:${appPort}`; share = `http://127.0.0.1:${sharePort}`;
  let up = false;
  for (let i = 0; i < 200 && !up; i++) { try { up = (await fetch(`${app}/api/health`)).ok; } catch { await delay(100); } }
  assert.ok(up, 'host started');
  assert.equal((await fetch(`${app}/api/serving`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: KEY }) })).status, 200);
  assert.equal((await fetch(`${app}/api/serving/share`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) })).status, 200);
  for (let i = 0; i < 100; i++) { const r = await fetch(`${share}/cinder/v1/hello`, { headers: bearer() }).catch(() => null); if (r?.ok && (await r.json()).models.some(m => m.loaded)) break; await delay(100); }
});
test.after(async () => {
  if (skip) return;
  host?.kill('SIGKILL'); await host?.exit;
  await rm(home, { recursive: true, force: true }).catch(() => {});
});

test('hello says video is available, and every video route needs the key', { skip }, async () => {
  const hello = await (await phone('video/../hello')).json().catch(() => null);
  assert.equal((await (await fetch(`${share}/cinder/v1/hello`, { headers: bearer() })).json()).video, true);
  void hello;
  const id = 'a'.repeat(32);
  for (const [method, path] of [['POST', 'video/upload'], ['GET', `video/files/${id}`], ['GET', `video/files/${id}/thumb`], ['POST', 'video/plan'], ['POST', 'video/render'], ['GET', `video/jobs/${id}`], ['POST', `video/jobs/${id}/cancel`], ['DELETE', `video/files/${id}`]]) {
    assert.equal((await fetch(`${share}/cinder/v1/${path}`, { method })).status, 401, path);
    assert.equal((await fetch(`${share}/cinder/v1/${path}`, { method, headers: bearer('sk-wrong') })).status, 401, path);
  }
});

test('upload: type, size and storage limits are enforced while streaming and leave nothing behind; the name is display-only', { skip }, async () => {
  assert.equal((await upload(Buffer.from('hello'), { type: 'text/html' })).status, 415);
  const notVideo = await upload(Buffer.from('this is not a video at all'));
  assert.equal(notVideo.status, 422);
  assert.equal((await upload(Buffer.alloc(UPLOAD_MAX + 1000, 1))).status, 413, 'declared length over the limit');
  // chunked (no length): stopped as the bytes arrive
  const chunked = new ReadableStream({ start(c) { for (let i = 0; i < 30; i++) c.enqueue(new Uint8Array(100_000)); c.close(); } });
  const cutoff = await phone('video/upload', { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: chunked, duplex: 'half' }).then(r => r.status, () => 'closed');
  assert.ok([413, 507, 'closed'].includes(cutoff), String(cutoff));   // over the upload limit or the storage cap, whichever the bytes reach first
  const left = existsSync(dataDir()) ? await readdir(dataDir()) : [];
  assert.deepEqual(left.filter(n => !/^[0-9a-f]{32}\.(bin|json)$/.test(n)), [], 'no half-written file is left');
  assert.equal(left.length, 0);

  const ok = await upload(source, { name: '../../evil name.mp4' });
  assert.equal(ok.status, 200);
  const info = await ok.json();
  assert.match(info.fileId, /^[0-9a-f]{32}$/);
  assert.equal(info.name, '../../evil name.mp4');
  assert.deepEqual([info.width, info.height, info.hasAudio], [1280, 720, true]);
  assert.ok(Math.abs(info.durationS - 4) < 0.3); assert.equal(info.fps, 30); assert.equal(info.sizeBytes, source.length);
  assert.deepEqual((await readdir(dataDir())).sort(), [`${info.fileId}.bin`, `${info.fileId}.json`].sort());
  source.info = info;
  // the storage cap: what is stored plus what comes in
  const full = await upload(Buffer.alloc(CAP - 100_000, 1)).then(r => r.status, () => 'closed');
  assert.ok(full === 507 || full === 'closed', String(full));
  assert.equal((await readdir(dataDir())).length, 2);
});

test('files: ranges, thumbnails, bad ids', { skip }, async () => {
  const id = source.info.fileId;
  const whole = await phone(`video/files/${id}`);
  assert.equal(whole.status, 200); assert.equal(whole.headers.get('accept-ranges'), 'bytes');
  assert.equal(Buffer.from(await whole.arrayBuffer()).length, source.length);
  const part = await phone(`video/files/${id}`, { headers: { range: 'bytes=10-19' } });
  assert.equal(part.status, 206); assert.equal(part.headers.get('content-range'), `bytes 10-19/${source.length}`);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), source.subarray(10, 20));
  assert.equal((await phone(`video/files/${id}`, { headers: { range: 'bytes=99999999-' } })).status, 416);
  const jpg = Buffer.from(await (await phone(`video/files/${id}/thumb?t=1.5`)).arrayBuffer());
  assert.deepEqual([...jpg.subarray(0, 2)], [0xff, 0xd8]);
  assert.equal((await phone(`video/files/${id}/thumb?t=99999`)).status, 200);
  for (const bad of ['..%2F..%2Fx', 'nothex', `${id}0`, '%00']) assert.equal((await phone(`video/files/${bad}`)).status, 400, bad);
  assert.equal((await phone(`video/files/${'b'.repeat(32)}`)).status, 404);
});

test('plan: the model\'s list is validated and clamped (unknown fields gone), stored in the chat, and a useless answer is a 422', { skip }, async () => {
  const { id: chatId } = await (await post('chats', {})).json();
  const res = await post('video/plan', { fileId: source.info.fileId, request: 'EDIT-LIST-TEST make it vertical with a title', model: 'qwen4-35b-a3b', chatId });
  assert.equal(res.status, 200);
  const { plan, summary } = await res.json();
  assert.match(summary, /Cut the first second/);
  assert.deepEqual(plan.clips, [{ start: 0, end: 1, speed: 1 }, { start: 1, end: 3, speed: 2 }]);
  assert.equal(plan.video.crop, '9:16'); assert.equal(plan.video.evil, undefined); assert.equal(plan.extra, undefined);
  assert.equal(plan.output.height, 720);
  assert.equal(plan.text[0].text, "Hi 'there': 100%");
  const chat = await (await phone(`chats/${chatId}`)).json();
  assert.deepEqual(chat.messages.map(m => m.role), ['user', 'assistant']);
  assert.match(chat.messages[0].text, /EDIT-LIST-TEST/); assert.match(chat.messages[1].text, /Cut the first second/);

  const bad = await post('video/plan', { fileId: source.info.fileId, request: 'BAD-LIST-TEST', model: 'qwen4-35b-a3b' });
  assert.equal(bad.status, 422);
  assert.match((await bad.json()).error, /usable edit list/);
  assert.equal((await post('video/plan', { fileId: 'x', request: 'a' })).status, 400);
  assert.equal((await post('video/plan', { fileId: source.info.fileId, request: '' })).status, 400);
  assert.equal((await post('video/plan', { fileId: source.info.fileId, request: 'a', model: 'nope' })).status, 400);
  assert.equal((await post('video/plan', { fileId: source.info.fileId, request: 'a', chatId: '../x' })).status, 400);
  assert.equal((await post('video/plan', { fileId: 'c'.repeat(32), request: 'a' })).status, 404);
});

test('a real render: clips + speed + text (with quotes and a percent sign) + fade + crop 9:16 + 720p, checked with ffprobe; then download, delete', { skip }, async () => {
  const planned = await (await post('video/plan', { fileId: source.info.fileId, request: 'EDIT-LIST-TEST', model: 'qwen4-35b-a3b' })).json();
  const queued = await post('video/render', { fileId: source.info.fileId, plan: planned.plan });
  assert.equal(queued.status, 200);
  const { jobId } = await queued.json();
  assert.match(jobId, /^[0-9a-f]{32}$/);
  const job = await finish(jobId);
  assert.equal(job.state, 'done', JSON.stringify(job));
  assert.equal(job.progress, 1);
  assert.match(job.outputId, /^[0-9a-f]{32}$/);
  const out = join(home, 'out.mp4');
  await writeFile(out, Buffer.from(await (await phone(`video/files/${job.outputId}`)).arrayBuffer()));
  const probed = probe(out);
  const v = probed.streams.find(s => s.codec_type === 'video'), a = probed.streams.find(s => s.codec_type === 'audio');
  assert.equal(v.codec_name, 'h264'); assert.ok(a, 'the sound is kept'); assert.equal(a.codec_name, 'aac');
  assert.equal(v.height, 720); assert.equal(v.width, 404, '9:16 of a 16:9 picture, even width');
  const duration = Number(probed.format.duration);
  assert.ok(Math.abs(duration - 2) < 0.35, `duration ${duration} (1 s + 2 s at double speed)`);
  assert.equal(readFileSync_exists(join(home, 'pwned')), false);
  // job folders are gone, only ids remain
  assert.ok((await readdir(dataDir())).every(n => /^[0-9a-f]{32}\.(bin|json)$/.test(n)), (await readdir(dataDir())).join());
  assert.deepEqual(await (await phone(`video/files/${job.outputId}`, { method: 'DELETE' })).json(), { deleted: true });
  assert.equal((await phone(`video/files/${job.outputId}`)).status, 404);
});
const readFileSync_exists = p => existsSync(p);

test('a hostile title and other shapes: still one clean render, nothing run; bad lists and ids are refused; a queued job can be cancelled', { skip }, async () => {
  const nasty = `x' ; movie=${join(home, 'pwned').replace(/\\/g, '/')} [o]; drawtext=text='%{eval:1}' \`calc\` $(whoami) "q" \\`;
  const plan = { version: 1, text: [{ text: nasty, start: 0, end: 2, position: 'center', size: 'l' }], video: { rotate: 90, brightness: 0.1, contrast: 1.2, saturation: 1.5, reverse: true }, audio: { volume: 0.5, fadeOut: 0.5 }, output: { height: 480, fps: 24 } };
  const first = await (await post('video/render', { fileId: source.info.fileId, plan })).json();
  const second = await (await post('video/render', { fileId: source.info.fileId, plan: { version: 1 } })).json();
  const cancelled = await (await post(`video/jobs/${second.jobId}/cancel`, {})).json();
  assert.equal(cancelled.state, 'cancelled', 'queued behind the first, so cancelled before it ran');
  const done = await finish(first.jobId);
  assert.equal(done.state, 'done', JSON.stringify(done));
  assert.equal((await finish(second.jobId)).state, 'cancelled');
  assert.equal(existsSync(join(home, 'pwned')), false);
  const out = join(home, 'out2.mp4');
  await writeFile(out, Buffer.from(await (await phone(`video/files/${done.outputId}`)).arrayBuffer()));
  const v = probe(out).streams.find(s => s.codec_type === 'video');
  assert.equal(v.height, 480);   // rotated 90: the 720 wide picture is now the height, scaled to 480
  assert.equal((await post('video/render', { fileId: source.info.fileId, plan: { version: 2 } })).status, 400);
  assert.equal((await post('video/render', { fileId: source.info.fileId })).status, 400);
  assert.equal((await post('video/render', { fileId: 'z', plan })).status, 400);
  assert.equal((await post('video/render', { fileId: 'd'.repeat(32), plan })).status, 404);
  assert.equal((await phone(`video/jobs/${'e'.repeat(32)}`)).status, 404);
  assert.equal((await phone('video/jobs/nothex')).status, 400);
  assert.equal((await phone('video/nothing')).status, 404);
  assert.equal((await phone(`video/files/${source.info.fileId}`, { method: 'DELETE' })).status, 200);
  assert.equal((await phone(`video/files/${source.info.fileId}`)).status, 404);
});
