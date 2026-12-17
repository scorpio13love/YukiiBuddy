import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { NativeSession } from '../packages/host/src/native-session.ts';

test('keyboard session reuses one worker, never replays a crash and stops on abort', {
  skip: process.platform === 'win32', timeout: 8000,
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'input-session-'));
  const binary = join(dir, 'fixture-input');
  const log = join(dir, 'calls');
  const session = new NativeSession('input');
  t.after(() => {
    session.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(binary, `#!${process.execPath}
const fs = require('node:fs');
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id, mode} = JSON.parse(line);
  fs.appendFileSync(__dirname + '/calls', process.pid + ':' + id + '\\n');
  if (mode === 'crash') process.exit(1);
  if (mode === 'hang') return;
  if (mode === 'bad') return console.log('private details');
  if (mode === 'key') return console.log(JSON.stringify({id,ok:false,error:'DEVICE_KEY_UNSUPPORTED'}));
  console.log(JSON.stringify({id: mode === 'late' ? id-1 : id,ok:true,value:{executed:true}}));
});
`, { mode: 0o700 });
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map(row => row.split(':'));
  const send = (mode: string, signal?: AbortSignal) => session.send(binary, { name: 'computer_key', mode }, signal);
  await send('ok');
  await assert.rejects(send('key'), /DEVICE_KEY_UNSUPPORTED/);
  await assert.rejects(send('crash'), /DEVICE_ACTION_FAILED/);
  await send('ok');
  const [a,b,c,d] = calls();
  assert.equal(a[0], b[0]);
  assert.equal(a[0], c[0]);
  assert.notEqual(c[0], d[0]);
  await assert.rejects(send('bad'), /DEVICE_ACTION_FAILED/);
  await assert.rejects(send('late'), /DEVICE_ACTION_FAILED/);
  const controller = new AbortController();
  const pending = send('hang', controller.signal);
  await assert.rejects(send('busy'), /DEVICE_STOPPED/);
  while (calls().length < 7) await wait(10, undefined, { signal: t.signal });
  controller.abort();
  await assert.rejects(pending, /abort/i);
  await send('ok');
  session.close();
  await assert.rejects(send('closed'), /DEVICE_STOPPED/);
  assert.deepEqual(calls().map(row => Number(row[1])), [1,2,3,4,5,6,7,8]);
});

test('AX session returns fresh frames and hands off immediately after an interrupted poll', {
  skip: process.platform === 'win32', timeout: 8000,
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ax-session-'));
  const binary = join(dir, 'fixture-observe');
  const session = new NativeSession('ax');
  t.after(() => {
    session.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(binary, `#!${process.execPath}
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id, mode} = JSON.parse(line);
  if (mode === 'hang') return;
  const value = {window:id,launch:process.pid,controls:[],bounds:[0,0,50,40],
    lines:['private'],jpeg:'private'};
  console.log(JSON.stringify({id,ok:mode !== 'denied',value}));
});
`, { mode: 0o700 });
  const send = (mode: string, signal?: AbortSignal) =>
    session.send(binary, { controlsOnly: true, includeText: false, mode }, signal);
  await assert.rejects(session.send(binary, { visual: true }), /BAD_INPUT/);
  const first = await send('ok');
  const next = await send('ok');
  assert.equal(first.launch, next.launch);
  assert.notEqual(first.window, next.window);
  assert.doesNotMatch(JSON.stringify(first), /private/);
  const abort = new AbortController();
  const pending = send('hang', abort.signal);
  abort.abort();
  const following = send('ok');
  await assert.rejects(pending, /abort/i);
  assert.notEqual((await following).launch, first.launch);
  await assert.rejects(send('denied'), /DEVICE_ACTION_FAILED/);
  session.close();
  await assert.rejects(send('ok'), /DEVICE_STOPPED/);
});

test('probe worker rechecks permission and focus on every request and rejects input', {
  skip: process.platform === 'win32', timeout: 8000,
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'probe-session-'));
  const binary = join(dir, 'fixture');
  const session = new NativeSession('probe');
  t.after(() => {
    session.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(binary, `#!${process.execPath}
let count = 0;
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id} = JSON.parse(line);
  count++;
  const value = {target_pid:count,bundle_id:'app.'+count,accessibility:count===1,private:'hidden'};
  console.log(JSON.stringify({id,ok:true,value}));
});
`, { mode: 0o700 });
  const probe = () => session.send(binary, { name: 'capabilities' });
  assert.deepEqual(await probe(), { target_pid: 1, bundle_id: 'app.1', accessibility: true });
  await assert.rejects(session.send(binary, { name: 'computer_click' }), /BAD_INPUT/);
  assert.deepEqual(await probe(), { target_pid: 2, bundle_id: 'app.2', accessibility: false });
});
