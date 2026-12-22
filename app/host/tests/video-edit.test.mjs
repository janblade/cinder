import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRender, cleanText, describePlan, escapeFilterPath, firstJsonObject, validatePlan, PlanError } from '../server/video-edit.mjs';

const info = { durationS: 20, width: 1920, height: 1080, hasAudio: true };

test('validatePlan: unknown fields dropped, every number clamped, defaults filled', () => {
  const { plan, outputDurationS } = validatePlan({
    version: 1, evil: { a: 1 },
    clips: [{ start: -5, end: 999, speed: 100, x: 1 }, { start: 5, end: 5.01 }, 'nope', { start: '2', end: '4', speed: '0.1' }],
    text: [{ text: 'Hello\n\u0000"; world', start: -1, end: 500, position: 'sideways', size: 'huge', extra: 1 }, { text: '   ' }, { text: 'x'.repeat(500), start: 1, end: 2 }],
    audio: { mute: 'yes', volume: 9, fadeIn: 99, fadeOut: -3 },
    video: { crop: '2:1', rotate: 45, brightness: 7, contrast: -1, saturation: 10, fadeIn: 2, reverse: true },
    output: { height: 999, fps: 'fast' },
  }, info);
  assert.deepEqual(plan.clips, [{ start: 0, end: 20, speed: 4 }, { start: 2, end: 4, speed: 0.25 }]);
  assert.equal(outputDurationS, 5 + 8);
  assert.equal(plan.text.length, 2);
  assert.equal(plan.text[0].text, 'Hello "; world');
  assert.deepEqual([plan.text[0].start, plan.text[0].end, plan.text[0].position, plan.text[0].size], [0, 13, 'bottom', 'm']);
  assert.equal(plan.text[1].text.length, 200);
  assert.deepEqual(plan.audio, { mute: false, volume: 2, fadeIn: 6.5, fadeOut: 0 });
  assert.deepEqual(plan.video, { crop: 'source', rotate: 0, brightness: 1, contrast: 0, saturation: 3, fadeIn: 2, fadeOut: 0, reverse: true });
  assert.deepEqual(plan.output, { height: 'source', fps: 'source' });
  assert.deepEqual(Object.keys(plan).sort(), ['audio', 'clips', 'output', 'text', 'version', 'video']);
});
test('validatePlan: version is required unless lenient; non-objects and a lengthless source are refused; whole file by default; huge lists are cut', () => {
  assert.throws(() => validatePlan({}, info), PlanError);
  assert.throws(() => validatePlan([], info), PlanError);
  assert.throws(() => validatePlan({ version: 2 }, info), PlanError);
  assert.throws(() => validatePlan({ version: 1 }, { durationS: 0 }), PlanError);
  assert.deepEqual(validatePlan({}, info, { lenient: true }).plan.clips, [{ start: 0, end: 20, speed: 1 }]);
  assert.deepEqual(validatePlan({ version: 1, clips: [{ start: 9, end: 1 }] }, info).plan.clips, [{ start: 0, end: 20, speed: 1 }]);
  const many = validatePlan({ version: 1, clips: Array.from({ length: 500 }, () => ({ start: 0, end: 1 })), text: Array.from({ length: 500 }, () => ({ text: 'a' })) }, info).plan;
  assert.equal(many.clips.length, 50); assert.equal(many.text.length, 20);
  const long = validatePlan({ version: 1, video: { reverse: true } }, { durationS: 500 });
  assert.equal(long.plan.video.reverse, false); assert.equal(long.notes.length, 1);
  assert.match(describePlan(many), /50 clips/);
});
test('buildRender: the ffmpeg arguments hold only our paths and validated numbers; a title goes to a text file, never into an argument', () => {
  const nasty = `x' ; movie=/etc/passwd [o]; drawtext=text='%{eval:1}' \`calc\` $(whoami) "q"`;
  const { plan } = validatePlan({ version: 1, clips: [{ start: 1, end: 5, speed: 0.3 }], text: [{ text: nasty, start: 0, end: 2 }], video: { crop: '9:16', rotate: 90, fadeIn: 1, fadeOut: 1 }, audio: { fadeOut: 1, volume: 0.5 }, output: { height: 720, fps: 30 } }, info);
  const r = buildRender(plan, { input: 'C:\\data\\in.bin', output: 'C:\\data\\out.part', info, encoder: 'libx264', fontFile: 'C:\\Windows\\Fonts\\arial.ttf' });
  assert.equal(r.textFiles.length, 1);
  assert.equal(r.textFiles[0].content, cleanText(nasty, 200));
  const joined = r.args.join('\u0001');
  for (const bad of ['whoami', 'passwd', 'calc', '%{eval', 'movie=', 'x\' ;']) assert.equal(joined.includes(bad), false, bad);
  assert.ok(r.args.includes('C:\\data\\in.bin')); assert.ok(r.args.includes('C:\\data\\out.part'));
  const graph = r.args[r.args.indexOf('-filter_complex') + 1];
  assert.match(graph, /textfile='title0\.txt':expansion=none/);
  assert.match(graph, /fontfile='C\\:\/Windows\/Fonts\/arial\.ttf'/);
  assert.match(graph, /atempo=0\.5,atempo=0\.6/);   // 0.3 = two steps
  assert.match(graph, /transpose=1/); assert.match(graph, /scale=-2:720/); assert.match(graph, /fps=30/);
  assert.ok(r.args.includes('libx264')); assert.ok(r.args.includes('-nostdin'));
  assert.equal(r.outputDurationS, Math.round(4 / 0.3 * 1000) / 1000);
  // no sound: no audio chain; muted: -an
  const quiet = buildRender(plan, { input: 'i', output: 'o', info: { hasAudio: false }, encoder: 'h264_nvenc', fontFile: null });
  assert.ok(quiet.args.includes('-an')); assert.ok(quiet.args.includes('h264_nvenc')); assert.equal(quiet.args.join(' ').includes('[aout]'), false);
});
test('escapeFilterPath and firstJsonObject', () => {
  assert.equal(escapeFilterPath('C:\\a b\\it\'s,[x];.txt'), "C\\:/a b/it\\'s\\,\\[x\\]\\;.txt");
  assert.deepEqual(firstJsonObject('Here: ```json\n{"a":{"b":"}{"},"c":[1]}\n``` bye {"z":1}'), { a: { b: '}{' }, c: [1] });
  assert.equal(firstJsonObject('no json {oops'), null);
  assert.deepEqual(firstJsonObject('{bad} then {"ok":true}'), { ok: true });
});
