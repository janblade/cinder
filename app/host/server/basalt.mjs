/**
 * The Basalt engine this app owns: started with the app, stopped with it, and offered to the chat as a built-in connection.
 *
 * Basalt is used as released (its own folder, config file and Python environment); nothing of it is copied here. The folder is
 * BASALT_DIR, else `dir` in <STRATA_HOME>/basalt.json. It holds basalt_config.json and one basalt-<version> folder.
 * The config's `lazy` and `idle-unload` decide when the model is in VRAM, so starting the app does not take the graphics card.
 */
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { endTree, ownGroup } from './process-tree.mjs';
import { findFreePort } from './ports.mjs';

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
  models: found.models.map(m => ({ id: m.alias, name: m.alias, contextMax: Number(m['max-context']) || 8192, maxOutput: null, vision: !!m.vision && m.vision !== 'off', reasoning: true })),
});

const RESTART_LIMIT = 3;
const HEALTHY_MS = 10 * 60_000;   // a server that ran this long was fine: its end starts a new count
export const CONTEXTS = [16384, 32768, 65536, 131072, 262144];

export async function createBasalt({ home, env = process.env, log = () => {}, changed = () => {}, spawnProcess = spawn, freePort = findFreePort, end = endTree, fetchImpl = fetch, restartMs = 2000 }) {
  const found = findBasalt({ home, env });
  if (found.problem) {
    log(`[basalt] ${found.problem}`);
    const refuse = async () => { throw new Error(found.problem); };
    return { connection: null, start: async () => {}, stop() {}, state: async () => ({ state: 'problem', problem: found.problem, version: null, models: [], contexts: CONTEXTS }), setContext: refuse };
  }
  const connection = basaltConnection(found, 8085);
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
    else problem = `Basalt stopped (${why}). Its log is ${logFile}. Close and open Cinder to try again.`;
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

  const ask = async path => {
    const res = await fetchImpl(connection.baseUrl.replace(/\/v1$/, path), { signal: AbortSignal.timeout(2000) });
    return res.json();
  };
  async function state() {
    const base = { version: found.version, contexts: CONTEXTS, models: connection.models.map(m => ({ id: m.id, context: m.contextMax })) };
    if (problem) return { ...base, state: 'problem', problem };
    let health = null;
    if (child) try { health = await ask('/health'); } catch { /* still starting */ }
    return { ...base, problem: null, state: health?.status !== 'ok' ? 'starting' : health.loading ? 'loading' : health.loaded ? 'loaded' : 'ready' };
  }
  /** Writes the context size to Basalt's config file and starts the server again with it. */
  async function setContext(id, context) {
    const model = connection.models.find(m => m.id === id);
    if (!model) throw new Error('This model is not in the Basalt config file.');
    if (!CONTEXTS.includes(context)) throw new Error('Choose one of the listed context sizes.');
    if (saving || starting || stopping) throw new Error('Basalt is starting. Try again in a moment.');
    saving = true;
    try {
      if (child) {
        let busy = false;
        try { const now = await ask('/status'); busy = !!now.busy; } catch { /* not answering: nothing to interrupt */ }
        if (busy) throw new Error('An answer is still being written. Change the context size when it has finished.');
      }
      const config = JSON.parse(readFileSync(found.config, 'utf8'));
      const entry = config.models?.find(m => m.alias === id);
      if (!entry) throw new Error('This model is not in the Basalt config file.');
      entry['max-context'] = context;
      const temp = `${found.config}.tmp`;
      writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`);
      renameSync(temp, found.config);
      clearTimeout(timer);
      const old = child;
      if (old) {
        old.replaced = true;
        const gone = new Promise(resolve => { old.once('close', resolve); setTimeout(resolve, 10_000).unref?.(); });
        end(old);
        await gone;
        if (child === old) child = null;
      }
      problem = null; restarts = 0;
      model.contextMax = context;
      changed();
      await start();
    } finally { saving = false; }
  }
  return { connection, start, stop, state, setContext };
}
