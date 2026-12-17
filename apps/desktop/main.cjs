const {app,BrowserWindow,shell,ipcMain,dialog,Notification,session}=require('electron');
const {fork}=require('node:child_process');
const {join,resolve}=require('node:path');
const {existsSync,readFileSync}=require('node:fs');
const {parseEnv}=require('node:util');
const {randomUUID}=require('node:crypto');
require(app.isPackaged ? join(process.resourcesPath,'buddy/packages/host/src/private-logs.cjs') : '../../packages/host/src/private-logs.cjs');
app.setName('YukiiBuddy');
// Preserve the original profile on case-sensitive volumes and respect isolated test profiles.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', join(app.getPath('appData'), 'Yukiibuddy'));
}
// Read the signed app's own macOS grants without starting the Host or opening a session.
if (process.argv.includes('--check-device-permissions')) {
  app.whenReady().then(() => {
    const { systemPreferences } = require('electron');
    require('node:fs').writeSync(1, JSON.stringify({
      accessibility: systemPreferences.isTrustedAccessibilityClient(false),
      screen: systemPreferences.getMediaAccessStatus('screen'),
    }) + '\n');
    app.exit(0);
  });
  return;
}
if(!app.requestSingleInstanceLock()){app.quit();return;}
let win,service,origin,quitting=false;
const pending=new Map();
function show(){
 if(!win)return;
 if(win.isMinimized())win.restore();
 win.show();win.focus();
}
app.on('activate',show);app.on('second-instance',show);
app.on('before-quit',e=>{
 quitting=true;
 if(service?.connected){
  e.preventDefault();
  service.once('exit',()=>app.quit());
  service.disconnect();
  setTimeout(()=>service.kill(),4500).unref();
 }
});
function fail(){
 if(quitting)return;
 dialog.showErrorBox('YukiiBuddy','本地服务未能运行，请检查配置与数据目录后重新启动。');
 app.quit();
}
function handle(name,fn){
 ipcMain.handle(name,async(e,...args)=>{
  if(!origin||e.sender!==win.webContents||e.senderFrame!==win.webContents.mainFrame||new URL(e.senderFrame.url).origin!==origin)return false;
  try{return await fn(...args);}catch{return false;}
 });
}
function start(){
 // Packaged macOS builds use the signed bundle icon.
 if(!app.isPackaged)app.dock?.setIcon(join(__dirname,'yukii.png'));
 const data=app.getPath('userData');
 handle('copy-text',text=>{
  if(typeof text!=='string'||!text)return false;
  require('electron').clipboard.writeText(text);
  return true;
 });
 handle('theme', require('./theme.cjs')(data, require('electron').nativeTheme));
 const root=app.isPackaged?join(process.resourcesPath,'buddy'):resolve(__dirname,'../..');
 const config=join(app.isPackaged?data:root,'.env');
 const vars=existsSync(config)?parseEnv(readFileSync(config,'utf8')):{};
 const env={};
 for(const k of ['HOME','PATH','YUKII_SOFFICE','TMPDIR','LANG','USER','DEEPSEEK_API_KEY','DEEPSEEK_MODEL','DEEPSEEK_BASE_URL','YUKII_RELAY_TOKEN','YUKII_RELAY_URL','YUKII_RELAY_CA','YUKII_CATALOG_URL','YUKII_CATALOG_TOKEN','YUKII_CATALOG_PUBLIC_KEY']){
  const value=process.env[k]||((k.startsWith('DEEPSEEK_')||k.startsWith('YUKII_RELAY_')||k.startsWith('YUKII_CATALOG_'))&&vars[k]);
  if(value)env[k]=value;
 }
 for(const k of ['YUKII_WINDOWS_BASH_IMAGE','YUKII_APNS_TEAM','YUKII_APNS_KEY_ID','YUKII_APNS_KEY_FILE','YUKII_APNS_ENV','FEISHU_TEST_SEND_TO','YUKII_MAIL_SEND_TO','YUKII_MAIL_SMTP_HOST','YUKII_MAIL_SMTP_PORT','FEISHU_TEST_APP_ID','FEISHU_TEST_APP_SECRET','FEISHU_TEST_ALLOWED_CHATS','FEISHU_TEST_DOMAIN','YUKII_MAIL_USER','YUKII_MAIL_PASSWORD','YUKII_MAIL_SENT_MAILBOX','YUKII_MAIL_MAILBOX','YUKII_MAIL_IMAP_HOST','YUKII_MAIL_IMAP_PORT','YUKII_MAIL_TRUSTED_SENDERS']){
  if(process.env[k]||vars[k])env[k]=process.env[k]||vars[k];
 }
 const models=require('./providers.cjs').desktopProviders(join(data,'providers.enc'),require('electron').safeStorage,{...env});
 delete env.DEEPSEEK_API_KEY;
 env.YUKII_DESKTOP_MODELS='1';
 handle('models',async(action,id,value)=>{
  const view=await models.manage(action,id,value);
  if(action!=='list'&&!view.error)service.send({action:'model',config:models.active(),
    resetShared:['refresh','remove','unlock','temporary'].includes(action)});
  return view;
 });
 // Source selection still requires a one-use, local, user-initiated grant in computer.cjs.
 session.defaultSession.setPermissionRequestHandler((wc,permission,callback)=>callback(
  permission==='display-capture'&&!!origin&&!!win&&wc===win.webContents&&wc.getURL().startsWith(origin+'/')
 ));
 win=new BrowserWindow({width:1260,height:840,minWidth:820,minHeight:560,show:false,
  webPreferences:{preload:join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 win.webContents.on('will-navigate',e=>e.preventDefault());
 win.on('close',e=>{if(!quitting){e.preventDefault();win.hide();}});
 win.once('ready-to-show',show);
 // SSH terminates on loopback. Never attach our privileged preload to another Gateway.
 const gatewayAddress=join(data,'gateway-origin.txt');
 handle('gateway-origin',()=>existsSync(gatewayAddress)?readFileSync(gatewayAddress,'utf8'):'');
 handle('gateway',async (port,token='')=>{
  const https=typeof port==='string';
  let base;
  if(https){
   const url=new URL(port);
   if(url.protocol!=='https:'||url.username||url.password||!['','/','/api','/api/'].includes(url.pathname)||url.search||url.hash)return false;
   base=url.origin+'/api';
  }else{
   if(!Number.isInteger(port)||port<1024||port>65535)return false;
   base='http://127.0.0.1:'+port;
  }
  if(base===origin)return false;
  const isolated=session.fromPartition(https
   ? 'persist:device-'+require('node:crypto').createHash('sha256').update(base).digest('hex')
   : 'gateway-'+randomUUID());
  const request=(path,options={})=>isolated.fetch(base+path,{
   redirect:'error',cache:'no-store',credentials:'include',signal:AbortSignal.timeout(10000),...options
  });
  const response=await request('/.well-known/yukiibuddy');
  if(!response.ok||await response.text()!==(https?'YukiiBuddy Device Gateway v1':'YukiiBuddy Gateway v1'))return false;
  if(https){
   if(token){
    if(typeof token!=='string'||!/^([a-f0-9]{20}|[a-f0-9]{64})$/i.test(token))return 'denied';
    const auth=await request('/pair',{method:'POST',
     headers:{'Content-Type':'application/json',Origin:new URL(base).origin,'X-Buddy-Client':'pc'},
     body:JSON.stringify({code:token.toLowerCase(),name:'我的电脑'})});
    if(auth.status===403)return 'denied';
    if(!auth.ok)return false;
    await isolated.cookies.flushStore();
   }
   const check=await request('/session');
   if(check.status===401)return 'missing';
   if(!check.ok)return false;
  }
  isolated.setPermissionRequestHandler((_wc,_permission,answer)=>answer(false));
  isolated.setPermissionCheckHandler(()=>false);
  // Only same-origin file blobs may open a native save dialog. Never auto-save or open.
  if(https){
   if(!isolated.listenerCount('will-download'))isolated.on('will-download',event=>event.preventDefault());
  }else isolated.on('will-download',(event,item,source)=>{
   const name=item.getFilename();
   if(source!==remote.webContents||!item.getURL().startsWith('blob:'+base+'/')||
      !/^[^.\\/:\x00-\x1f][^\\/:\x00-\x1f]*\.(txt|md|markdown|csv|tsv|json|docx|xlsx|pptx|pdf|png|jpe?g|gif|webp)$/i.test(name)||
      item.getTotalBytes()>32*1024*1024)return event.preventDefault();
   item.setSaveDialogOptions({title:'保存节点原件',defaultPath:name});
  });
  const remote=new BrowserWindow({width:1200,height:820,show:false,
   webPreferences:{session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false}});
  remote.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  for(const name of ['will-navigate','will-redirect']){
   remote.webContents.on(name,event=>event.preventDefault());
  }
  remote.on('page-title-updated',event=>event.preventDefault());
  remote.setTitle('YukiiBuddy · Gateway '+(https?new URL(base).host:port));
  try{
   await remote.loadURL(base+'/');
   if(https)require('node:fs').writeFileSync(gatewayAddress,new URL(base).origin,{mode:0o600});
   remote.show();
   return true;
  }catch{
   if(!remote.isDestroyed())remote.destroy();
   return false;
  }
 });
 handle('browser',async sid=>{
  if(!/^[a-f0-9-]{36}$/.test(sid))return false;
  await shell.openExternal(origin+'/?session='+sid);return true;
 });
 handle('settings',async target=>{
  if(target==='test'){new Notification({title:'YukiiBuddy',body:'桌面通知已送出'}).show();return true;}
  if(target!=='notifications'&&target!=='files')return false;
  await shell.openExternal(target==='notifications'?'x-apple.systempreferences:com.apple.Notifications-Settings.extension':'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders');return true;
 });
 function query(payload){
  const id=randomUUID();
  return new Promise(done=>{
   const timer=setTimeout(()=>{pending.delete(id);done(null);},4000);
   pending.set(id,v=>{clearTimeout(timer);pending.delete(id);done(v);});
   service.send({id,...payload});
  });
 }
 handle('devices',(action,sid,device)=>{
  if(!['lan','lanStop','lanRemember','lanTemporary','myPhone','list','revoke','cancel'].includes(action)||typeof sid!=='string')return false;
  return query({action,sid,device});
 });
 handle('local-open',async(sid,revision,path)=>{
  if(typeof sid!=='string'||typeof path!=='string'||!Number.isSafeInteger(revision))return false;
  const target=await query({sid,revision,path});
  return !!target&&!(await shell.openPath(target));
 });
 let controlNode;
 const device=require('./computer.cjs').installComputer({activeModel:models.active,win,handle,env,root,
   send:m=>{if(!controlNode?.(m)&&service?.connected)service.send(m)}});
 if(process.platform==='darwin'&&process.argv.includes('--computer-node'))
   controlNode=require('./control-node.cjs').launchControlNode({root,env,device,app});
 service=fork(join(root,'apps/desktop/service.ts'),[],{cwd:data,env,
  execPath:app.isPackaged?join(process.resourcesPath,'node'):process.env.BUDDY_NODE,execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
 service.once('error',fail);service.once('exit',fail);
 service.on('message',m=>{
  if(quitting)return;
  device(m);
  if(m.type==='ready'){service.send({action:'model',config:models.active()});origin=m.url;win.loadURL(origin).catch(fail);}
  if(m.type==='unavailable')fail();
  if(m.type==='devices')pending.get(m.id)?.(m.result);
  if(m.type==='target')pending.get(m.id)?.(m.target);
  if(m.type==='notify'&&Notification.isSupported()&&(!win.isFocused()||!win.isVisible())){
   const body={completed:'回复已完成',failed:'本轮未完成',waiting_approval:'有操作等待确认'}[m.status];
   const notification=new Notification({title:'YukiiBuddy',body});
   notification.on('click',()=>{show();win.loadURL(origin+'/?session='+m.sid);});
   notification.show();
  }
 });
}
app.whenReady().then(start).catch(fail);
