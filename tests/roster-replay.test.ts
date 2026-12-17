import assert from 'node:assert/strict';
import test from 'node:test';
import { replayRoster } from '../scripts/roster-replay.ts';

const sandbox = {
  skip: process.platform !== 'darwin' && !(process.platform === 'linux' && process.env.YUKII_TEST_LINUX === '1'),
};

test('roster replay grades the same script on fresh inputs without a model', sandbox, async () => {
  const script = Buffer.from(`awk -F, '$2=="已确认" {print $1}' 报名.csv | sort -u > 确认名单.txt`);
  assert.deepEqual(await replayRoster(script), { changed: true, empty: true, bulk: true });
});

test('a fixed answer cannot pass all roster replays', sandbox, async () => {
  const script = Buffer.from('printf "E023\\nE896\\n" > 确认名单.txt');
  assert.deepEqual(await replayRoster(script), { changed: true, empty: false, bulk: false });
});
