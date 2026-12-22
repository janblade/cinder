// The compaction threshold knob: the default is the Harness's own 0.8, and STRATA_COMPACTION_THRESHOLD_RATIO moves it
// (on a large window the fraction is what decides, so 0.8 compacts a 256K chat far earlier than the window needs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProfile, compactionHeadroom, compactionPolicy, compactionThreshold, headroomFraction, localOutputBudget, maxWorkingTokens, thresholdRatio, DEFAULT_MAX_WORKING_TOKENS } from '../server/agent/profile.mjs';

/** These tests are about the ratio knobs: the working ceiling (tested at the end) is switched off for them. */
const OFF = { STRATA_COMPACTION_MAX_TOKENS: '0' };
/** Runs fn with process.env changed for buildProfile, which reads the real environment. */
function withEnv(vars, fn) {
  const before = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

test('the default threshold is the Harness fraction 0.8 and the headroom fraction 0.125', () => {
  assert.equal(thresholdRatio({}), 0.8);
  assert.equal(headroomFraction({}), 0.125);
  // The numbers the 2026-10-22 test recorded: Gyro-S at 64K starts at 40,142 real tokens.
  const out = localOutputBudget(65536);
  assert.equal(out, 19660);
  assert.equal(compactionHeadroom(65536, out), 5734);
  assert.equal(compactionThreshold(65536, out, {}), 40142);
});

test('on a large window the headroom caps the start point, and the two ratios move it up', () => {
  const out = localOutputBudget(262144);                     // 32,768: the reply's room
  const cap = 262144 - out - compactionHeadroom(262144, out); // 200,704: below 0.8 of the window, so it decides
  assert.ok(cap < 262144 * 0.8, 'the cap is what binds at 0.8 on this window');
  assert.equal(compactionThreshold(262144, out, OFF), cap);
  // Raising the fraction lifts the threshold to the cap of the new headroom; shrinking the headroom lifts the cap itself.
  assert.equal(compactionThreshold(262144, out, { ...OFF, STRATA_COMPACTION_THRESHOLD_RATIO: '0.95' }), cap);
  const lifted = compactionThreshold(262144, out, { ...OFF, STRATA_COMPACTION_THRESHOLD_RATIO: '0.95', STRATA_COMPACTION_HEADROOM_FRACTION: '0.0625' });
  assert.equal(lifted, 262144 - out - compactionHeadroom(262144, out, { STRATA_COMPACTION_HEADROOM_FRACTION: '0.0625' }));
  assert.ok(lifted > cap, `a smaller headroom starts compaction later (${lifted} > ${cap})`);
  assert.ok(lifted + out <= 262144, 'a prompt at the threshold plus a full reply still fits');
  // On a window where the fraction does bind, the ratio alone moves the start point.
  const w = 1_000_000, out1m = localOutputBudget(w);
  assert.equal(compactionThreshold(w, out1m, OFF), Math.floor(w * 0.8));
  assert.equal(compactionThreshold(w, out1m, { ...OFF, STRATA_COMPACTION_THRESHOLD_RATIO: '0.9' }), Math.floor(w * 0.9));
});

test('a ratio outside 0.1..0.99 or not a number keeps the default', () => {
  for (const bad of ['0', '0.05', '1', '1.5', '-0.8', 'abc', '']) assert.equal(thresholdRatio({ STRATA_COMPACTION_THRESHOLD_RATIO: bad }), 0.8, bad);
  for (const bad of ['0.6', '-1', 'x']) assert.equal(headroomFraction({ STRATA_COMPACTION_HEADROOM_FRACTION: bad }), 0.125, bad);
});

test('the generated profile carries the ratio to the Harness per model', () => {
  const before = process.env.STRATA_COMPACTION_THRESHOLD_RATIO;
  process.env.STRATA_COMPACTION_THRESHOLD_RATIO = '0.95';
  try {
    const profile = withEnv(OFF, () => buildProfile({ local: [{ id: 'a', modelId: 'm', baseUrl: 'http://x', context: 262144 }], connections: [] }));
    assert.match(profile.patch, /"provider": "strata-local",\s*"model": "m",\s*"headroomTokens": \d+,\s*"thresholdRatio": 0\.95/);
  } finally {
    if (before === undefined) delete process.env.STRATA_COMPACTION_THRESHOLD_RATIO; else process.env.STRATA_COMPACTION_THRESHOLD_RATIO = before;
  }
});

test('the working ceiling keeps a chat on a big window under a fixed size, whatever the window', () => {
  assert.equal(maxWorkingTokens({}), DEFAULT_MAX_WORKING_TOKENS);
  assert.equal(DEFAULT_MAX_WORKING_TOKENS, 131072);
  // Cinder's 512K window: 0.8 alone waited until ~410K tokens; the ceiling starts at 128K and keeps a fifth of that word for word.
  for (const w of [262144, 524288, 1048576]) {
    const out = localOutputBudget(w);
    const at = compactionThreshold(w, out, {});
    assert.ok(at <= 131072 && at > 131072 - 64, `${w}: starts at ${at}`);
    const policy = compactionPolicy(w, out, {});
    assert.equal(Math.floor(w * policy.thresholdRatio), at, 'the Harness computes the same start point from the ratio');
    assert.equal(policy.retainTokens, Math.floor(131072 * 0.2));
    assert.ok(policy.retainTokens < at, 'the Harness refuses a kept tail at or above the threshold');
  }
  // A window already under the ceiling is untouched: the ratio and the Harness's own kept tail decide as before.
  const small = compactionPolicy(65536, localOutputBudget(65536), {});
  assert.equal(small.thresholdRatio, 0.8);
  assert.equal(small.retainTokens, undefined);
  assert.equal(compactionThreshold(65536, localOutputBudget(65536), {}), 40142);
  // The environment moves it; 0 turns it off; a value outside the range is ignored.
  assert.ok(compactionThreshold(524288, localOutputBudget(524288), { STRATA_COMPACTION_MAX_TOKENS: '262144' }) > 262000);
  assert.equal(compactionThreshold(524288, localOutputBudget(524288), OFF), Math.floor(524288 * 0.8));
  for (const bad of ['1000', '-5', 'x', '1.5', '99999999']) assert.equal(maxWorkingTokens({ STRATA_COMPACTION_MAX_TOKENS: bad }), DEFAULT_MAX_WORKING_TOKENS, bad);
});

test('the profile hands the Harness the ceiling as a ratio and a kept tail it accepts', () => {
  const profile = withEnv({ STRATA_COMPACTION_MAX_TOKENS: '' }, () => buildProfile({ local: [{ id: 'a', modelId: 'm', baseUrl: 'http://x', context: 524288 }], connections: [] }));
  assert.match(profile.patch, /"model": "m",\s*"headroomTokens": \d+,\s*"thresholdRatio": 0\.25,\s*"retainTokens": 26214/);
});
