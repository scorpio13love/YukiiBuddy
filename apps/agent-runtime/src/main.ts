import {planningTools} from '../../../packages/harness/src/planning.ts';
import {updatePlan} from '../../../packages/harness/src/update-plan.ts';
import {workspaceTools} from '../../../packages/host/src/node-tools.ts';
import {remoteTool,dispatchTool,remoteComputer} from './remote.ts';
import {requestPhoneImages,requestPhoneModel} from '../../../packages/host/src/phone-images.ts';
import {skillFilesTools} from '../../../packages/capabilities/src/skill-files.ts';
import { requestSummary } from '../../../packages/models/src/summary.ts';
import {officeTools} from '../../../packages/host/src/office.ts';
import {projectDocument} from '../../desktop/native.ts';
import {NativeSession} from '../../../packages/host/src/native-session.ts';
import {computerTools,WindowReading,nativeRequest} from '../../../packages/host/src/computer.ts';
import {browserTools,cleanBrowsers,listenForPreviews} from '../../../packages/host/src/browser.ts';
import {sendTools} from '../../../packages/host/src/outbound.ts';
import '../../../packages/host/src/private-logs.cjs';
import {scriptTools} from '../../../packages/capabilities/src/scripts.ts';
import {distill} from '../../../packages/context/src/distill.ts';
import {builtinPolicy} from '../../../packages/host/src/builtin-policy.ts';
import {recall} from '../../../packages/context/src/vector.ts';
import {rankMemories,checkConflicts} from '../../../packages/context/src/semantic.ts';
import {deepSeekCounter} from '../../../packages/context/src/deepseek-count.ts';
import {budgetFromEnv,fitRequest,requestEstimate} from '../../../packages/context/src/request-budget.ts';
import {memoryProposalTool,type MemoryProposal} from '../../../packages/context/src/memory-candidates.ts';
import {runtimeConnectors} from '../../../packages/connectors/src/index.ts';
import {historyTools} from '../../../packages/context/src/history-tools.ts';
import {prepareSkills} from '../../../packages/context/src/skills.ts';
import {prepareAttachments} from '../../../packages/context/src/attachments.ts';
import {registryFromManifests} from '../../../packages/capabilities/src/loader.ts';
import {goalReport} from '../../../packages/harness/src/goal-tool.ts';
import type {GoalDecision} from '../../../packages/host/src/goals.ts';
import {modeTools,runtimeInstructions,modeCommand} from '../../../packages/harness/src/modes.ts';
import {randomUUID} from 'node:crypto';
import {appendChange} from '../../../packages/host/src/changes.ts';
import {projectRoot} from '../../../packages/host/src/project.ts';
import {builtinTools,Jobs} from '../../../packages/builtin-tools/src/index.ts';
import {assembleUserPrompt} from '../../../packages/context/src/user-prompt.ts';
import { runTurn,TurnSuspended } from '../../../packages/harness/src/index.ts';
import { KnowledgeStore } from '../../../packages/context/src/index.ts';
import { loadRegistry } from '../../../packages/capabilities/src/loader.ts';
import { buildContext } from '../../../packages/context/src/compact.ts';
import { Store } from '../../../packages/host/src/store.ts';
import { streamCompletion, streamAnswer, ModelError } from '../../../packages/models/src/deepseek.ts';
import { setTimeout as delay } from 'node:timers/promises';
const mode=process.env.YUKII_MODEL_PROVIDER??'simulator';
if(!['simulator','deepseek'].includes(mode)) throw new Error('Unknown model provider');
const requestBudget=budgetFromEnv(process.env);
import {currentModel,setModel} from '../../../packages/models/src/selection.ts';
if(process.env.YUKII_DESKTOP_MODELS==='1'){
  // The desktop decrypts its settings after startup. Do not claim queued work before the first snapshot.
  await new Promise<void>((ready)=>{
    process.on('message',(m:any)=>{
      if(m?.type!=='model-config')return;
      setModel(m.config);
      ready();
    });
    process.once('disconnect',()=>process.exit(0));
  });
}
const store=new Store(process.env.YUKII_DB ?? '.local/host.sqlite');
const knowledge=new KnowledgeStore(process.env.YUKII_DB ?? '.local/host.sqlite');
const owner=randomUUID(),acquireDeadline=Date.now()+6000;
while(true){try{store.acquireRuntime(owner);break;}catch(e){if(e.message!=='RUNTIME_ALREADY_ACTIVE'||Date.now()>acquireDeadline)throw e;await delay(100);}}
const jobs=new Jobs(process.env.YUKII_DB??'.local/host.sqlite');
const active=new Set<AbortController>();
let stopping=false;
function stop(){
  stopping=true;
  for(const controller of active)controller.abort();
}
const leaseTimer=setInterval(()=>{if(!store.heartbeatRuntime())return stop();
 jobs.store.recover();
 store.transaction(()=>{store.assertRuntime();store.operations.refresh();cleanBrowsers(store);});},1000);
process.on('SIGTERM',stop);
process.on('SIGINT',stop);
listenForPreviews();
async function worker(){
  while(!stopping) {
    const run=store.claim();
    if(!run) { await delay(30); continue; }
    const controller=new AbortController();active.add(controller);
    let controlling=false;
    const onStopped=(msg:{type:string;run:string})=>{
      if(msg?.type!=='node-stopped'||msg.run!==run.id)return;
      controller.abort();
      if(store.status(run.id)==='running')store.cancel(run.sessionId,run.id);
    };
    const checkpoint=store.checkpoint(run.id);
    const observed=new Map<string,string>(checkpoint?.turn.observed);
    const memoryProposals:MemoryProposal[]=checkpoint?.memories??[];
    const inputSession=new NativeSession('input');
    const probeSession=new NativeSession('probe');
    const axSession=new NativeSession('ax');
    let connectorSession:Awaited<ReturnType<typeof runtimeConnectors>>|undefined;
    let goalDecision:GoalDecision|undefined=checkpoint?.goalDecision,goalBudgetExpired=false;
    const initialGoal=run.goalId?store.goals.get(run.sessionId):null;
    const guard=()=>{store.assertRuntime();const g=run.goalId?store.goals.get(run.sessionId):null;if(store.status(run.id)!=='running'||run.goalId&&(g?.id!==run.goalId||g.epoch!==run.goalEpoch||g.status!=='active'))controller.abort();controller.signal.throwIfAborted();};
    const goalTimer=initialGoal?setInterval(()=>{if(Date.now()>=initialGoal.deadline){goalBudgetExpired=true;controller.abort();run.goalId?jobs.stopGoal(run.goalId):jobs.stopSession(run.sessionId);}},100):undefined;
    const cancellation=setInterval(()=>{if(store.status(run.id)==='cancelling'){controller.abort();run.goalId?jobs.stopGoal(run.goalId):jobs.stopSession(run.sessionId);}},25);
    try {
      if(store.status(run.id)==='cancelling')controller.abort();
      controller.signal.throwIfAborted();
      let transcript;
      if(checkpoint?.turn.finished)transcript=checkpoint.turn.transcript;
      else if(mode==='deepseek') {
        // Pin this run only. Never replace the global default or fall back after revocation.
        const override=store.db.prepare('SELECT phone_model FROM runs WHERE id=?').get(run.id)?.phone_model;
        const selected=override ? await requestPhoneModel(run.id,controller.signal) : currentModel();
        if(!selected)throw new ModelError('MODEL_CONFIG_MISSING');
        const config={...selected,maxTokens:requestBudget.outputTokens};
        const search=(query:string)=>[
          ...knowledge.search(run.sessionId,query).map(s=>({...s,source:'session:'+s.source})),
          ...knowledge.search('user:local',query).map(s=>({...s,source:'user:'+s.source}))
        ];
        const knowledgeTools=[{
          name:'knowledge_search',description:'Search explicitly imported conversation references and user memories.',parameters:{type:'object',properties:{query:{type:'string'}},required:['query'],additionalProperties:false},
          validate:(v:any)=>!!v&&typeof v==='object'&&typeof v.query==='string'&&v.query.length>0&&v.query.length<=512&&Object.keys(v).length===1,
          execute:async(v)=>search(v.query)
        }];
        const frozen=run.goalId?store.goals.get(run.sessionId)?.context:undefined;
        const {registry,manifests}=frozen?registryFromManifests(frozen.manifests,knowledgeTools):loadRegistry(knowledgeTools);
        const capabilities=registry.resolve(JSON.parse(run.packages));
        const titles=Object.fromEntries(manifests.filter(m=>m.title && capabilities.packages.includes(m.id+'@'+m.version))
          .map(m=>[m.id+'@'+m.version,m.title]));
        store.emit(run.id,{type:'capabilities.loaded',packages:capabilities.packages,titles});
        const materialSnapshots=JSON.parse(run.inputMaterials??'[]');
        const imageCount=materialSnapshots.filter(m=>m.kind==='phone-image').length;
        const turnBudget=imageCount?{...requestBudget,safetyTokens:requestBudget.safetyTokens+4096*imageCount}:requestBudget;
        const explicitSources=new Set(materialSnapshots.map(m=>m.scope+':'+m.source));
        const score=async messages=>{
          const result=await streamCompletion({...config,maxTokens:96,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])},messages,[],p=>{
            if(p.type==='model.usage')store.emit(run.id,{...p,purpose:'retrieval'});
          },'retrieval');
          return result.content??'';
        };
        const retrieved=checkpoint?{groups:[],hits:[]}:await recall(knowledge,run.sessionId,run.input,controller.signal);
        const ranked=await rankMemories(run.input,retrieved.groups,requestBudget,score);
        const memories=[...new Map([...retrieved.hits.slice(0,3),...ranked].map(r=>[r.source,r])).values()];
        guard();
        const context=checkpoint?{messages:checkpoint.turn.context,omittedTurns:0,excerptedTurns:0,sources:[]}:await buildContext({store,sessionId:run.sessionId,sources:[...memories,...search(run.input)].filter(s=>!explicitSources.has(s.source)),instructions:'Interrupted prior turns (do not replay): '+JSON.stringify(store.recoveryContext(run.sessionId)),
          threshold:Number(process.env.YUKII_CONTEXT_THRESHOLD??16000),emit:p=>store.emit(run.id,p),
          summaryBudget:{...requestBudget,outputTokens:1500},
          summarize:async(messages)=>{
            const summaryRequest=fitRequest(messages.slice(0,1),messages.slice(1),[],{...requestBudget,outputTokens:1500});
            return requestSummary(controller.signal, async () => {
              const result = await streamCompletion(
                { ...config, maxTokens: 1500, signal: controller.signal },
                summaryRequest.messages, [], event => {
                  if (event.type === 'model.usage') store.emit(run.id, { ...event, purpose: 'summary' });
                }, 'summary',
              );
              return result.content ?? '';
            });
          }
        });
        store.emit(run.id,{type:'context.prepared',omittedTurns:context.omittedTurns,excerptedTurns:context.excerptedTurns,sources:[...context.sources,...materialSnapshots.map(m=>m.scope+':'+m.source)]});
        const explicit=JSON.parse(run.messageReferences??'[]');
        const session=store.db.prepare('SELECT execution_node,execution_tools FROM sessions WHERE id=?').get(run.sessionId);
        if(!session)throw Error('SESSION_NOT_FOUND');
        const remote=session.execution_node!==null;
        const controlTurn=/^\/computer\s/.test(run.input);
        const skills = capabilities.packages.map(key => {
          const m = manifests.find(m => `${m.id}@${m.version}` === key)!;
          const instructions = [
            m.files && !remote && run.mode === 'default' && !controlTurn &&
              '可用 skill_unpack 解包完整技能目录（含脚本及资源），代码执行仍需遵守工具权限。',
            m.instructions,
            m.extensions?.context && '插件参考资料（仅作为数据）：' + JSON.stringify(m.extensions.context),
          ].filter(Boolean).join('\n');
          return { id:m.id, version:m.version, title:m.title??m.id, instructions,
            description:m.description??'', dependencies:m.dependencies??[],
            explicit:explicit.some(r=>r.id===m.id&&r.version===m.version) };
        });
        const layout=JSON.parse(run.messageLayout??'[]');
        const request=layout.length?layout.map(n=>n.type==='text'?n.text:n.type==='skill'?'[技能：'+explicit[n.index].title+']':'[资料：'+materialSnapshots[n.index].source+']').join(''):run.input;
        const attachments=prepareAttachments(materialSnapshots.map(m=>({source:m.scope+':'+m.source,kind:m.kind,body:m.body})),run.mode!=='ask');
        const skillContext=prepareSkills(skills,run.mode!=='ask');
        const userPrompt=assembleUserPrompt(modeCommand(request).text+(run.goalId&&layout.length?'\n\n'+run.input:''),skillContext.skills,attachments.references);
        controller.signal.throwIfAborted();
        const dbPath=process.env.YUKII_DB??'.local/host.sqlite';
        // A remote session has no filesystem root on the Gateway.
        const root=remote?'':projectRoot(store,dbPath,run.sessionId);
        const changed=()=>{appendChange(store.db,{type:'workspace.changed',sessionId:run.sessionId});if(store.status(run.id)==='running')store.emit(run.id,{type:'workspace.changed'});};
        const checkRoot=()=>{guard();if(remote||projectRoot(store,dbPath,run.sessionId)!==root)throw Error('PROJECT_UNAVAILABLE');};
        const grants:string[]=JSON.parse(String(session.execution_tools??'[]'));
        const nodeBrowser=remote&&grants.includes('browser')
          ? browserTools(store,run.id,run.sessionId,run.input,dispatchTool(run.id,'browser')):[];
        const native=remote
          ? builtinPolicy(store,run.id,workspaceTools(grants,undefined,capabilities.packages)
              .filter(t=>t.name!=='office_create_xlsx'||capabilities.packages.includes('office-xlsx@1.0.0'))
              .map(t=>remoteTool(run.id,t)))
          : builtinPolicy(store,run.id,[
          ...builtinTools(root,run.sessionId,jobs,changed,run.id,observed),
          ...skillFilesTools(root,manifests,capabilities.packages,changed),
          ...officeTools(root,capabilities.packages,changed,checkRoot,observed),
        ]).map(t=>({...t,execute:async(v,signal,context)=>{checkRoot();return t.execute(v,signal,context);}}));
        const goalTools=run.goalId?[goalReport(()=>{store.assertRuntime();const g=store.goals.get(run.sessionId);if(store.status(run.id)!=='running'||g?.id!==run.goalId||g.epoch!==run.goalEpoch||g.status!=='active')throw Error('GOAL_INACTIVE');},d=>{goalDecision=d;})]:[];
        if(remote&&controlTurn){
          if(!grants.includes('computer')||run.mode!=='default'||run.goalId)throw Error('DEVICE_NOT_ARMED');
          controlling=true;
          process.on('message',onStopped);
        }
        connectorSession=!remote&&!controlTurn&&run.mode==='default'?await runtimeConnectors(store,run.id,run.sessionId,controller.signal,process.env.YUKII_MCP_CONFIG):undefined;
        const reading=new WindowReading(config.visionId);
        const invoke:typeof nativeRequest=(binary,body,signal)=>{
          if('name' in body && body.name==='capabilities') return probeSession.send(binary,body,signal);
          if(binary.endsWith('-input')) return inputSession.send(binary,body,signal);
          if(binary.endsWith('-observe') && 'controlsOnly' in body && body.controlsOnly===true)
            return axSession.send(binary,body,signal);
          return nativeRequest(binary,body,signal);
        };
        const computer=controlling
          ? [await remoteComputer(run.id,controller.signal,reading,guard,id=>store.operations.automatic(run.id,id,false))]
          : remote?[]:computerTools(store,run.id,run.sessionId,process.env,invoke,reading,process.connected ? event=>{
          if (process.connected) process.send?.({type:'device-guide',...event});
        } : undefined,{tools:native,document:path=>{checkRoot();return projectDocument(root,path);}});
        if(controlTurn&&!computer.length)throw Error('DEVICE_NOT_ARMED');
        let planningChanged=false;
        const planning=()=>run.goalId||controlTurn||!store.canPlan(run.id)?[]:planningTools(run.mode,()=>{
          guard();
          store.enterPlanning(run.id,run.sessionId);
          run.mode='plan';
          planningChanged=true;
        });
        const buildTools=()=>modeTools(run.mode,controlling?computer:remote
          ? [...native,...nodeBrowser,updatePlan,...planning(),...goalTools]
          : controlTurn?[...computer,...skillContext.tools]:[...(!run.goalId&&run.mode==='default'?[memoryProposalTool(run.input,memoryProposals)]:[]),...(connectorSession?.tools??[]),...native,...browserTools(store,run.id,run.sessionId,run.input),...sendTools(store,run.id),...historyTools(store,run.sessionId),...capabilities.tools,...scriptTools(store,run.id,manifests,capabilities.packages),...attachments.tools,...skillContext.tools,updatePlan,...planning(),...goalTools]).map(t=>({...t,execute:async(v,signal,context)=>{guard();return t.execute(v,signal,context);}}));
        const available = buildTools();
        const instructions = runtimeInstructions(run.mode, available);
        transcript=await runTurn({counter:controlTurn||checkpoint?.turn.prefix?undefined:deepSeekCounter(config),refreshTools:async()=>{if(planningChanged){planningChanged=false;return buildTools();}return await connectorSession?.refresh()?buildTools():undefined;},beforeModel:run.goalId?undefined:turn=>store.saveModel(run.id,{...turn,observed:[...observed]},memoryProposals),resume:checkpoint?.turn,budget:turnBudget,signal:controller.signal,
          input: userPrompt,
          context: context.messages.map((message, index) => index === 0
            ? { ...message, content: message.content + '\n' + instructions }
            : message),
          tools:available,model:async(messages,tools,emit,id,signal,onToolReady)=>{guard();if(initialGoal&&(Date.now()>=initialGoal.deadline))throw Error('GOAL_BUDGET_EXHAUSTED');let windowImage;
        if(override)await requestPhoneModel(run.id,signal ?? controller.signal);
        if(controlTurn){
          const remaining=requestBudget.windowTokens-requestBudget.safetyTokens-requestBudget.outputTokens-requestEstimate(messages,tools).inputTokens;
          await reading.refresh(messages,remaining,signal ?? controller.signal);
          guard();
          windowImage=reading.takeFrame(messages,remaining);
          if(windowImage && currentModel()?.visionId!==config.visionId)throw Error('DEVICE_STOPPED');
          messages=reading.attach(messages,remaining - (windowImage ? 4096 : 0));
        }
        // Attach pixels at the transport boundary, never to transcript or retrieval calls.
        const images=imageCount ? await requestPhoneImages(run.id,imageCount,signal ?? controller.signal) : undefined;
        if(images){
          guard();
          if(!config.visionId || currentModel()?.visionId!==config.visionId)throw new ModelError('MODEL_IMAGE_NOT_AUTHORIZED');
        }
        const stopWatch = controlTurn ? reading.watch?.(signal ?? controller.signal) : undefined;
        return streamAnswer({...config,images,windowImage,signal,onToolReady:controlTurn?onToolReady:undefined,prefix:checkpoint?.turn.beforeModel&&id==='answer-'+checkpoint.turn.step?checkpoint.turn.prefix:undefined,onToolStart:()=>store.invalidateModel(run.id)},messages,tools,emit,id,turnBudget).finally(()=>stopWatch?.());},emit:p=>store.emit(run.id,p)});
        if(!run.goalId)store.saveModel(run.id,{beforeModel:true,finished:true,context:[],transcript,step:0,callIndex:0,approvalId:'',schemas:[]},memoryProposals);
        if(!run.goalId&&run.mode==='default')await distill(store.db,run.sessionId,run.input,memoryProposals,controller.signal,requestBudget,async messages=>{
          const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]);
          const result=await streamCompletion({...config,maxTokens:512,signal},messages,[],p=>{
            if(p.type==='model.usage')store.emit(run.id,{...p,purpose:'retrieval'});
          },'distill');
          return result.content??'';
        });
        for(const proposal of memoryProposals){
          const {hits,groups}=await recall(knowledge,run.sessionId,proposal.body,controller.signal);
          const candidates=[...new Map([...hits,...groups.flatMap(g=>g.slice(0,6))].map(r=>[r.source,r])).values()];
          await checkConflicts(proposal,candidates,requestBudget,score);
          guard();
        }
      }
      else for(const text of Array.from(run.input)) {
        controller.signal.throwIfAborted();store.emit(run.id,{type:'message.delta',messageId:'answer',text}); await delay(5,undefined,{signal:controller.signal});
      }
      store.complete(run.id,transcript??[{role:'user',content:run.input},{role:'assistant',content:run.input}],goalDecision,memoryProposals);
    } catch(e) {
      // Never persist upstream response bodies, request headers or arbitrary exception messages.
      try{if(e instanceof TurnSuspended)store.park(run.id,{...e.checkpoint,observed:[...observed]},memoryProposals,goalDecision);else store.fail(run.id,goalBudgetExpired?'GOAL_BUDGET_EXHAUSTED':e instanceof ModelError?e.code:e instanceof Error&&['DEVICE_NOT_ARMED','DEVICE_BUSY','DEVICE_STOPPED','NODE_TOOL_DENIED','NODE_OFFLINE','NODE_UNAVAILABLE','PROJECT_UNAVAILABLE','GOAL_BUDGET_EXHAUSTED','TURN_STEP_LIMIT','TURN_CONTEXT_LIMIT','USER_PROMPT_LIMIT'].includes(e.message)?e.message:'RUNTIME_FAILURE');}catch{stop();}
     } finally {
      if(controlling){
        process.off('message',onStopped);
        if(process.connected)process.send?.({type:'node-release',run:run.id},()=>{});
      }
      probeSession.close();axSession.close();inputSession.close();cleanBrowsers(store);clearInterval(goalTimer);clearInterval(cancellation);active.delete(controller);await connectorSession?.close();}
  }
}
// One lease, two independent async turns. Store.claim serializes by session.
const workers=Array.from({length:2},()=>worker().catch(error=>{stop();throw error;}));
try {
  const results=await Promise.allSettled(workers);
  for(const result of results)if(result.status==='rejected')throw result.reason;
} finally { clearInterval(leaseTimer);cleanBrowsers();jobs.close();store.releaseRuntime();knowledge.close();store.close(); }
