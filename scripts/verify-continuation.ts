import {streamAnswer,ModelError} from '../packages/models/src/deepseek.ts';
import {defaultBudget} from '../packages/context/src/request-budget.ts';
import assert from 'node:assert/strict';
let text='',tokens=0,segments=0;
try{
 const result=await streamAnswer({baseUrl:process.env.DEEPSEEK_BASE_URL??'https://api.deepseek.com',apiKey:process.env.DEEPSEEK_API_KEY!,model:process.env.DEEPSEEK_MODEL??'deepseek-flash'},
 [{role:'user',content:'请逐行列出从1到200的整数，每行写出对应的中文大写数字，不使用工具。每行格式为 1 壹，不要标题或代码块。'}],[],p=>{
 if(p.type==='message.delta')text+=p.text;
 if(p.type==='model.usage')tokens+=p.totalTokens;
 if(p.type==='context.budget')segments++;
 },'answer',defaultBudget);
 assert.ok(result.content===text);
 const lines=text.trim().split('\n');
 assert.ok(lines.length===200&&lines.every((line,i)=>Number(line.match(/^\s*(\d+)/)?.[1])===i+1));
 assert.ok(segments>0);
 console.log({lines:lines.length,segments:segments+1,tokens});
}catch(e){console.error(e instanceof ModelError?e.code:'CHECK_FAILED',{tokens,segments,lines:text.split('\n').length});process.exitCode=1;}
