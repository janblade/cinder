// A stand-in for the Basalt engine, run as `basalt serve --config <file> --host <h> --port <p>` by a copy of node (tests/phone-api.test.mjs).
// It answers the few routes the app reads and records every chat request body in ../requests.jsonl (next to the release folder).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const arg = name => process.argv[process.argv.indexOf(name) + 1];
const port = Number(arg('--port')), host = arg('--host');
const config = JSON.parse(fs.readFileSync(arg('--config'), 'utf8'));
const record = path.join(path.dirname(arg('--config')), 'requests.jsonl');
const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
http.createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const url = req.url.split('?')[0];
    if (url === '/v1/models') return send(res, 200, { object: 'list', data: config.models.map(m => ({ id: m.alias, object: 'model' })) });
    if (url === '/v1/status') return send(res, 200, { swap: false, machine: { gpu: 'stand-in', ram: 1 }, models: config.models.map(m => ({ id: m.alias, status: { value: 'loaded' } })) });
    if (url === '/status') return send(res, 200, { busy: false, queued: 0 });
    if (url === '/metrics') return send(res, 200, {});
    if (url === '/slots') return send(res, 200, []);
    if (url === '/v1/chat/completions' && req.method === 'POST') {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      fs.appendFileSync(record, JSON.stringify(body) + '\n');
      const last = body.messages?.at(-1)?.content;
      const asked = typeof last === 'string' ? last : (last ?? []).map(p => p.text ?? '').join(' ');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta, extra = {}) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, ...extra }] })}\n\n`);
      if (/SLOW/.test(asked)) {
        let n = 0;
        const timer = setInterval(() => { chunk({ content: `tick${n++} ` }); if (n > 100) { clearInterval(timer); res.end(); } }, 100);
        res.on('close', () => clearInterval(timer));
        return;
      }
      if (/EDIT-LIST-TEST/.test(asked)) {
        const plan = { summary: 'Cut the first second, speed up the rest, add a title and make it vertical.', plan: { version: 1, clips: [{ start: 0, end: 1, speed: 1 }, { start: 1, end: 3, speed: 2 }], text: [{ text: "Hi 'there': 100%", start: 0, end: 1.5, position: 'top', size: 'm' }], video: { crop: '9:16', fadeIn: 0.3, fadeOut: 0.3, evil: 'x' }, output: { height: 720 }, extra: { a: 1 } } };
        chunk({ content: 'Sure!\n```json\n' + JSON.stringify(plan) + '\n```' }, { finish_reason: 'stop' });
        res.write('data: [DONE]\n\n'); return res.end();
      }
      if (/BAD-LIST-TEST/.test(asked)) { chunk({ content: 'I cannot do that, sorry.' }, { finish_reason: 'stop' }); res.write('data: [DONE]\n\n'); return res.end(); }
      chunk({ reasoning_content: 'Thinking it over. ' });
      chunk({ content: 'Hello' });
      chunk({ content: ' from the stand-in' }, { finish_reason: 'stop' });
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 5 } })}\n\n`);
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    send(res, 404, { error: 'not found' });
  });
}).listen(port, host);
