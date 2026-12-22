/**
 * The video edit list (v1) and the ffmpeg argument list built from it.
 *
 * The edit list comes from a language model or a phone: it is DATA. validatePlan() checks and clamps every field against the schema and drops
 * everything else; buildRender() then builds the ffmpeg argument ARRAY from the validated numbers and enums only (spawn without a shell). The only
 * text from outside that reaches ffmpeg at all is a title, and it goes into a temporary text file read by drawtext's textfile= option (expansion=none),
 * never into an argument or a filter string. File names of uploads are display-only and never reach this module.
 */

export class PlanError extends Error {}

const CROPS = ['source', '16:9', '9:16', '1:1', '4:5'];
const ROTATIONS = [0, 90, 180, 270];
const HEIGHTS = [480, 720, 1080, 2160];
const FPS = [24, 30, 60];
const POSITIONS = ['top', 'center', 'bottom'];
const SIZES = ['s', 'm', 'l'];
export const LIMITS = { clips: 50, texts: 20, textChars: 200, summaryChars: 500, reverseMaxS: 120 };

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
/** A finite number from a number or a plain decimal string; null for anything else. */
const num = v => (typeof v === 'number' && Number.isFinite(v)) ? v : (typeof v === 'string' && /^\s*-?\d{1,9}(\.\d{1,9})?\s*$/.test(v) ? Number(v) : null);
const clamp = (v, lo, hi, fallback) => { const n = num(v); return n === null ? fallback : Math.min(hi, Math.max(lo, n)); };
const round3 = n => Math.round(n * 1000) / 1000;
const oneOf = (v, list, fallback) => { const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v; return list.includes(n) ? n : fallback; };
/** One line of plain text: control characters and line breaks become spaces. */
export const cleanText = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

/**
 * @param raw   the edit list as received (any JSON value)
 * @param info  { durationS } of the source file (from ffprobe)
 * @param opts  { lenient }: a model's list may lack "version"; a phone's must have it
 * @returns { plan, outputDurationS, notes[] }  the normalized list, every field present
 */
export function validatePlan(raw, info, { lenient = false } = {}) {
  if (!isObject(raw)) throw new PlanError('The edit list must be an object.');
  if (raw.version !== 1 && !(lenient && raw.version === undefined)) throw new PlanError('Unknown edit list version.');
  const duration = Number.isFinite(info?.durationS) && info.durationS > 0 ? info.durationS : 0;
  if (!duration) throw new PlanError('The video has no length.');
  const notes = [];

  let clips = [];
  if (Array.isArray(raw.clips)) {
    for (const c of raw.clips.slice(0, LIMITS.clips)) {
      if (!isObject(c)) continue;
      const start = clamp(c.start, 0, duration, 0), end = clamp(c.end, 0, duration, duration);
      if (end - start < 0.1) continue;
      clips.push({ start: round3(start), end: round3(end), speed: round3(clamp(c.speed, 0.25, 4, 1)) });
    }
  }
  if (!clips.length) clips = [{ start: 0, end: round3(duration), speed: 1 }];
  const outputDurationS = round3(clips.reduce((sum, c) => sum + (c.end - c.start) / c.speed, 0));

  const text = [];
  if (Array.isArray(raw.text)) {
    for (const t of raw.text.slice(0, LIMITS.texts)) {
      if (!isObject(t)) continue;
      const words = cleanText(t.text, LIMITS.textChars);
      if (!words) continue;
      const start = clamp(t.start, 0, outputDurationS, 0), end = clamp(t.end, 0, outputDurationS, outputDurationS);
      if (end - start < 0.1) continue;
      text.push({ text: words, start: round3(start), end: round3(end), position: oneOf(t.position, POSITIONS, 'bottom'), size: oneOf(t.size, SIZES, 'm') });
    }
  }

  const a = isObject(raw.audio) ? raw.audio : {}, v = isObject(raw.video) ? raw.video : {}, o = isObject(raw.output) ? raw.output : {};
  const fade = x => round3(Math.min(clamp(x, 0, 10, 0), outputDurationS / 2));
  const audio = { mute: a.mute === true, volume: round3(clamp(a.volume, 0, 2, 1)), fadeIn: fade(a.fadeIn), fadeOut: fade(a.fadeOut) };
  let reverse = v.reverse === true;
  if (reverse && outputDurationS > LIMITS.reverseMaxS) { reverse = false; notes.push(`Reverse is only done for videos up to ${LIMITS.reverseMaxS} seconds.`); }
  const video = {
    crop: oneOf(v.crop, CROPS, 'source'), rotate: oneOf(v.rotate, ROTATIONS, 0),
    brightness: round3(clamp(v.brightness, -1, 1, 0)), contrast: round3(clamp(v.contrast, 0, 2, 1)), saturation: round3(clamp(v.saturation, 0, 3, 1)),
    fadeIn: fade(v.fadeIn), fadeOut: fade(v.fadeOut), reverse,
  };
  const output = { height: o.height === 'source' ? 'source' : oneOf(o.height, HEIGHTS, 'source'), fps: o.fps === 'source' ? 'source' : oneOf(o.fps, FPS, 'source') };
  return { plan: { version: 1, clips, text, audio, video, output }, outputDurationS, notes };
}

/** A plain sentence about a validated list, for when the model gave none. */
export function describePlan(plan) {
  const bits = [];
  if (plan.clips.length > 1 || plan.clips[0].speed !== 1 || plan.clips[0].start > 0) bits.push(`${plan.clips.length} clip${plan.clips.length === 1 ? '' : 's'}`);
  if (plan.text.length) bits.push(`${plan.text.length} text${plan.text.length === 1 ? '' : 's'}`);
  if (plan.video.crop !== 'source') bits.push(`crop ${plan.video.crop}`);
  if (plan.output.height !== 'source') bits.push(`${plan.output.height}p`);
  return bits.length ? `Edit: ${bits.join(', ')}.` : 'No changes: the whole video as it is.';
}

const f = n => String(round3(n));
/** Atempo takes 0.5 to 100 per filter: a slower speed is two steps. */
const tempo = s => s >= 0.5 ? `atempo=${f(s)}` : `atempo=0.5,atempo=${f(s / 0.5)}`;
/** The filter-syntax escape of a file path (backslash to slash, colon, quote, comma, brackets); the path is ours, never the caller's. */
export const escapeFilterPath = p => String(p).replace(/\\/g, '/').replace(/[:',[\];]/g, ch => `\\${ch}`);
const FONT_SIZE = { s: 'h/30', m: 'h/20', l: 'h/12' };
const TEXT_Y = { top: 'h*0.08', center: '(h-text_h)/2', bottom: 'h-text_h-h*0.08' };
const CROP_RATIO = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5] };

/**
 * The ffmpeg arguments for a VALIDATED plan.
 * @param plan      the output of validatePlan().plan
 * @param ctx       { input, output, info:{hasAudio}, encoder:'h264_nvenc'|'libx264', fontFile|null }   paths are ours
 * @returns { args, textFiles:[{name, content}], outputDurationS }  `textFiles` are written into the job folder (the process's cwd) by the caller
 */
export function buildRender(plan, ctx) {
  const withAudio = !!ctx.info?.hasAudio && !plan.audio.mute;
  const total = plan.clips.reduce((sum, c) => sum + (c.end - c.start) / c.speed, 0);
  const g = [];
  plan.clips.forEach((c, i) => {
    g.push(`[0:v]trim=start=${f(c.start)}:end=${f(c.end)},setpts=(PTS-STARTPTS)/${f(c.speed)}[v${i}]`);
    if (withAudio) g.push(`[0:a]atrim=start=${f(c.start)}:end=${f(c.end)},asetpts=PTS-STARTPTS,${tempo(c.speed)},aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[a${i}]`);
  });
  g.push(`${plan.clips.map((_, i) => `[v${i}]${withAudio ? `[a${i}]` : ''}`).join('')}concat=n=${plan.clips.length}:v=1:a=${withAudio ? 1 : 0}[vc]${withAudio ? '[ac]' : ''}`);

  const vf = [];
  const v = plan.video;
  if (v.reverse) vf.push('reverse');
  if (v.rotate === 90) vf.push('transpose=1'); else if (v.rotate === 180) vf.push('hflip', 'vflip'); else if (v.rotate === 270) vf.push('transpose=2');
  const ratio = CROP_RATIO[v.crop];
  if (ratio) vf.push(`crop=w='trunc(min(iw,ih*${ratio[0]}/${ratio[1]})/2)*2':h='trunc(min(ih,iw*${ratio[1]}/${ratio[0]})/2)*2'`);
  if (v.brightness !== 0 || v.contrast !== 1 || v.saturation !== 1) vf.push(`eq=brightness=${f(v.brightness)}:contrast=${f(v.contrast)}:saturation=${f(v.saturation)}`);
  vf.push(plan.output.height === 'source' ? 'scale=trunc(iw/2)*2:trunc(ih/2)*2' : `scale=-2:${plan.output.height}`);
  if (plan.output.fps !== 'source') vf.push(`fps=${plan.output.fps}`);
  const textFiles = [];
  plan.text.forEach((t, i) => {
    const name = `title${i}.txt`;
    textFiles.push({ name, content: t.text });
    const font = ctx.fontFile ? `fontfile='${escapeFilterPath(ctx.fontFile)}':` : '';
    vf.push(`drawtext=textfile='${name}':expansion=none:${font}fontcolor=white:fontsize='${FONT_SIZE[t.size]}':x='(w-text_w)/2':y='${TEXT_Y[t.position]}':box=1:boxcolor=black@0.5:boxborderw=12:enable='between(t,${f(t.start)},${f(t.end)})'`);
  });
  if (v.fadeIn > 0) vf.push(`fade=t=in:st=0:d=${f(v.fadeIn)}`);
  if (v.fadeOut > 0) vf.push(`fade=t=out:st=${f(Math.max(0, total - v.fadeOut))}:d=${f(v.fadeOut)}`);
  vf.push('format=yuv420p');
  g.push(`[vc]${vf.join(',')}[vout]`);

  if (withAudio) {
    const af = [];
    if (v.reverse) af.push('areverse');
    if (plan.audio.volume !== 1) af.push(`volume=${f(plan.audio.volume)}`);
    if (plan.audio.fadeIn > 0) af.push(`afade=t=in:st=0:d=${f(plan.audio.fadeIn)}`);
    if (plan.audio.fadeOut > 0) af.push(`afade=t=out:st=${f(Math.max(0, total - plan.audio.fadeOut))}:d=${f(plan.audio.fadeOut)}`);
    g.push(`[ac]${af.length ? af.join(',') : 'anull'}[aout]`);
  }

  const encoder = ctx.encoder === 'h264_nvenc'
    ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', '0']
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23'];
  const args = [
    '-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', '-progress', 'pipe:1', '-y',
    '-i', ctx.input, '-filter_complex', g.join(';'),
    '-map', '[vout]', ...(withAudio ? ['-map', '[aout]'] : ['-an']),
    ...encoder, '-pix_fmt', 'yuv420p', ...(withAudio ? ['-c:a', 'aac', '-b:a', '160k'] : []),
    '-movflags', '+faststart', '-f', 'mp4', ctx.output,
  ];
  return { args, textFiles, outputDurationS: round3(total) };
}

/** The first complete JSON object in a model's answer (fences, talk before and after are ignored), or null. */
export function firstJsonObject(text) {
  const s = String(text ?? '');
  for (let at = s.indexOf('{'); at >= 0; at = s.indexOf('{', at + 1)) {
    let depth = 0, inString = false, escaped = false;
    for (let i = at; i < s.length; i++) {
      const ch = s[i];
      if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; continue; }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try { const value = JSON.parse(s.slice(at, i + 1)); if (isObject(value)) return value; } catch { /* try the next opening brace */ }
        break;
      }
    }
  }
  return null;
}

/** What the planning request tells the model. The user's wish and the file facts follow it as data. */
export const PLAN_INSTRUCTIONS = `You turn a request to edit a video into an edit list. Answer with ONE JSON object and nothing else:
{"summary":"<one or two plain sentences saying what you will do>","plan":{"version":1,
 "clips":[{"start":<source seconds>,"end":<source seconds>,"speed":<0.25 to 4>}],
 "text":[{"text":"<up to 200 characters>","start":<output seconds>,"end":<output seconds>,"position":"top|center|bottom","size":"s|m|l"}],
 "audio":{"mute":false,"volume":<0 to 2>,"fadeIn":<seconds>,"fadeOut":<seconds>},
 "video":{"crop":"source|16:9|9:16|1:1|4:5","rotate":0,"brightness":<-1 to 1>,"contrast":<0 to 2>,"saturation":<0 to 3>,"fadeIn":<seconds>,"fadeOut":<seconds>,"reverse":false},
 "output":{"height":"source|480|720|1080|2160","fps":"source|24|30|60"}}}
Rules: every field except "version" may be left out. "clips" are played in this order and joined; leave it out to keep the whole video. Times in "clips" are seconds of the SOURCE video, times in "text" are seconds of the NEW video. Use only these fields and values. Do not write code or commands.`;
