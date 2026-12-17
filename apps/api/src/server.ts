import {votes,saveFeedback} from '../../../packages/host/src/reply-feedback.ts';
import {canLayout,canScan,layoutRenderer,recognize} from '../../../packages/host/src/visual-preview.ts';
import {branchSession} from '../../../packages/host/src/branch.ts';
import {nodeFiles,type NodePreview} from './node-files.ts';
import {inspectOffice} from '../../../packages/host/src/office.ts';
import {previewFrame} from '../../../packages/host/src/browser-preview.ts';
import {inbox,sources as inboxSources,type Source} from '../../../packages/host/src/inbox.ts';
import {usage,createBackup,backupUsage} from '../../../packages/host/src/storage.ts';
import {schedules,parseSchedule} from '../../../packages/host/src/schedules.ts';
import {initMedia,readMedia} from '../../../packages/connectors/src/attachments.ts'
import {recoverPackages} from '../../../packages/capabilities/src/publication.ts'
import {isolatedNodeAvailable} from '../../../packages/builtin-tools/src/isolated-node.ts';
import {stdioAvailable} from '../../../packages/connectors/src/stdio.ts';
import {OAuthSessions} from '../../../packages/connectors/src/oauth.ts';
import {directoryPage} from '../../../packages/host/src/directory.ts';
import {extractDocument,documentPattern,renderPdf} from '../../../packages/host/src/documents.ts';
import {ComposerSources} from '../../../packages/host/src/composer-sources.ts';
import {readFileSync,statSync} from 'node:fs';
import {basename} from 'node:path';
import {createHash,createHmac} from 'node:crypto';
import {sensitive} from '../../../packages/context/src/memory-candidates.ts';
import {currentModel} from '../../../packages/models/src/selection.ts';
import {reviewEdit} from '../../../packages/context/src/review-edit.ts';
import {appendChange} from '../../../packages/host/src/changes.ts';
import {PackageLifecycle} from '../../../packages/catalog/src/lifecycle.ts';
import {loadConnectors,connectorRevision} from '../../../packages/connectors/src/config.ts';
import {isMode} from '../../../packages/harness/src/modes.ts';
import {projectPicker} from './pick-project.ts';
import {projectRoot,changeProject} from '../../../packages/host/src/project.ts';
import {Files} from '../../../packages/builtin-tools/src/index.ts';
import {changesAfter,compactChanges} from '../../../packages/host/src/changes.ts';
import { createServer, type IncomingMessage } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { KnowledgeStore, sourceRevision } from '../../../packages/context/src/index.ts';
import { loadRegistry, importManifest, type Manifest } from '../../../packages/capabilities/src/loader.ts';
import { Store } from '../../../packages/host/src/store.ts';
import {digest} from '../../../packages/catalog/src/repository.ts';
import { CatalogClient, type CatalogConnection } from '../../../packages/catalog/src/client.ts';
import { Catalog } from '../../../packages/catalog/src/index.ts';
function parseManifestRef(data:any){if(typeof data.id!=='string'||! /^[a-z][a-z0-9.-]{0,63}$/.test(data.id)||typeof data.version!=='string'||! /^\d+\.\d+\.\d+$/.test(data.version))throw new Error('INVALID_PACKAGE_REF');}
async function readJSON(req:IncomingMessage,limit=16384) {
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of req) {size+=chunk.length;if(size>limit)throw new Error('BODY_LIMIT');chunks.push(chunk);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function canReference(m:Manifest){
 if(m.script)return isolatedNodeAvailable();
 return m.kind==='skill'||m.kind==='bundle'||m.kind==='plugin'&&!!m.extensions;
}

export function createHostServer(path:string,token:string,options:{nodePreview?:NodePreview;inbound?:Source[];chooseProject?:()=>Promise<string|null>;packDirectory?:string;catalog?:CatalogConnection;mcpConfig?:string}={}) {
  const layout = layoutRenderer();
  const chooseProject=options.chooseProject??projectPicker();
  if(token.length<24) throw new Error('Token must contain at least 24 characters');
  const store=new Store(path),knowledge=new KnowledgeStore(path);
  const sources=new ComposerSources(store);
  function resolveSource(sid:string|undefined,ref:{scope:string;source:string;revision:string}){
    if(!sid&&ref.scope!=='user')throw Error('INVALID_MATERIALS');
    if(ref.scope==='attachment')return sources.get(sid!,ref.source,ref.revision);
    return knowledge.get(ref.scope==='user'?'user:local':sid!,ref.source);
  }
  const catalog=new Catalog(store.db,options.packDirectory);
  const packDir=options.packDirectory??process.env.YUKII_PACK_DIR??'.local/packs'
  recoverPackages(packDir)
  const remote=options.catalog?new CatalogClient(options.catalog,store.db):null;
  function resolveInput(data:any,sid?:string,previous?:any){
        const refs=data.references??[];
        if(!Array.isArray(refs)||refs.length>16)throw new Error('INVALID_REFERENCES');
        const {registry,manifests}=loadRegistry([],options.packDirectory);
        const references=refs.map(ref=>{parseManifestRef(ref);const m=manifests.find(m=>m.id===ref.id&&m.version===ref.version);if(!m||!canReference(m))throw new Error('REFERENCE_UNAVAILABLE');return {id:m.id,version:m.version,title:catalog.list().find(p=>p.id===m.id&&p.version===m.version)?.title??m.title??m.id};});
        if(new Set(references.map(r=>r.id)).size!==references.length)throw new Error('DUPLICATE_REFERENCE');
        const inputMaterials=data.materials??[];
        if(!Array.isArray(inputMaterials)||inputMaterials.length>8)throw new Error('INVALID_MATERIALS');
        const materials=inputMaterials.map(m=>{
          if(!m||!['user','session','attachment'].includes(m.scope)||typeof m.source!=='string'||!m.source||m.source.length>256||typeof m.revision!=='string'||!/^[a-f0-9]{64}$/.test(m.revision))throw new Error('INVALID_MATERIALS');
          return {scope:m.scope,source:m.source,revision:m.revision};
        });
        if(new Set(materials.map(m=>JSON.stringify([m.scope,m.source]))).size!==materials.length)throw new Error('INVALID_MATERIALS');
        const layout=data.layout??[];
        if(!Array.isArray(layout)||layout.length>256)throw new Error('INVALID_LAYOUT');
        const usedSkills=new Set(),usedMaterials=new Set();
        let layoutText='';
        for(const n of layout){
          if(!n||typeof n!=='object')throw new Error('INVALID_LAYOUT');
          if(n.type==='text'&&typeof n.text==='string'){layoutText+=n.text;continue;}
          const list=n.type==='skill'?references:n.type==='material'?materials:null;
          if(!list||!Number.isSafeInteger(n.index)||n.index<0||n.index>=list.length)throw new Error('INVALID_LAYOUT');
          (n.type==='skill'?usedSkills:usedMaterials).add(n.index);
        }
        if(layout.length&&(layoutText!==data.text||usedSkills.size!==references.length||usedMaterials.size!==materials.length))throw new Error('INVALID_LAYOUT');
        const cleanLayout=layout.map(n=>n.type==='text'?{type:'text',text:n.text}:{type:n.type,index:n.index});
    const roots=store.packages(sid!);for(const ref of references)if(!roots.some(p=>p.id===ref.id&&p.version===ref.version))roots.push({id:ref.id,version:ref.version});
    const resolved=registry.resolve(roots);let size=0;
    const snapshots=materials.map(ref=>{
      const prior=previous?.materials?.find(m=>m.scope===ref.scope&&m.source===ref.source&&m.revision===ref.revision);
      const m=prior??resolveSource(sid,ref);
      if(!m)throw Error('MATERIAL_MISSING');if(sourceRevision(m.kind,m.body)!==ref.revision)throw Error('MATERIAL_CHANGED');
      size+=m.body.length;if(m.body.length>16000||size>32000)throw Error('MATERIAL_TOO_LARGE');return {...ref,kind:m.kind,body:m.body};
    });
    return {references,materials:snapshots,layout:cleanLayout,packages:roots,manifests:manifests.filter(m=>resolved.packages.includes(m.id+'@'+m.version))};
  }
  initMedia(store.db);
  const oauth=new OAuthSessions(store);
  let backingUp=false;
  const tasks=schedules(store);
  const incoming=inbox(store,options.inbound??inboxSources(process.env));
  const poll=()=>incoming.tick().catch(()=>console.warn('Inbox check deferred'));
  const pollTimer=setInterval(poll,30000).unref();

  const server=createServer(async(req,res)=>{
    if(req.method==='GET'&&req.url?.startsWith('/oauth/callback?')){
      let ok=false;
      try{
        if(req.headers.host!=='127.0.0.1:'+req.socket.localPort)throw Error();
        await oauth.finish(new URL(req.url,'http://localhost').searchParams,()=>loadConnectors(options.mcpConfig));
        ok=true;
      }catch{}
      res.writeHead(ok?200:400,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; frame-ancestors 'none'"});
      res.end(ok?'已授权并在当前对话启用。可以关闭此页面。':'授权未完成或链接已过期，请返回连接器重新登录。');return;
    }
    const provided=Buffer.from(req.headers.authorization??''),expected=Buffer.from(`Bearer ${token}`);
    if(provided.length!==expected.length || !timingSafeEqual(provided,expected)) {res.writeHead(401).end();return;}
    const url=new URL(req.url??'/', 'http://localhost');
    const json=(value:unknown,status=200)=>res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify(value));
    try {
      const feedback=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/feedback$/);
      if(feedback){
        if(req.method==='GET')return json(votes(store,feedback[1]));
        if(req.method==='POST')return json(saveFeedback(store,feedback[1],await readJSON(req)));
        return json({error:'METHOD_NOT_ALLOWED'},405);
      }
      const preview=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/browser\/([a-f0-9-]+)\/frame$/);
      if(req.method==='GET'&&preview){
        const [,sid,run]=preview;
        const active=()=>store.db.prepare("SELECT 1 FROM runs WHERE id=? AND session_id=? AND status IN ('running','waiting_approval')").get(run,sid);
        if(!active()){json({error:'PREVIEW_INACTIVE'},404);return;}
        const bytes=await previewFrame(path,run);
        if(res.destroyed)return;
        if(!bytes?.length||!active()){res.writeHead(204,{'cache-control':'no-store'}).end();return;}
        res.writeHead(200,{'content-type':'image/jpeg','cache-control':'no-store'}).end(bytes);return;
      }
      if(url.pathname==='/sessions/inbox'){
        if(req.method==='GET'){json(incoming.list());return}
        if(req.method==='PUT'){
          const d=await readJSON(req);
          incoming.bind(d.id,d.sessionId,d.revision);
          void poll();
          json(incoming.list());return;
        }
      }
      if(url.pathname==='/sessions/storage'){
        if(req.method==='GET'){json({...usage(store.db),...await backupUsage(path)});return}
        if(req.method==='POST'){
          const data=await readJSON(req);
          if(data.action==='compact'){json({removed:compactChanges(store.db)});return}
          if(data.action==='backup'){
            if(backingUp){json({error:'STORAGE_BUSY'},409);return}
            backingUp=true;
            try{json(await createBackup(path,data.password))}
            catch(e){json({error:e instanceof Error&&e.message==='STORAGE_BUSY'?'STORAGE_BUSY':'BACKUP_FAILED'},409)}
            finally{backingUp=false}
            return;
          }
        }
        throw Error('INVALID_STORAGE_ACTION');
      }
      if(url.pathname==='/sessions/schedules'){
        if(req.method==='GET'){json(tasks.list());return}
        if(req.method==='POST'||req.method==='PATCH'){
          const d=await readJSON(req);
          if(req.method==='POST'&&d.preview===true){json(parseSchedule(d.source));return}
          json(req.method==='POST'?tasks.add(d.sessionId,d.id,d.source):tasks.change(d.id,d.revision,d.status));return
        }
      }
      const media=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/media\/([a-f0-9-]+)$/)
      if(req.method==='GET'&&media){
        const file=readMedia(store.db,media[1],media[2])
        if(!file){json({error:'NOT_FOUND'},404);return}
        if(documentPattern.test('.'+file.extension)){json({text:await extractDocument('attachment.'+file.extension,file.bytes)});return}
        res.writeHead(200,{'content-type':file.mime,'cache-control':'no-store','x-content-type-options':'nosniff'}).end(file.bytes);return
      }
      const transfer=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/references\/check$/);
      if(transfer&&req.method==='POST'){
        const sid=transfer[1];
        if(!store.sessionExists(sid))throw Error('SESSION_NOT_FOUND');
        const {references}=resolveInput(await readJSON(req,65536),sid);
        json({references});return;
      }
      const memoryCandidatesRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/memory-candidates(?:\/([a-f0-9-]+))?$/);
      if(memoryCandidatesRoute){
        const [,sid,id]=memoryCandidatesRoute;if(!store.sessionExists(sid))throw Error('SESSION_NOT_FOUND');
        if(req.method==='GET'&&!id){json(store.memoryCandidates.list(sid));return;}
        if(req.method==='PUT'&&id){
          const data=await readJSON(req);
          const preview=store.memoryCandidates.validateEdit(sid,id,data);
          // No database lock while retrieving and classifying. edit rechecks revision atomically.
          const review=preview.changed?await reviewEdit(knowledge,sid,preview.body):undefined;
          const result=store.transaction(()=>store.memoryCandidates.edit(sid,id,data,review?.conflicts));
          json({...result,reviewed:review?.reviewed,reviewTokens:review?.tokens});return;
        }
        if(req.method==='POST'&&id){const data=await readJSON(req);if(!['accept','dismiss'].includes(data.decision))throw Error('INVALID_MEMORY_DECISION');json(store.transaction(()=>store.memoryCandidates.decide(sid,id,data)));return;}
      }
      // The UI gateway only forwards /sessions, /catalog and /capabilities.
      if(req.method==='POST'&&url.pathname==='/internal/connector-token'){
        const {sid,id,revision,hash}=await readJSON(req);
        const c=loadConnectors(options.mcpConfig).find(c=>c.id===id&&c.oauth&&connectorRevision(c)===hash);
        if(!c)throw Error('INVALID_CONNECTOR');
        json({access:await oauth.access(sid,c,revision)});return;
      }
      const connectorRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/connectors$/);
      if(connectorRoute){
        const sid=connectorRoute[1],bindings=store.connectors(sid),configs=loadConnectors(options.mcpConfig);
        if(req.method==='GET'){
          json(configs.map(c=>{
            const b=bindings.find(b=>b.id===c.id);
            const credentialReady=c.stdio?!!c.stdio.digest&&stdioAvailable():c.oauth?oauth.ready(sid,c):!c.tokenEnv||!!process.env[c.tokenEnv];
            return {id:c.id,title:c.title,description:c.description,revision:b?.revision??0,oauth:!!c.oauth,credentialReady,...(c.stdio?{local:true}:{}),
              enabled:!!b?.enabled&&b.configHash===connectorRevision(c)&&(!(c.oauth||c.stdio)||credentialReady)};
          }));return;
        }
        if(req.method==='POST'){
          const data=await readJSON(req),c=configs.find(c=>c.id===data.id);
          if(!c?.oauth||data.expectedRevision!==(bindings.find(b=>b.id===c.id)?.revision??0))throw Error('CONNECTOR_CONFLICT');
          if(data.action==='login'){
            json({url:oauth.start(sid,c,data.expectedRevision,'http://127.0.0.1:'+req.socket.localPort+'/oauth/callback')});return;
          }
          if(data.action==='revoke'){
            json({revoked:await oauth.disconnect(sid,c,data.expectedRevision)});return;
          }
          throw Error('INVALID_CONNECTOR');
        }
        if(req.method==='PUT'){
          const data=await readJSON(req);const config=configs.find(c=>c.id===data.id);
          if(!config||typeof data.enabled!=='boolean'||!Number.isSafeInteger(data.expectedRevision)||data.expectedRevision<0)throw Error('INVALID_CONNECTOR');
          if(data.enabled&&config.stdio&&(!config.stdio.digest||!stdioAvailable()))throw Error('MCP_SANDBOX_UNAVAILABLE');
          if(data.enabled&&config.oauth&&!oauth.ready(sid,config))throw Error('OAUTH_UNAVAILABLE');
          json(store.setConnector(sid,config.id,data.enabled,connectorRevision(config),data.expectedRevision));return;
        }
      }
      const approvalRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/approvals\/([a-f0-9-]+)$/);
      if(req.method==='POST'&&approvalRoute){
        const data=await readJSON(req);if(!['approved','rejected'].includes(data.decision))throw Error('INVALID_DECISION');
        json(store.approvals.resolve(approvalRoute[1],approvalRoute[2],data.decision));return;
      }
      if(req.method==='GET' && url.pathname==='/catalog') {
        const local=catalog.list();
        const capabilityStatus=p=>({...p,scriptUnavailable:p.scripted&&!isolatedNodeAvailable()});
        if(!remote){json({items:local.map(capabilityStatus),source:'host',distribution:'bundled-local'});return;}
        const page=await remote.list(url.searchParams.toString());
        const installed=loadRegistry([],options.packDirectory);
        const items=page.items.map(p=>{
          const localRelease=installed.manifests.find(m=>m.id===p.id&&m.version===p.version);
          let availability='not_installed';
          if(localRelease){
            if(digest(JSON.stringify(localRelease))!==p.sha256)availability='conflict';
            else try{installed.registry.resolve([{id:p.id,version:p.version}]);availability='ready';}catch{/* incomplete local dependency graph */}
          }
          const dependencies=p.dependencies.map(d=>({...d,title:page.items.find(i=>i.id===d.id&&i.version===d.version)?.title??local.find(i=>i.id===d.id&&i.version===d.version)?.title??'配套能力'}));
          const ext=availability==='ready'?localRelease?.extensions:undefined;
          const update=installed.manifests.some(m=>m.id===p.id)&&installed.manifests.filter(m=>m.id===p.id).every(m=>m.version.localeCompare(p.version,'en',{numeric:true})<0)
          return capabilityStatus({...p,update,extended:!!ext,commands:ext?.commands,panel:ext?.panel,scripted:localRelease?!!localRelease.script:p.scripted,dependencies,added:page.account?p.added:catalog.isAdded(p.id,p.version),availability});
        });
        json({...page,items,source:'catalog-service',distribution:'repository'});return;
      }
      if(req.method==='GET' && url.pathname==='/catalog/installed'){const lifecycle=new PackageLifecycle(store,options.packDirectory);json(store.transaction(()=>{const sid=url.searchParams.get('session');return {items:lifecycle.list(),removed:lifecycle.removed(),...(sid?{config:{packages:store.packages(sid),revision:store.configRevision(sid)}}:{})};}));return;}
      if(req.method==='POST' && url.pathname==='/catalog/restore'){
        const data=await readJSON(req);parseManifestRef(data);json(new PackageLifecycle(store,options.packDirectory).restore(data.id,data.version));return;
      }
      if(req.method==='POST' && url.pathname==='/catalog/uninstall'){
        const data=await readJSON(req);parseManifestRef(data);
        json(new PackageLifecycle(store,options.packDirectory).remove(data.id,data.version));return;
      }
      if(req.method==='POST' && url.pathname==='/catalog/install') {
        if(!remote)throw new Error('CATALOG_NOT_CONFIGURED');
        const data=await readJSON(req);parseManifestRef(data);
        const result=await remote.install(data.id,data.version,packDir,(phase,count)=>appendChange(store.db,{type:'catalog.progress',id:data.id,version:data.version,phase,count}));
        store.transaction(()=>appendChange(store.db,{type:'catalog.changed',id:data.id,version:data.version}));json(result);return;
      }
      if(req.method==='PUT' && url.pathname==='/catalog/collection') {
        const data=await readJSON(req);
        if(typeof data.id!=='string'||typeof data.version!=='string'||typeof data.added!=='boolean')throw new Error('INVALID_COLLECTION');
        if(remote){parseManifestRef(data);
         const identity=await remote.list('limit=1')
         if(identity.cachedAt)throw Error('CATALOG_OFFLINE')
         if(identity.account){
          await remote.favorite(data.id,data.version,data.added)
          appendChange(store.db,{type:'collection.changed',id:data.id,version:data.version,added:data.added})
         }else{if(data.added)await remote.detail(data.id,data.version);catalog.remember(data.id,data.version,data.added)}
         json({id:data.id,version:data.version,added:data.added});}
        else json(catalog.collect(data.id,data.version,data.added));return;
      }
      const projectRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/project$/);
      if(projectRoute&&req.method==='PUT'){
        const sid=projectRoute[1],data=await readJSON(req);
        if(!['choose','reset'].includes(data.action)||Object.keys(data).some(k=>!['action','expectedRevision'].includes(k)))throw Error('INVALID_REQUEST');
        if(store.permission(sid).revision!==data.expectedRevision)throw Error('PERMISSION_CONFLICT');
        if(store.db.prepare('SELECT execution_node FROM sessions WHERE id=?').get(sid)?.execution_node)
          throw Error('PROJECT_UNAVAILABLE');
        let selected:string|null=null;
        if(data.action==='choose'){
          if(!chooseProject)throw Error('PROJECT_PICKER_UNAVAILABLE');
          selected=await chooseProject();
          if(!selected){json({cancelled:true});return;}
        }
        json(changeProject(store,path,sid,selected,data.expectedRevision));return;
      }
      const parseRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/extract$/);
      if(parseRoute&&req.method==='POST'){
        if(!store.sessionExists(parseRoute[1]))throw Error('SESSION_NOT_FOUND');
        const {name,data}=await readJSON(req,12*1024*1024);
        if(typeof name!=='string'||typeof data!=='string')throw Error('INVALID_DOCUMENT');
        json({body:await extractDocument(name,Buffer.from(data,'base64'))});return;
      }
      const original=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/files\/original$/);
      if(original&&req.method==='POST'){
        const sid=original[1],body=await readJSON(req);
        const node=store.db.prepare('SELECT execution_node FROM sessions WHERE id=?').get(sid)?.execution_node;
        if(!node||typeof body.path!=='string'||store.permission(sid).revision!==body.revision)
          throw Error('PREVIEW_UNAVAILABLE');
        const params=new URLSearchParams({path:body.path,revision:String(body.revision),preview:'1'});
        json(await nodeFiles(store,sid,String(node),body.revision,params,options.nodePreview,
          {offset:body.offset,version:body.version}));
        return;
      }
      const fileRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/files$/);
      if(fileRoute&&req.method==='GET'){
        const sid=fileRoute[1],access=store.permission(sid);
        const session=store.db.prepare('SELECT execution_node,project_root FROM sessions WHERE id=?').get(sid);
        const bound=!!session?.project_root;
        const picker=!!chooseProject;
        const meta={bound,picker,revision:access.revision};
        if(url.searchParams.has('revision')&&String(access.revision)!==url.searchParams.get('revision'))throw Error('PERMISSION_CONFLICT');
        if(session?.execution_node){
          json(await nodeFiles(store,sid,String(session.execution_node),access.revision,url.searchParams,options.nodePreview));
          return;
        }
        try{
          const files=new Files(projectRoot(store,path,sid));
          if(url.searchParams.has('path')){
            const name=url.searchParams.get('path')!;
            const scan=url.searchParams.get('ocr')==='1';
            const checkAccess=()=>{
              if(store.permission(sid).revision!==access.revision)throw Error('PERMISSION_CONFLICT');
            };
            const matchVersion=(version:string)=>{
              if(url.searchParams.get('version')!==version)throw Error('PREVIEW_UNAVAILABLE');
            };
            if(url.searchParams.get('preview')==='1'&&/\.(png|jpe?g|webp|gif)$/i.test(name)){
              const target=files.path(name),stat=statSync(target);
              if(!stat.isFile()||stat.size>8*1024*1024)throw Error('PREVIEW_UNAVAILABLE');
              const bytes=readFileSync(target);
              const mime=bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'png':
                bytes.subarray(0,3).toString('hex')==='ffd8ff'?'jpeg':
                /^GIF8[79]a/.test(bytes.toString('latin1',0,6))?'gif':
                bytes.toString('latin1',0,4)==='RIFF'&&bytes.toString('latin1',8,12)==='WEBP'?'webp':null;
              if(!mime)throw Error('PREVIEW_UNAVAILABLE');
              const version=createHash('sha256').update(bytes).digest('hex');
              if(scan){
                matchVersion(version);
                const text=await recognize(bytes);
                checkAccess();
                json({text});return;
              }
              json({path:name,version,canScan,image:'data:image/'+mime+';base64,'+bytes.toString('base64')});return;
            }
            if(documentPattern.test(name)){
              const target=files.path(name),info=statSync(target);
              if(!info.isFile()||info.size>8*1024*1024)throw Error('INVALID_DOCUMENT');
              const bytes=readFileSync(target);
              if(url.searchParams.get('preview')==='1' && /\.pdf$/i.test(name)){
                const page=Number(url.searchParams.get('page') ?? '1');
                const version=createHash('sha256').update(bytes).digest('hex');
                if(scan || url.searchParams.has('page'))matchVersion(version);
                const pdf=await renderPdf(bytes,page).catch(()=>null);
                if(store.permission(sid).revision!==access.revision)throw Error('PERMISSION_CONFLICT');
                if(scan && pdf){
                  const text=await recognize(Buffer.from(pdf.src.split(',')[1],'base64'));
                  checkAccess();
                  json({text});return;
                }
                if(url.searchParams.has('page')){
                  if(!pdf)throw Error('PREVIEW_UNAVAILABLE');
                  json(pdf);return;
                }
                if(pdf){
                  const body=await extractDocument(name,bytes).catch(()=>'');
                  if(store.permission(sid).revision!==access.revision)throw Error('PERMISSION_CONFLICT');
                  json({path:name,body,canScan,pdf:{...pdf,version}});return;
                }
              }
              if(url.searchParams.get('preview')==='1'&&/\.(docx|xlsx|pptx)$/i.test(name)){
                const version=createHash('sha256').update(bytes).digest('hex');
                if(url.searchParams.get('layout')==='1'){
                  matchVersion(version);
                  const ext=name.split('.').pop()!.toLowerCase();
                  const converted=await layout([sid,access.revision,version,ext].join(':'),bytes,ext);
                  checkAccess();
                  const page=await renderPdf(converted,Number(url.searchParams.get('page') ?? '1'));
                  checkAccess();
                  json({...page,version});return;
                }
                const preview=await inspectOffice(name,bytes).catch(()=>null);
                if(store.permission(sid).revision!==access.revision)throw Error('PERMISSION_CONFLICT');
                if(preview && (preview.rows.length || canLayout)){
                  json({path:name,version,canLayout,body:preview.rows.map(r=>r.label+'\n'+r.text).join('\n\n'),office:preview.rows,truncated:preview.truncated});return;
                }
              }
              const body=await extractDocument(name,bytes);
              if(store.permission(sid).revision!==access.revision)throw Error('PERMISSION_CONFLICT');
              json({path:name,body,truncated:false});return;
            }
            const file=files.read(name);
            json({...file,body:file.body.slice(0,16000),truncated:file.body.length>16000});
          }
          else {
            const result=await directoryPage(files.root,url.searchParams);
            if(store.permission(sid).revision!==access.revision)throw Error('PERMISSION_CONFLICT');
            json({...result,...meta});
          }
        }catch(e){
          if(url.searchParams.get('preview')==='1'&&url.searchParams.has('path'))throw Error('PREVIEW_UNAVAILABLE');
          if(!bound||url.searchParams.has('path')||e instanceof Error&&e.message==='PERMISSION_CONFLICT')throw e;
          json({...meta,unavailable:true,entries:[]});
        }
        return;
      }
      if(url.pathname==='/sessions/execution-targets'){
        const origin=process.env.YUKII_MOBILE_ORIGIN;
        const available=origin&&store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_nodes'").get();
        if(req.method==='GET'){
          const nodes=available?store.db.prepare(`SELECT id,name FROM execution_nodes WHERE origin=? AND pending=0
            AND workspace IS NOT NULL AND expires>? ORDER BY name`).all(origin!,Date.now()):[];
          json({nodes});return;
        }
        if(req.method==='POST'){
          const {id}=await readJSON(req);
          if(!available||typeof id!=='string'){json({error:'NODE_UNAVAILABLE'},409);return;}
          json({sessionId:store.createDesktopSession({id,origin:origin!})},201);return;
        }
      }
      if(req.method==='GET' && url.pathname==='/sessions') {json(store.listSessions(url.searchParams.get('q')??''));return;}
      const metadata=url.pathname.match(/^\/sessions\/([a-f0-9-]+)$/);
      if(metadata&&req.method==='PATCH'){json(store.updateSession(metadata[1],await readJSON(req)));return;}
      if(req.method==='POST' && url.pathname==='/sessions') {json({sessionId:store.createDesktopSession()},201);return;}
      if(url.pathname==='/capabilities') {
        if(req.method==='GET') {
          const {manifests,errors}=loadRegistry([],options.packDirectory);
          if(url.searchParams.get('view')==='summary'){
            json({packages:manifests.map(({id,version,title,description})=>({id,version,title,description}))});
          } else json({packages:manifests.map(({files,...manifest})=>manifest),errors});
          return;
        }
        if(req.method==='POST') {json(importManifest(await readJSON(req),options.packDirectory),201);return;}
      }
      const branch=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/branches$/);
      if(branch&&req.method==='POST'){json(branchSession(store,branch[1],await readJSON(req)),201);return;}
      const historyRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/goal\/history$/);
      if(historyRoute&&req.method==='GET'){json(store.goalHistory(historyRoute[1],url.searchParams.has('before')?Number(url.searchParams.get('before')):undefined));return;}
      const goalRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/goal$/);
      if(goalRoute){
        if(req.method==='GET'){json({goal:store.goal(goalRoute[1])});return;}
        if(req.method==='PUT'){const data=await readJSON(req);if(!Number.isSafeInteger(data.expectedRevision)||data.expectedRevision<0)throw Error('INVALID_GOAL');const sid=goalRoute[1];if(!store.sessionExists(sid))throw Error('SESSION_NOT_FOUND');
        const snapshot=['create','edit'].includes(data.action)?resolveInput(data,sid,data.action==='edit'?store.goals.get(sid)?.context:undefined):undefined;
        json({goal:store.goalCommand(sid,{action:data.action,expectedRevision:data.expectedRevision,text:data.text,maxTurns:data.maxTurns,minutes:data.minutes},snapshot,data.expectedPermissionRevision)});return;}
      }
      const permissionRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/permission$/);
      if(permissionRoute){
        if(req.method==='GET'){const sid=permissionRoute[1],row=store.db.prepare('SELECT project_root,execution_node,execution_tools FROM sessions WHERE id=?').get(sid);
          json({...store.permission(sid),projectName:row?.project_root?basename(String(row.project_root)):null,
            ...(row?.execution_node?{node:store.executionLabels(sid).get(sid),nodeControl:JSON.parse(String(row.execution_tools??'[]')).includes('computer')}:{})});return;}
        if(req.method==='PUT'){
          const data=await readJSON(req);
          json(store.setPermission(permissionRoute[1],data.permission,data.expectedRevision));return;
        }
      }
      const modeRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/mode$/);
      if(modeRoute){
        if(req.method==='GET'){json(store.mode(modeRoute[1]));return;}
        if(req.method==='PUT'){const data=await readJSON(req);if(!isMode(data.mode)||!Number.isSafeInteger(data.expectedRevision)||data.expectedRevision<0)throw Error('INVALID_MODE');json(store.setMode(modeRoute[1],data.mode,data.expectedRevision));return;}
      }
      const configRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/config$/);
      if(configRoute) {
        const id=configRoute[1];if(!store.sessionExists(id)){json({error:'SESSION_NOT_FOUND'},404);return;}
        if(req.method==='GET'){json({packages:store.packages(id),summary:store.summary(id)??null,revision:store.configRevision(id)});return;}
        if(req.method==='PUT') {
          const data=await readJSON(req);
          if(!Array.isArray(data.packages)||data.packages.length>16||data.packages.some(p=>!p||typeof p.id!=='string'||typeof p.version!=='string'))throw new Error('INVALID_PACKAGES');
          if(data.expectedRevision!==undefined&&(!Number.isSafeInteger(data.expectedRevision)||data.expectedRevision<0))throw new Error('INVALID_REVISION');
          store.setPackages(id,data.packages.map(p=>({id:p.id,version:p.version})),data.expectedRevision,()=>loadRegistry([],options.packDirectory).registry.resolve(data.packages));json({packages:store.packages(id),revision:store.configRevision(id)});return;
        }
      }
      const cancelRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/runs\/([a-f0-9-]+)\/cancel$/);
      if(req.method==='POST'&&cancelRoute){json({status:store.cancel(cancelRoute[1],cancelRoute[2])});return;}
      const sourcesRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/sources$/);
      if(sourcesRoute){
        const sid=sourcesRoute[1];
        if(!store.sessionExists(sid))throw Error('SESSION_NOT_FOUND');
        if(req.method==='POST'){json(sources.save(sid,(await readJSON(req,262144)).items),201);return;}
        if(req.method==='GET'){
          const params=url.searchParams;
          if(params.has('revision')){
            const m=sources.get(sid,params.get('source')??'',params.get('revision')!);
            if(!m)throw Error('MATERIAL_MISSING');
            json(m);return;
          }
          json(sources.list(sid,params.get('group')??'imports',params.get('q')??''));return;
        }
      }
      const materialRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/runs\/([a-f0-9-]+)\/materials$/);
      if(req.method==='GET'&&materialRoute){
        const row=store.db.prepare('SELECT input_materials FROM runs WHERE session_id=? AND id=?').get(materialRoute[1],materialRoute[2]) as {input_materials:string}|undefined;
        if(!row){json({error:'NOT_FOUND'},404);return;}
        json(JSON.parse(row.input_materials));return;
      }
      const knowledgeRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/knowledge$/);
      if(knowledgeRoute) {
        if(!store.sessionExists(knowledgeRoute[1])) {json({error:'SESSION_NOT_FOUND'},404);return;}
        const scope=url.searchParams.get('scope')??'session';
        const params=url.searchParams;
        if(req.method==='GET'&&params.has('limit')&&['all','user','session'].includes(scope)){
          const scopes=scope==='all'?[knowledgeRoute[1],'user:local']:[scope==='user'?'user:local':knowledgeRoute[1]];
          const page=knowledge.page(scopes,params.get('q')??'',Number(params.get('offset')),Number(params.get('limit')));
          if(params.has('labels'))json({...page,items:page.items.map(({body,...label})=>label)});
          else json(page);
          return;
        }
        if(!['session','user'].includes(scope))throw new Error('INVALID_SCOPE');
        const key=scope==='user'?'user:local':knowledgeRoute[1];
        if(req.method==='GET'&&params.has('source')){
          const source=params.get('source')!,m=knowledge.get(key,source);
          json(m?[{...m,revision:sourceRevision(m.kind,m.body)}]:[]);return;
        }
        if(req.method==='GET'){json(knowledge.list(key).map(m=>({...m,revision:sourceRevision(m.kind,m.body)})));return;}
        if(req.method==='PUT'||req.method==='DELETE') {
          const data=await readJSON(req,131072);
          if(typeof data.source!=='string'||!data.source||data.source.length>256)throw new Error('INVALID_SOURCE');
          if(req.method==='DELETE')knowledge.forget(key,data.source,data.expectedRevision);
          else {if(!['memory','document'].includes(data.kind)||typeof data.text!=='string')throw new Error('INVALID_SOURCE');
            const old=knowledge.get(key,data.source);
            if(old?.kind==='memory'&&data.kind==='memory'&&old.body!==data.text&&currentModel()){
              const revision=sourceRevision('memory',old.body);
              if(data.expectedRevision!==revision)throw Error('KNOWLEDGE_CONFLICT');
              const sid=knowledgeRoute[1];
              const stamp=()=>createHmac('sha256',token).update(JSON.stringify([sid,scope,data.source,revision,data.text,
                knowledge.db.prepare("SELECT max(seq) AS n FROM host_changes WHERE json_extract(body,'$.type')='knowledge.changed'").get()!.n])).digest('hex');
              const confirmation=stamp();
              if(data.confirmation&&data.confirmation!==confirmation)throw Error('KNOWLEDGE_CONFLICT');
              if(!data.confirmation){
                const review=sensitive(data.text)||data.text.length>500?{reviewed:false,warnings:[],tokens:0}:
                  await reviewEdit(knowledge,sid,data.text,{...old,source:scope+':'+old.source,body:old.body.slice(0,500)});
                if(stamp()!==confirmation)throw Error('KNOWLEDGE_CONFLICT');
                if(!review.reviewed||review.warnings.length){
                  json({confirmation,warnings:review.warnings,reviewTokens:review.tokens,reviewed:review.reviewed});return;
                }
              }
            }
            knowledge.put(key,data.source,data.kind,data.text,data.expectedRevision);}
          res.writeHead(204).end();return;
        }
      }
      const executePlan=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/plans\/([a-f0-9-]{36})\/execute$/);
      if(req.method==='POST'&&executePlan){
        const data=await readJSON(req);
        if(!Number.isSafeInteger(data.expectedModeRevision)||!Number.isSafeInteger(data.expectedPermissionRevision))throw Error('INVALID_REQUEST');
        const runId=store.executePlan(executePlan[1],executePlan[2],data.expectedModeRevision,data.expectedPermissionRevision,data.action,data.markdown,data.expectedGoalRevision);
        json(data.action==='goal'?{goalId:runId}:{runId},202);return;
      }
      const turnRoute=url.pathname.match(/^\/sessions\/([a-f0-9-]+)\/turns$/);
      if(req.method==='POST' && (url.pathname==='/runs' || turnRoute)) {
        const data=await readJSON(req);
        if(typeof data.commandId!=='string'||!data.commandId.length||data.commandId.startsWith('inbox:')||data.commandId.startsWith('schedule:')||data.commandId.startsWith('execute-plan:')||data.commandId.length>128||typeof data.text!=='string'||!data.text.trim()||data.text.length>4096)throw new Error('INVALID_TURN');
        if(data.expectedModeRevision!==undefined&&(!Number.isSafeInteger(data.expectedModeRevision)||data.expectedModeRevision<0))throw Error('INVALID_MODE_REVISION');
        const refs=data.references??[];
        if(!Array.isArray(refs)||refs.length>16)throw new Error('INVALID_REFERENCES');
        const {registry,manifests}=loadRegistry([],options.packDirectory);
        const references=refs.map(ref=>{parseManifestRef(ref);const m=manifests.find(m=>m.id===ref.id&&m.version===ref.version);if(!m||!canReference(m))throw new Error('REFERENCE_UNAVAILABLE');return {id:m.id,version:m.version,title:catalog.list().find(p=>p.id===m.id&&p.version===m.version)?.title??m.title??m.id};});
        if(new Set(references.map(r=>r.id)).size!==references.length)throw new Error('DUPLICATE_REFERENCE');
        const inputMaterials=data.materials??[];
        if(!Array.isArray(inputMaterials)||inputMaterials.length>8)throw new Error('INVALID_MATERIALS');
        const materials=inputMaterials.map(m=>{
          if(!m||!['user','session','attachment'].includes(m.scope)||typeof m.source!=='string'||!m.source||m.source.length>256||typeof m.revision!=='string'||!/^[a-f0-9]{64}$/.test(m.revision))throw new Error('INVALID_MATERIALS');
          return {scope:m.scope,source:m.source,revision:m.revision};
        });
        if(new Set(materials.map(m=>JSON.stringify([m.scope,m.source]))).size!==materials.length)throw new Error('INVALID_MATERIALS');
        const layout=data.layout??[];
        if(!Array.isArray(layout)||layout.length>256)throw new Error('INVALID_LAYOUT');
        const usedSkills=new Set(),usedMaterials=new Set();
        let layoutText='';
        for(const n of layout){
          if(!n||typeof n!=='object')throw new Error('INVALID_LAYOUT');
          if(n.type==='text'&&typeof n.text==='string'){layoutText+=n.text;continue;}
          const list=n.type==='skill'?references:n.type==='material'?materials:null;
          if(!list||!Number.isSafeInteger(n.index)||n.index<0||n.index>=list.length)throw new Error('INVALID_LAYOUT');
          (n.type==='skill'?usedSkills:usedMaterials).add(n.index);
        }
        if(layout.length&&(layoutText!==data.text||usedSkills.size!==references.length||usedMaterials.size!==materials.length))throw new Error('INVALID_LAYOUT');
        const cleanLayout=layout.map(n=>n.type==='text'?{type:'text',text:n.text}:{type:n.type,index:n.index});
        const runId=store.create(data.commandId,data.text,turnRoute?.[1],references,roots=>registry.resolve(roots),materials,refs=>{
          let size=0;return refs.map(ref=>{
            if(ref.scope==='session'&&!turnRoute)throw new Error('INVALID_MATERIALS');
            const m=resolveSource(turnRoute?.[1],ref);
            if(!m)throw new Error('MATERIAL_MISSING');
            if(sourceRevision(m.kind,m.body)!==ref.revision)throw new Error('MATERIAL_CHANGED');
            size+=m.body.length;if(m.body.length>16000||size>32000)throw new Error('MATERIAL_TOO_LARGE');
            return {...ref,kind:m.kind,body:m.body};
          });
        },cleanLayout,data.expectedModeRevision,data.expectedPermissionRevision);json({runId},202);return;
      }
      const match=url.pathname.match(/^\/(runs|sessions)\/([a-f0-9-]+)\/events$/);
      const hostStream=url.pathname==='/catalog/events';
      if(req.method==='GET' && (match||hostStream)) {
        const session=match?.[1]==='sessions',id=match?.[2]??'';const raw=req.headers['last-event-id']??url.searchParams.get('after')??'0';
        if(typeof raw!=='string'||!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw)))throw new Error('INVALID_CURSOR');
        let cursor=Number(raw);
        const settings=session&&url.searchParams.get('settings')==='1';
        const rawChanges=url.searchParams.get('changesAfter')??'0';
        if(settings&&(!/^\d+$/.test(rawChanges)||!Number.isSafeInteger(Number(rawChanges))))throw new Error('INVALID_CURSOR');
        let changeCursor=Number(rawChanges);
        if(!hostStream&&!(session?store.sessionExists(id):store.exists(id))) {json({error:'NOT_FOUND'},404);return;}
        res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','x-accel-buffering':'no'});res.flushHeaders();
        let closed=false;
        const pump=()=>{
          if(closed||res.writableNeedDrain)return;
          try {for(const event of (hostStream?changesAfter(store.db,cursor):session?store.sessionEvents(id,cursor):store.events(id,cursor))){cursor=event.seq;if(!res.write(`id: ${event.seq}\nevent: ${hostStream?'change':session?'session':'run'}\ndata: ${JSON.stringify(event)}\n\n`))break;}}
          catch {res.destroy();}
          if(settings&&!res.writableNeedDrain){
            try{for(const change of changesAfter(store.db,changeCursor)){changeCursor=change.seq;if(!res.write(`event: change\ndata: ${JSON.stringify({change})}\n\n`))break;}}catch{res.destroy();}
          }
        };
        const timer=setInterval(pump,25),heartbeat=setInterval(()=>{if(!res.writableNeedDrain)res.write(': heartbeat\n\n');},15000);
        res.on('close',()=>{closed=true;clearInterval(timer);clearInterval(heartbeat);});res.on('drain',pump);pump();return;
      }
      json({error:'NOT_FOUND'},404);
    }catch(e) {
      const code=e instanceof Error?e.message:'';
      const status=code==='BODY_LIMIT'?413:['SESSION_CONFLICT','PLAN_STALE','PROJECT_BUSY','PERMISSION_CONFLICT','MEMORY_CANDIDATE_CONFLICT','CONNECTOR_CONFLICT','APPROVAL_CONFLICT','KNOWLEDGE_CONFLICT','GOAL_CONFLICT','GOAL_BUSY','GOAL_BUDGET_EXHAUSTED','GOAL_TERMINAL'].includes(code)||code==='MODE_CONFLICT'||code==='MATERIAL_CHANGED'||code==='CONFIG_CONFLICT'||code==='COMMAND_CONFLICT'||code==='PACKAGE_EXISTS'||(e as any).code==='EEXIST'?409:code==='SESSION_NOT_FOUND'?404:400;
      json({error:['REFERENCE_UNAVAILABLE','DUPLICATE_REFERENCE','PACKAGE_MISSING','PACKAGE_CYCLE','PACKAGE_VERSION_CONFLICT','DUPLICATE_TOOL','PACKAGE_SIGNATURE','PACKAGE_INTEGRITY','CATALOG_OFFLINE','CATALOG_UNAVAILABLE','INVALID_DOCUMENT','PARSER_MISSING','NO_DOCUMENT_TEXT','PREVIEW_UNAVAILABLE','SESSION_CONFLICT','PLAN_STALE','PROJECT_BUSY','PROJECT_UNAVAILABLE','PROJECT_PICKER_UNAVAILABLE','INVALID_MEMORY_EDIT','PERMISSION_CONFLICT','MEMORY_CANDIDATE_CONFLICT','CONNECTOR_CONFLICT','APPROVAL_CONFLICT','KNOWLEDGE_CONFLICT','GOAL_CONFLICT','GOAL_BUSY','GOAL_BUDGET_EXHAUSTED','GOAL_TERMINAL','MODE_CONFLICT','MATERIAL_CHANGED','MATERIAL_MISSING','MATERIAL_TOO_LARGE'].includes(code)?code:status===409?'CONFLICT':status===404?'NOT_FOUND':'INVALID_REQUEST'},status);
    }
  });
  const timer=setInterval(()=>{try{tasks.tick()}catch{console.warn('Schedule check deferred')}},1000).unref();
  server.on('close',()=>{clearInterval(pollTimer);incoming.close();clearInterval(timer);knowledge.close();store.close();});return server;
}
