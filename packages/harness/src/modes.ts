import {ToolError,type Tool} from './index.ts';
export type Mode='default'|'ask'|'plan';
export const isMode=(v:unknown):v is Mode=>['default','ask','plan'].includes(v as string);
export function modeCommand(input:string):{mode?:Mode;text:string}{
 const m=input.trim().match(/^\/(plan|ask)(?:\s+([\s\S]*))?$/i);
 if(!m)return {text:input};const tail=(m[2]??'').trim();return {mode:tail==='off'?'default':m[1].toLowerCase() as Mode,text:tail==='off'?'':tail};
}
const planReads=new Set(['submit_plan','request_user_input','office_read','read','glob','grep','knowledge_search','attachment_read','attachment_search','skill_read','conversation_search','conversation_read','job_list','job_output']);
export function modeAllows(mode:Mode,name:string){return mode==='default'||mode==='plan'&&planReads.has(name);}
/** Explicit policy allowlist: future plugins cannot silently gain execution in Plan/Ask. */
export function modeTools(mode:Mode,tools:Tool[]){return tools.filter(t=>modeAllows(mode,t.name)).map(t=>({...t,execute:async(v,signal,context)=>{if(!modeAllows(mode,t.name))throw new ToolError('MODE_TOOL_DENIED');return t.execute(v,signal,context);}}));}
export function modeInstructions(mode:Mode){return mode==='ask'?'当前模式：仅问答 Ask。只根据对话与已附带资料回答，不执行工具，不声称读取或修改本地文件。需要实际操作时说明可切换默认模式。':mode==='plan'?'当前模式：计划。仅用只读工具调查已有资料，禁止执行方案或更改项目。用户要求执行时仍须等待界面批准。可自行查明的信息先调查；只有影响交付且无法判断的决策才用 request_user_input 提问。方案成熟时单独调用 submit_plan 提交可独立执行的完整 Markdown 文档，按需要说明目标、约束、依据、做法、风险和验收标准。调整时保留未变的要求。普通讨论可直接回答。':'当前模式：默认。按用户请求使用实际工具完成工作。';}

// Parse only a complete, explicitly labelled plan. Clarifications stay plain chat.
export function parsePlan(text:string){
 if(!text||text.length>4096)return;
 const [heading,...lines]=text.trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
 const title=heading?.match(/^##\s*计划[：:]\s*(.+)$/)?.[1];
 if(!title||title.length>120||!lines.length||lines.length>12)return;
 const steps:string[]=[];
 for(const line of lines){
  const match=line.match(/^(\d+)[.、)]\s*(.+)$/);
  if(!match||Number(match[1])!==steps.length+1)return;
  steps.push(match[2]);
 }
 return {title,steps};
}

// The provider receives live schemas separately. 不把工具清单写入用户消息或历史记录。
export function runtimeInstructions(mode: Mode, tools: readonly Pick<Tool, 'name'>[]) {
  const rules = [modeInstructions(mode)];
  if (!tools.length) return rules[0];
  const names = new Set(tools.map(tool => tool.name));
  rules.push('以本次请求提供的工具为准，忽略历史工具清单。只报告实际执行结果。路径限当前工作目录，使用相对路径。');
  if (names.has('read') && names.has('glob')) {
    rules.push('read 支持项目相对路径和带空格的文件名，glob 可查找未知路径。');
  }
  if (names.has('computer') && names.has('write')) {
    rules.push('本地日期为 ' + new Date().toLocaleDateString('sv-SE') + '。桌面和文件工具共享当前项目。输入、保存和打开文档是不同的操作，仅报告已确认的结果。');
  }
  if (names.has('enter_plan_mode')) rules.push('用户希望先审阅方案，或实施前有重要取舍需要确认时，可主动用 enter_plan_mode 切换到只读规划。要求明确的执行任务直接做。');
  if (names.has('bash')) rules.push('Bash 可能需要确认。后台任务可轮询结果，启动成功不代表任务已完成。');
  if (mode === 'default' && names.has('update_plan')) {
    rules.push(
      '复杂任务建议用 update_plan 让用户看到你如何拆解目标、哪些成果已核实、哪些仍待处理。资料不全时可先列暂定步骤，随发现修订。简单任务可跳过。',
      '以原始依据核实交付内容。保持关键值与来源的对应关系，更正只替代受影响的部分。涉及计算时保留可复核的算式和单位，交叉检查明细与最终结果。' +
      '选择符合用户限制的核验方式。已有充分证据就停止；仍有疑点就明确说明，不把操作成功当作内容正确。'
    );
  }
  if (names.has('goal_report')) rules.push('只为解决尚未确认的问题调用工具，避免反复核验。每轮结束前必须调用 goal_report，缺少关键事实时说明需要用户补充什么。');
  return rules.join('\n');
}
