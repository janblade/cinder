/** Basalt's live numbers for the Monitor page. They are read only while somebody looks at it; the host's own sensors give the hardware readings. */
const num = n => typeof n === 'number' && Number.isFinite(n) ? n : null;
const share = (part, whole) => whole > 0 ? Math.min(100, part / whole * 100) : 0;
const LABELS = { starting: 'Basalt is starting', loading: 'Loading the model', reading: 'Reading your message', generating: 'Writing the answer', idle: 'Waiting for a request', asleep: 'Not loaded. Loads with your next message.', unloaded: 'Not loaded. Loads with your next message.' };
const PHASES = { starting: 'loading', loading: 'loading', reading: 'reading', generating: 'generating' };

/** One /metrics answer (and the /slots rows of the same model) in the Monitor's own shape. */
export function basaltDashboard(raw, slots = [], nameOf = id => id) {
  const live = raw.live ?? {}, engine = raw.engine ?? {}, totals = raw.totals ?? {};
  const state = raw.swap ? 'loading' : live.state ?? 'starting', phase = PHASES[state] ?? 'idle';
  const id = raw.swap?.to ?? engine.model, name = id ? nameOf(id) : null, slot = slots.find(s => s.is_processing);
  const requests = (raw.requests ?? []).map((r, i) => {
    const fresh = num(r.prompt_tokens) === null ? null : Math.max(0, r.prompt_tokens - (r.reused ?? 0));
    return { id: String(r.id ?? `${r.time}:${i}`), at: new Date((r.time ?? 0) * 1000).toISOString(), client: 'Basalt', endpoint: r.path ?? '/v1/chat/completions', state: r.finish === 'error' ? 'error' : 'done', tokensIn: num(r.prompt_tokens), tokensOut: num(r.output_tokens), cachedTokens: num(r.reused),
      tps: num(r.decode_tok_s), promptTps: r.prompt_ms > 0 && fresh ? fresh / (r.prompt_ms / 1000) : null, hitRate: num(r.hit_rate), pcieShare: num(r.pcie_share), durationMs: (num(r.duration_s) ?? 0) * 1000, finishReason: r.finish ?? null, usageSource: 'reported', model: name };
  });
  const busy = phase === 'reading' || phase === 'generating', last = requests[0], total = num(live.prompt_tokens) ?? 0, done = num(slot?.prefill_done) ?? 0;
  const used = busy ? total + (num(live.generated) ?? 0) : last ? (last.tokensIn ?? 0) + (last.tokensOut ?? 0) : null;
  const max = num(engine.max_context) ?? 0, read = num(totals.prompt) ?? 0, reused = num(totals.reused) ?? 0;
  return {
    phase, phaseLabel: name ? `${name}: ${LABELS[state] ?? state}` : LABELS[state] ?? state, model: name,
    prompt: { done, total, pct: share(done, total) }, generation: { done: num(live.generated), total: num(slot?.max_tokens) },
    outputTps: num(live.tok_s) ?? 0, promptTps: num(live.prefill_tok_s_mean) ?? 0, queue: { running: busy ? Math.max(1, num(live.slots?.active) ?? 1) : 0, waiting: num(live.queued) ?? 0 },
    context: { usedTokens: used ?? 0, maxTokens: max, pct: share(used ?? 0, max) },
    // The engine keeps its last facts after an unload; the experts are not on the card then.
    expertCache: num(engine.expert_slots) !== null && ['reading', 'generating', 'idle'].includes(state) ? { used: engine.expert_slots, total: num(engine.expert_total) ?? 0, memoryGb: num(engine.expert_cache_mib) === null ? null : engine.expert_cache_mib / 1024, source: 'engine' } : { used: 0, total: 0, source: 'none' },
    requests, telemetry: { throughput: 'engine', context: used !== null && max > 0 ? 'reported' : 'unavailable' },
    totals: { requests: num(totals.requests) ?? 0, tokensIn: read, tokensOut: num(totals.written) ?? 0, cachedTokens: reused, uncachedTokens: Math.max(0, read - reused), promptMs: num(totals.prompt_ms) ?? 0, decodeMs: num(totals.decode_ms) ?? 0 },
  };
}

/** `read()` gives { metrics, slots } or throws. `poll()` runs once a second while the page is open; `view(history)` is the last answer, with the speeds at the host's own sample times. */
export function createBasaltMonitor({ read, nameOf, now = Date.now }) {
  let last = null, at = 0, pending = false, asked = 0;
  async function poll() {
    asked = now();
    if (pending) return;
    pending = true;
    try { const { metrics, slots } = await read(); last = { metrics, dashboard: basaltDashboard(metrics, slots, nameOf) }; at = now(); } catch { /* view() says so when it lasts */ }
    finally { pending = false; }
  }
  function view(history = []) {
    if (now() - asked > 3000) return null;                      // nobody looks
    if (!last || now() - at > 10_000) return last ? { ...last.dashboard, phase: 'error', phaseLabel: 'Basalt is not answering' } : null;
    const series = key => { const list = last.metrics.history?.[key] ?? []; return t => num(list[list.length - 1 - Math.round((at - t) / 1000)]); };
    const out = series('tok_s'), prompt = series('prefill_tok_s_mean');
    return { ...last.dashboard, speeds: history.map(s => ({ outputTps: out(s.t), promptTps: prompt(s.t) })) };
  }
  return { poll, view };
}
