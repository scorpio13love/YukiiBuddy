import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../packages/host/src/store.ts';
import {changeProject} from '../packages/host/src/project.ts';
import {nativeTarget,watchRuns} from '../apps/desktop/native.ts';

test('desktop opens documents only under the current authorized directory',t=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'buddy-native-')));
 const db=join(dir,'host.sqlite'),store=new Store(db),sid=store.createSession();
 t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 const old=nativeTarget(store,db,sid,0,'');
 const root=join(dir,'Project');mkdirSync(root);
 changeProject(store,db,sid,root,0);
 const open=(path:string)=>nativeTarget(store,db,sid,1,path);
 assert.notEqual(old,root);
 assert.equal(open(''),root);
 writeFileSync(join(root,'文档.txt'),'ok');
 writeFileSync(join(root,'file.command'),'data');
 writeFileSync(join(root,'exec.txt'),'data',{mode:0o700});
 symlinkSync(dir,join(root,'alias'));
 assert.equal(open('文档.txt'),join(root,'文档.txt'));
 for(const path of ['exec.txt','file.command','alias/file.txt','../hidden.txt',join(root,'文档.txt')])assert.throws(()=>open(path));
 assert.throws(()=>nativeTarget(store,db,sid,0,''),/STALE_PROJECT/);
});

test('desktop notifications ignore history, streaming deltas and repeat polls',()=>{
 const store=new Store(':memory:');
 try{
  const sid=store.createSession(),id=store.create('desktop','test',sid);
  store.append(id,{type:'run.status',status:'waiting_approval'});
  const notices:string[]=[];
  const poll=watchRuns(store,(status,session)=>{assert.equal(session,sid);notices.push(status);});
  poll();
  store.append(id,{type:'run.status',status:'waiting_approval'});
  store.append(id,{type:'message.delta',messageId:'answer',text:'private'});
  store.append(id,{type:'run.status',status:'completed'});
  poll();poll();
  assert.deepEqual(notices,['waiting_approval','completed']);
 }finally{store.close();}
});

test('desktop theme survives a new gateway origin and rejects invalid preferences', async t=>{
 const {default:desktopTheme}=await import('../apps/desktop/theme.cjs');
 const dir=mkdtempSync(join(tmpdir(),'buddy-theme-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const start=()=>desktopTheme(dir,{themeSource:'system'});
 const set=start();
 assert.equal(set(),'system');
 assert.equal(set('dark'),'dark');
 assert.equal(set('invalid'),false);
 assert.equal(start()(),'dark');
 start()('system');
 assert.equal(start()(),'system');
});
