/**
 * The Basalt engine this app owns: started with the app, stopped with it, and offered to the chat as a built-in connection.
 *
 * Basalt is used as released (its own folder, config file and Python environment); nothing of it is copied here. The folder is
 * BASALT_DIR, else `dir` in <STRATA_HOME>/basalt.json. It holds basalt_config.json and one basalt-<version> folder.
 * The config's `lazy` and `idle-unload` decide when the model is in VRAM, so starting the app does not take the graphics card.
 */
import { execFile, spawn } from 'node:child_process';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { totalmem } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { endTree, ownGroup } from './process-tree.mjs';
import { findFreePort } from './ports.mjs';
import { CATALOG, common, createDownloads, tooBig } from './basalt-models.mjs';
import { applySettings, fieldsOf } from './basalt-settings.mjs';

export const BASALT_ID = 'basalt';
const EXE = process.platform === 'win32' ? 'basalt.exe' : 'basalt';
const versionOf = name => name.slice('basalt-'.length).split('.').map(n => Number.parseInt(n, 10) || 0);
const newestFirst = (a, b) => {
  const [x, y] = [versionOf(a), versionOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return 0;
};

/** What to start, or `{ problem }` in words a person can act on. */
export function findBasalt({ home, env = process.env }) {
  let dir = env.BASALT_DIR;
  const settings = join(home, 'basalt.json');
  if (!dir && existsSync(settings)) {
    try { dir = JSON.parse(readFileSync(settings, 'utf8')).dir; } catch { return { problem: `${settings} is not valid JSON.` }; }
  }
  if (typeof dir !== 'string' || !dir) return { problem: `Basalt's folder is not set. Put {"dir": "<folder>"} in ${settings}.` };
  const config = join(dir, 'basalt_config.json');
  if (!existsSync(config)) return { problem: `${config} is missing.` };
  const release = readdirSync(dir).filter(n => /^basalt-\d/.test(n) && existsSync(join(dir, n, 'bin', EXE))).sort(newestFirst)[0];
  if (!release) return { problem: `No basalt-<version> folder with bin/${EXE} in ${dir}.` };
  let models;
  try { models = JSON.parse(readFileSync(config, 'utf8')).models; } catch { return { problem: `${config} is not valid JSON.` }; }
  if (!Array.isArray(models) || !models.length) return { problem: `${config} names no model.` };
  if (models.some(m => typeof m?.alias !== 'string' || !m.alias)) return { problem: `Every model in ${config} needs an "alias".` };
  const root = join(dir, release);
  return { root, exe: join(root, 'bin', EXE), config, cuda: join(root, '.venv', 'Lib', 'site-packages', 'nvidia', 'cu13', 'bin', 'x86_64'), version: release.slice('basalt-'.length), models };
}

/** The connection the chat sees. Its models come from the config file, so the picker is right before the server answers. */
export const basaltConnection = (found, port) => ({
  id: BASALT_ID, kind: 'custom', builtIn: true, provider: null, name: 'Basalt', baseUrl: `http://127.0.0.1:${port}/v1`, protocol: 'openai-chat', apiKey: '', reasoningFormat: 'strata',
  models: found.models.map(m => ({ id: m.alias, name: CATALOG.find(c => c.id === m.alias)?.name ?? m.alias, contextMax: Number(m['max-context']) || 8192, maxOutput: null, vision: !!m.vision && m.vision !== 'off', reasoning: true })),
});

const RESTART_LIMIT = 3;
const HEALTHY_MS = 10 * 60_000;   // a server that ran this long was fine: its end starts a new count
class Busy extends Error {}

/** This PC's graphics memory (the first card, which Basalt uses) and memory in GB; 0 when the card cannot be read. */
let pc = null;
const readHardware = () => pc ??= new Promise(done => execFile('nvidia-smi', ['--id=0', '--query-gpu=memory.total', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 8000 },
  (e, out) => done({ vramGb: e ? 0 : (Number.parseInt(out, 10) || 0) / 1024, ramGb: totalmem() / 2 ** 30 })));

export async function createBasalt({ home, env = process.env, log = () => {}, changed = () => {}, answering = () => false, spawnProcess = spawn, freePort = findFreePort, end = endTree, fetchImpl = fetch, hardware = readHardware, restartMs = 2000 }) {
  const found = findBasalt({ home, env });
  if (found.problem) {
    log(`[basalt] ${found.problem}`);
        return { connection: null, start: async () => {}, stop() {}, state: async () => ({ problem: found.problem, version: null, models: [] }) };
  }
  const connection = basaltConnection(found, 8085);
  const modelsDir = join(dirname(found.config), 'models');
  const logFile = join(home, 'logs', 'basalt.log');
  // The app's own STRATA_* values (tokens among them) are not Basalt's business.
  const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
  const childEnv = Object.fromEntries(Object.entries(env).filter(([k]) => !/^STRATA_/i.test(k)));
  // CUDA_LAUNCH_BLOCKING=1 (a debugging switch some PCs have set system-wide) deadlocks Basalt: its GPU windows wait for the host.
  Object.assign(childEnv, { CUDA_LAUNCH_BLOCKING: '0', [pathKey]: [found.cuda, env[pathKey]].filter(Boolean).join(delimiter) });
  let child = null, starting = false, stopping = false, saving = false, restarts = 0, timer = null, problem = null, first = true;

  function failed(why) {
    log(`[basalt] the server ended (${why}); its log is ${logFile}`);
    if (restarts++ < RESTART_LIMIT) { timer = setTimeout(start, restartMs); timer.unref?.(); }
    else problem = `Basalt stopped (${why}). Its log is ${logFile}. If you just changed a setting, change it back on the Model page. Otherwise close and open Cinder.`;
  }
  /** Each start takes a port that is free now, so another program on 8085 does not keep Basalt down. */
  async function start() {
    if (child || starting || stopping) return;
    starting = true;
    let out = null, own;
    try {
      const port = await freePort(8085);
      if (stopping) return;
      const url = `http://127.0.0.1:${port}/v1`;
      if (connection.baseUrl !== url) { connection.baseUrl = url; changed(); }
      mkdirSync(join(home, 'logs'), { recursive: true });
      out = createWriteStream(logFile, { flags: first ? 'w' : 'a' });
      out.on('error', () => {});
      first = false;
      own = child = spawnProcess(found.exe, ['serve', '--config', found.config, '--host', '127.0.0.1', '--port', String(port)], {
        cwd: found.root, env: childEnv, windowsHide: true, detached: ownGroup(), stdio: ['ignore', 'pipe', 'pipe'],
      });
      log(`[basalt] ${found.version} on port ${port}`);
    } catch (e) { out?.end(); failed(e.message); return; }
    finally { starting = false; }
    const since = Date.now();
    own.stdout.pipe(out, { end: false });
    own.stderr.pipe(out, { end: false });
    let over = false;
    const ended = why => {
      if (over) return;
      over = true; out.end();
      if (child === own) child = null;
      if (stopping || own.replaced) return;
      if (Date.now() - since > HEALTHY_MS) restarts = 0;
      failed(why);
    };
    own.once('error', e => ended(e.message));
    own.once('close', code => ended(`exit code ${code}`));
  }
  /** Ends the server and the engine it started. */
  function stop() { stopping = true; clearTimeout(timer); if (child) end(child); }

  const call = (path, body, ms = 2000) => fetchImpl(connection.baseUrl.replace(/\/v1$/, path), { signal: AbortSignal.timeout(ms), ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const ask = async path => (await call(path)).json();
  const offered = id => CATALOG.find(m => m.id === id);
  const loads = new Map();   // model -> why its last Load failed ('' while one runs)
  async function state() {
    let answer = null;
    if (child && !problem) try { answer = await ask('/v1/status'); } catch { /* still starting */ }
    const states = new Map((answer?.models ?? []).map(m => [m.id, m.status]));
    const pc = await hardware(), config = readConfig(), machine = answer?.machine;
    const models = connection.models.map((m, i) => {
      const status = states.get(m.id), known = offered(m.id), entry = entryOf(config, m.id);
      const value = loads.get(m.id) === '' && status?.value !== 'loaded' ? 'loading' : status?.value ?? 'starting';
      return { id: m.id, name: m.name, about: known?.about ?? String(entry.model), installed: true, isDefault: i === 0, size: known?.size ?? null, settings: fieldsOf(entry, known).map(({ write, ...f }) => f),
        recommended: known ? Object.fromEntries(fieldsOf(known.entry, known).map(f => [f.key, f.value])) : null, removable: connection.models.length > 1, deletesFile: !!ownFile(config, m.id),
        state: problem ? 'problem' : value === 'unloaded' ? 'ready' : value, error: status?.error ?? (loads.get(m.id) || null) };
    });
    const more = CATALOG.filter(m => !connection.models.some(x => x.id === m.id) && !usersOf(config, m).length)
      .map(m => ({ id: m.id, name: m.name, about: m.about, installed: false, size: m.size, blocked: tooBig(m, pc), onDisk: existsSync(join(modelsDir, m.file)) }));
    let diskFree = null; try { const d = statfsSync(dirname(found.config)); diskFree = d.bavail * d.bsize; } catch { /* not shown */ }
    // Basalt's own web console sits at the server's root; only offered while the server answers.
    const consoleUrl = answer ? connection.baseUrl.replace(/\/v1$/, '/') : null;
    return { version: found.version, problem, console: consoleUrl, models: [...models, ...more], pc: { gpu: machine?.gpu ?? null, ram: machine?.ram ?? null, diskFree, folder: modelsDir } };
  }
  /** What the Monitor page shows; basalt-monitor.mjs reads it. */
  async function metrics() {
    const [all, slots] = await Promise.all([ask('/metrics'), ask('/slots').catch(() => [])]);
    return { metrics: all, slots: Array.isArray(slots) ? slots : [] };
  }
  /** Loads a model now instead of at the next message. It takes up to a minute, so the page follows it through state(). */
  async function load(id) {
    if (!connection.models.some(m => m.id === id)) throw new Error('This model is not in the Basalt config file.');
    if (saving || !child) throw new Busy('Basalt is starting. Try again in a moment.');
    if ([...loads.values()].includes('')) throw new Busy('A model is already loading.');
    loads.set(id, '');
    call('/v1/load', { model: id }, 300_000).then(async res => { if (res.ok) loads.delete(id); else loads.set(id, (await res.json().catch(() => null))?.error?.message ?? `Basalt answered ${res.status}.`); })
      .catch(e => loads.set(id, `The model did not load: ${e.message}`));
  }
  /** Frees the graphics card; Basalt itself refuses while it writes an answer. An agent that waits for the person loads the model again with its next step. */
  async function unload(id) {
    const res = await call('/v1/unload', { model: id }, 30_000);
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message ?? `Basalt answered ${res.status}.`);
    loads.delete(id);
  }
  const readConfig = () => JSON.parse(readFileSync(found.config, 'utf8'));
  const entryOf = (config, id) => { const e = config.models?.find(m => m.alias === id); if (!e) throw new Error('This model is not in the Basalt config file.'); return e; };
  /** The names in the config that use a catalog model's file in the models folder. */
  const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  const usersOf = (config, m) => config.models.filter(e => samePath(resolve(dirname(found.config), String(e.model)), join(modelsDir, m.file))).map(e => e.alias);
  /** Cinder deletes a catalog file in the models folder, and only when no other entry uses it. */
  const ownFile = (config, id) => { const m = offered(id); return m && usersOf(config, m).every(a => a === id) && (usersOf(config, m).length || !config.models.some(e => e.alias === id)) ? join(modelsDir, m.file) : null; };
  /** Changes Basalt's config file. With `restart` the server starts again with it; an answer being written is never cut off. */
  async function change(edit, { restart = true, then = () => {} } = {}) {
    if (saving || starting || stopping) throw new Busy('Basalt is starting. Try again in a moment.');
    saving = true;
    try {
      if (restart && child) {
        // The app's own turns count whole (an agent between two steps too); the server knows about other programs and a model being loaded.
        let busy = answering();
        if (!busy) try {
          const [now, all] = await Promise.all([ask('/status'), ask('/v1/status')]);
          busy = !!(now.busy || now.queued || all.swap || all.models?.some(m => m.status?.value === 'loading'));
        } catch { throw new Busy('Basalt is not answering yet. Try again in a moment. If this stays, close and open Cinder.'); }
        if (busy || answering()) throw new Busy('A chat is still working or waits for your answer. Finish or stop it, then try again.');
      }
      const config = readConfig();
      edit(config);
      const temp = `${found.config}.tmp`;
      copyFileSync(found.config, `${found.config}.bak`);
      writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { flush: true });
      renameSync(temp, found.config);
      connection.models = basaltConnection({ models: config.models }, 0).models;
      if (restart) {
        clearTimeout(timer);
        const old = child;
        if (old) {
          old.replaced = true;
          const gone = new Promise(done => { old.once('close', done); setTimeout(done, 10_000).unref?.(); });
          end(old);
          await gone;
          if (child === old) child = null;
        }
        problem = null; restarts = 0;
        await start();
      }
      changed();
      await then();
    } finally { saving = false; }
  }
  const setSettings = (id, values) => change(config => { applySettings(entryOf(config, id), offered(id), values); loads.delete(id); });
  /** Adds a .basalt file the person already has. It stays where it is. */
  async function addFile(path) {
    const file = resolve(String(path ?? '').trim().replace(/^"(.*)"$/, '$1'));
    if (!isAbsolute(String(path ?? '').trim().replace(/^"/, '')) || !/\.basalt$/i.test(file)) throw new Error('Enter the full path of a .basalt file. Other model files do not run in Basalt.');
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error('This file does not exist.');
    const known = CATALOG.find(m => m.file.toLowerCase() === basename(file).toLowerCase());
    const id = known?.id ?? basename(file).slice(0, -7).toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '');
    if (!id) throw new Error('Give the file a name with letters or numbers.');
    await change(config => {
      if (config.models.some(m => m.alias === id || samePath(resolve(dirname(found.config), String(m.model)), file))) throw new Error('This model is already in the list.');
      config.models.push({ model: file, alias: id, ...(known?.entry ?? { ...common, 'max-context': 32768 }) });
    });
  }
  /** The first model of the config is what a new chat uses. Basalt loads whichever one a chat names, so nothing restarts. */
  const setDefault = id => change(config => { const e = entryOf(config, id); config.models = [e, ...config.models.filter(m => m !== e)]; }, { restart: false });
  /** Takes a model out of Basalt. Its file is deleted only when Cinder may (ownFile); one the person added stays. */
  async function remove(id) {
    const listed = connection.models.some(m => m.id === id), file = ownFile(readConfig(), id);
    if (!listed && !file) throw new Error('Another entry uses this file, so it is not deleted.');
    if (downloads.list().items.some(i => i.id === id && ['running', 'verifying'].includes(i.state))) throw new Error('This model is being added. Cancel that first.');
    // The file goes while the config is still locked, so a new download of it cannot start in between.
    await change(config => {
      if (!listed) return;
      if (config.models.length < 2) throw new Error('This is the only model. Download another one first.');
      const e = entryOf(config, id); config.models = config.models.filter(m => m !== e);
    }, { restart: listed, then: () => file ? rm(file, { force: true, maxRetries: 10, retryDelay: 300 }) : undefined });
  }
  /** A finished download joins the config as soon as no answer is being written. */
  async function add(model, signal) {
    for (;;) {
      signal.throwIfAborted();
      try {
        return await change(config => {
          signal.throwIfAborted();
          if (!existsSync(join(modelsDir, model.file))) throw new Error('The model file is gone. Start the download again.');
          if (!config.models.some(m => m.alias === model.id)) config.models.push({ model: `models/${model.file}`, alias: model.id, ...model.entry });
        });
      } catch (e) { if (!(e instanceof Busy) || stopping) throw e; }
      await new Promise(done => setTimeout(done, 2000));
    }
  }
  const downloads = createDownloads({ dir: modelsDir, installed: add, log });
  async function download(id) {
    const m = offered(id), why = m && tooBig(m, await hardware());
    if (why) throw new Error(why);
    if (connection.models.some(x => x.id === id)) throw new Error('This model is already installed.');
    if (saving) throw new Error('Basalt is being changed. Try again in a moment.');
    return downloads.start(id);
  }
  return { connection, start, stop, state, metrics, load, unload, setSettings, addFile, setDefault, remove, download, downloads };
}
