// Mock of the Cinder phone API (/cinder/v1) for testing the Android app without the desktop app.
// Usage: node mock-server.mjs [port=8931] [key=testkey]   (emulator reaches the host at http://10.0.2.2:<port>)
// A message containing "long" streams slowly for ~60 s so Stop can be tested.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const port = Number(process.argv[2] || 8931);
const KEY = process.argv[3] || 'testkey';
if (port === 8791 || port === 8792) { console.error('refusing the live Cinder ports'); process.exit(1); }

const models = [
  { id: 'mock-small', name: 'Mock Small 4B', loaded: true },
  { id: 'mock-big', name: 'Mock Big 30B', loaded: false },
];
const chats = new Map();
let seq = 1;
const jobs = new Map();
const THUMB = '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';
const running = new Map(); // chat id -> { stop: bool }

const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readBody = (req) => new Promise((resolve) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => resolve(b)); });

function seed() {
  const id = 'c' + seq++;
  chats.set(id, {
    id, title: 'Welcome chat', model: 'mock-small', updatedAt: Date.now() - 3600_000,
    messages: [
      { role: 'user', text: 'Hi', at: Date.now() - 3600_000 },
      { role: 'assistant', text: 'Hello! This chat was made on the "PC".\n\n```js\nconsole.log("hi");\n```', reasoning: 'The user greets me.', at: Date.now() - 3590_000 },
    ],
  });
}
seed();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  console.log(new Date().toISOString().slice(11,23), req.method, url.pathname);
  if (!url.pathname.startsWith('/cinder/v1')) return json(res, 404, { error: 'not found' });
  if (req.headers.authorization !== `Bearer ${KEY}`) return json(res, 401, { error: { message: 'bad key' } });
  const p = url.pathname.slice('/cinder/v1'.length);
  let m;
  if (req.method === 'GET' && p === '/hello') return json(res, 200, { app: 'cinder', version: '0.0-mock', models, video: process.env.MOCK_VIDEO !== '0' });
  if (req.method === 'GET' && p === '/chats') {
    return json(res, 200, [...chats.values()].sort((a, b) => b.updatedAt - a.updatedAt).map(({ id, title, updatedAt, model }) => ({ id, title, updatedAt, model })));
  }
  if (req.method === 'POST' && p === '/chats') {
    const b = JSON.parse((await readBody(req)) || '{}');
    const id = 'c' + seq++;
    chats.set(id, { id, title: 'New chat', model: b.model || 'mock-small', updatedAt: Date.now(), messages: [] });
    return json(res, 200, { id });
  }
  if ((m = p.match(/^\/chats\/([A-Za-z0-9_-]+)(\/send|\/stop)?$/))) {
    const chat = chats.get(m[1]);
    if (!chat) return json(res, 404, { error: { message: 'no such chat' } });
    if (req.method === 'GET' && !m[2]) return json(res, 200, { ...chat, answering: running.has(chat.id) });
    if (req.method === 'POST' && m[2] === '/stop') { const r = running.get(chat.id); if (r) r.stop = true; return json(res, 200, { ok: true }); }
    if (req.method === 'POST' && m[2] === '/send') {
      if (running.has(chat.id)) return json(res, 409, { error: { message: 'chat is answering' } });
      const b = JSON.parse(await readBody(req));
      console.log('  send', JSON.stringify({ model: b.model, thinking: b.thinking, images: (b.images || []).length, len: (b.message || '').length }));
      const now = Date.now();
      chat.messages.push({ role: 'user', text: b.message || '', images: b.images || [], at: now });
      if (chat.title === 'New chat') chat.title = (b.message || 'Photo').slice(0, 40);
      chat.model = b.model || chat.model; chat.updatedAt = now;
      const st = { stop: false }; running.set(chat.id, st);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      let closed = false; res.on('close', () => { closed = true; });
      const ev = (name, obj) => { if (!closed) res.write(`event: ${name}\ndata: ${JSON.stringify({ type: name, ...obj })}\n\n`); };
      
      ev('start', { requestId: 'req' + now });
      const long = /long/i.test(b.message || '');
      console.log('  hint', b.hint || '-');
      let reasoning = '', text = '';
      if (b.thinking && b.thinking !== 'off') {
        for (const w of ['Let me ', 'think ', 'about ', 'this. ']) { reasoning += w; ev('reasoning', { text: w }); await sleep(60); }
      }
      const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#fde9c9"/><circle cx="100" cy="100" r="60" fill="#e8772e"/><path d="M70 90 Q100 60 130 90" stroke="#222" stroke-width="6" fill="none"/><script>alert(1)</script><text x="60" y="185" font-size="16">Cinder ember</text></svg>';
      const ABC = 'X:1\nT:Mock Tune\nM:4/4\nL:1/4\nQ:1/4=100\nK:C\nCDEF|GABc|c2 G2|C4|]';
      const answer = b.hint === 'svg' ? 'Here is your picture.\n\n```svg\n' + SVG + '\n```\n\nA glowing ember.'
        : b.hint === 'music' ? 'A short scale.\n\n```abc\n' + ((b.message || '').includes('```abc') ? (b.message.match(/```abc\n([\s\S]*?)\n```/)[1].replace(/^T:.*$/m, 'T:Changed Tune')) : ABC) + '\n```\n\nPlay it above.'
        : long
        ? Array.from({ length: 300 }, (_, i) => `word${i} `).join('')
        : 'Here is a **mock** answer.\n\n- point one\n- point two\n\n```python\nprint("hello from mock")\n```\n\nDone.';
      const parts = answer.match(/.{1,6}/gs);
      for (const w of parts) {
        if (st.stop) { console.log('  stopped at', text.length); break; }   // a dropped phone does not stop the PC
        text += w; ev('delta', { text: w }); await sleep(long ? 200 : 40);
      }
      chat.messages.push({ role: 'assistant', text, reasoning: reasoning || undefined, at: Date.now() });
      chat.updatedAt = Date.now();
      running.delete(chat.id);
      if (!closed) { ev('done', { tokensOut: parts.length, tps: 42.5 }); res.end(); }
      return;
    }
  }

  // ---------------------------------------------------------------- video (mock)
  if (p.startsWith('/video/')) {
    if (process.env.MOCK_VIDEO === '0') return json(res, 404, { error: { message: 'video off' } });
    const dir = path.join(os.tmpdir(), 'cinder-mock-video'); fs.mkdirSync(dir, { recursive: true });
    if (req.method === 'POST' && p === '/video/upload') {
      const id = crypto.randomBytes(8).toString('hex'); const f = path.join(dir, id + '.mp4');
      const out = fs.createWriteStream(f); let n = 0;
      req.on('data', (c) => { n += c.length; });
      req.pipe(out);
      await new Promise((r) => out.on('finish', r));
      console.log('  upload', decodeURIComponent(req.headers['x-file-name'] || ''), n, 'bytes');
      return json(res, 200, { fileId: id, name: decodeURIComponent(req.headers['x-file-name'] || 'clip.mp4'), durationS: 4, width: 640, height: 360, fps: 24, hasAudio: true, sizeBytes: n });
    }
    let vm;
    if ((vm = p.match(/^\/video\/files\/([a-f0-9]+)(\/thumb)?$/))) {
      const f = path.join(dir, vm[1] + '.mp4');
      if (req.method === 'DELETE') { fs.rmSync(f, { force: true }); return json(res, 200, { ok: true }); }
      if (!fs.existsSync(f)) return json(res, 404, { error: { message: 'no such file' } });
      if (vm[2]) { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(Buffer.from(THUMB, 'base64')); }
      const size = fs.statSync(f).size; const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      if (range) {
        const s0 = range[1] ? Number(range[1]) : 0, e0 = range[2] ? Number(range[2]) : size - 1;
        res.writeHead(206, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-range': `bytes ${s0}-${e0}/${size}`, 'content-length': e0 - s0 + 1 });
        return fs.createReadStream(f, { start: s0, end: e0 }).pipe(res);
      }
      res.writeHead(200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': size });
      return fs.createReadStream(f).pipe(res);
    }
    if (req.method === 'POST' && p === '/video/plan') {
      const b = JSON.parse(await readBody(req));
      console.log('  plan', JSON.stringify(b).slice(0, 120));
      await sleep(800);
      return json(res, 200, { summary: 'Keep seconds 0.5 to 3, slow motion, add a title, mute the sound and make it square.', plan: {
        version: 1, clips: [{ start: 0.5, end: 3, speed: 0.5 }], text: [{ text: 'Mock title', start: 0, end: 2, position: 'bottom', size: 'm' }],
        audio: { mute: true, volume: 1, fadeIn: 0, fadeOut: 0 }, video: { crop: '1:1', rotate: 0, brightness: 0, contrast: 1, saturation: 1, fadeIn: 0, fadeOut: 0, reverse: false }, output: { height: 720, fps: 'source' } } });
    }
    if (req.method === 'POST' && p === '/video/render') {
      const b = JSON.parse(await readBody(req));
      const src = path.join(dir, b.fileId + '.mp4'); if (!fs.existsSync(src)) return json(res, 404, { error: { message: 'no such file' } });
      console.log('  render', JSON.stringify(b.plan).slice(0, 200));
      const jobId = crypto.randomBytes(6).toString('hex'); const outId = crypto.randomBytes(8).toString('hex');
      const job = { state: 'queued', progress: 0, started: Date.now(), cancelled: false }; jobs.set(jobId, job);
      (async () => { await sleep(700); job.state = 'running';
        for (let i = 1; i <= 10 && !job.cancelled; i++) { await sleep(400); job.progress = i / 10; job.etaS = (10 - i) * 0.4; }
        if (job.cancelled) { job.state = 'cancelled'; return; }
        fs.copyFileSync(src, path.join(dir, outId + '.mp4')); job.state = 'done'; job.outputId = outId; })();
      return json(res, 200, { jobId });
    }
    if ((vm = p.match(/^\/video\/jobs\/([a-f0-9]+)(\/cancel)?$/))) {
      const job = jobs.get(vm[1]); if (!job) return json(res, 404, { error: { message: 'no such job' } });
      if (vm[2]) { job.cancelled = true; return json(res, 200, { ok: true }); }
      return json(res, 200, { state: job.state, progress: job.progress, etaS: job.etaS, outputId: job.outputId, error: job.error });
    }
  }
  json(res, 404, { error: { message: 'not found' } });
});
server.listen(port, '0.0.0.0', () => console.log(`mock listening on ${port}, key ${KEY}`));
