/**
 * The settings of one model on the Model page. Each is a choice of listed values, so nothing else can reach basalt_config.json.
 * `read` gives the entry's value as text ('' = Basalt's own default) and `write` puts a chosen one back.
 */
export const CONTEXTS = [16384, 32768, 65536, 131072, 262144, 524288, 1048576];
const contextLabel = n => n >= 1048576 ? `${n / 1048576}M tokens` : `${Math.round(n / 1024)}K tokens`;
const KV = { int8: 'INT8', fp8: 'FP8', fp16: 'FP16 (best quality, most memory)', nvfp4: 'NVFP4 (least memory)' };
const plain = (key, number = false) => ({
  read: e => e[key] === undefined || e[key] === null ? '' : String(e[key]),
  write: (e, v) => { if (v === '') delete e[key]; else e[key] = number ? Number(v) : v; },
});
const numbers = (list, label) => list.map(n => [String(n), label(n)]);

/** The fields of one config entry; `known` is its catalog row, or undefined for a file the person added. */
export function fieldsOf(entry, known) {
  const field = (key, group, label, help, options, access) => {
    const value = access.read(entry);
    // A value written into the file by hand stays selectable.
    const all = options.some(([v]) => v === value) ? options : [[value, value === '' ? 'Default' : value], ...options];
    return { key, group, label, help, value, options: all.map(([v, text]) => ({ value: v, label: text })), write: access.write };
  };
  const draft = {
    read: e => e.spec === 0 || e.spec === 1 ? 'off' : known?.drafters ? e.drafter ?? 'dflash2' : 'on',
    write: (e, v) => { if (v === 'off') { e.spec = 0; return; } if (e.spec === 0 || e.spec === 1) delete e.spec; if (known?.drafters) e.drafter = v; },
  };
  return [
    field('context', 'main', 'Conversation context', 'How much of a chat the model remembers. More uses more graphics memory.', numbers(CONTEXTS.filter(n => n <= (known?.maxContext ?? 262144)), contextLabel), { read: e => String(e['max-context'] ?? 8192), write: (e, v) => { e['max-context'] = Number(v); } }),
    known?.pictures ? field('pictures', 'main', 'Read pictures', 'Lets you add pictures to a chat.', [['dynamic', 'On'], ['off', 'Off']], { read: e => e.vision ?? 'off', write: plain('vision').write }) : null,
    field('drafting', 'main', 'Drafting', 'Guesses ahead for faster answers. The answers stay the same.', known?.drafters ? [['dflash2', 'DFlash 2 (recommended)'], ['mtp', 'MTP'], ['off', 'Off']] : [['on', 'On (recommended)'], ['off', 'Off']], draft),
    known?.kv ? field('kv', 'main', 'Context memory', 'How exactly the chat is kept in graphics memory.', known.kv.map(k => [k, k === known.entry.kv ? `${KV[k]} (recommended)` : KV[k]]), plain('kv')) : null,
    field('vram', 'memory', 'Graphics memory left free', 'For games and other programs that run at the same time. Answers get slower.', [['', 'Automatic'], ...numbers([2048, 3072, 4096, 6144], n => `${n / 1024} GB`)], plain('vram-reserve-mib', true)),
    known?.ramTiers ? field('ram', 'memory', 'RAM for the model', 'At most this much RAM for the parts that do not fit on the card. Too little makes answers slower.', [['', 'Automatic (as much as it needs)'], ...numbers([6, 8, 10, 12], n => `${n} GB${n === known.entry['resident-budget-gib'] ? ' (recommended)' : ''}`)], plain('resident-budget-gib', true)) : null,
    known?.table ? field('table', 'memory', 'Lookup table', `RAM is faster, but takes about ${known.table} GB more of it.`, [['direct', 'Read from the SSD (recommended)'], ['ram', 'Keep in RAM']], { read: e => e['ple-io'] ?? 'direct', write: plain('ple-io').write }) : null,
    field('idle', 'memory', 'Unload when not used', 'Frees the graphics card by itself. The next message loads the model again.', [...numbers([300, 600, 1800, 3600], n => `After ${n / 60} minutes`), ['', 'Never']], plain('idle-unload', true)),
    field('parallel', 'advanced', 'Answers at the same time', 'More than one shares the speed between them.', numbers([1, 2, 4], String), plain('max-running', true)),
    field('temperature', 'advanced', 'Temperature', 'Lower is more predictable, higher more varied.', [['', 'Model default'], ...numbers([0, 0.2, 0.4, 0.6, 0.8, 1, 1.2], String)], plain('temperature', true)),
    field('topP', 'advanced', 'Top P', 'Keeps only the likeliest words up to this share.', [['', 'Model default'], ...numbers([0.8, 0.9, 0.95, 1], String)], plain('top-p', true)),
    field('topK', 'advanced', 'Top K', 'Keeps only this many of the likeliest words.', [['', 'Model default'], ...numbers([20, 40, 64], String)], plain('top-k', true)),
  ].filter(Boolean);
}

/** Puts chosen values into the entry, or throws before anything changed. */
export function applySettings(entry, known, values) {
  const fields = fieldsOf(entry, known);
  const writes = Object.entries(values ?? {}).map(([key, value]) => {
    const f = fields.find(x => x.key === key);
    if (!f || !f.options.some(o => o.value === String(value))) throw new Error('Choose one of the listed values.');
    return [f, String(value)];
  });
  for (const [f, value] of writes) if (value !== f.value) f.write(entry, value);
}
