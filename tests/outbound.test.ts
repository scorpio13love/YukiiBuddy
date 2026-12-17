import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Store } from '../packages/host/src/store.ts';
import { sendTools, outbound, serveOutbound } from '../packages/host/src/outbound.ts';
import { ApprovalPending } from '../packages/harness/src/index.ts';

const config = {
  YUKII_MAIL_USER: 'sender@example.org',
  YUKII_MAIL_PASSWORD: 'fixture',
  YUKII_MAIL_SEND_TO: '{"同事":"person@example.org"}',
  FEISHU_TEST_APP_ID: 'example',
  FEISHU_TEST_APP_SECRET: 'fixture',
  FEISHU_TEST_ALLOWED_CHATS: 'oc_mock',
  FEISHU_TEST_SEND_TO: '{"项目组":"oc_mock","其他":"oc_denied"}',
};
const signal = new AbortController().signal;
const message = { target: '同事', subject: '例会', text: '明天见' };
for (const level of ['always', 'auto', 'allow'] as const)
  test('outbound permission ' + level, async (t) => {
    const s = new Store(':memory:');
    t.after(() => s.close());
    const sid = s.createSession();
    if (level !== 'auto') s.setPermission(sid, level, 0);
    const run = s.create('one', 'send', sid);
    s.claim();
    const { targets } = outbound(config);
    let sends = 0;
    const tools = () =>
      sendTools(s, run, targets, async () => {
        sends++;
      });
    const tool = tools().find((t) => t.name === 'send_mail')!;
    assert.equal(tool.validate({ ...message, subject: 'hi\nBcc: x' }), false);
    assert.equal(tool.validate({ ...message, target: 'person@example.org' }), false);
    const call = { callId: '1' };
    await assert.rejects(tool.execute(message, signal, call), /NOT_AUTHORIZED/);
    let current = tool;
    if (level !== 'allow') {
      let approvalId = '';
      await assert.rejects(tool.authorize!(message, signal, call), (e) => {
        if (!(e instanceof ApprovalPending)) return false;
        approvalId = e.approvalId;
        return true;
      });
      assert.equal(sends, 0);
      s.approvals.resolve(sid, approvalId, 'approved');
      current = tools().find((t) => t.name === 'send_mail')!;
      await assert.rejects(
        current.authorize!({ ...message, text: 'changed' }, signal, { ...call, approvalId }),
        /INACTIVE/,
      );
      await current.authorize!(message, signal, { ...call, approvalId });
    } else await current.authorize!(message, signal, call);
    await current.execute(message, signal, call);
    await assert.rejects(current.execute(message, signal, call), /NOT_AUTHORIZED/);
    const next = { callId: '2' };
    if (level === 'allow') {
      await current.authorize!(message, signal, next);
      await assert.rejects(current.execute(message, signal, next), /ALREADY_ATTEMPTED/);
    } else {
      await assert.rejects(current.authorize!(message, signal, next), /PENDING/);
      const id = String(s.db.prepare("SELECT id FROM tool_approvals WHERE state='pending'").get()?.id);
      s.approvals.resolve(sid, id, 'rejected');
      await assert.rejects(
        current.authorize!(message, signal, { ...next, approvalId: id }),
        /SEND_APPROVAL_REJECTED/,
      );
    }
    assert.equal(sends, 1);
  });
test('no implicit destinations, no credentials in catalog, Feishu transport uses exact destination', async () => {
  assert.deepEqual(outbound({ ...config, YUKII_MAIL_SEND_TO: '', FEISHU_TEST_SEND_TO: '' }).targets, []);
  const calls: any[] = [];
  const host = outbound(config, async (url, init) => {
    calls.push([url, JSON.parse(String(init?.body))]);
    return Response.json({ code: 0, tenant_access_token: 'fixture' });
  });
  assert.equal(host.targets.length, 2);
  assert.doesNotMatch(JSON.stringify(host.targets), /fixture|example.org|oc_mock/);
  const id = host.targets[0].id;
  await assert.rejects(host.send(id, { target: '其他', text: 'test' }, signal));
  await host.send(id, { target: '项目组', text: 'test' }, signal);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1].receive_id, 'oc_mock');
  assert.deepEqual(JSON.parse(calls[1][1].content), { text: 'test' });
});
test('uncertain result prevents another dispatch in the same turn, automatic turns excluded', async (t) => {
  const s = new Store(':memory:');
  t.after(() => s.close());
  const sid = s.createSession();
  s.setPermission(sid, 'allow', 0);
  const run = s.create('user', 'test', sid);
  s.claim();
  const { targets } = outbound(config);
  let count = 0;
  for (const callId of ['a', 'b']) {
    const [, tool] = sendTools(s, run, targets, async () => {
      count++;
      throw Error('private');
    });
    const args = { target: '项目组', text: 'test' };
    await tool.authorize!(args, signal, { callId });
    await assert.rejects(
      tool.execute(args, signal, { callId }),
      callId === 'a' ? /SEND_UNCONFIRMED/ : /ALREADY_ATTEMPTED/,
    );
  }
  assert.equal(count, 1);
  for (const id of ['inbox:1', 'schedule:1']) {
    s.db.prepare('UPDATE runs SET command_id=? WHERE id=?').run(id, run);
    assert.deepEqual(sendTools(s, run, targets), []);
  }
});
test('SMTP adapter constructs a single plain text envelope offline', () => {
  const r = spawnSync(
    'python3',
    [
      '-I',
      '-c',
      String.raw`
import runpy,os
m=runpy.run_path('packages/host/src/send-mail.py')
sent=[]
class Fake:
 def login(self,user,password): assert password=='fixture'
 def send_message(self,msg,from_addr,to_addrs):
  assert msg['Subject']=='例会' and to_addrs==['person@example.org']
  assert msg.get_content().strip()=='明天见'
  sent.append(1)
 def close(self): pass
os.environ['YUKII_MAIL_PASSWORD']='fixture'
m['smtplib'].SMTP_SSL=lambda *a,**kw:Fake()
m['submit'](dict(sender='sender@example.org',recipient='person@example.org',subject='例会',text='明天见',host='localhost',port=465))
assert sent==[1]
`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
});
test('Runtime IPC delivers only to the simulated Host transport', async () => {
  const { targets } = outbound(config);
  let calls = 0;
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
 import {Store} from './packages/host/src/store.ts';
 import {sendTools} from './packages/host/src/outbound.ts';
 const s=new Store(':memory:');
 const sid=s.createSession();s.setPermission(sid,'allow',0);
 const run=s.create('one','test',sid);s.claim();
 const tool=sendTools(s,run).find(t=>t.name==='send_mail');
 const signal=AbortSignal.timeout(3000),call={callId:'1'},args={target:'同事',subject:'测试',text:'示例'};
 await tool.authorize(args,signal,call);
 if(!(await tool.execute(args,signal,call)).accepted)throw Error();
 s.close();process.disconnect();
 `,
    ],
    {
      env: { YUKII_SEND_TARGETS: JSON.stringify(targets) },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      timeout: 5000,
    },
  );
  serveOutbound(child, {
    targets,
    async send(id, args) {
      assert.equal(id, targets.find((t) => t.kind === 'mail')!.id);
      assert.equal(args.text, '示例');
      calls++;
    },
  });
  assert.equal(await new Promise((resolve) => child.once('exit', resolve)), 0);
  assert.equal(calls, 1);
});

test('Host keeps the receipt when the Runtime dies, then performs a scoped read without resending', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'receipt-')),
    path = join(dir, 'test.sqlite');
  const s = new Store(path);
  t.after(() => {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const sid = s.createSession();
  s.setPermission(sid, 'allow', 0);
  const run = s.create('first', 'send', sid);
  s.claim();
  let sent = 0,
    reads = 0;
  const host = outbound(config, async (url, init) => {
    if (String(url).includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' });
    if (init?.method === 'GET') {
      reads++;
      assert.ok(String(url).endsWith('/om_private'));
      return Response.json({
        code: 0,
        data: { items: [{ message_id: 'om_private', chat_id: 'oc_mock', body: { content: 'secret-body' } }] },
      });
    }
    sent++;
    return Response.json({ code: 0, data: { message_id: 'om_private' } });
  });
  async function execute(run: string, lookup: boolean) {
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import {Store} from './packages/host/src/store.ts';
    import {sendTools} from './packages/host/src/outbound.ts';
    const s=new Store(process.env.DB),run=process.env.RUN,lookup=process.env.LOOKUP==='true';
    const tool=sendTools(s,run).find(t=>t.name===(lookup?'check_send_status':'send_feishu'));
    const args=lookup?{target:'项目组',service:'feishu'}:{target:'项目组',text:'test'};
    const call={callId:'one'},signal=AbortSignal.timeout(4000);
    await tool.authorize(args,signal,call);
    const output=await tool.execute(args,signal,call);
    if(!lookup||JSON.stringify(output)!=='{"status":"found"}')throw Error('wrong evidence');
    s.close();process.disconnect();
  `,
      ],
      {
        env: { DB: path, RUN: run, LOOKUP: String(lookup), YUKII_SEND_TARGETS: JSON.stringify(host.targets) },
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        timeout: 6000,
      },
    );
    serveOutbound(child, host, path);
    if (!lookup)
      child.send = () => {
        child.kill('SIGKILL');
        return false;
      };
    return once(child, 'exit');
  }
  assert.deepEqual(await execute(run, false), [null, 'SIGKILL']);
  s.db.prepare("UPDATE runs SET status='needs_reconciliation' WHERE id=?").run(run);
  s.operations.refresh();
  s.operations.refresh();
  const events = s.sessionEvents(sid, 0);
  assert.equal(
    events.filter((e) => e.event.payload.type === 'operation.status' && e.event.payload.state === 'returned')
      .length,
    1,
  );
  assert.doesNotMatch(JSON.stringify(events), /om_private|secret-body|oc_mock/);
  const other = s.create('other', 'check', s.createSession());
  s.claim();
  assert.ok(!sendTools(s, other, host.targets).some((t) => t.name === 'check_send_status'));
  s.complete(other);
  const next = s.create('next', 'check', sid);
  s.claim();
  assert.deepEqual(await execute(next, true), [0, null]);
  assert.equal(sent, 1);
  assert.equal(reads, 1);
});

test('IMAP checks only the sent folder and exact Message-ID via read-only lookup', () => {
  const r = spawnSync(
    'python3',
    [
      '-I',
      '-c',
      String.raw`
import runpy, os
m=runpy.run_path('packages/host/src/send-mail.py')
class Fake:
 def __enter__(self):return self
 def __exit__(self,*args):pass
 def login(self,*args):pass
 def select(self,name,readonly):
  assert name=='"Sent Items"' and readonly
  return 'OK',[]
 def uid(self,*args):
  assert args==('SEARCH',None,'HEADER','Message-ID','"<aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa@example.org>"')
  return 'OK',[b'31']
os.environ['YUKII_MAIL_PASSWORD']='fixture'
m['imaplib'].IMAP4_SSL=lambda *a,**kw:Fake()
data=dict(sender='sender@example.org',host='localhost',port=993,receipt='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',folder='Sent Items')
assert m['lookup'](data)
assert not m['lookup'](dict(data,folder='Sent"\r\n'))
`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
});

test('missing or cross-chat remote evidence cannot prove a send', async () => {
  let requests = 0;
  const host = outbound(config, async (url, init) => {
    requests++;
    if (String(url).includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' });
    assert.equal(init?.method, 'GET');
    return Response.json({ code: 0, data: { items: [{ message_id: 'om_one', chat_id: 'oc_other' }] } });
  });
  const feishu = host.targets.find((t) => t.kind === 'feishu')!;
  assert.equal(await host.lookup(feishu.id, 'test', null, signal), false);
  assert.equal(
    await host.lookup(host.targets.find((t) => t.kind === 'mail')!.id, 'test', null, signal),
    false,
  );
  assert.equal(requests, 0);
  assert.equal(await host.lookup(feishu.id, 'test', 'om_one', signal), false);
  assert.equal(requests, 2);
});

test('replaying a lost IPC response cannot dispatch an uncertain send twice', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'receipt-')),
    path = join(dir, 'test.sqlite');
  const s = new Store(path);
  t.after(() => {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const run = s.create('cmd', 'test', s.createSession());
  s.claim();
  const host = outbound(config),
    id = host.targets[0].id,
    receipt = crypto.randomUUID();
  s.db.prepare('INSERT INTO send_receipts(key,run,call,target) VALUES(?,?,?,?)').run(receipt, run, 'a', id);
  let attempts = 0;
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
  const req={type:'send.request',receipt:process.env.RECEIPT,id:process.env.ID};
  process.on('message',m=>{
    if(m.ok)process.exit(1);
    if(m.key==='first')process.send({...req,key:'retry'});
    else process.disconnect();
  });
  process.send({...req,key:'first'});
 `,
    ],
    { env: { RECEIPT: receipt, ID: id }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 5000 },
  );
  serveOutbound(
    child,
    {
      targets: host.targets,
      async send() {
        attempts++;
        throw Error('timeout');
      },
    },
    path,
  );
  assert.deepEqual(await once(child, 'exit'), [0, null]);
  assert.equal(attempts, 1);
});
