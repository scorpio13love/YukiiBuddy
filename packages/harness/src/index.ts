import {fitCounted,type CounterFactory,measurePrefix,type RequestBudget} from '../../context/src/request-budget.ts';
import type { ChatMessage, Payload, ToolCall } from '../../contracts/src/index.ts';
export type TurnCheckpoint={finished?:boolean;prefix?:string;beforeModel?:boolean;observed?:[string,string][];context:ChatMessage[];transcript:ChatMessage[];step:number;callIndex:number;approvalId:string;schemas:{name:string;description:string;parameters:Record<string,unknown>}[]};
export class ApprovalPending extends Error {approvalId:string;constructor(id:string){super('APPROVAL_PENDING');this.approvalId=id;}}
export class TurnSuspended extends Error {checkpoint:TurnCheckpoint;constructor(checkpoint:TurnCheckpoint){super('TURN_SUSPENDED');this.checkpoint=checkpoint;}}
export class ToolError extends Error { code:string; constructor(code:string){super(code);this.code=code;} }
export type Tool = { exclusive?:boolean; finish?:(value:any,args:any)=>string; dispatchOnFinish?:boolean; defaultTimeoutMs?:(args:any)=>number|undefined; renderBlock?:(value:unknown)=>{title:string;lines:string[]}|undefined; name:string; description:string; parameters:Record<string,unknown>; validate:(value:unknown)=>boolean; authorize?:(value:any,signal:AbortSignal,context:{callId:string;approvalId?:string})=>Promise<void>; execute:(value:any,signal:AbortSignal,context?:{callId:string;approvalId?:string})=>Promise<unknown> };
export type Model = (messages:ChatMessage[],tools:Tool[],emit:(p:Payload)=>void,messageId:string,signal?:AbortSignal,onToolReady?:(call:ToolCall)=>void)=>Promise<ChatMessage>;
/** Stop waiting even when a provider ignores cancellation; suppress its late events. */
export async function abortable<T>(operation:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
  signal?.throwIfAborted();let onAbort:()=>void=()=>{};
  try{return await Promise.race([Promise.resolve().then(()=>{signal?.throwIfAborted();return operation();}),new Promise<never>((_,reject)=>{onAbort=()=>reject(new Error('TURN_CANCELLED'));signal?.addEventListener('abort',onAbort,{once:true});})]);}
  finally{signal?.removeEventListener('abort',onAbort);}
}
// Project only the latest receipt. 不改变原始事件、检查点、历史消息或工具权限。
function withGoalBudget(transcript: ChatMessage[], remaining: number): ChatMessage[] {
  const last = transcript.at(-1);
  if (remaining < 2 || remaining > 3 || last?.role !== 'tool' || !last.content) return transcript;
  const answer = transcript.findLast(message => message.role === 'assistant');
  const receipt = JSON.parse(last.content);
  const reported = answer?.tool_calls?.some(call =>
    call.id === last.tool_call_id && call.function.name === 'goal_report');
  if (reported && receipt.ok) return transcript;

  const turnBudget = remaining === 3
    ? '本轮含当前还可调用模型三次。为 goal_report 和最终答复预留两次。未完成可用 continue 交接进度。'
    : '本轮含当前只剩两次模型调用。现在用 goal_report 交接，最后一次用于答复。已完成选 complete；仍能自主推进选 continue，摘要须让下一轮仅凭摘要就能接续，保留已完成范围、累计值、下一页游标原值和待办；缺必要信息或权限选 blocked。';
  return [...transcript.slice(0, -1), { ...last, content: JSON.stringify({ ...receipt, turnBudget }) }];
}

// Count model decisions, not individual tool calls or tokens. Resume keeps the original step.
export const DEFAULT_MAX_MODEL_CALLS = 128;

/** The same loop runs regardless of which office capability is installed. */
export async function runTurn(options:{input:string;context:ChatMessage[];tools:Tool[];refreshTools?:()=>Promise<Tool[]|undefined>;model:Model;emit:(p:Payload)=>void;maxSteps?:number;toolTimeoutMs?:number;budget?:RequestBudget;counter?:CounterFactory;beforeModel?:(checkpoint:TurnCheckpoint)=>void;resume?:TurnCheckpoint;signal?:AbortSignal}):Promise<ChatMessage[]> {
  const transcript:ChatMessage[]=options.resume?structuredClone(options.resume.transcript):[{role:'user',content:options.input}];
  const context=options.resume?.context??options.context;
  let counter=options.counter;
  let offered=options.tools, tools=new Map(offered.map(t=>[t.name,t]));
  if(tools.size!==options.tools.length) throw new Error('DUPLICATE_TOOL');
  let prefix:ReturnType<typeof measurePrefix>;
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_MODEL_CALLS;
  for(let step=options.resume?.step??0;step<maxSteps;step++) {
    options.signal?.throwIfAborted();
    const restoring=!!options.resume&&!options.resume.beforeModel&&step===options.resume.step;
    let answer:ChatMessage;
    // An opt-in native tool may overlap the trailing SSE usage and DONE frames.
    // Keep its receipt even when the stream breaks. Never dispatch it twice.
    let early: {call: ToolCall; receipt: ReturnType<typeof execute>} | undefined;
    const dispatch = (call: ToolCall) => {
      const tool = tools.get(call.function.name);
      if (early || !tool?.dispatchOnFinish || !call.id || options.signal?.aborted) return;
      try { if (!tool.validate(JSON.parse(call.function.arguments))) return; } catch { return; }
      options.emit({type:'tool.start',callId:call.id,name:call.function.name});
      const receipt = execute(call,tools,options.toolTimeoutMs,options.signal);
      early = {call,receipt};
      void receipt.catch(() => {}); // awaited below even if the model rejects
    };
    if(restoring){answer=transcript.findLast(m=>m.role==='assistant')!;if(!answer?.tool_calls?.[options.resume!.callIndex])throw Error('INVALID_CHECKPOINT');}
    else{
      const refreshed=await options.refreshTools?.()
      if(refreshed){
        offered=refreshed
        tools=new Map(offered.map(t=>[t.name,t]))
        if(tools.size!==offered.length)throw Error('DUPLICATE_TOOL')
        prefix=undefined
      }
      const current = tools.has('goal_report') ? withGoalBudget(transcript, maxSteps - step) : transcript;
      const request=await fitCounted(context,current,offered,options.budget,prefix,counter,options.signal);
      options.signal?.throwIfAborted();
      options.emit({type:'context.budget',...request.diagnostic});
      options.beforeModel?.({beforeModel:true,context,transcript,step,callIndex:0,approvalId:'',schemas:[]});
      let accepting=true,usage:number|undefined,continuation=false;
      prefix=undefined;
      try {
        answer=await abortable(()=>options.model(request.messages,offered,p=>{
          if(!accepting||options.signal?.aborted)return;
          if(p.type==='context.budget')continuation=true;
          if(p.type==='model.usage'&&(!p.purpose||p.purpose==='answer'))usage=p.promptTokens;
          options.emit(p);
        },`answer-${step}`,options.signal,call=>{if(accepting)dispatch(call);}),options.signal).finally(()=>{accepting=false;});
        if (early && (answer.tool_calls?.length !== 1 || JSON.stringify(answer.tool_calls[0]) !== JSON.stringify(early.call)))
          throw new Error('INVALID_TOOL_CALLS');
      } catch (error) {
        if (early && !options.signal?.aborted) {
          const result = await early.receipt;
          options.signal?.throwIfAborted();
          options.emit({type:'tool.result',callId:early.call.id,name:early.call.function.name,result:JSON.stringify(result),isError:!result.ok});
        }
        throw error;
      }
      options.signal?.throwIfAborted();
      if(!continuation&&usage!==undefined&&request.diagnostic.method==='deepseek-v4.1-flash-chat'&&usage!==request.diagnostic.inputTokens)counter=undefined;
      if(answer.tool_calls?.length&&!continuation&&usage!==undefined)prefix=measurePrefix(request.messages,offered,usage);
      if(answer.role!=='assistant')throw Error('INVALID_MODEL_MESSAGE');transcript.push(answer);
    }
    if(!answer.tool_calls?.length) return transcript;
    if(answer.tool_calls.length>32 || new Set(answer.tool_calls.map(c=>c.id)).size!==answer.tool_calls.length) throw new Error('INVALID_TOOL_CALLS');
    const mixed=answer.tool_calls.length>1&&answer.tool_calls.some(c=>tools.get(c.function.name)?.exclusive);
    for(let index=restoring?options.resume!.callIndex:0;index<answer.tool_calls.length;index++) {
      const call=answer.tool_calls[index],pending=restoring&&index===options.resume!.callIndex;
      options.signal?.throwIfAborted();
      if(!pending&&!early)options.emit({type:'tool.start',callId:call.id,name:call.function.name});
      let result;
      try{
        const prior=options.resume?.schemas.find(t=>t.name===call.function.name),current=tools.get(call.function.name);
        const changed=restoring&&(!prior||!current||JSON.stringify(prior)!==JSON.stringify({name:current.name,description:current.description,parameters:current.parameters}));
        result=mixed?{ok:false,error:{code:"CALL_TOOL_ALONE"}}:early?await early.receipt:changed?{ok:false,error:{code:'TOOL_DEFINITION_CHANGED'}}:await execute(call,tools,options.toolTimeoutMs,options.signal,pending?options.resume!.approvalId:undefined);
      }catch(e){if(e instanceof ApprovalPending)throw new TurnSuspended({context:structuredClone(context),transcript:structuredClone(transcript),step,callIndex:index,approvalId:e.approvalId,schemas:offered.map(t=>({name:t.name,description:t.description,parameters:t.parameters}))});throw e;}

      options.signal?.throwIfAborted();
      const content=JSON.stringify(result);
      transcript.push({role:'tool',tool_call_id:call.id,content});
      const block=result.ok?tools.get(call.function.name)?.renderBlock?.(result.value):undefined;
      options.emit({type:'tool.result',...(block?{block}:{}),callId:call.id,name:call.function.name,result:content,isError:!result.ok});
      const finish=tools.get(call.function.name)?.finish;
      if(result.ok && finish && answer.tool_calls.length===1){
        const text=finish(result.value,JSON.parse(call.function.arguments));
        transcript.push({role:'assistant',content:text});
        options.emit({type:'message.delta',messageId:'final-'+step,text});
        return transcript;
      }
    }
  }
  throw new Error('TURN_STEP_LIMIT');
}
async function execute(call:ToolCall,tools:Map<string,Tool>,timeout:number|undefined,signal?:AbortSignal,approvalId?:string) {
  const tool=tools.get(call.function.name);
  if(!tool) return {ok:false,error:{code:'TOOL_NOT_FOUND'}};
  let args:unknown;
  try {args=JSON.parse(call.function.arguments);} catch {return {ok:false,error:{code:'TOOL_INVALID_JSON'}};}
  try {if(!tool.validate(args)) return {ok:false,error:{code:'TOOL_INVALID_ARGUMENTS'}};} catch {return {ok:false,error:{code:'TOOL_INVALID_ARGUMENTS'}};}
  if(tool.authorize){try{await abortable(()=>tool.authorize!(args,signal??new AbortController().signal,{callId:call.id,approvalId}),signal);}catch(e){if(e instanceof ApprovalPending)throw e;return {ok:false,error:{code:e instanceof ToolError?e.code:'TOOL_APPROVAL_FAILED'}};}}
  signal?.throwIfAborted();
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  const cancel=()=>controller.abort();signal?.addEventListener('abort',cancel,{once:true});
  try {
    const value=await abortable(()=>Promise.race([Promise.resolve().then(()=>tool.execute(args,controller.signal,{callId:call.id})),new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error('TIMEOUT'));},timeout ?? tool.defaultTimeoutMs?.(args) ?? 10000);})]),signal);
    const encoded=JSON.stringify(value??null);
    if(encoded.length>32768) return {ok:false,error:{code:'TOOL_OUTPUT_LIMIT'}};
    return {ok:true,value:value??null};
  } catch(e) {return {ok:false,error:{code:controller.signal.aborted?'TOOL_TIMEOUT':e instanceof ToolError?e.code:'TOOL_EXECUTION_FAILED'}};}
  finally {clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
