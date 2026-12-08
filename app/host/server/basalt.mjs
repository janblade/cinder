/**
 * The Basalt engine this app owns: started with the app, stopped with it, and offered to the chat as a built-in connection.
 *
 * Basalt is used as released (its own folder, config file and Python environment); nothing of it is copied here. The folder is
 * BASALT_DIR, else `dir` in <STRATA_HOME>/basalt.json. It holds basalt_config.json and one basalt-<version> folder.
 * The config's `lazy` and `idle-unload` decide when the model is in VRAM, so starting the app does not take the graphics card.
 */
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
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

export async function createBasalt({ home, env = process.env, log = () => {}, spawnProcess = spawn, freePort = findFreePort, end = endTree, restartMs = 2000 }) {
  const found = findBasalt({ home, env });
  if (found.problem) { log(`[basalt] ${found.problem}`); return { connection: null, problem: found.problem, start() {}, stop() {} }; }
  const port = await freePort(8085);
  let child = null, stopping = false, restarts = 0, timer = null;

  function start() {
    if (child || stopping) return;
    const logs = join(home, 'logs');
    mkdirSync(logs, { recursive: true });
    const out = createWriteStream(join(logs, 'basalt.log'), { flags: restarts ? 'a' : 'w' });
    out.on('error', () => {});
    // CUDA_LAUNCH_BLOCKING=1 (a debugging switch some PCs have set system-wide) deadlocks Basalt: its GPU windows wait for the host.
    const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
    const own = child = spawnProcess(found.exe, ['serve', '--config', found.config, '--host', '127.0.0.1', '--port', String(port)], {
      cwd: found.root, env: { ...env, CUDA_LAUNCH_BLOCKING: '0', [pathKey]: [found.cuda, env[pathKey]].filter(Boolean).join(delimiter) },
      windowsHide: true, detached: ownGroup(), stdio: ['ignore', 'pipe', 'pipe'],
    });
    own.stdout.pipe(out, { end: false });
    own.stderr.pipe(out, { end: false });
    let over = false;
    const ended = why => {
      if (over) return;
      over = true; child = null; out.end();
      if (stopping) return;
      log(`[basalt] the server ended (${why}); its log is ${join(logs, 'basalt.log')}`);
      if (restarts++ < RESTART_LIMIT) { timer = setTimeout(start, restartMs); timer.unref?.(); }
    };
    own.once('error', e => ended(e.message));
    own.once('close', code => ended(`exit code ${code}`));
    log(`[basalt] ${found.version} on port ${port}`);
  }
  /** Ends the server and the engine it started; the graphics card is free when this returns. */
  function stop() { stopping = true; clearTimeout(timer); if (child) end(child); }

  return { connection: basaltConnection(found, port), problem: null, start, stop };
}
