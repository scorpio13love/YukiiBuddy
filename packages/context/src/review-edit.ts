import {currentModel} from '../../models/src/selection.ts';
import type {KnowledgeStore} from './index.ts';
import {conflictKey,type MemoryProposal} from './memory-candidates.ts';
import {checkConflicts} from './semantic.ts';
import {recall} from './vector.ts';
import {streamCompletion} from '../../models/src/deepseek.ts';
import {budgetFromEnv} from './request-budget.ts';

export async function reviewEdit(k:KnowledgeStore,sid:string,body:string,previous?:{source:string;body:string;kind:string}){
 const signal=AbortSignal.timeout(15000);
 const proposal:MemoryProposal={body,source:'',evidence:''};
 let tokens=0;
 const warnings:string[]=[];
 try{
  const {hits,groups}=await recall(k,sid,body,signal);
  const records=[...new Map([...(previous?[previous]:[]),...hits,...groups.flatMap(g=>g.slice(0,6))].map(r=>[r.source,r])).values()];
  if(!records.length)return {warnings,reviewed:true,tokens,conflicts:[]};
  const config=currentModel();
  if(config)await checkConflicts(proposal,records,budgetFromEnv(process.env),async messages=>{
   const result=await streamCompletion({...config,signal,maxTokens:96},
    messages,[],p=>{if(p.type==='model.usage')tokens+=p.totalTokens;},'review');
   return result.content??'';
  });
  for(const r of records){
   const i=r.source.indexOf(':');
   const key=conflictKey({scope:r.source.slice(0,i),source:r.source.slice(i+1),body:r.body});
   if(proposal.conflicts?.includes(key))warnings.push(r.source.slice(i+1)+' · '+r.body.slice(0,180));
  }
 }catch{/* Offline edits still receive the local duplicate and similarity checks. */}
 return {warnings,reviewed:proposal.conflicts!==undefined,tokens,conflicts:proposal.conflicts??[]};
}
