import type {ChatMessage} from '../../contracts/src/index.ts';
/** Reference data for a summarizer, never a replacement transcript for tool execution. */
export function summaryTurn(messages:ChatMessage[],turnIndex:number,maxChars=20000){
 if(!Number.isSafeInteger(maxChars)||maxChars<2000)throw Error('INVALID_SUMMARY_INPUT_BUDGET');
 const originalChars=JSON.stringify(messages).length;
 const complete={turnIndex,originalChars,truncated:false,messages};
 if(JSON.stringify(complete).length<=maxChars)return complete;
 const clip=(value:string|null,limit:number)=>value===null?null:value.length<=limit?value:value.slice(0,Math.floor(limit/2))+`\n[${value.length-limit} middle characters omitted; consult original history]\n`+value.slice(-Math.ceil(limit/2));
 const entries=messages.map((m,index)=>({index,role:m.role,content:clip(m.content,1200),...(m.tool_call_id?{tool_call_id:m.tool_call_id}:{}),...(m.tool_calls?{tool_calls:m.tool_calls.slice(0,8).map(c=>({id:c.id,name:c.function.name,argumentsPreview:clip(c.function.arguments,240)})),omittedToolCalls:Math.max(0,m.tool_calls.length-8)}:{})}));
 // Prefer the latest resolution, user requests, and failures over verbose successful tool output.
 const lastAssistant=messages.findLastIndex(m=>m.role==='assistant');
 const priorities=[lastAssistant,...entries.filter(m=>m.role==='user').map(m=>m.index).reverse(),...entries.filter(m=>m.role==='tool'&&/error|failed|denied|not_found/i.test(messages[m.index].content??'')).map(m=>m.index),...entries.map(m=>m.index).reverse()];
 const selected=new Set<number>();
 const result=()=>({turnIndex,originalChars,truncated:true,omittedMessages:messages.length-selected.size,notice:'Incomplete historical excerpts. Missing text is unknown, not proof of completion. Use conversation_search/read on the original history for details.',messages:entries.filter(m=>selected.has(m.index))});
 for(const index of priorities){if(index<0||selected.has(index))continue;selected.add(index);if(JSON.stringify(result()).length>maxChars)selected.delete(index);}
 return result();
}
