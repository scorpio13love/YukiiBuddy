import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Store } from '../packages/host/src/store.ts';
import { inbox, sources } from '../packages/host/src/inbox.ts';

test('rollback leaves inbox retryable and disabling discards in-flight deliveries', async (t) => {
  const store = new Store(':memory:'),
    sid = store.createSession();
  store.setMode(sid, 'plan');
  let count = 0;
  const box = inbox(store, [
    {
      kind: 'mail',
      key: 'mail',
      async poll(cursor) {
        count++;
        const item = { id: String(cursor.uid ?? 0), text: 'sample' };
        return { items: [item, item], cursor: { uid: 1 } };
      },
    },
  ]);
  t.after(() => {
    box.close();
    store.close();
  });
  await box.tick();
  assert.equal(count, 0);
  box.bind('mail', sid, 0);
  store.db.exec("CREATE TRIGGER fail BEFORE INSERT ON runs BEGIN SELECT RAISE(ABORT,'failed'); END");
  await box.tick();
  assert.equal(box.list()[0].status, 'error');
  assert.equal(store.db.prepare('SELECT cursor FROM inbox_sources').get()?.cursor, '{}');
  store.db.exec('DROP TRIGGER fail');
  await Promise.all([box.tick(), box.tick()]);
  assert.equal(count, 2);
  assert.equal(box.list()[0].status, 'ready');
  assert.throws(() => box.bind('mail', '', 0), /CONFLICT/);
  const pending = box.tick();
  box.bind('mail', '', 1);
  await pending;
  assert.deepEqual(
    store.db
      .prepare('SELECT mode FROM runs')
      .all()
      .map((r) => r.mode),
    ['ask'],
  );
  assert.equal(store.mode(sid).mode, 'plan');
});
test('Feishu ignores history, other groups, bots and unrelated messages', async () => {
  const message = {
    chat_id: 'group',
    sender: { sender_type: 'user' },
    msg_type: 'text',
    message_id: '1',
    body: { content: JSON.stringify({ text: '@_user_1 Yukii：整理' }) },
  };
  const [source] = sources(
    { FEISHU_TEST_APP_ID: 'app', FEISHU_TEST_APP_SECRET: 'test', FEISHU_TEST_ALLOWED_CHATS: 'group' },
    async () =>
      Response.json({
        code: 0,
        tenant_access_token: 'test',
        expire: 7200,
        data: {
          items: [
            message,
            { ...message, deleted: true },
            { ...message, chat_id: 'other' },
            { ...message, sender: { sender_type: 'app' } },
            { ...message, body: { content: '{"text":"hello"}' } },
          ],
        },
      }),
  );
  const signal = new AbortController().signal;
  const initial = await source.poll({}, signal);
  assert.deepEqual(initial.items, []);
  assert.deepEqual((await source.poll(initial.cursor, signal)).items, [{ id: '1', text: '整理' }]);
});
test('IMAP only reads new trusted prefixed mail without marking read', () => {
  const r = spawnSync(
    'python3',
    [
      '-I',
      '-c',
      String.raw`
import os,runpy
m=runpy.run_path('packages/host/src/imap.py')
os.environ['YUKII_MAIL_PASSWORD']='fixture'
class Mail:
 def login(self,*args): pass
 def select(self,name,readonly): assert readonly; return 'OK',[]
 def response(self,name): return name,[b'9']
 def logout(self): pass
 def uid(self,op,*args):
  if op=='search': return 'OK',[b'1 2 3']
  if args[1]=='(RFC822.SIZE)': return 'OK',[b'RFC822.SIZE 85']
  assert args[1]=='(BODY.PEEK[])'
  sender='other' if args[0]=='2' else 'test'
  subject='hello' if args[0]=='3' else 'YukiiBuddy: hello'
  return 'OK',[(b'',f'From: {sender}@example.org\r\nSubject: {subject}\r\n\r\ntext'.encode())]
m['imaplib'].IMAP4_SSL=lambda *a,**kw:Mail()
cfg=dict(imap_host='fixture',mail_user='test',trusted=['test@example.org'])
assert not m['poll'](cfg,{})['items']
result=m['poll'](cfg,dict(validity='9',uid=0))
assert result['items']==[dict(id='9:1',text='YukiiBuddy: hello\ntext')]
assert not m['poll'](cfg,result['cursor'])['items']
`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
});
