import {initChanges,appendChange} from '../../host/src/changes.ts';
import type { DatabaseSync } from 'node:sqlite';
import {loadRegistry} from '../../capabilities/src/loader.ts';

// Editorial presentation belongs to the service catalogue, not the chat client.
// These are bundled first-party releases. Remote publishing/distribution is a separate milestone.
export const editorial:Record<string,{title:string;category:string;audience:string;examples:string[];outcome:string}>={
 'list-cleanup':{title:'清单去重',category:'文本整理',audience:'整理报名、客户和物资清单的人',examples:['帮我去掉这份名单中的重复项，保留原顺序：\n小林\n小周\n小林'],outcome:'按行去掉空白和重复项，保留第一次出现的顺序，并统计重复行数。'},
 'office-docx':{title:'Word 文档',category:'办公协作',audience:'需要创建或修订Word 文档的人',examples:['帮我检查这份Word 文档中的段落。'],outcome:'创建Word 文档、查看段落或另存修改后的副本。'},
 'office-xlsx':{title:'Excel 表格',category:'办公协作',audience:'需要修订Excel 表格的人',examples:['帮我检查这份Excel 表格中的单元格。'],outcome:'创建 Excel 工作簿、查看单元格或另存修改后的副本。'},
 'office-pptx':{title:'PowerPoint 演示',category:'办公协作',audience:'需要创建或修订PowerPoint 演示的人',examples:['帮我检查这份PowerPoint 演示中的幻灯片文字。'],outcome:'创建PowerPoint 演示、查看幻灯片文字或另存修改后的副本。'},
 'office-workbench':{title:'日常办公',category:'办公协作',audience:'产品、运营与日常办公',examples:['帮我把这些零散想法整理成一份沟通提纲。','根据我提供的材料，梳理本周进展和待办。'],outcome:'在同一段对话中整理想法、查阅资料和继续追问。'},
 briefing:{title:'工作简报',category:'内容整理',audience:'需要同步进展、整理会议信息的人',examples:['把下面的会议记录整理成简报，区分结论、待确认问题和下一步。'],outcome:'得到一份条理清楚、可继续修改的文字简报。'},
 knowledge:{title:'资料查阅',category:'知识检索',audience:'希望基于已有资料回答问题的人',examples:['根据资料库中的内容回答我的问题，并标明来源。'],outcome:'从你保存的文字资料中查找信息，并在回答中给出来源。'}
};
export class Catalog {
 private db:DatabaseSync; private directory?:string;
 constructor(db:DatabaseSync,directory?:string){
  this.db=db;this.directory=directory;initChanges(db);
  db.exec('CREATE TABLE IF NOT EXISTS capability_collection(id TEXT NOT NULL, version TEXT NOT NULL, added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(id,version))');
 }
 list(){
  const {manifests,registry}=loadRegistry([],this.directory);
  return manifests.map(m=>{
   let availability='ready';
   try { registry.resolve([{id:m.id,version:m.version}]); }
   catch { availability='incomplete'; }
   const copy=editorial[m.id];
   return {id:m.id,version:m.version,kind:m.kind,title:copy?.title??m.title??m.id,description:m.description??'由本机管理员添加的能力。',category:copy?.category??'本机能力',audience:copy?.audience??'查看介绍后按需使用',examples:copy?.examples??[],outcome:copy?.outcome??m.description??'',publisher:copy?'YukiiBuddy 内置':'本机导入',source:copy?'bundled':'local',scripted:!!m.script,extended:!!m.extensions,commands:m.extensions?.commands,panel:m.extensions?.panel,permissions:m.files?['可在工作目录解包技能文件，脚本通过沙箱执行并使用当前会话权限']:m.script?['运行本机隔离脚本，仅处理传入内容，无法联网或访问工作目录']:['仅使用当前对话及已保存的文字资料；不自动连接外部账号'],dependencies:(m.dependencies??[]).map(d=>({id:d.id,version:d.version,title:editorial[d.id]?.title??manifests.find(x=>x.id===d.id)?.title??d.id})),added:!!this.db.prepare('SELECT 1 FROM capability_collection WHERE id=? AND version=?').get(m.id,m.version),availability};
  });
 }
 remember(id:string,version:string,added:boolean){
  this.db.exec('BEGIN IMMEDIATE');
  try{
   if(this.isAdded(id,version)!==added){
    if(added)this.db.prepare('INSERT INTO capability_collection(id,version) VALUES(?,?)').run(id,version);
    else this.db.prepare('DELETE FROM capability_collection WHERE id=? AND version=?').run(id,version);
    appendChange(this.db,{type:'collection.changed',id,version,added});
   }
   this.db.exec('COMMIT');
  }catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 isAdded(id:string,version:string){return !!this.db.prepare('SELECT 1 FROM capability_collection WHERE id=? AND version=?').get(id,version);}
 collect(id:string,version:string,added:boolean){
  const item=this.list().find(m=>m.id===id&&m.version===version);if(!item)throw new Error('PACKAGE_MISSING');
  if(added)loadRegistry([],this.directory).registry.resolve([{id,version}]);
  this.remember(id,version,added);
  return {...item,added};
 }
}
