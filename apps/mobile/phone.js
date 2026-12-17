import {applySessionEvent,createSessionProjection,subscribeSession} from './session-stream.js';
const pair=document.querySelector('#pair'),chat=document.querySelector('#chat'),main=document.querySelector('main'),status=document.querySelector('#status');
const md=window.markdownit({html:false}).disable('image');
const strip=document.querySelector('#strip'),work=document.querySelector('#work'),addTool=document.querySelector('#add');
const choices=document.querySelector('#choices'),actions=document.querySelector('#actions');
document.querySelector('#done').onclick=()=>work.close();
function button(parent,label,fn){
 const b=document.createElement('button');
 b.type='button';b.textContent=label;b.onclick=fn;parent.append(b);
 return b;
}
const api='/api';
const client={'X-Buddy-Client':location.pathname==='/api/'?'pc':'web'};
if(client['X-Buddy-Client']==='pc')pair.elements.namedItem('name').value='我的电脑';
const [code]=location.hash.slice(1).split('.');
if(/^[a-f0-9]{20}$/.test(code)){
 pair.elements.code.value=code;
 history.replaceState(null,'',location.pathname);
}
const post=(url,data,headers={})=>fetch(api+url,{method:'POST',headers:{...client,'content-type':'application/json',...headers},body:JSON.stringify(data)});
const browse=document.querySelector('#browse'),panel=document.querySelector('dialog'),list=panel.querySelector('nav');
const search=panel.querySelector('input'),create=panel.querySelector('#create'),note=panel.querySelector('p');
let subscription, directory;
function reset(message){
 subscription?.abort();directory?.abort();browse.hidden=true;panel.close();list.replaceChildren();
 document.querySelector('header strong').textContent='YukiiBuddy';
 browse.onclick=search.oninput=create.onclick=chat.onsubmit=null;
 work.close();strip.replaceChildren();choices.replaceChildren();addTool.onclick=null;main.replaceChildren();chat.reset();main.hidden=chat.hidden=true;pair.hidden=false;status.textContent=message;
}
pair.onsubmit=async e=>{
 e.preventDefault();
 try{
  const values=Object.fromEntries(new FormData(pair));values.code=values.code.trim().toLowerCase();
  const r=await post('/pair',values);
  if(!r.ok)return reset(r.status===403?'Gateway Token 无效或配对码已过期':'电脑暂不可用');
  pair.reset();await start();
 }catch{reset('请检查网络连接');}
};
const labels={completed:'已完成',waiting_approval:'请在电脑确认',running:'回复中…',queued:'排队中',failed:'本轮失败',cancelled:'已停止'};
function draw(view){
 const bottom=main.scrollHeight-main.clientHeight-main.scrollTop<100;
 for(const r of view.runs){
  let item=document.getElementById(r.id);
  if(item?.dataset.seq===String(r.seq))continue;
  if(!item){item=document.createElement('article');item.id=r.id;main.append(item);}
  item.dataset.seq=r.seq;item.replaceChildren();
  function add(tag,text){const el=document.createElement(tag);el.textContent=text;item.append(el);return el;}
  const labelsUsed=[...(r.references??[]).map(x=>x.title),...(r.materials??[]).map(x=>x.source)];
  if(labelsUsed.length)add('small',labelsUsed.join(' · '));
  add('div',r.input).className='user';
  for(const block of r.blocks){
   if(block.kind==='text'){
    if(!r.plan)add('div','').innerHTML=md.render(block.text);
   }
   else{
    const details=add('details',''),summary=document.createElement('summary');
    summary.textContent=block.card?.title??block.name;details.append(summary,block.result??'执行中…');
   }
  }
  if(r.plan){
   add('strong',r.plan.title);
   r.plan.steps.forEach((s,i)=>add('div',(i+1)+'. '+s));
   add('div','').className='execute';
  }
  add('small',labels[r.status]??r.status);
 }
 if(bottom)main.scrollTop=main.scrollHeight;
}
async function start(){
 if(pair.elements.code.value)return reset('请确认配对');
 const res=await fetch(api+'/session',{headers:client});
 if(!res.ok)return reset(res.status===401?'尚未连接':'电脑暂不可用');
 const {sid:root,binding}=await res.json(),base={'x-buddy-binding':binding};
 pair.hidden=true;chat.hidden=main.hidden=browse.hidden=false;
 const views=new Map(),btn=chat.querySelector('button'),input=chat.elements.text;
 let current,creation,timer;
 const command=()=>crypto.randomUUID?.()??[...crypto.getRandomValues(new Uint8Array(18))].map(n=>n.toString(16).padStart(2,'0')).join('');
 function select(sid,title){
  panel.close();work.close();strip.replaceChildren();choices.replaceChildren();
  subscription?.abort();
  if(current)current.draft=input.value;
  const state=views.get(sid)??{view:createSessionProjection(sid),draft:''};
  views.set(sid,state);
  current=state;
  const {view}=state,headers={...client,'x-buddy-binding':sid===root?binding:binding+':'+sid};
  subscription=new AbortController();
  const {signal}=subscription;
  main.replaceChildren();
  input.value=state.draft;
  document.querySelector('header strong').textContent=title;
  state.refs??=[];
  state.intent??='send';
  let info={},loading=0,online=false,sending=false,deadline=0,timer;
  const canDefer=()=>state.intent==='send'&&!state.refs.length&&!input.value.trimStart().startsWith('/');
  function updateSend(){
   btn.textContent=deadline?'取消待发':online?'发送':'重连后发送';
   btn.disabled=sending||(!online&&!deadline&&!canDefer());
   addTool.disabled=!!deadline;
  }
  function cancelDeferred(){
   clearTimeout(timer);deadline=0;updateSend();
  }
  signal.addEventListener('abort',cancelDeferred,{once:true});
  input.oninput=()=>{cancelDeferred();controls();};
  async function request(action,extra={}){
   const r=await post('/work',{action,modeRevision:info.revision,goalRevision:info.goalRevision,...extra},headers);
   if(!r.ok||signal.aborted||!info.enabled)throw Error();
   return r.json();
  }
  const act=(action,run)=>request(action,{run}).catch(()=>{if(!signal.aborted)status.textContent='操作未完成，请检查当前状态';});
  function controls(){
   if(signal.aborted)return;
   updateSend();
   strip.replaceChildren();
   if(deadline){
    const note=document.createElement('span');
    note.textContent='等待重连 · 5 分钟内自动发送，编辑即取消';
    strip.append(note);
   }
   for(const el of main.querySelectorAll('.execute'))el.replaceChildren();
   const target=document.getElementById(info.plan)?.querySelector('.execute');
   if(target)button(target,'开始执行',()=>act('execute',info.plan));
   const active=view.runs.findLast(r=>['queued','running','waiting_approval'].includes(r.status));
   if(info.enabled&&active)button(strip,'停止生成',()=>act('stop',active.id)).className='stop';
   if(info.goal){
    const g=info.goal,bar=document.createElement('div');
    strip.append(bar);
    const label=document.createElement('strong');
    label.textContent=({active:'进行中的目标',paused:'目标已暂停',blocked:'目标受阻',complete:'目标已完成'}[g.status]??'目标')+' · '+g.text;
    bar.append(label);
    if(g.status!=='complete')button(bar,g.status==='active'?'暂停':'继续',()=>act(g.status==='active'?'pause':'resume'));
    button(bar,'移除',()=>act('clear'));
   }
   if(state.intent!=='send')button(strip,(state.intent==='plan'?'计划':'目标')+' ×',()=>{state.intent='send';controls();});
   else if(info.mode==='plan')button(strip,'退出计划',()=>act('default'));
   state.refs.forEach((r,i)=>button(strip,(r.title??r.source)+' ×',()=>{state.refs.splice(i,1);controls();}));
  }
  async function show(kind){
   const version=++loading;
   choices.textContent='读取中…';
   try{
    const data=await request(kind==='files'?'files':'choices');
    if(version!==loading||signal.aborted||!info.enabled)return;
    choices.replaceChildren();
    for(const row of data[kind]){
     if(kind==='files'){
      button(choices,row,async()=>{
       const ticket=++loading;
       choices.textContent='正在打开…';
       try{
        const file=await request('preview',{path:row});
        if(signal.aborted||ticket!==loading||!info.enabled)return;
        if(file.image){
         const image=new Image();image.src=file.image;image.alt=row;choices.replaceChildren(image);
        }else{
         choices.innerHTML=md.render(file.body);
         if(file.truncated)choices.append('仅预览前 16000 字符');
        }
       }catch{if(ticket===loading)choices.textContent='无法预览此文件';}
      });
     }else{
      const key=row.id??row.source;
      const index=state.refs.findIndex(r=>(r.id??r.source)===key);
      button(choices,(index<0?'':'已选 · ')+(row.title??row.source),()=>{
       if(index>=0)state.refs.splice(index,1);
       else if(state.refs.length<8)state.refs.push(row);
       else {choices.textContent='最多引用 8 项';return;}
       controls();work.close();input.focus();
      });
     }
    }
    if(!data[kind].length)choices.textContent='当前对话暂无可用内容';
   }catch{if(version===loading)choices.textContent='读取失败，请检查电脑连接和授权';}
  }
  addTool.onclick=()=>{
   actions.replaceChildren();choices.replaceChildren();work.showModal();
   if(!info.enabled){choices.textContent='请在电脑的「执行电脑」中允许当前对话工作台。';return;}
   for(const [kind,name] of Object.entries({materials:'资料',skills:'技能',files:'文件'}))
    button(actions,name,()=>{
     if(kind==='files'&&!info.preview){loading++;choices.textContent='请在电脑上允许目录预览';return;}
     show(kind);
    });
   for(const [kind,name] of Object.entries({plan:'计划',goal:'目标'}))
    button(actions,name,()=>{state.intent=kind;controls();work.close();input.focus();})
     .disabled=kind==='goal'&&(info.mode!=='default'||info.goal?.status==='active');
   show('materials');
  };
  chat.onsubmit=e=>{
   e.preventDefault();
   if(deadline){cancelDeferred();controls();return;}
   if(!input.value.trim()||btn.disabled)return;
   if(online)return submit();
   if(!canDefer())return;
   deadline=Date.now()+300000;
   timer=setTimeout(()=>{cancelDeferred();controls();status.textContent='待发已过期，草稿已保留';},300000);
   controls();
  };
  async function submit(end){

   const text=input.value.trim();
   if(!text||btn.disabled)return;
   const refs=JSON.stringify(state.refs),action=state.intent;
   if(state.pending?.text!==text||state.pending.refs!==refs||state.pending.action!==action)
    state.pending={text,commandId:command(),refs,action};
   sending=true;updateSend();
   try{
    const extra=action!=='send'||state.refs.length;
    const response=await post(extra?'/work':'/turn',{...state.pending,deadline:end?String(end):undefined,modeRevision:info.revision,goalRevision:info.goalRevision},headers);
    if(signal.aborted)return;
    if(response.status===401)return reset('连接已撤销或到期');
    if(!response.ok)throw Error();
    if(input.value.trim()===text&&refs===JSON.stringify(state.refs)&&action===state.intent){
     input.value='';state.refs=[];state.intent='send';controls();
    }
    state.pending=null;status.textContent='电脑在线';
   }catch{if(!signal.aborted)status.textContent='发送未确认，请检查后重试';}
   finally{sending=false;if(!signal.aborted)updateSend();}
  };
  subscribeSession({url:api+'/events',view,signal,fetcher:async(url,opts)=>{
   const response=await fetch(url+'&work=1',{...opts,headers});
   if(response.status===409&&!signal.aborted&&sid!==root){
    select(root,'YukiiBuddy');views.delete(sid);
   }
   return response;
  },project:(v,e)=>{
   if(!e.workspace)return applySessionEvent(v,e);
   if(e.sessionId===sid&&!signal.aborted){
    if(info.preview&&!e.workspace.preview){loading++;work.close();choices.replaceChildren();}
    info=e.workspace;
    if(!info.enabled){work.close();choices.replaceChildren();}
    controls();
   }
   return false;
  },onEvent:()=>{if(!signal.aborted){draw(view);controls();}},onStatus:s=>{
   if(signal.aborted)return;
   if(s==='unavailable')return reset('连接已撤销或到期');
   online=s==='connected';updateSend();status.textContent=s==='connected'?'电脑在线':'正在重连…';
   if(online){
    draw(view);
    if(deadline){
     const end=deadline;
     cancelDeferred();controls();
     if(Date.now()<end&&canDefer())void submit(end);
     else status.textContent='待发已过期，草稿已保留';
    }
   }
  }});
 }
 async function load(){
  directory?.abort();
  directory=new AbortController();
  const {signal}=directory;
  try{
   const response=await post('/sessions',{search:search.value},base);
   if(signal.aborted)return;
   if(response.status===401)return reset('连接已撤销或到期');
   if(!response.ok)throw Error();
   const {items,canCreate}=await response.json();
   if(signal.aborted)return;
   create.hidden=!canCreate;
   note.textContent=items.length?'':'没有匹配的对话';
   list.replaceChildren(...items.map(item=>{
    const row=document.createElement('button');
    row.textContent=item.title;
    row.setAttribute('aria-current',String(current.view.sessionId===item.id));
    row.onclick=()=>select(item.id,item.title);
    return row;
   }));
  }catch{if(!signal.aborted)note.textContent='无法获取对话，请检查电脑连接。';}
 }
 browse.onclick=()=>{
  search.value='';list.replaceChildren();note.textContent='';create.hidden=true;
  panel.showModal();load();
 };
 panel.querySelector('#close').onclick=()=>panel.close();
 panel.onclose=()=>{clearTimeout(timer);directory?.abort();};
 search.oninput=()=>{directory?.abort();clearTimeout(timer);timer=setTimeout(load,250);};
 create.onclick=async()=>{
  create.disabled=true;
  const signal=subscription.signal;
  try{
   creation??=command();
   const response=await post('/new',{commandId:creation},base);
   if(!response.ok)throw Error();
   const {sid}=await response.json();
   creation=null;
   if(!signal.aborted&&panel.open)select(sid,'新对话');
  }catch{if(!signal.aborted)note.textContent='无法新建，请检查连接和授权。';}
  finally{create.disabled=false;}
 };
 select(root,'YukiiBuddy');
}
start().catch(()=>reset('请检查网络连接'));
