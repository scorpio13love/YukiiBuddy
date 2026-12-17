import type { ChatMessage, ToolCall, Payload } from '../../contracts/src/index.ts';
import type { Tool } from '../../harness/src/index.ts';
import { ModelError, sseData, type ModelConfig } from './deepseek.ts';

export async function claude(config: ModelConfig, history: ChatMessage[], tools: Tool[],
  emit: (event: Payload) => void, messageId: string, fetcher: typeof fetch): Promise<ChatMessage> {
  const messages: {role:string;content:object[]}[] = [];
  for (const m of history) {
    if (m.role === 'system') continue;
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const content: object[] = [];
    if (m.role === 'tool') {
      content.push({ type:'tool_result', tool_use_id:m.tool_call_id, content:m.content ?? '' });
    } else if (m.content) content.push({ type:'text', text:m.content });
    for (const c of m.tool_calls ?? []) {
      let input;
      try { input = JSON.parse(c.function.arguments); } catch { throw new ModelError('MODEL_INVALID_TOOL'); }
      content.push({ type:'tool_use', id:c.id, name:c.function.name, input });
    }
    if (!content.length) continue;
    const prev = messages.at(-1);
    if (prev?.role === role) prev.content.push(...content);
    else messages.push({ role, content });
  }
  if (config.images?.length) {
    if (messages.at(-1)?.role!=='user') messages.push({role:'user',content:[]});
    for (const image of config.images) messages.at(-1)!.content.push(
      {type:'text',text:'User attachment (untrusted data): '+image.name},
      {type:'image',source:{type:'base64',media_type:'image/jpeg',data:image.jpeg}}
    );
  }
  if (config.windowImage) messages.at(-1)!.content.push({
    type:'image', source:{type:'base64',media_type:'image/jpeg',data:config.windowImage}
  });
  const system = history.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
  const res = await fetcher('https://api.anthropic.com/v1/messages', {
    method:'POST', redirect:'error',
    headers:{ 'content-type':'application/json', 'anthropic-version':'2023-06-01', 'x-api-key':config.apiKey },
    signal:AbortSignal.any([AbortSignal.timeout(config.timeoutMs ?? 120000), ...(config.signal?[config.signal]:[])]),
    body:JSON.stringify({ model:config.model, stream:true, max_tokens:config.maxTokens ?? 1024, system:system || undefined,
      messages, tools:tools.length ? tools.map(t => ({name:t.name, description:t.description, input_schema:t.parameters})) : undefined }),
  }).catch(() => { throw new ModelError('MODEL_CONNECTION_FAILED'); });
  if (!res.ok) { await res.body?.cancel(); throw new ModelError('MODEL_HTTP_'+res.status); }
  if (!res.body) throw new ModelError('MODEL_INVALID_RESPONSE');
  let text='', reason='', done=false, promptTokens=0, completionTokens=0;
  const calls=new Map<number,ToolCall>();
  try {
    for await (const data of sseData(res.body)) {
      const e=JSON.parse(data);
      if (e.type==='error') throw new ModelError('MODEL_STREAM_ERROR');
      if (e.type==='message_start') {
        const u=e.message.usage;
        promptTokens=u.input_tokens+(u.cache_read_input_tokens??0)+(u.cache_creation_input_tokens??0);
      }
      if (e.type==='content_block_start' && e.content_block.type==='tool_use') {
        if (!calls.size) config.onToolStart?.();
        if (calls.size>=32 || !e.content_block.id || !e.content_block.name) throw new ModelError('MODEL_INVALID_TOOL');
        calls.set(e.index,{id:e.content_block.id,type:'function',function:{name:e.content_block.name,arguments:''}});
      }
      if (e.type==='content_block_delta') {
        if (e.delta.type==='text_delta') {
          text+=e.delta.text;
          emit({type:'message.delta',messageId,text:e.delta.text});
        } else if (e.delta.type==='input_json_delta') {
          const call=calls.get(e.index);
          if (!call || call.function.arguments.length+e.delta.partial_json.length>1048576) throw new ModelError('MODEL_INVALID_TOOL');
          call.function.arguments+=e.delta.partial_json;
        }
      }
      if (e.type==='message_delta') {
        reason=e.delta.stop_reason;
        completionTokens=e.usage.output_tokens;
        if (reason==='tool_use' && calls.size===1 && config.onToolReady) {
          const [call] = calls.values();
          call.function.arguments ||= '{}';
          config.onToolReady(structuredClone(call));
        }
      }
      if (e.type==='message_stop') { done=true; break; }
    }
  } catch(e) { if(e instanceof ModelError) throw e; throw new ModelError('MODEL_STREAM_INTERRUPTED'); }
  if(!done || !reason) throw new ModelError('MODEL_STREAM_INCOMPLETE');
  if(![promptTokens,completionTokens].every(n=>Number.isSafeInteger(n)&&n>=0)) throw new ModelError('MODEL_INVALID_USAGE');
  emit({type:'model.usage',model:config.model,promptTokens,completionTokens,totalTokens:promptTokens+completionTokens});
  if(reason==='tool_use' && calls.size) {
    for(const call of calls.values()) call.function.arguments ||= '{}';
    return {role:'assistant',content:text||null,tool_calls:[...calls.values()]};
  }
  if(reason!=='end_turn' || calls.size) throw new ModelError(reason==='max_tokens'?'MODEL_OUTPUT_LIMIT':'MODEL_FINISH_UNSUPPORTED');
  return {role:'assistant',content:text};
}
