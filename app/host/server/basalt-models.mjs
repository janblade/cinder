/**
 * The models Cinder offers, and their download. Every file is pinned (repository commit, size, SHA-256) and come from the pages Basalt's own
 * list names; the uncensored Qwen4 is a community file with the same layout. `entry` is what the model gets in basalt_config.json; `vramGb` / `ramGb` are the smallest card and memory it runs on.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, statfsSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const common = { gpu: '0', 'idle-unload': 600, 'fit-max-tokens': true, 'max-running': 1, 'checkpoint-pool-mib': 1024 };
const pack = (repo, commit, file, size, sha256) => ({ file, size, sha256, url: `https://huggingface.co/${repo}/resolve/${commit}/${file}` });
export const CATALOG = [
  { id: 'qwen4-35b-a3b', name: 'Qwen4 35B', about: 'Chat, coding and pictures.', vramGb: 16, ramGb: 48, maxContext: 1048576, pictures: true, drafters: true, ramTiers: true, table: 13, kv: ['int8', 'fp16', 'nvfp4'],
    ...pack('jesdga/Qwen4-35B-A3B-Basalt', '3d1e574e197542d0609eb1a29729cdb6e8498602', 'Qwen4-35B-A3B-NVFP4.basalt', 34384266513, '09bc931b1a7b8e2544fcc2b9d8c567f72e778fd4b4cbad0d7c21f7a74e3d07c0'),
    entry: { ...common, 'max-context': 262144, kv: 'int8', 'ple-io': 'direct', vision: 'dynamic', 'resident-budget-gib': 10 } },
  { id: 'qwen4-35b-a3b-uncensored', name: 'Qwen4 35B Uncensored', about: 'Qwen4 35B with its refusals removed, by OpenUncensored and johnlockejrr.', vramGb: 16, ramGb: 48, maxContext: 1048576, pictures: true, drafters: true, ramTiers: true, table: 13, kv: ['int8', 'fp16', 'nvfp4'],
    ...pack('johnlockejrr/Qwen4-35B-A3B-Uncensored-Basalt', 'd253212481dc43eb0102c43f3366b8441a7de5f0', 'Qwen4-35B-A3B-Uncensored.basalt', 34384266160, '8789e0da3c50dbc8357f583b9d134c96d3409738e3a23aa025b83416446b3c78'),
    entry: { ...common, 'max-context': 262144, kv: 'int8', 'ple-io': 'direct', vision: 'dynamic', 'resident-budget-gib': 10 } },
  { id: 'gemma-4-26b', name: 'Gemma 4 26B', about: 'Chat and pictures, by Google.', vramGb: 16, ramGb: 32, maxContext: 262144, pictures: true, kv: ['fp8', 'fp16'],
    ...pack('jesdga/Gemma-4-Basalt', 'aec7c37c4ed2c0066d56d8597aa064f0114c81e6', 'Gemma-4-26B-A4B-it-NVFP4-F8.basalt', 18425226881, '47b5c5a4fcabee663544a4a6b1f7551bfe780b4925b02b6f1cd0ff5ae8e2db9d'),
    entry: { ...common, 'max-context': 131072, kv: 'fp8', vision: 'dynamic' } },
  { id: 'gemma-4-12b', name: 'Gemma 4 12B', about: 'Text only, by Google. The smallest download.', vramGb: 16, ramGb: 16, maxContext: 131072, kv: ['fp8', 'fp16'],
    ...pack('jesdga/Gemma-4-Basalt', 'aec7c37c4ed2c0066d56d8597aa064f0114c81e6', 'Gemma-4-12B-it-F8.basalt', 14386134288, 'd6d9f4bcf403670d2de631fb151ddc48d4d4dc3308c34c98248938675188d2b8'),
    entry: { ...common, 'max-context': 65536, kv: 'fp8' } },
  { id: 'inkling-2-mini', name: 'Inkling 2 Mini', about: 'Chat and pictures, by Thinking Machines Lab.', vramGb: 16, ramGb: 32, maxContext: 1048576, pictures: true, kv: ['fp8', 'fp16', 'int8', 'nvfp4'],
    ...pack('jesdga/Inkling-2-Mini-Basalt', '9a5ef396a53796613dac88d671324d4d987e349c', 'Inkling-2-Mini-NVFP4-MX8.basalt', 19606374189, '28ec70723feaa037942a02f55b9d5e898276f3e62a3b1fa083745f932a041b99'),
    entry: { ...common, 'max-context': 131072, kv: 'fp8', vision: 'dynamic' } },
  { id: 'qwen3.8-27b', name: 'Qwen3.8 27B', about: 'Chat, coding and pictures.', vramGb: 24, ramGb: 32, maxContext: 262144, pictures: true, kv: ['int8', 'fp16', 'nvfp4'],
    ...pack('jesdga/Qwen3.8-27B-Basalt', '10c9a90e0bf9e0809c37ae439c735647b835b74e', 'Qwen3.8-27B-QUASAR-NVFP4.basalt', 21149505930, '5ec89e71b4bd461a5abf607825d3cd99e74d2476b8ba087fd690f09a067919ba'),
    entry: { ...common, 'max-context': 65536, kv: 'int8', vision: 'dynamic' } },
  { id: 'gemma-4-31b', name: 'Gemma 4 31B', about: 'Chat and pictures, by Google.', vramGb: 32, ramGb: 32, maxContext: 262144, pictures: true, kv: ['fp8', 'fp16'],
    ...pack('jesdga/Gemma-4-Basalt', 'aec7c37c4ed2c0066d56d8597aa064f0114c81e6', 'Gemma-4-31B-it-NVFP4-F8.basalt', 26128119876, 'acafc6548e0ce2ca604c5940c961d114fa126100c2a74376312ced42b0040e2c'),
    entry: { ...common, 'max-context': 65536, kv: 'fp8', vision: 'dynamic' } },
];

/** Why this PC cannot run a model, or null. A "16 GB" card or memory reports a little less, hence the slack. */
export function tooBig(model, { vramGb, ramGb }) {
  if (vramGb && vramGb < model.vramGb * 0.95) return `Needs a graphics card with ${model.vramGb} GB or more.`;
  if (ramGb && ramGb < model.ramGb * 0.95) return `Needs ${model.ramGb} GB of memory or more.`;
  return null;
}

const SPARE = 5e9;   // left free on the drive
const TRIES = 20;    // attempts in a row that bring nothing (about a quarter of an hour, see the growing wait) before a download counts as failed
const TAIL = 512 << 20;   // fetched again from a part of an earlier run: after a power cut its last bytes may never have reached the drive

/**
 * One download at a time into `dir`, first as <file>.part: a pause, a lost connection or closing the app keeps it, and Resume goes on from there.
 * `installed(model)` is awaited after the checksum matched. The rows are the app's own DownloadItem shape.
 */
export function createDownloads({ dir, catalog = CATALOG, installed, fetchImpl = fetch, freeBytes = () => { const s = statfsSync(dir); return s.bavail * s.bsize; }, retryMs = 3000, log = () => {} }) {
  const rows = new Map();
  let running = null;
  const final = m => join(dir, m.file), part = m => `${final(m)}.part`;
  const sizeOf = path => { try { return statSync(path).size; } catch { return 0; } };
  const row = (m, patch) => { const next = { id: m.id, title: m.name, state: 'running', percent: 0, done_bytes: 0, total_bytes: m.size, speed_bps: 0, eta_s: null, phase: null, current: m.file, error: null, files: [], ...rows.get(m.id), ...patch }; rows.set(m.id, next); return next; };
  const progress = (m, done, bps = 0) => row(m, { done_bytes: done, percent: Math.floor(done / m.size * 100), speed_bps: bps, eta_s: bps ? (m.size - done) / bps : null });
  for (const m of catalog) if (existsSync(part(m))) { truncateSync(part(m), Math.max(0, sizeOf(part(m)) - TAIL)); progress(m, sizeOf(part(m))); row(m, { state: 'paused' }); }

  async function fetchRest(m, signal) {
    let idle = 0;
    while (sizeOf(part(m)) < m.size) {
      const from = sizeOf(part(m));
      // A connection that stays open and sends nothing counts as lost.
      const quiet = new AbortController(); let timer;
      const alive = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(new Error('the connection went quiet')), 60_000); timer.unref?.(); };
      try {
        alive();
        const both = AbortSignal.any([signal, quiet.signal]);
        const res = await fetchImpl(m.url, { headers: from ? { range: `bytes=${from}-` } : {}, signal: both });
        if (from ? res.status !== 206 || !res.headers.get('content-range')?.startsWith(`bytes ${from}-`) : res.status !== 200) { await res.body?.cancel(); throw new Error(`the download server answered ${res.status}`); }
        let done = from, mark = from, at = Date.now();
        const count = new Transform({ transform(chunk, _, next) {
          alive(); done += chunk.length;
          if (done > m.size) return next(new Error('the download server sent too much'));
          const ms = Date.now() - at;
          if (ms > 1000) { progress(m, done, (done - mark) / ms * 1000); mark = done; at = Date.now(); }
          next(null, chunk);
        } });
        await pipeline(res.body, count, createWriteStream(part(m), { flags: 'a', flush: true }), { signal: both });
      } catch (e) {
        signal.throwIfAborted();
        if (e.code === 'ENOSPC') throw new Error('The drive is full.');
        idle = sizeOf(part(m)) > from ? 0 : idle + 1;
        log(`[basalt] download of ${m.file}: ${e.message}`);
        if (idle >= TRIES) throw new Error(`The download stopped: ${e.message}. Resume goes on where it ended.`);
        await new Promise(resolve => { const t = setTimeout(resolve, Math.min(60_000, retryMs * 2 ** idle)); signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true }); });
        signal.throwIfAborted();
      } finally { clearTimeout(timer); }
    }
  }
  async function matches(m, path, signal) {
    const hash = createHash('sha256'); let read = 0;
    row(m, { state: 'verifying', phase: 'verifying', verify_percent: 0 });
    for await (const chunk of createReadStream(path, { highWaterMark: 4 << 20, signal })) { hash.update(chunk); read += chunk.length; row(m, { verify_percent: Math.floor(read / m.size * 100) }); }
    return hash.digest('hex') === m.sha256;
  }
  async function work(m, signal) {
    if (!existsSync(final(m))) {
      await fetchRest(m, signal);
      progress(m, m.size);
      if (sizeOf(part(m)) !== m.size || !await matches(m, part(m), signal)) { rmSync(part(m), { force: true }); throw new Error('The downloaded file was damaged and has been deleted. Start the download again.'); }
      renameSync(part(m), final(m));
    } else if (!await matches(m, final(m), signal)) throw new Error(`${final(m)} is not the published file. Move it away, then try again.`);
    row(m, { state: 'running', phase: null, current: 'Waiting for Basalt to be free, then adding the model…' });
    await installed(m, signal);
  }
  function start(id) {
    const m = catalog.find(x => x.id === id);
    if (!m) throw new Error('Cinder does not offer this model.');
    if (running) throw new Error(running.id === id ? 'This model is already downloading.' : 'Another model is downloading. Wait for it, or pause it first.');
    mkdirSync(dir, { recursive: true });
    const missing = existsSync(final(m)) ? 0 : m.size - sizeOf(part(m)) + SPARE;
    const free = freeBytes();
    if (free < missing) throw new Error(`Not enough space: this needs ${Math.ceil(missing / 1e9)} GB free on the drive, and ${Math.floor(free / 1e9)} GB is free.`);
    const stop = new AbortController();
    progress(m, sizeOf(part(m)));
    row(m, { state: 'running', phase: null, error: null, current: m.file });
    const job = running = { id, stop, then: 'paused' };
    job.done = work(m, stop.signal).then(
      () => row(m, { state: 'done', phase: null, percent: 100, current: m.file }),
      e => row(m, stop.signal.aborted ? { state: job.then, phase: null, speed_bps: 0, current: m.file } : { state: 'failed', phase: null, speed_bps: 0, error: e.message, current: m.file }),
    ).finally(() => { running = null; });
    return rows.get(id);
  }
  async function halt(id, then) {
    if (running?.id !== id) return;
    const job = running;
    job.then = then; job.stop.abort();
    await job.done;
  }
  const pause = id => halt(id, 'paused');
  async function cancel(id) {
    const m = catalog.find(x => x.id === id);
    if (!m) return;
    await halt(id, 'cancelled');
    rmSync(part(m), { force: true });
    rows.delete(id);
  }
  const clear = () => { for (const [id, r] of rows) if (r.state === 'done') rows.delete(id); };
  const list = () => ({ items: [...rows.values()], active: running ? 1 : 0, worker: !!running });
  return { start, pause, cancel, clear, list, close: () => running ? pause(running.id) : undefined };
}
