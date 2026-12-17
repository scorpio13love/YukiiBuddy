import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../packages/host/src/store.ts';
import { browserTools, cleanBrowsers } from '../packages/host/src/browser.ts';
import { ApprovalPending } from '../packages/harness/src/index.ts';
import { createServer } from 'node:http';
import { once } from 'node:events';

const url = 'https://example.org/docs';
const signal = new AbortController().signal;
test('browser only exposes explicit safe links in a direct default turn', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(),
    run = store.create('one', url, sid);
  const tools = (input: string) => browserTools(store, run, sid, input);
  for (const text of [
    'hi',
    'http://example.org',
    'https://user:pass@example.org',
    'https://example.org/?secret=1',
    'file:///tmp/example',
    'https://127.0.0.1',
    'https://localhost',
    'https://example.org:8443',
  ]) {
    assert.equal(tools(text).length, 0);
  }
  const [tool] = tools('打开' + url + '，阅读');
  assert.ok(tool.validate({ action: 'open', url }));
  for (const args of [
    { action: 'open', url: url + '/other' },
    { action: 'read', script: 'unexpected' },
    { action: 'click', id: 0 },
    { action: 'fill', id: 1, text: 'a'.repeat(501) },
    { action: 'scroll', dy: 1501 },
    { action: 'evaluate' },
  ])
    assert.equal(tool.validate(args), false);
  for (const mode of ['ask', 'plan']) {
    store.db.prepare('UPDATE runs SET mode=?').run(mode);
    assert.equal(tools(url).length, 0);
  }
});
test('browser always asks before launch, respects denial and blocks altered calls', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession();
  store.setPermission(sid, 'always', 0);
  const run = store.create('one', url, sid);
  store.claim();
  const [tool] = browserTools(store, run, sid, url);
  const args = { action: 'open', url },
    call = { callId: '1' };
  let approvalId = '';
  await assert.rejects(tool.authorize!(args, signal, call), (e) => {
    if (!(e instanceof ApprovalPending)) return false;
    approvalId = e.approvalId;
    return true;
  });
  store.approvals.resolve(sid, approvalId, 'rejected');
  await assert.rejects(tool.authorize!(args, signal, { ...call, approvalId }), /REJECTED/);
  await assert.rejects(tool.execute(args, signal, call), /NOT_AUTHORIZED/);
  await assert.rejects(
    tool.authorize!({ ...args, url: 'https://other.example' }, signal, call),
    /INVALID_ACTION/,
  );
});
test(
  'local Chrome scroll, read, allow and cancellation release browser',
  { skip: process.env.YUKII_TEST_CHROME !== '1' },
  async (t) => {
    const store = new Store(':memory:');
    const web = createServer((_, res) =>
      res.end('<button onclick="this.innerText=123">go</button><div style="height:3000px"></div>'),
    );
    web.listen(0, '127.0.0.1');
    await once(web, 'listening');
    const origin = 'http://127.0.0.1:' + web.address().port;
    process.env.YUKII_BROWSER_FIXTURE = origin;
    t.after(() => {
      cleanBrowsers();
      store.close();
      web.closeAllConnections();
      web.close();
      delete process.env.YUKII_BROWSER_FIXTURE;
    });
    const sid = store.createSession();
    store.setPermission(sid, 'allow', 0);
    const run = store.create('one', origin, sid);
    store.claim();
    const [tool] = browserTools(store, run, sid, origin);
    for (const args of [
      { action: 'open', url: origin },
      { action: 'click', id: 1 },
      { action: 'scroll', dy: 450 },
      { action: 'read' },
    ]) {
      const call = { callId: args.action };
      await tool.authorize!(args, signal, call);
      const value = await tool.execute(args, signal, call);
      if (args.action === 'click') assert.match(value.pageText, /123/);
    }
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM connector_media').get()?.n, 4);
    store.cancel(sid, run);
    cleanBrowsers(store);
    await assert.rejects(tool.authorize!({ action: 'read' }, signal, { callId: 'post' }), /NOT_OPEN/);
  },
);

test('remote isolated Chrome returns controls without frames, releases scopes and checks approvals',
  {skip:process.env.YUKII_TEST_CHROME!=='1'},async t=>{
    const {executor}=await import('../apps/execution-node/calls.ts');
    const agent=executor([],true);
    const scope='1'.repeat(64);
    const store=new Store(':memory:');
    const web=createServer((_,res)=>res.end('<button onclick="this.innerText=123">go</button>'));
    web.listen(0,'127.0.0.1');
    await once(web,'listening');
    const origin='http://127.0.0.1:'+web.address().port;
    process.env.YUKII_BROWSER_FIXTURE=origin;
    t.after(()=>{
      agent.stop();
      store.close();
      web.closeAllConnections();
      web.close();
      delete process.env.YUKII_BROWSER_FIXTURE;
    });
    let count=0;
    const dispatch=async(args:unknown)=>{
      let reply:any;
      await agent.receive({type:'call',id:String(++count).padStart(64,'0'),scope,name:'browser',args},
        r=>{reply=r;});
      if(reply.error)throw Error(reply.error);
      assert.ok(!('frame' in reply.value));
      return reply.value;
    };
    const sid=store.createSession();
    store.setPermission(sid,'allow',0);
    const run=store.create('remote',origin,sid);
    store.claim();
    const [tool]=browserTools(store,run,sid,origin,dispatch);
    for(const args of [{action:'open',url:origin},{action:'click',id:1}]){
      const call={callId:args.action};
      await tool.authorize!(args,signal,call);
      const result=await tool.execute(args,signal,call);
      if(args.action==='click')assert.match(result.pageText,/123/);
    }
    store.setPermission(sid,'always',1);
    await assert.rejects(tool.authorize!({action:'read'},signal,{callId:'read'}),ApprovalPending);
    assert.equal(count,2);
    await agent.receive({type:'release',scope},()=>{});
    await assert.rejects(dispatch({action:'read'}),/BROWSER_NOT_OPEN/);
  });
