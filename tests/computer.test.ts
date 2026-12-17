import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { Store } from '../packages/host/src/store.ts';
import { runTurn } from '../packages/harness/src/index.ts';
import { computerTools, nativeRequest, validInput, WindowReading } from '../packages/host/src/computer.ts';

const { installComputer } = createRequire(import.meta.url)('../apps/desktop/computer.cjs');
const lease = { pid: 42, bundle: 'test.editor', width: 100, height: 80, expires: Date.now() + 60000 };
function temp(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'buddy-device-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
test('Mac control is exclusive, takeover and emergency shortcut revoke the device before cancellation', async (t) => {
  const root = temp(t),
    env: any = {},
    keys = new Map(),
    sent: any[] = [];
  const exe = join(root, 'native/device-agent/target/release/yukii-automation');
  mkdirSync(dirname(exe), { recursive: true });
  writeFileSync(exe, 'fixture');
  let handle: any, media: any;
  const win = {
    isDestroyed: () => false,
    showInactive() {},
    show() {},
    webContents: {
      on() {},
      send() {},
      mainFrame: {},
      session: {
        setDisplayMediaRequestHandler(f) {
          media = f;
        },
      },
    },
  };
  let prompts = 0, trusted = true, response = 1;
  const opened: string[] = [];
  const phone = randomUUID();
  const state = installComputer({
    activeModel: () => ({provider:"openai",model:"demo",visionId:"one-use"}),
    bundleId: () => lease.bundle,
    win,
    env,
    root,
    platform: 'darwin',
    handle(_, f) {
      handle = f;
    },
    send: (m) => sent.push(m),
    launch(_path, _args, _opts, cb) {
      queueMicrotask(() =>
        cb(null, JSON.stringify({ value: { target_pid: 42, bundle_id: lease.bundle, accessibility: true } })),
      );
      return { stdin: { on() {}, end() {} } };
    },
    electron: {
      app: { getPath: () => root, on() {} },
      nativeImage: { createEmpty() {} },
      Menu: { buildFromTemplate() {} },
      Tray: class {
        setTitle() {}
        setContextMenu() {}
        destroy() {}
      },
      dialog: {
        showMessageBox: async () => { prompts++; return { response }; },
        showOpenDialog: async () => ({ filePaths: ['/Applications/Editor.app'] }),
      },
      shell: { showItemInFolder: path => opened.push(path), openExternal: url => opened.push(url) },
      systemPreferences: { isTrustedAccessibilityClient: () => trusted, getMediaAccessStatus: () => 'granted' },
      screen: { getPrimaryDisplay: () => ({ id: 7, size: { width: 100, height: 80 } }) },
      desktopCapturer: { getSources: async () => [{ display_id: '7' }] },
      globalShortcut: {
        register(k, f) {
          keys.set(k, f);
          return true;
        },
        unregister: (k) => keys.delete(k),
      },
    },
  });
  const sid = randomUUID();
  assert.deepEqual(await handle('permissions'), { accessibility: true, screen: 'granted', installed: true });
  for (const action of ['takeover', 'panic']) {
    const command = randomUUID(),
      run = randomUUID();
    const ready = handle('arm', sid, command);
    await Promise.resolve();
    assert.match(await handle('arm', randomUUID(), randomUUID()), /正在使用/);
    keys.get('Control+Alt+Y')();
    assert.equal(await ready, true);
    assert.equal(JSON.parse(readFileSync(env.YUKII_DEVICE_LEASE, 'utf8')).command, command);
    state({ type: 'device-active', command, run });
    assert.equal(await handle('preview', randomUUID(), run), false);
    assert.equal(await handle('preview', sid, run), true);
    const frame = () =>
      new Promise((done) =>
        media(
          {
            userGesture: true,
            frame: win.webContents.mainFrame,
            videoRequested: true,
            audioRequested: false,
          },
          done,
        ),
      );
    assert.deepEqual(await frame(), { video: { display_id: '7' } });
    assert.equal(await frame(), null);
    if (action === 'takeover') assert.equal(await handle(action, sid, run), true);
    else keys.get('Control+Alt+X')();
    assert.ok(!existsSync(env.YUKII_DEVICE_LEASE));
    assert.equal(keys.size, 0);
    assert.deepEqual(sent.at(-1), { action: 'device-stop', command });
  }
  for(const interrupt of ['panic','disconnect']){
    const command=randomUUID();
    const ready=state({type:'node-arm',command});
    assert.equal(state({type:'node-arm',command:randomUUID()}),false);
    keys.get('Control+Alt+Y')();
    assert.equal(await ready,true);
    const local=JSON.parse(readFileSync(env.YUKII_DEVICE_LEASE,'utf8'));
    assert.equal(local.remote,true);
    assert.equal(local.pid,42);
    assert.equal(local.autonomous,undefined);
    if(interrupt==='panic'){
      keys.get('Control+Alt+X')();
      assert.deepEqual(sent.at(-1),{action:'device-stop',command});
    }else state({type:'device-end',command});
    assert.ok(!existsSync(env.YUKII_DEVICE_LEASE));
    assert.equal(keys.size,0);
  }
  const start = async () => {
    const command = randomUUID();
    const ready = handle('arm', sid, command);
    await Promise.resolve();
    keys.get('Control+Alt+Y')();
    assert.equal(await ready, true);
    state({ type: 'device-end', command, completed: true });
    assert.ok(!existsSync(env.YUKII_DEVICE_LEASE));
  };
  const remote = (device = phone, session = sid) => {
    const command = 'phone:' + device + ':' + randomUUID();
    state({ type: 'device-remote', sid: session, device, command });
    return { command, accepted: sent.at(-1).accepted };
  };
  await start();
  assert.equal(remote().accepted, false);
  assert.equal((await handle('preferences', sid)).observe, false);
  assert.equal((await handle('observe', sid, lease.bundle)).observe, true);
  assert.equal((await handle("vision", sid, "openai · demo")).vision,true);
  const second = randomUUID();
  assert.equal(await handle('reusable', sid), true);
  assert.equal(await handle('arm', sid, second), true);
  assert.equal(JSON.parse(readFileSync(env.YUKII_DEVICE_LEASE, 'utf8')).observe, true);
  assert.equal(JSON.parse(readFileSync(env.YUKII_DEVICE_LEASE, "utf8")).visionId,"one-use");
  assert.equal((await handle("preferences", sid)).vision,false);
  assert.equal(prompts, 1);
  state({ type: 'device-end', command: second, completed: true });
  await handle('phone', sid, phone);
  assert.equal(remote(randomUUID()).accepted, false);
  assert.equal(remote(phone, randomUUID()).accepted, false);
  const first = remote();
  assert.equal(first.accepted, true);
  assert.ok(!JSON.parse(readFileSync(env.YUKII_DEVICE_LEASE, 'utf8')).observe);
  assert.ok(!JSON.parse(readFileSync(env.YUKII_DEVICE_LEASE, "utf8")).visionId);
  assert.equal(remote().accepted, false);
  assert.equal(JSON.parse(readFileSync(env.YUKII_DEVICE_LEASE, 'utf8')).command, first.command);
  state({ type: 'device-end', command: first.command, completed: true });
  assert.equal(remote().accepted, true);
  state({ type: 'device-revoke', device: phone });
  assert.equal(remote().accepted, false);
  assert.ok(!existsSync(env.YUKII_DEVICE_LEASE));
  await start();
  await handle('phone', sid, phone);
  keys.get('Control+Alt+X')();
  assert.equal(remote().accepted, false);
  await start();
  assert.equal(await handle('arm', sid, randomUUID()), true);
  const result = await handle('block', sid);
  assert.ok(!existsSync(env.YUKII_DEVICE_LEASE));
  assert.equal(keys.size, 0);
  assert.equal(sent.at(-1).action, 'device-stop');
  const saved = JSON.parse(readFileSync(join(root, 'computer-control.json'), 'utf8'));
  assert.deepEqual(saved, { enabled: true, autonomous: false, blocked: [{ id: lease.bundle, name: 'Editor' }] });
  assert.deepEqual(result.blocked, [{ id: lease.bundle, name: 'Editor' }]);
  const denied = handle('arm', sid, randomUUID());
  keys.get('Control+Alt+Y')();
  assert.match(await denied, /禁止/);
  assert.ok(!existsSync(env.YUKII_DEVICE_LEASE));
  await handle('unblock', sid, lease.bundle);
  await start();
  await handle('disable', sid);
  assert.equal((await handle('preferences', sid)).enabled, false);
  assert.equal(await handle('reusable', sid), false);
  await handle('autonomous', sid);
  trusted = false;
  response = 0;
  assert.match(await handle('arm', sid, randomUUID()), /草稿已保留/);
  assert.match(opened.at(-1)!, /Privacy_Accessibility$/);
  assert.equal((await handle('preferences', sid)).accessibility, false);
  response = 1;
  assert.match(await handle('arm', sid, randomUUID()), /尚未生效/);
  assert.ok(!existsSync(env.YUKII_DEVICE_LEASE));
  trusted = true;
  assert.equal((await handle('preferences', sid)).accessibility, true);
  assert.equal(await handle('arm', sid, randomUUID()), true);
  const auto = JSON.parse(readFileSync(env.YUKII_DEVICE_LEASE, 'utf8'));
  assert.equal(auto.pid, 0);
  assert.equal(auto.autonomous, true);
  assert.ok(auto.blocked.includes('com.github.Electron'));
  assert.equal(remote().accepted, false);
  keys.get('Control+Alt+X')();
  assert.ok(!existsSync(env.YUKII_DEVICE_LEASE));
  const trustedPhone = { type:'device-remote', sid, device:phone, trusted:true, command:'phone:'+phone+':'+randomUUID() };
  state(trustedPhone);
  assert.equal(sent.at(-1).accepted, true);
  const paired = JSON.parse(readFileSync(env.YUKII_DEVICE_LEASE, 'utf8'));
  assert.equal(paired.personalPhone, true);
  assert.deepEqual(paired.blocked, auto.blocked);
  state({ type:'device-revoke', device:phone });
  assert.ok(!existsSync(env.YUKII_DEVICE_LEASE));
  await handle('manual', sid);
  assert.equal(await handle('reusable', sid), false);
});
for (const level of ['always', 'auto', 'allow'] as const)
  test('computer policy ' + level + ' binds grant to one application and one action', async (t) => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const sid = store.createSession(),
      command = randomUUID(),
      path = join(temp(t), 'lease');
    if (level !== 'auto') store.setPermission(sid, level, 0);
    writeFileSync(path, JSON.stringify({ ...lease, command, sid }));
    const env = { YUKII_DEVICE_LEASE: path, YUKII_DEVICE_BINARY: 'fixture' };
    const run = store.create(command, '/computer 点击', sid);
    store.claim();
    const calls: any[] = [];
    const tools = () =>
      computerTools(store, run, sid, env, async (_, body: any) => {
        if (body.name === 'capabilities')
          return { accessibility: true, target_pid: 42, bundle_id: lease.bundle };
        calls.push(body);
        return { executed: true };
      });
    const [tool] = tools(),
      call = { callId: 'one' },
      v = { action: 'click', x: 10, y: 5 },
      signal = new AbortController().signal;
    assert.equal(computerTools(store, run, randomUUID(), env).length, 0);
    await assert.rejects(tool.execute(v, signal, call), /NOT_AUTHORIZED/);
    await tool.authorize!(v, signal, call);
    assert.equal(store.events(run, 0).some(e => e.payload.type === 'tool.approval.requested'), false);
    await tool.execute(v, signal, call);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args.target_pid, 42);
    await assert.rejects(tool.execute(v, signal, call), /NOT_AUTHORIZED/);
    // Long formatted text is one model action and never becomes a sequence of Enter keys.
    const input = { action: 'type', text: '标题\r\n正文\t🙂'.repeat(3000) };
    const insertion = { callId: 'document' };
    await tool.authorize!(input, signal, insertion);
    await tool.execute(input, signal, insertion);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].insert, input.text);
    assert.equal(calls[1].pid, lease.pid);
    writeFileSync(path, 'revoked');
    await assert.rejects(tool.authorize!(v, signal, call), /DEVICE_STOPPED/);
    assert.equal(tools().length, 0);
  });
test('computer action validation rejects out of bounds, unknown keys and injected targets', () => {
  const l = { ...lease, command: 'x', sid: 'y' };
  for (const v of [
    { action: 'key', key: 'Enter', shift: true },
    { action: 'key', key: 'cmd+shift+g' },
    { action: 'key', key: '⌘⇧G' },
    { action: 'key', key: 'g', command: true, shift: true },
    { action: 'type', text: '你好' },
    { action: 'type', text: '长文'.repeat(10000) },
    { action: 'type', text: '标题\r\n正文\t🙂'.repeat(3000) },
    { action: 'drag', x: 1, y: 1, toX: 50, toY: 30 },
    { action: 'scroll', x: 1, y: 2, dy: -120 },
    { action: 'move', x: 5, y: 2 },
  ])
    assert.ok(validInput(v, l));
  for (const v of [
    { action: 'key', key: '  ' },
    { action: 'key', key: 'a\n' },
    { action: 'type', text: 'hello\0' },
    { action: 'click', x: 1, y: 1, target_pid: 3 },
    { action: 'drag', x: 1, y: 1, toX: 100, toY: 10 },
    { action: 'move', x: -1, y: 0 },
  ])
    assert.ok(!validInput(v, l));
});

test('window observations only reach the matching next request within budget and while authorized', () => {
  const reading = new WindowReading();
  const messages = [{role: 'tool' as const, tool_call_id: 'inspect', content: '{}'}];
  const set = () => reading.set('inspect', [{text:'private'}], () => {});
  set();
  assert.match(reading.attach(messages, 1024)[0].content!, /private/);
  assert.equal(messages[0].content, '{}');
  assert.equal(reading.attach(messages, 1024), messages);
  set();
  assert.equal(reading.attach(messages, 1), messages);
  set();
  assert.deepEqual(reading.attach([], 1024), []);
  reading.set('inspect', ['private'], () => {throw Error('revoked')});
  assert.throws(() => reading.attach(messages, 1024), /revoked/);
});

test('visual clicks require a current window and frames stay single use', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID(), path = join(temp(t),'lease');
  writeFileSync(path, JSON.stringify({...lease, command, sid, visionId:'verified'}));
  const run = store.create(command, '/computer 点击图标', sid);
  store.claim();
  let unstable = false;
  const reading = new WindowReading('verified');
  const [tool] = computerTools(store, run, sid,
    {YUKII_DEVICE_LEASE:path, YUKII_DEVICE_BINARY:'fixture'}, async (_,body:any) => {
      if (body.name === 'capabilities') return {accessibility:true,target_pid:42,bundle_id:lease.bundle};
      if (!body.visual) assert.fail('must not dispatch an input');
      assert.equal(body.fence, path);
      assert.equal(body.generation, readFileSync(path,'utf8'));
      if (body.check) {
        assert.equal(body.thumbnail,'A'.repeat(32768));
        return false;
      }
      if (unstable) return {unstable:true};
      return {window:5,bounds:[10,10,80,50],thumbnail:'A'.repeat(32768),jpeg:'/9j/fixture'};
    }, reading);
  async function execute(v:any) {
    const signal = new AbortController().signal, call = {callId:randomUUID()};
    await tool.authorize!(v,signal,call);
    const result = await tool.execute(v,signal,call);
    assert.doesNotMatch(JSON.stringify(result), /fixture|thumbnail|generation/);
    return [{role:'tool' as const, tool_call_id:call.callId, content:'{}'}];
  }
  const click = {action:'click',x:500,y:500};
  await assert.rejects(execute(click),/REINSPECT/);
  const messages = await execute({action:'inspect'});
  assert.equal(reading.takeFrame(messages,5000),'/9j/fixture');
  assert.equal(reading.takeFrame(messages,5000),undefined);
  await assert.rejects(execute(click),/REINSPECT/);
  await execute({action:'inspect'});
  unstable = true;
  await assert.rejects(execute({action:'inspect'}),/FRAME_UNSTABLE/);
  await assert.rejects(execute(click),/REINSPECT/);
  unstable = false;
  const revoked = await execute({action:'inspect'});
  writeFileSync(path,'revoked');
  assert.throws(()=>reading.takeFrame(revoked,5000),/DEVICE_STOPPED/);
});

test('AX reference expires after one action and only confirmed state changes are reported', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID(), path = join(temp(t),'lease');
  writeFileSync(path, JSON.stringify({...lease, command, sid, observe:true}));
  const run = store.create(command, '/computer 测试控件', sid);
  store.claim();
  const reading = new WindowReading();
  const original = {name:'PrivateButton',role:'AXCheckBox',bounds:[10,10,20,20],selected:false,focused:false};
  const frame = {window:5,launch:1,bounds:[0,0,100,80],controls:[original],lines:[]};
  let before=frame, clicks=0, changed=true;
  const [tool] = computerTools(store,run,sid,
    {YUKII_DEVICE_LEASE:path,YUKII_DEVICE_BINARY:'fixture'}, async (_,body:any)=>{
      if(body.name==='capabilities') return {accessibility:true,target_pid:42,bundle_id:lease.bundle};
      if(body.name==='computer_click'){
        assert.deepEqual([body.args.x,body.args.y],[20,20]);
        clicks++;
        before={...frame,controls:[{...original,selected:changed}]};
        return {executed:true};
      }
      if(body.controlsOnly && clicks===2) throw Error('lost window');
      return body.controlsOnly ? before : frame;
    },reading);
  const execute=async (v:any)=>{
    const call={callId:randomUUID()},signal=new AbortController().signal;
    await tool.authorize!(v,signal,call);
    const result=await tool.execute(v,signal,call);
    assert.doesNotMatch(JSON.stringify(result),/PrivateButton/);
    if (v.action === 'click' && clicks === 1) {
      // A later UI change must still reach the model after the immediate click receipt.
      before = { ...frame, controls: [{ ...original, name: 'Updated' }] };
      const messages = [{ role: 'tool' as const, tool_call_id: call.callId, content: '{}' }];
      await reading.refresh(messages, 4096, signal);
      assert.match(reading.attach(messages, 4096)[0].content!, /Updated/);
    }
    if(v.action==='inspect'){
      const [m]=reading.attach([{role:'tool',tool_call_id:call.callId,content:'{}'}],2048);
      return {action:'click',element:Number(m.content!.match(/"element":(\d+)/)![1])};
    }
    return result as any;
  };
  assert.equal(tool.defaultTimeoutMs?.({action:'inspect'}),30_000);
  assert.equal(tool.defaultTimeoutMs?.({action:'click'}),undefined);
  const inspect=()=>execute({action:'inspect'});
  assert.equal(tool.validate({action:'click',element:1,x:2,y:2}),false);
  for (const stale of [
    {...frame,window:6},{...frame,launch:2},{...frame,controls:[]},
    {...frame,controls:[original,original]},
    {...frame,controls:[{...original,name:'changed'}]},
    {...frame,controls:[{...original,bounds:[11,10,20,20]}]},
    {...frame,controls:[{...original,selected:true}]},
  ]){
    before=stale;
    await assert.rejects(execute(await inspect()),/REINSPECT/);
  }
  assert.equal(clicks,0);
  before=frame;
  const old=await inspect();
  await inspect();
  await assert.rejects(execute(old),/REINSPECT/);
  const click=await inspect();
  assert.match((await execute(click)).label,/已选中/);
  await assert.rejects(execute(click),/REINSPECT/);
  before=frame; changed=false;
  assert.match((await execute(await inspect())).label,/待核实/);
  const revoked=await inspect();
  writeFileSync(path,'revoked');
  await assert.rejects(execute(revoked),/DEVICE_STOPPED/);
  assert.equal(clicks,2);
});

test('combined vision and AX observations expire together and recheck both targets', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID(), path = join(temp(t),'lease');
  writeFileSync(path, JSON.stringify({...lease, command, sid, visionId:'verified', observe:true}));
  const run = store.create(command, '/computer 混合定位', sid);
  store.claim();
  const reading = new WindowReading('verified');
  let moved = false, stable = true;
  const frame = { window:5, launch:1, bounds:[10,10,80,50], lines:[],
    controls:[{role:'AXButton',name:'PrivateLabel',bounds:[20,20,20,20],focused:false}] };
  const [tool] = computerTools(store, run, sid,
    {YUKII_DEVICE_LEASE:path, YUKII_DEVICE_BINARY:'fixture'}, async (_,body:any) => {
      if (body.name === 'capabilities') return {accessibility:true,target_pid:42,bundle_id:lease.bundle};
      if (body.check) return stable;
      if (body.controlsOnly) return moved ? {...frame,controls:[]} : frame;
      assert.ok(body.includeControls, 'must not dispatch stale input');
      return {...frame, thumbnail:'A'.repeat(32768),jpeg:'/9j/fixture'};
    }, reading);
  async function execute(v:any) {
    const signal = new AbortController().signal, call = {callId:randomUUID()};
    await tool.authorize!(v,signal,call);
    const result = await tool.execute(v,signal,call);
    assert.doesNotMatch(JSON.stringify(result), /PrivateLabel|fixture/);
    return [{role:'tool' as const, tool_call_id:call.callId, content:'{}'}];
  }
  async function inspect() {
    const messages = await execute({action:'inspect'});
    assert.equal(reading.takeFrame(messages,8192),'/9j/fixture');
    const [attached] = reading.attach(messages,4096);
    assert.match(attached.content!,/PrivateLabel/);
    return {action:'click',element:Number(attached.content!.match(/"element":(\d+)/)![1])};
  }
  const old = await inspect();
  await inspect();
  await assert.rejects(execute(old),/REINSPECT/);
  await assert.rejects(execute({action:'click',x:500,y:500}),/REINSPECT/);
  moved = true;
  await assert.rejects(execute(await inspect()),/REINSPECT/);
  moved = false;
  stable = false;
  await assert.rejects(execute(await inspect()),/REINSPECT/);
});

test('guide isolates actions and private dictation, stops on blur and drops late transcripts', async t => {
  const {EventEmitter} = await import('node:events');
  const {PassThrough} = await import('node:stream');
  const {guide} = createRequire(import.meta.url)('../apps/desktop/guide.cjs');
  const events:any[] = [], children:any[] = [];
  const win = Object.assign(new EventEmitter(), {
    isFocused:()=>true, isDestroyed:()=>false,
    webContents:{send:(name,data)=>events.push({name,data})}
  });
  const overlay = guide(process.execPath, win, () => {
    const child = Object.assign(new EventEmitter(), {
      stdin:new PassThrough(), stdout:new PassThrough(), killed:false,
      kill(){this.killed=true;}
    });
    children.push(child);
    return child;
  });
  t.after(()=>overlay.close());
  assert.ok(overlay.listen('one'));
  children[0].stdout.write('{"text":"草稿"}\n');
  assert.equal(events[0].data.text,'草稿');
  win.emit('blur');
  assert.ok(children[0].killed);
  assert.equal(events[1].data.ended,true);
  children[0].stdout.write('{"text":"late"}\n');
  assert.equal(events.length,2);
  let stops = 0;
  overlay.show(() => stops++);
  assert.equal(overlay.listen('two'),false);
  overlay.update({action:'click',x:12,y:34,text:'secret',command:'private'});
  assert.deepEqual(JSON.parse(children[1].stdin.read().toString()),{action:'click',x:12,y:34});
  overlay.update({action:'point',x:18,y:23,text:'secret',command:'private'});
  assert.deepEqual(JSON.parse(children[1].stdin.read().toString()),{action:'point',x:18,y:23});
  overlay.close();
  assert.ok(children[1].killed);
  overlay.show(() => stops++);
  overlay.update({action:'open',path:'private'});
  assert.deepEqual(JSON.parse(children[2].stdin.read().toString()),{action:'open'});
  children[1].stdout.write('{"action":"takeover"}\n');
  children[2].stdout.write('bad\n{"text":"private"}\n');
  assert.equal(stops,0);
  children[2].stdout.write('{"action":"takeover"}\n{"action":"takeover"}\n');
  assert.equal(stops,1);
  assert.ok(children[2].killed);
  assert.equal(events.length,2);
});

test('autonomous app switch invalidates the prior target even if opening fails', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID(), path = join(temp(t), 'lease');
  const run = store.create(command, '/computer report', sid);
  store.claim();
  writeFileSync(path, JSON.stringify({...lease, sid, command, pid:0, bundle:'', autonomous:true, blocked:['blocked.app']}));
  const env = {YUKII_DEVICE_LEASE:path, YUKII_DEVICE_BINARY:'fixture'};
  const calls:any[]=[];
  const tools = computerTools(store,run,sid,env,async (_,body:any)=>{
    calls.push(body);
    return {pid:42,bundle:body.app};
  },undefined,undefined,{
    tools:['write','bash'].map(name=>({name,description:name,parameters:{},execute:async()=>true})),
    document(value){if(value!=='report.txt') throw Error(); return '/project/report.txt';}
  });
  assert.deepEqual(tools.map(t=>t.name).sort(),['computer','write']);
  const tool=tools.find(t=>t.name==='computer')!;
  const invoke=async (v:any)=>{
    const signal=new AbortController().signal, call={callId:randomUUID()};
    await tool.authorize!(v,signal,call);
    return tool.execute(v,signal,call);
  };
  await assert.rejects(invoke({action:'open',app:'editor',path:'../outside'}),/DOCUMENT_UNAVAILABLE/);
  await invoke({action:'open',app:'editor',path:'report.txt'});
  assert.equal(calls[0].document,'/project/report.txt');
  await assert.rejects(invoke({action:'open',app:'blocked.app'}),/APP_BLOCKED/);
  await assert.rejects(invoke({action:'click',x:10,y:5}),/OPEN_REQUIRED/);
  assert.equal(calls.length,2);
});

test('a rejected chord gives the model a specific error and a corrected shortcut runs once', {
  skip: process.platform === 'win32',
}, async t => {
  const root = temp(t), binary = join(root, 'keyboard'), path = join(root, 'lease');
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID();
  const run = store.create(command, '/computer shortcut', sid);
  store.claim();
  writeFileSync(path, JSON.stringify({ ...lease, command, sid }));
  writeFileSync(binary + '-input', `#!/bin/sh
case "$(cat)" in
  *F99*) echo '{"ok":false,"error":"DEVICE_KEY_UNSUPPORTED"}' ;;
  *cmd+shift+g*) echo '{"ok":true,"value":{"executed":true}}' ;;
  *) echo '{"ok":false,"error":"private fixture detail"}' ;;
esac
`, { mode: 0o700 });
  const sent: string[] = [];
  const tools = computerTools(store, run, sid, {YUKII_DEVICE_LEASE:path, YUKII_DEVICE_BINARY:binary},
    async (exe, request: any) => {
      if (request.name === 'capabilities')
        return { accessibility: true, target_pid: lease.pid, bundle_id: lease.bundle };
      const value = await nativeRequest(exe, request);
      if (value.executed) sent.push(request.args.key);
      return value;
    });
  let calls = 0;
  await runTurn({
    tools, input: 'shortcut', context: [], emit() {}, maxSteps: 3,
    model: async messages => {
      calls++;
      if (calls === 2) assert.match(messages.at(-1)!.content!, /DEVICE_KEY_UNSUPPORTED/);
      if (calls === 3) return {role:'assistant', content:'done'};
      const args = { action:'key', key: calls === 1 ? 'F99' : 'cmd+shift+g' };
      return {role:'assistant', tool_calls:[{
        id: String(calls), type:'function', function:{name:'computer', arguments:JSON.stringify(args)}
      }]};
    }
  });
  assert.deepEqual(sent, ['cmd+shift+g']);
  await assert.rejects(nativeRequest(binary + "-input", { name:'computer_key' }), /DEVICE_ACTION_FAILED/);
});

test('native actions feed the next matching model request without replay or event data', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID(), path = join(temp(t), 'lease');
  writeFileSync(path, JSON.stringify({...lease, command, sid, visionId:'verified', observe:true}));
  const run = store.create(command, '/computer test', sid);
  store.claim();
  const reading = new WindowReading('verified');
  let captures = 0, inputs = 0, lost = false;
  const [tool] = computerTools(store, run, sid,
    {YUKII_DEVICE_LEASE:path, YUKII_DEVICE_BINARY:'fixture'}, async (_,body:any) => {
      if (body.name === 'capabilities') return {accessibility:true,target_pid:42,bundle_id:lease.bundle};
      if (body.check) return true;
      if (body.name === 'computer_key') { inputs++; return {executed:true}; }
      captures++;
      if (lost) throw Error('missing window');
      return {window:5, launch:1, bounds:[0,0,100,80], thumbnail:'A'.repeat(32768),
        state:{modal:true,edited:false,title:'private title'}, jpeg:'/9j/private'+captures, controls:[{name:'PrivateButton',role:'AXButton',bounds:[10,10,20,20]}]};
    }, reading);
  const signal = new AbortController().signal;
  async function act(args:any) {
    const call = {callId:randomUUID()};
    await tool.authorize!(args,signal,call);
    const content = JSON.stringify(await tool.execute(args,signal,call));
    assert.doesNotMatch(content,/private|thumbnail/i);
    return [{role:'tool' as const,tool_call_id:call.callId,content}];
  }
  const first = await act({action:'inspect'});
  assert.equal(reading.takeFrame(first,8192),'/9j/private1');
  const key = {action:'key',key:'cmd+s'};
  const sent = await act(key);
  await reading.refresh(sent,8192,signal);
  assert.equal(reading.takeFrame(sent,8192),'/9j/private2');
  const feedback = reading.attach(sent,4096)[0].content!;
  assert.match(feedback,/PrivateButton/);
  assert.match(feedback,/"windowState":{"modal":true,"edited":false}/);
  assert.doesNotMatch(feedback,/private title/);
  assert.doesNotMatch(JSON.stringify(sent),/windowState/);
  assert.doesNotMatch(JSON.stringify(sent),/private/i);
  await reading.refresh(sent,8192,signal);
  assert.equal(captures,2);
  const next = await act(key);
  lost = true;
  await reading.refresh(next,8192,signal);
  assert.equal(reading.takeFrame(next,8192),undefined);
  await assert.rejects(act(key),/REINSPECT/);
  assert.equal(inputs,2);
  lost = false;
  await act({action:'inspect'});
  const revoked = await act(key);
  writeFileSync(path,'revoked');
  await assert.rejects(reading.refresh(revoked,8192,signal),/DEVICE_STOPPED/);
  assert.equal(captures,4);
});

test('skip stale, cancelled or over-budget automatic captures', async () => {
  const reading = new WindowReading('verified');
  const controller = new AbortController();
  const messages = [{role:'tool' as const,tool_call_id:'last',content:'{}'}];
  let reads = 0;
  const read = async () => { reads++; };
  reading.afterAction('earlier',true,read);
  await reading.refresh(messages,8192,controller.signal);
  reading.afterAction('last',true,read);
  await reading.refresh(messages,4095,controller.signal);
  reading.afterAction('last',true,read);
  controller.abort();
  await assert.rejects(reading.refresh(messages,8192,controller.signal),/abort/i);
  assert.equal(reads,0);
});

test('legacy desktop delegation entries do not disable ordinary MCP connectors', async t => {
  const {loadConnectors} = await import('../packages/connectors/src/config.ts');
  const config = join(temp(t),'config.json');
  writeFileSync(config,JSON.stringify([{id:'freefall',freefall:true},
    {id:'office',title:'Office',description:'test',url:'https://example.org/mcp'}]));
  assert.deepEqual(loadConnectors(config).map(entry=>entry.id),['office']);
});

test('AX-only feedback reads controls without OCR text or a screenshot', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID(), path = join(temp(t),'lease');
  writeFileSync(path,JSON.stringify({...lease, command, sid, observe:true}));
  const run = store.create(command,'/computer test',sid);
  store.claim();
  const reading = new WindowReading('verified');
  const [tool] = computerTools(store,run,sid,
    {YUKII_DEVICE_LEASE:path,YUKII_DEVICE_BINARY:'fixture'},async (_,body:any)=>{
      if(body.name==='capabilities') return {accessibility:true,target_pid:42,bundle_id:lease.bundle};
      if(body.name==='computer_key') return {executed:true};
      assert.equal(body.controlsOnly,true);
      assert.equal(body.includeText,false);
      assert.equal(body.visual,undefined);
      return {window:5,launch:1,bounds:[0,0,100,80],lines:['unexpected OCR'],state:{modal:true,edited:'unknown'},
        controls:[{name:'Save',role:'AXButton',bounds:[10,10,20,20]}]};
    },reading);
  const args={action:'key',key:'cmd+s'}, call={callId:randomUUID()}, signal=new AbortController().signal;
  await tool.authorize!(args,signal,call);
  const content=JSON.stringify(await tool.execute(args,signal,call));
  const messages=[{role:'tool' as const,tool_call_id:call.callId,content}];
  await reading.refresh(messages,8192,signal);
  assert.equal(reading.takeFrame(messages,8192),undefined);
  const result=reading.attach(messages,4096)[0].content!;
  assert.match(result,/Save/);
  assert.match(result,/"windowState":{"modal":true}/);
  assert.doesNotMatch(result,/unexpected OCR|edited/);
});

test('changed screen fences the old click even when the screen returns, reuses only a rechecked frame', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID(), path = join(temp(t),'lease');
  writeFileSync(path,JSON.stringify({...lease, command, sid, visionId:'verified'}));
  const run = store.create(command,'/computer test',sid);
  store.claim();
  const reading = new WindowReading('verified');
  let checks = 0, captures = 0, clicks = 0;
  const [tool] = computerTools(store,run,sid,
    {YUKII_DEVICE_LEASE:path,YUKII_DEVICE_BINARY:'fixture'},async (_,body:any)=>{
      if(body.name==='capabilities') return {accessibility:true,target_pid:42,bundle_id:lease.bundle};
      if(body.name==='computer_click') {clicks++;return {executed:true};}
      if(body.check){
        assert(!('jpeg' in body));
        checks++;
        return checks>1;
      }
      captures++;
      return {window:4,bounds:[0,0,100,80],thumbnail:String(captures).repeat(32768),jpeg:'/9j/new'+captures};
    },reading);
  const signal = new AbortController().signal;
  const act = async (args:any,callId:string) => {
    await tool.authorize!(args,signal,{callId});
    return tool.execute(args,signal,{callId});
  };
  const messages = (id:string) => [{role:'tool' as const,tool_call_id:id,content:'{}'}];
  await act({action:'inspect'},'before');
  assert.equal(reading.takeFrame(messages('before'),8192),'/9j/new1');
  const stop = reading.watch!(signal)!;
  for(let i=0; i<100 && captures<2; i++) await new Promise(resolve=>setTimeout(resolve,20));
  stop();
  assert.equal(captures,2);
  const click = {action:'click',x:500,y:500};
  await assert.rejects(act(click,'stale'),/DEVICE_REINSPECT_REQUIRED/);
  assert.equal(clicks,0);
  await reading.refresh(messages('stale'),8192,signal);
  assert.equal(reading.takeFrame(messages('stale'),8192),'/9j/new2');
  assert.equal(captures,2);
  assert(checks>=2);
  await act(click,'fresh');
  assert.equal(clicks,1);
});

test('AX batch validates before dispatch, fences each action and never replays a successful prefix', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(),
    command = randomUUID(),
    path = join(temp(t), 'lease');
  const run = store.create(command, '/computer test', sid);
  store.claim();
  const generation = JSON.stringify({ ...lease, expires: Date.now() + 60000, sid, command, observe: true });
  writeFileSync(path, generation);
  const reading = new WindowReading();
  const calls: string[] = [];
  let window = 1,
    change = false,
    revoke = false;
  const [tool] = computerTools(
    store,
    run,
    sid,
    { YUKII_DEVICE_LEASE: path, YUKII_DEVICE_BINARY: 'fixture' },
    async (_, body: any) => {
      if (body.name === 'capabilities')
        return { accessibility: true, target_pid: lease.pid, bundle_id: lease.bundle };
      if (body.controlsOnly) return { launch: 2, window, bounds: [0, 0, 100, 80], controls: [], lines: [] };
      calls.push(body.name);
      if (change) window++;
      if (revoke) writeFileSync(path, 'revoked');
      return { executed: true };
    },
    reading,
  );
  const args = {
    action: 'batch',
    actions: [
      { action: 'type', text: 'secret' },
      { action: 'key', key: 'cmd+s' },
    ],
  };
  const send = async () => {
    const call = { callId: randomUUID() },
      signal = new AbortController().signal;
    await tool.authorize!(args, signal, call);
    return tool.execute(args, signal, call);
  };
  for (const last of [
    { action: 'open', app: 'editor' },
    args,
    { action: 'type', text: '' },
    { action: 'click', element: 2 },
  ])
    assert.equal(tool.validate({ ...args, actions: [args.actions[0], last] }), false);
  assert.equal(tool.validate({ action: 'select_text', text: 'test', element: 1, selection: 'unknown' }), false);
  assert.equal(
    tool.validate({ action: 'select_text', text: 'test', element: 1, selection: 'cursor_after' }),
    true,
  );
  assert.equal(tool.validate({ action: 'set_value', element: 1, text: '', secondary: 'AXPress' }), false);
  assert.doesNotMatch(JSON.stringify(await send()), /secret/);
  assert.deepEqual(calls, ['computer_type', 'computer_key']);
  change = true;
  await assert.rejects(send(), /REINSPECT_REQUIRED_AFTER_1_DISPATCHED/);
  change = false;
  revoke = true;
  await assert.rejects(send(), /STOPPED_AFTER_1_DISPATCHED/);
  assert.deepEqual(calls, ['computer_type', 'computer_key', 'computer_type', 'computer_type']);
});

test('element edit resolves the latest target privately and cannot be retried with its old id', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(),
    command = randomUUID(),
    path = join(temp(t), 'lease');
  const run = store.create(command, '/computer test', sid);
  store.claim();
  writeFileSync(path, JSON.stringify({ ...lease, expires: Date.now() + 60000, sid, command, observe: true }));
  const reading = new WindowReading();
  const control = { role: 'AXTextArea', actions: ['AXPress'], name: 'private control', bounds: [0, 0, 80, 40], focused: true };
  let edits = 0;
  const [tool] = computerTools(
    store,
    run,
    sid,
    { YUKII_DEVICE_LEASE: path, YUKII_DEVICE_BINARY: 'fixture' },
    async (_, body: any) => {
      if (body.name === 'capabilities')
        return { accessibility: true, target_pid: lease.pid, bundle_id: lease.bundle };
      if (body.edit) {
        edits++;
        assert.deepEqual(body.control, control);
        assert.equal(body.window, 7);
        if (body.edit === 'type') {
          assert.equal(body.text, 'private\n多行内容');
          return { executed: true };
        }
        if (body.edit === 'focus_element') return { executed: true };
        if (body.edit === 'perform_secondary_action') return { executed: body.secondary === 'AXPress' };
        assert.equal(body.edit, 'select_text');
        assert.equal(body.selection, 'cursor_after');
        assert.equal(body.text, 'private text');
        return { executed: true };
      }
      return { launch: 2, window: 7, bounds: [0, 0, 100, 80], controls: [control], lines: [] };
    },
    reading,
  );
  const invoke = async (args: any) => {
    const signal = new AbortController().signal,
      call = { callId: randomUUID() };
    await tool.authorize!(args, signal, call);
    const receipt = JSON.stringify(await tool.execute(args, signal, call));
    assert.doesNotMatch(receipt, /private/);
    return { role: 'tool' as const, tool_call_id: call.callId, content: receipt };
  };
  const [response] = reading.attach([await invoke({ action: 'inspect' })], 4096);
  const element = Number(response.content!.match(/"element":(\d+)/)![1]);
  const edit = { action: 'select_text', text: 'private text', selection: 'cursor_after', element };
  await invoke(edit);
  await assert.rejects(invoke(edit), /REINSPECT/);
  assert.equal(edits, 1);
  assert.equal(tool.validate({ action: 'inspect', app: 'app.b' }), false);
  assert.equal(tool.validate({ action: 'point', element }), false);
  assert.equal(tool.validate({ action: 'list_apps' }), false);
  assert.equal(tool.validate({ action: 'focus_element', element, text: 'extra' }), false);
  for (const request of [
    { action: 'focus_element' },
    { action: 'perform_secondary_action', secondary: 'AXPress' },
    { action: 'perform_secondary_action', secondary: 'AXUnknown' },
  ]) {
    const [next] = reading.attach([await invoke({ action: 'inspect' })], 4096);
    const current = Number(next.content!.match(/"element":(\d+)/)![1]);
    const result = invoke({ ...request, element: current });
    if (request.secondary === 'AXUnknown') await assert.rejects(result, /ELEMENT_UNAVAILABLE/);
    else await result;
  }
  assert.equal(edits, 3);
  const input = { action: 'type', element, text: 'private\n多行内容' };
  assert.equal(tool.validate({ ...input, text: '' }), false);
  assert.equal(tool.validate({ ...input, key: 'x' }), false);
  assert.equal(tool.validate({ action: 'batch', actions: [input, { action: 'key', key: 'tab' }] }), true);
  for (const role of ['AXTextField', 'AXTextArea', 'AXButton']) {
    control.role = role;
    const [next] = reading.attach([await invoke({ action: 'inspect' })], 4096);
    input.element = Number(next.content!.match(/"element":(\d+)/)![1]);
    if (role === 'AXButton') await assert.rejects(invoke(input), /ELEMENT_UNAVAILABLE/);
    else await invoke(input);
    await assert.rejects(invoke(input), /REINSPECT/);
  }
  assert.equal(edits, 5);
});

test('pointer actions resolve fresh controls and preserve scroll axes and click options', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(),
    command = randomUUID(),
    path = join(temp(t), 'lease');
  const run = store.create(command, '/computer test', sid);
  store.claim();
  writeFileSync(path, JSON.stringify({ ...lease, expires: Date.now() + 60000, sid, command, observe: true }));
  const reading = new WindowReading();
  const control = { role: 'AXScrollArea', name: 'private control', bounds: [0, 0, 80, 40], focused: true };
  const sent: any[] = [], points: unknown[] = [];
  const [tool] = computerTools(
    store,
    run,
    sid,
    { YUKII_DEVICE_LEASE: path, YUKII_DEVICE_BINARY: 'fixture' },
    async (_, body: any) => {
      if (body.name === 'capabilities')
        return { accessibility: true, target_pid: lease.pid, bundle_id: lease.bundle };
      if (body.name) {
        sent.push(body.args);
        return { executed: true };
      }
      return { launch: 2, window: 7, bounds: [0, 0, 100, 80], controls: [{ ...control, bounds: [...control.bounds] }], lines: [] };
    },
    reading,
    (event) => { if (event.action === 'point') points.push(event); },
  );
  const invoke = async (args: any) => {
    const signal = new AbortController().signal,
      call = { callId: randomUUID() };
    await tool.authorize!(args, signal, call);
    const receipt = JSON.stringify(await tool.execute(args, signal, call));
    assert.doesNotMatch(receipt, /private/);
    return { role: 'tool' as const, tool_call_id: call.callId, content: receipt };
  };
  const inspect = async () => {
    const [response] = reading.attach([await invoke({ action: 'inspect' })], 4096);
    return Number(response.content!.match(/"element":(\d+)/)![1]);
  };
  const point = { action: 'point', element: await inspect() };
  assert.equal(tool.validate({ ...point, x: 0 }), false);
  assert.equal(tool.validate({ action: 'batch', actions: [point] }), false);
  await invoke(point);
  await assert.rejects(invoke(point), /REINSPECT/);
  point.element = await inspect();
  control.bounds[0] = 1;
  await assert.rejects(invoke(point), /REINSPECT/);
  control.bounds[0] = 0;
  assert.deepEqual(points, [{ command, action: 'point', x: 40, y: 20 }]);
  assert.deepEqual(sent, []);
  const waiting = { action: 'inspect', waitMs: 1 };
  for (const invalid of [{ waitMs: 0 }, { waitMs: 10001 }, { waitMs: 1.1 }, { includeText: true }, { app: 'a' }])
    assert.equal(tool.validate({ ...waiting, ...invalid }), false);
  const prior = await inspect();
  const [timeout] = reading.attach([await invoke(waiting)], 4096);
  assert.match(timeout.content!, /"waitResult":"timeout"/);
  await assert.rejects(invoke({ action: 'point', element: prior }), /REINSPECT/);
  await inspect();
  control.focused = false;
  const [changed] = reading.attach([await invoke({ ...waiting, waitMs: 5000 })], 4096);
  assert.match(changed.content!, /"waitResult":"changed"/);
  const scroll = { action: 'scroll', element: Number(changed.content!.match(/"element":(\d+)/)![1]), direction: 'right', pages: 0.5 };
  for (const invalid of [{ x: 0 }, { dx: 1 }, { pages: 0 }, { pages: Infinity }, { direction: 'bad' }])
    assert.equal(tool.validate({ ...scroll, ...invalid }), false);
  assert.equal(tool.validate({ action: 'batch', actions: [scroll] }), true);
  await invoke(scroll);
  assert.deepEqual(sent[0], { action: 'scroll', x: 40, y: 20, dx: 40, delta_x: 40, delta_y: 0, target_pid: lease.pid });
  await assert.rejects(invoke(scroll), /REINSPECT/);
  await assert.rejects(invoke({ action: 'click', element: await inspect() }), /BAD_INPUT/);
  const stale = await inspect();
  control.bounds[0] = 2;
  await assert.rejects(invoke({ ...scroll, element: stale }), /REINSPECT/);
  assert.equal(sent.length, 1);
  control.role = 'AXButton';
  await invoke({ action: 'click', element: await inspect(), button: 'right' });
  assert.equal(sent[1].button, 'right');
  await invoke({ action: 'click', element: await inspect(), count: 2 });
  assert.equal(sent[2].count, 2);
  await invoke({ action: 'scroll', x: 10, y: 5, dx: -70, dy: 30 });
  assert.equal(sent[3].delta_x, -70);
  assert.equal(sent[3].delta_y, 30);
});

test('app discovery is opt-in, filtered, ephemeral and fenced before delivery', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID(), path = join(temp(t), 'lease');
  const run = store.create(command, '/computer test', sid);
  store.claim();
  const grant = { ...lease, sid, command, pid: 0, bundle: '', autonomous: true, observe: true,
    blocked: ['blocked.app'], expires: Date.now() + 60000 };
  const reading = new WindowReading();
  const request = { action: 'list_apps' };
  let calls = 0;
  function setup(extra = {}) {
    writeFileSync(path, JSON.stringify({ ...grant, ...extra }));
    return computerTools(store, run, sid, { YUKII_DEVICE_LEASE: path, YUKII_DEVICE_BINARY: 'fixture' },
      async (_, body: any) => {
        calls++;
        assert.equal(body.listApps, true);
        return { apps: [
          { name: 'Hidden', bundle: 'Blocked.App' },
          { name: 'Visible', bundle: 'allowed.app', path: 'private' },
        ] };
      }, reading, undefined, { tools: [], document: (p) => p })[0];
  }
  for (const extra of [{ observe: false }, { isolatedBundle: 'test.app' }])
    assert.equal(setup(extra).validate(request), false);
  const tool = setup();
  assert.equal(calls, 0);
  assert.equal(tool.validate({ ...request, app: 'hidden' }), false);
  async function send() {
    const signal = new AbortController().signal, call = { callId: randomUUID() };
    await tool.authorize!(request, signal, call);
    const content = JSON.stringify(await tool.execute(request, signal, call));
    assert.doesNotMatch(content, /Visible|Hidden|private/);
    return [{ role: 'tool' as const, tool_call_id: call.callId, content }];
  }
  const messages = await send();
  const [next] = reading.attach(messages, 4096);
  assert.match(next.content!, /Visible/);
  assert.doesNotMatch(next.content!, /Hidden|private/);
  assert.deepEqual(reading.attach(messages, 4096), messages);
  const pending = await send();
  writeFileSync(path, 'revoked');
  assert.throws(() => reading.attach(pending, 4096), /STOPPED/);
});

test('inspect(app) activates and observes in one call, isolates references and reuses only verified focus', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID(), path = join(temp(t), 'lease');
  const run = store.create(command, '/computer switch', sid);
  store.claim();
  writeFileSync(path, JSON.stringify({ ...lease, sid, command, pid: 0, bundle: '', autonomous: true,
    blocked: ['blocked.app'], observe: true, expires: Date.now() + 60000 }));
  const reading = new WindowReading();
  let active = '', reads = 0;
  const opened: string[] = [];
  const [tool] = computerTools(store, run, sid,
    { YUKII_DEVICE_LEASE: path, YUKII_DEVICE_BINARY: 'fixture' }, async (_, body: any) => {
      if (body.open) {
        assert.equal(body.preferRunning, true);
        opened.push(body.app);
        if (body.app === 'blocked.app') return { blocked: true };
        active = body.app;
        return { pid: active === 'app.a' ? 11 : 22, bundle: active };
      }
      if (body.name === 'capabilities')
        return { accessibility: true, target_pid: active === 'app.a' ? 11 : 22, bundle_id: active };
      assert.equal(body.bundle, active);
      reads++;
      return {
        window: 7, launch: 2, bounds: [0, 0, 100, 80],
        controls: [{ role: 'AXButton', name: 'private-' + active, bounds: [0, 0, 20, 10], focused: false }],
        lines: body.includeText ? [{ text: 'private OCR' }] : [],
      };
    }, reading, undefined, { tools: [], document: p => p });
  const invoke = async (args: any) => {
    const signal = new AbortController().signal, call = { callId: randomUUID() };
    await tool.authorize!(args, signal, call);
    const content = JSON.stringify(await tool.execute(args, signal, call));
    assert.doesNotMatch(content, /private/);
    return reading.attach([{ role: 'tool', tool_call_id: call.callId, content }], 4096)[0].content!;
  };
  const a = { action: 'inspect', app: 'app.a' };
  for (const invalid of [{ app: '../a' }, { app: ' ' }, { path: 'private' }, { includeText: 'yes' }])
    assert.equal(tool.validate({ ...a, ...invalid }), false);
  const first = await invoke({ ...a, includeText: true });
  assert.match(first, /private OCR/);
  assert.match(first, /private-app.a/);
  const element = Number(first.match(/"element":(\d+)/)![1]);
  await invoke(a);
  assert.deepEqual(opened, ['app.a']);
  active = 'app.b';
  await invoke(a);
  const next = await invoke({ action: 'inspect', app: 'app.b' });
  assert.match(next, /private-app.b/);
  assert.doesNotMatch(next, /private-app.a|private OCR|removed/);
  await assert.rejects(invoke({ action: 'click', element }), /REINSPECT/);
  await invoke(a);
  assert.deepEqual(opened, ['app.a', 'app.a', 'app.b', 'app.a']);
  await assert.rejects(invoke({ action: 'inspect', app: 'blocked.app' }), /APP_BLOCKED/);
  await assert.rejects(invoke({ action: 'inspect' }), /OPEN_REQUIRED/);
  assert.equal(reads, 5);
});

test('visual app inspection binds each image to the requested app and matching tool call', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID(), path = join(temp(t), 'lease');
  const run = store.create(command, '/computer inspect', sid);
  store.claim();
  writeFileSync(path, JSON.stringify({ ...lease, sid, command, pid: 0, bundle: '', autonomous: true,
    blocked: [], visionId: 'verified', expires: Date.now() + 60000 }));
  const reading = new WindowReading('verified');
  let active = '';
  const [tool] = computerTools(store, run, sid,
    { YUKII_DEVICE_LEASE: path, YUKII_DEVICE_BINARY: 'fixture' }, async (_, body: any) => {
      if (body.open) active = body.app;
      const pid = active === 'a' ? 10 : 20;
      if (body.open) return { pid, bundle: active };
      if (body.name === 'capabilities') return { accessibility: true, target_pid: pid, bundle_id: active };
      assert.equal(body.visual, true);
      assert.equal(body.pid, pid);
      return { window: 2, bounds: [0, 0, 80, 50], thumbnail: 'A'.repeat(32768), jpeg: '/9j/' + active };
    }, reading, undefined, { tools: [], document: p => p });
  assert.equal(tool.validate({ action: 'inspect', app: 'a', includeText: true }), false);
  for (const app of ['a', 'b']) {
    const args = { action: 'inspect', app };
    const signal = new AbortController().signal, call = { callId: randomUUID() };
    await tool.authorize!(args, signal, call);
    const content = JSON.stringify(await tool.execute(args, signal, call));
    assert.doesNotMatch(content, /9j/);
    const messages = [{ role: 'tool' as const, tool_call_id: call.callId, content }];
    assert.equal(reading.takeFrame(messages, 4096), '/9j/' + app);
    assert.equal(reading.takeFrame(messages, 4096), undefined);
  }
});

test('visual batches verify every boundary, deliver one final image and never replay a partial prefix', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(), command = randomUUID(), path = join(temp(t), 'lease');
  const run = store.create(command, '/computer visual', sid);
  store.claim();
  writeFileSync(path, JSON.stringify({ ...lease, sid, command, visionId: 'verified', expires: Date.now() + 60000 }));
  const reading = new WindowReading('verified');
  let captures = 0, checks = 0, boundaries = 0, sameWindow = true, samePixels = true;
  const sent: string[] = [];
  let image = '/9j/first';
  const [tool] = computerTools(store, run, sid,
    { YUKII_DEVICE_LEASE: path, YUKII_DEVICE_BINARY: 'fixture' }, async (_, body: any) => {
      if (body.name === 'capabilities') return { accessibility: true, target_pid: 42, bundle_id: lease.bundle };
      if (body.identityOnly) {
        boundaries++;
        assert.equal(body.context, 'private-context');
        assert.equal(body.thumbnail, undefined);
        return sameWindow;
      }
      if (body.check) {
        checks++;
        return samePixels;
      }
      if (body.visual) {
        captures++;
        assert.equal(body.includeControls, false);
        return { window: 5, context: 'private-context', bounds: [0,0,80,50], thumbnail: 'A'.repeat(32768), jpeg: image };
      }
      sent.push(body.name);
      if (body.name === 'computer_type') samePixels = false;
      return { executed: true };
    }, reading);
  const send = async (args: any) => {
    const signal = new AbortController().signal, call = { callId: randomUUID() };
    await tool.authorize!(args, signal, call);
    let content;
    try {
      content = JSON.stringify(await tool.execute(args, signal, call));
    } catch (error) {
      content = String(error);
    }
    assert.doesNotMatch(content, /private|9j|thumbnail/);
    const messages = [{ role: 'tool' as const, tool_call_id: call.callId, content }];
    await reading.refresh(messages, 8192, signal);
    const jpeg = reading.takeFrame(messages, 8192);
    return { jpeg, content: reading.attach(messages, 4096)[0].content! };
  };
  const inspect = { action: 'inspect' };
  const type = { action: 'type', text: 'private' };
  const key = { action: 'key', key: 'tab' };
  const click = { action: 'click', x: 500, y: 500 };
  const batch = (actions: object[]) => ({ action: 'batch', actions });
  assert.equal(tool.validate(batch([type, inspect])), false);
  assert.equal(tool.validate(batch([type, { ...click, x: 1000 }])), false);
  assert.equal((await send(inspect)).jpeg, image);
  image = '/9j/updated';
  const done = await send(batch([click, type, key]));
  assert.equal(done.jpeg, image);
  assert.deepEqual([checks, boundaries, captures], [1, 2, 2]);
  assert.deepEqual(sent, ['computer_click', 'computer_type', 'computer_key']);
  samePixels = true;
  const duplicate = await send(batch([key, key]));
  assert.equal(duplicate.jpeg, undefined);
  assert.match(duplicate.content, /imageUnchanged/);
  assert.equal((await send(inspect)).jpeg, image);
  sameWindow = false;
  image = '/9j/newWindow';
  const partial = await send(batch([key, type]));
  assert.match(partial.content, /REINSPECT_REQUIRED_AFTER_1_DISPATCHED/);
  assert.equal(partial.jpeg, image);
  assert.equal(sent.length, 6);
  sameWindow = true;
  const moved = await send(batch([type, click]));
  assert.match(moved.content, /REINSPECT_REQUIRED_AFTER_1_DISPATCHED/);
  assert.equal(sent.length, 7);
});
