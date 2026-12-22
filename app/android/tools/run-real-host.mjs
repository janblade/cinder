// Runs the REAL Cinder host from source (app/host) with its own profile under TEMP, a stand-in Basalt engine,
// a fixed share port and a fixed key, and keeps it running. Mirrors app/host/tests/phone-api.test.mjs.
// Usage: node run-real-host.mjs [sharePort=8941] [appPort=8940] [key=sk-strata-e2e]   (never 8791/8792)
import { spawn } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const sharePort = Number(process.argv[2] || 8941), appPort = Number(process.argv[3] || 8940), KEY = process.argv[4] || 'sk-strata-e2e';
if ([8791, 8792, 8085].includes(sharePort) || [8791, 8792, 8085].includes(appPort)) { console.error('refusing live ports'); process.exit(1); }
const root = fileURLToPath(new URL('../../host/', import.meta.url));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; }

const home = await mkdtemp(join(tmpdir(), 'cinder-e2e-'));
const basaltDir = join(home, 'basalt');
const release = join(basaltDir, 'basalt-9.0.0');
await mkdir(join(release, 'bin'), { recursive: true });
const exe = join(release, 'bin', process.platform === 'win32' ? 'basalt.exe' : 'basalt');
await copyFile(process.execPath, exe); await chmod(exe, 0o755);
await copyFile(join(root, 'tests', 'fixtures', 'standin-basalt-serve.cjs'), join(release, 'serve'));
await writeFile(join(basaltDir, 'basalt_config.json'), JSON.stringify({ models: [{ model: 'm.basalt', alias: 'qwen4-35b-a3b', 'max-context': 65536 }, { model: 'n.basalt', alias: 'small-one', 'max-context': 8192 }] }));
const env = {
  ...process.env, STRATA_HOME: home, STRATA_MODELS_DIR: join(home, 'models'), STRATA_PORT: String(appPort), STRATA_SHARE_PORT: String(sharePort),
  STRATA_TUNNEL_PORT: String(await freePort()), STRATA_REAL_ENGINE: '1', BASALT_DIR: basaltDir,
  STRATA_SETTINGS_FILE: join(home, 'app-settings.json'), STRATA_COMPONENTS_DIR: join(home, 'components'),
  LOCALAPPDATA: join(home, 'Local'), APPDATA: join(home, 'Roaming'), XDG_DATA_HOME: join(home, 'xdg-data'), XDG_STATE_HOME: join(home, 'xdg-state'), XDG_CONFIG_HOME: join(home, 'xdg-config'),
};
const host = spawn(process.execPath, ['server/index.mjs'], { cwd: root, stdio: 'ignore', env });
const app = `http://127.0.0.1:${appPort}`;
let up = false;
for (let i = 0; i < 200 && !up; i++) { try { up = (await fetch(`${app}/api/health`)).ok; } catch { await delay(100); } }
if (!up) { console.error('host did not start'); host.kill(); process.exit(1); }
const j = { 'content-type': 'application/json' };
await fetch(`${app}/api/serving`, { method: 'PATCH', headers: j, body: JSON.stringify({ apiKey: KEY }) });
await fetch(`${app}/api/serving/share`, { method: 'POST', headers: j, body: JSON.stringify({ enabled: true }) });
const share = `http://127.0.0.1:${sharePort}`;
for (let i = 0; i < 100; i++) { const r = await fetch(`${share}/v1/models`, { headers: { authorization: `Bearer ${KEY}` } }).catch(() => null); if (r?.ok && (await r.json()).data.some((m) => m.loaded)) break; await delay(100); }
console.log(JSON.stringify({ share, app, key: KEY, home, pid: host.pid }));
const stop = () => { host.kill('SIGKILL'); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
host.on('exit', () => process.exit(0));
setInterval(() => {}, 1 << 30);
