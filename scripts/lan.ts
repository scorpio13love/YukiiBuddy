import '../packages/host/src/private-logs.cjs';
import {createServer} from 'node:http';
import {randomBytes,X509Certificate} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {networkInterfaces,tmpdir} from 'node:os';
import {once} from 'node:events';
import QRCode from 'qrcode';
import {Store} from '../packages/host/src/store.ts';
import {connectRelay} from '../apps/desktop/pairing.ts';
import {createRelay} from '../apps/relay/server.mjs';

const iface=process.env.BUDDY_WIFI_INTERFACE||'en0';
const ip=networkInterfaces()[iface]?.find(n=>n.family==='IPv4'&&!n.internal)?.address;
if(!ip||! /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip))throw Error('Select a private Wi-Fi interface with BUDDY_WIFI_INTERFACE');
const db=process.env.YUKII_DB??'.local/host.sqlite',web='http://127.0.0.1:'+(process.env.WEB_PORT??4341);
if(!existsSync(db)||!(await fetch(web+'/api/sessions',{signal:AbortSignal.timeout(3000)})).ok)throw Error('Start pnpm start first');
const origin='https://'+ip+':4344',admin='http://127.0.0.1:4343';
function certificate(){
 const dir=mkdtempSync(join(tmpdir(),'buddy-lan-')),key=join(dir,'private.key'),cert=join(dir,'cert.pem');
 try{
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-subj','/CN='+ip,'-addext','subjectAltName=IP:'+ip,'-days','1'],{stdio:'ignore'});
  return {cert:readFileSync(cert),key:readFileSync(key)};
 }finally{rmSync(dir,{force:true,recursive:true});}
}
const tls=certificate(),fingerprint=new X509Certificate(tls.cert).fingerprint256;
const token=randomBytes(32).toString('hex');
const relay=createRelay({...tls,token,origin});
relay.listen(4344,ip);await once(relay,'listening');
const store=new Store(db);
const connection=connectRelay(store,origin,token,tls.cert,undefined,web)!;
const sid=store.createSession();
store.setPermission(sid,'always',0);
const manage=(action='list',id='')=>connection.manage(action,sid,id);
function clear(){
 for(const d of manage('cancel').devices)manage('revoke',String(d.id));
}
clear();
const until=Date.now()+3600000;
function stop(){
 clear();connection.stop();store.close();process.exit(0);
}
const page=createServer(async(req,res)=>{
 res.setHeader('cache-control','no-store');
 res.setHeader('referrer-policy','no-referrer');
 res.setHeader('content-security-policy',"default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
 if(req.headers.host!=='127.0.0.1:4343'||req.headers['sec-fetch-site']==='cross-site')return res.writeHead(403).end();
 if(req.method==='POST'&&req.headers.origin===admin){
  if(req.url==='/stop'){res.end('LAN stopped');setTimeout(stop,100);return;}
  if(req.url==='/invite')manage('invite');
  else if(req.url==='/multi')manage('multi');
  else if(/^\/(workOn|workOff|scheduleFullOn|scheduleOn|scheduleOff|organizeOn|organizeOff|approvalOn|approvalOff|modelAdd|modelsOff|transferOn|previewOn|previewOff)\/[a-f0-9-]{36}$/.test(req.url??'')){
   const [,action,id]=req.url!.split('/');
   manage(action,id);
  }
  else if(req.url==='/clear')clear();
  else return res.writeHead(404).end();
  return res.writeHead(303,{location:'/'}).end();
 }
 if(req.method!=='GET'||req.url!=='/')return res.writeHead(403).end();
 const {code,devices,online,multi}=manage();
 const qr=code?await QRCode.toDataURL(origin+'/#'+code+'.'+fingerprint.replaceAll(':','').toLowerCase(),{width:240,margin:2}):'';
 res.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end(`<!doctype html>
 <meta charset="utf-8"><title>YukiiBuddy · 局域网配对</title>
 <style>body{font:16px/1.65 system-ui;color:#242633;background:#f6f7fa;margin:6vh auto;max-width:500px;padding:24px}section{background:white;border-radius:24px;padding:30px;text-align:center}img{display:block;margin:auto}button,a{font:inherit;border:0;padding:10px 14px;border-radius:12px;margin:4px;background:#eef1f5;cursor:pointer;text-decoration:none;color:#242633}a{background:#232736;color:white;display:inline-block}p,details{font-size:14px;color:#646b7b}strong{letter-spacing:2px}details{overflow-wrap:anywhere}</style>
 <section>✳ YukiiBuddy · ${online?'局域网在线':'连接中'}<h2>用 iPhone 相机扫码</h2>
 ${qr?`<img src="${qr}" alt="一次性配对二维码"><strong>${code}</strong><p>${origin} · 配对码 5 分钟有效</p>`:''}
 <p>此页仅在 Mac 打开。${multi?'当前配对码允许手机新建对话。':'默认仅共享测试会话。'}审批在电脑处理。<br>已配对 ${devices.length} 台 · ${new Date(until).toLocaleTimeString('zh-CN')} 自动关闭</p>
 <details><summary>临时 HTTPS 证书 SHA-256 指纹</summary>${fingerprint}</details>
 <p><a target="_blank" rel="noopener" href="${web}/?session=${sid}">打开 Mac 同步对话</a></p>
 <form method="post">${devices.map(d=>`<p>设备 ${String(d.id).slice(0,6)} <button formaction="/${d.work?'workOff':'workOn'}/${d.id}">${d.work?'关闭':'允许'}初始对话工作台</button>${d.work?`${!d.scheduling?`<button formaction="/scheduleFullOn/${d.id}">允许创建和管理自动任务（撤权后已建任务仍会执行）</button>`:''}<button formaction="/${d.scheduling?'scheduleOff':'scheduleOn'}/${d.id}">${d.scheduling?'关闭自动任务授权':'仅允许暂停、恢复、取消自动任务'}</button><button formaction="/${d.approvals?'approvalOff':'approvalOn'}/${d.id}">${d.approvals?'关闭':'允许'}手机审批初始对话的工具操作</button><button formaction="/${d.sharedModels?.length?'modelsOff':'modelAdd'}/${d.id}">${d.sharedModels?.length?'撤销模型选择':'共享当前模型'}</button><button formaction="/${d.organize?'organizeOff':'organizeOn'}/${d.id}">${d.organize?'关闭':'允许'}初始对话管理（改名、置顶、归档）</button><button formaction="/${d.preview?'previewOff':'previewOn'}/${d.id}">${d.preview?'关闭':'允许'}目录预览</button>${d.preview?`<button formaction="/${d.originals?'previewOn':'transferOn'}/${d.id}">${d.originals?'关闭':'允许'}项目原件下载与分享</button>`:''}`:''}</p>`).join('')}<p>目录预览单独授权，关闭后工具结果仍可能含文件内容。工作台允许查看会话资料、调用技能、执行计划、管理目标和停止生成。</p><button formaction="/invite">生成单会话码</button><button formaction="/multi">生成允许新建的码</button><button formaction="/clear">撤销全部</button><button formaction="/stop">停止共享</button></form></section>`);
});
page.listen(4343,'127.0.0.1');await once(page,'listening');
process.once('SIGINT',stop);process.once('SIGTERM',stop);
setTimeout(stop,3600000);
manage('invite');
console.log('Mac pairing page:',admin);
