import test from 'node:test';
import assert from 'node:assert/strict';
import { basaltDashboard, createBasaltMonitor } from '../server/basalt-monitor.mjs';

const metrics = (live, more = {}) => ({ live: { queued: 0, slots: { active: 1 }, ...live }, engine: { model: 'm', max_context: 1000, expert_slots: 5, expert_total: 10, expert_cache_mib: 1024 },
  requests: [{ id: 'r1', time: 10, duration_s: 2, finish: 'stop', prompt_tokens: 300, reused: 100, output_tokens: 50, prompt_ms: 1000, decode_tok_s: 170 }], totals: { requests: 1, prompt: 300, reused: 100, written: 50, prompt_ms: 1000, decode_ms: 300 },
  history: { tok_s: [0, 80, 160], prefill_tok_s_mean: [null, 1500, 0] }, swap: null, ...more });

test('each Basalt state becomes the Monitor phase, with progress, context and the last request', () => {
  const reading = basaltDashboard(metrics({ state: 'reading', prompt_tokens: 400, generated: 0, prefill_tok_s_mean: 1500 }), [{ is_processing: true, prefill_done: 100, max_tokens: 500 }], () => 'Name');
  assert.deepEqual([reading.phase, reading.phaseLabel, reading.prompt.pct, reading.promptTps, reading.context.usedTokens], ['reading', 'Name: Reading your message', 25, 1500, 400]);
  const writing = basaltDashboard(metrics({ state: 'generating', prompt_tokens: 400, generated: 100, tok_s: 170 }));
  assert.deepEqual([writing.phase, writing.outputTps, writing.context.pct], ['generating', 170, 50]);
  const idle = basaltDashboard(metrics({ state: 'idle', prompt_tokens: null }));
  assert.deepEqual([idle.phase, idle.context.usedTokens, idle.requests[0].promptTps, idle.requests[0].tps, idle.queue.running], ['idle', 350, 200, 170, 0]);
  const unloaded = basaltDashboard(metrics({ state: 'unloaded' }));
  assert.equal(unloaded.phase, 'idle'); assert.match(unloaded.phaseLabel, /Not loaded/); assert.equal(unloaded.expertCache.source, 'none');
  assert.equal(basaltDashboard(metrics({ state: 'idle' }, { swap: { to: 'other' } }), [], id => id).phaseLabel, 'other: Loading the model');
  assert.equal(basaltDashboard({ live: { state: 'starting' }, engine: {}, requests: [] }).telemetry.context, 'unavailable');
});

test('it is read only while the page is open, keeps the speeds at their time, and says when Basalt stops answering', async () => {
  let now = 100_000, fail = false;
  const monitor = createBasaltMonitor({ now: () => now, nameOf: id => id, read: async () => { if (fail) throw new Error('gone'); return { metrics: metrics({ state: 'idle' }), slots: [] }; } });
  assert.equal(monitor.view(), null);
  await monitor.poll();
  assert.deepEqual(monitor.view([{ t: 90_000 }, { t: 99_000 }, { t: 100_000 }]).speeds, [{ outputTps: null, promptTps: null }, { outputTps: 80, promptTps: 1500 }, { outputTps: 160, promptTps: 0 }]);
  fail = true; now += 11_000; await monitor.poll();
  assert.equal(monitor.view().phase, 'error');
  now += 4000;
  assert.equal(monitor.view(), null);
});
