import {buildIcon} from './icon.mjs';
import {tokenizerAssets} from '../../scripts/setup-tokenizer.mjs';
import {bundle} from '../web/build.mjs';
import {writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {existsSync,readFileSync,cpSync,mkdirSync,rmSync,renameSync,mkdtempSync} from 'node:fs';
import {join,resolve,basename} from 'node:path';
const run=(cmd,args,cwd)=>execFileSync(cmd,args,{cwd,stdio:'inherit'});
if(process.platform!=='darwin')throw Error('macOS build only');
const root=resolve(import.meta.dirname,'../..');
const output=join(root,'dist','mac-'+process.arch);
mkdirSync(output,{recursive:true});
const stage=mkdtempSync(join(output,'.build-'));
const app=join(stage,'YukiiBuddy.app'),contents=join(app,'Contents'),resources=join(contents,'Resources');
const electron=createRequire(import.meta.url)('electron');
try{
 run('ditto',[resolve(electron,'../../..'),app]);
 const plist=join(contents,'Info.plist');
 buildIcon(stage,resources);
 rmSync(join(resources,'electron.icns'),{force:true});
 for(const [key,value] of Object.entries({CFBundleIconFile:'YukiiBuddy.icns',CFBundleName:'YukiiBuddy',CFBundleDisplayName:'YukiiBuddy',CFBundleExecutable:'YukiiBuddy',CFBundleIdentifier:'local.yukiibuddy.desktop',CFBundleShortVersionString:'0.1.0',CFBundleVersion:'1'}))
  run('plutil',['-replace',key,'-string',value,plist]);
 for(const [key,value] of Object.entries({NSMicrophoneUsageDescription:'按需听写电脑操作指令，音频只在本机处理。',NSSpeechRecognitionUsageDescription:'将语音转成可编辑的指令草稿。'}))
  run('plutil',['-replace',key,'-string',value,plist]);
 renameSync(join(contents,'MacOS/Electron'),join(contents,'MacOS/YukiiBuddy'));
 rmSync(join(resources,'default_app.asar'),{force:true});
 for(const name of ['package.json','main.cjs','preload.cjs','computer.cjs','guide.cjs','providers.cjs','theme.cjs'])cpSync(join(import.meta.dirname,name),join(resources,'app',name));
 cpSync(process.execPath,join(resources,'node'));
 const electronRoot=resolve(electron,'../../../..');
 for(const name of ['LICENSE','LICENSES.chromium.html'])cpSync(join(electronRoot,name),join(resources,'Electron-'+name));
 for(const name of ['LICENSE','THIRD_PARTY_NOTICES.md','THIRD_PARTY_LICENSES.txt'])cpSync(join(root,name),join(resources,name));
 const buddy=join(resources,'buddy');
 const deps=join(stage,'deps');
 for(const name of ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml'])cpSync(join(root,name),join(deps,name));
 run('pnpm',['install','--offline','--prod','--ignore-scripts','--frozen-lockfile'],deps);
 for(const name of ['package.json','node_modules'])cpSync(join(deps,name),join(buddy,name),{recursive:true,verbatimSymlinks:true,filter:path=>!['.modules.yaml','.pnpm-workspace-state-v1.json','.package-map.json','.bin'].includes(basename(path))});
 for(const name of ['apps/gateway','apps/api/src','apps/agent-runtime/src','apps/catalog-service/src','apps/desktop/service.ts','apps/desktop/lan.ts','apps/relay/server.mjs','apps/mobile/index.html','apps/mobile/phone.css','apps/mobile/phone.js','apps/desktop/native.ts','apps/desktop/pairing.ts','apps/desktop/phone-models.ts','apps/desktop/push.ts','apps/web','packages','capability-packs','workers/office/worker.py','scripts/seed-catalog.ts'])
  cpSync(join(root,name),join(buddy,name),{recursive:true,filter:(p)=>!['node_modules','dist','target','__pycache__'].includes(basename(p))&&!basename(p).startsWith('.')&&!/\.(sqlite|log|pem|key)$/.test(p)});
 // Check the staged dependency graph with the bundled Node before signing.
 run(join(resources,'node'),['--input-type=module','-e',"import './apps/desktop/pairing.ts'"],buddy);
 run('swiftc',['-O',join(root,'packages/host/src/scan.swift'),'-o',join(buddy,'packages/host/src/scan')]);
 run(process.execPath,['scripts/setup-office.ts'],root);
 const {distribution}=await import('../../packages/builtin-tools/src/office-python.ts');
 const runtime=join('.local','office-dist',distribution);
 cpSync(join(root,runtime),join(buddy,runtime),{recursive:true,verbatimSymlinks:true,filter:p=>basename(p)!=='__pycache__'});
 tokenizerAssets(buddy);
 run('cargo',['build','--release','--locked'],join(root,'native/device-agent'));
 const helper='native/device-agent/target/release/yukii-automation';
 cpSync(join(root,'native/device-agent/freefall/LICENSE'),join(resources,'Freefall-LICENSE'));
 cpSync(join(root,helper),join(buddy,helper));
 run(process.execPath,['scripts/build-observer.mjs',join(buddy,helper)],root);
 await writeFile(join(buddy,'apps/web/workspace.bundle.js'),await bundle());
 // Use a stable local signing identity across rebuilds when explicitly configured.
 const identityFile = join(root, '.local', 'mac-sign-identity');
 const identity = process.env.YUKII_MAC_SIGN_IDENTITY ||
   (existsSync(identityFile) ? readFileSync(identityFile, 'utf8').trim() : '-');
 if (!identity) throw Error('Empty local macOS signing identity');
 run('codesign',['--force','--deep','--timestamp=none','--sign',identity,app]);
 run('codesign',['--verify','--deep','--strict',app]);
 const dest=join(output,'YukiiBuddy.app');
 rmSync(dest,{recursive:true,force:true});renameSync(app,dest);
 console.log(dest);
}finally{rmSync(stage,{recursive:true,force:true});}
