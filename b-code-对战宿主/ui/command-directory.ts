import type {ViewerSnapshot} from '../contracts/panel.js';
import type {ToolCatalog,ToolSummary,ToolDetail} from '../contracts/tool-sdk.js';
import {loadCatalog,describeMethod} from './directory-client.js';

function element<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string){
 const node=document.createElement(tag);
 if(text!==undefined)node.textContent=text;
 return node;
}
function channelCell(channel:string,supported:boolean){
 const cell=element('td',supported?'✓':'—');
 cell.className='channel';
 cell.setAttribute('aria-label',channel+(supported?'支持':'无入口'));
 return cell;
}
function showContract(detail:ToolDetail){
 const content=document.createDocumentFragment();
 function field(label:string,value:unknown,key?:string){
  const text=typeof value==='string'?value:JSON.stringify(value,null,2);
  const pre=element('pre',text);
  if(key)pre.dataset.field=key;
  content.append(element('strong',label),pre);
 }
 if(detail.sdk)field('SDK 方法',detail.sdk);
 if(detail.typescriptImport)field('TypeScript 导入',detail.typescriptImport);
 if(detail.signature)field('签名',detail.signature);
 if(detail.aiHint)content.append(element('p',detail.aiHint));
 if(detail.inputSchema)field('输入参数',detail.inputSchema,'inputSchema');
 if(detail.outputSchema)field('返回结果',detail.outputSchema,'outputSchema');
 for(const binding of detail.bindings){
  const fold=element('details'),title=element('summary');
  title.append(element('code',binding.name));fold.append(title);
  fold.addEventListener('toggle',()=>{
   if(!fold.open||fold.querySelector('pre'))return;
   if(detail.mcpTool){
    const call={name:detail.mcpTool,arguments:{action:'call',operation:binding.name,arguments:{}}};
    fold.append(element('strong','MCP 调用格式'),element('pre',JSON.stringify(call,null,2)));
   }
   fold.append(element('p',binding.description),element('pre',JSON.stringify(binding.inputSchema,null,2)));
  });
  content.append(fold);
 }
 if(detail.notes?.length){const list=element('ul');for(const note of detail.notes)list.append(element('li',note));content.append(list);}
 for(const example of detail.examples??[]){
  const heading=element('p');heading.append(element('strong',example.label),' ',element('code',example.id));content.append(heading);
  if(example.binding)content.append(element('code',example.binding));
  field('示例参数',example.args);field(example.expectError?'预期错误':'预期结果',example.expect);
 }
 return content;
}

interface DirectoryAvailability {map:Record<string,string[]>;panel:Record<string,string[]>}

export function createCommandDirectory(page:HTMLElement,availability:(s:ViewerSnapshot)=>DirectoryAvailability){
 const title=element('h1','工具目录'),filters=element('div'),status=element('p');
 const moduleSelect=element('select'),group=element('select'),channel=element('select');
 const available=element('input'),toggle=element('label'),refresh=element('button','刷新工具清单');
 moduleSelect.setAttribute('aria-label','工具模块');group.setAttribute('aria-label','工具分类');
 channel.setAttribute('aria-label','使用入口');
 for(const [id,label] of [['all','全部入口'],['shared','人工与 AI 共用'],['manual','仅人工'],['ai','仅 AI']])channel.add(new Option(label,id));
 available.type='checkbox';toggle.append(available,'仅看人工当前可用');refresh.type='button';
 filters.className='directory-filters';filters.append(moduleSelect,group,channel,toggle,refresh);
 status.setAttribute('role','status');
 const table=element('table');table.className='command-directory';table.setAttribute('aria-label','统一指令');
 const header=table.createTHead().insertRow();
 for(const label of ['指令','人工','AI']){const th=element('th',label);th.scope='col';header.append(th);}
 const empty=element('p','当前筛选下没有可用工具。');empty.hidden=true;
 page.append(title,filters,status,table,empty);

 let catalog:ToolCatalog|undefined,enabled:DirectoryAvailability={map:{},panel:{}};
 let inMode=false,received=false,previousState='';
 const rows:{method:ToolSummary;row:HTMLTableRowElement;state:HTMLElement}[]=[];
 const details=new Map<string,Promise<ToolDetail>>();
 function contract(method:ToolSummary){
  const fold=element('details'),summary=element('summary'),body=element('div');
  summary.append('查看契约 ',element('code',method.id));
  fold.append(summary,body);
  let loading=false,shown=false;
  async function read(){
   if(loading||shown)return;
   loading=true;body.textContent='正在读取方法契约…';
   const key=JSON.stringify([method.module,method.id,method.version]);
   let pending=details.get(key);
   if(!pending){pending=describeMethod(method.module,method.id,method.version);details.set(key,pending);}
   try{const detail=await pending;body.replaceChildren(showContract(detail));shown=true;}
   catch(error){
    if(details.get(key)===pending)details.delete(key);
    const retry=element('button','重试读取契约');retry.type='button';retry.onclick=()=>void read();
    body.replaceChildren(element('p','契约读取失败。'+String(error)),retry);
   }finally{loading=false;}
  }
  fold.addEventListener('toggle',()=>{if(fold.open)void read();});
  return fold;
 }
 function filter(){
  const visible=new Set<string>();
  for(const {method,row,state} of rows){
   const manual=!!(method.map||method.panel),ai=method.ai.length>0;
   const map=Object.hasOwn(enabled.map,method.module)?enabled.map[method.module]:undefined;
   const panel=Object.hasOwn(enabled.panel,method.module)?enabled.panel[method.module]:undefined;
   const usable=!!(method.map&&inMode&&map?.includes(method.id)||method.panel&&panel?.includes(method.id));
   row.hidden=!!group.value&&method.group!==group.value||available.checked&&!usable||
    channel.value==='shared'&&!(manual&&ai)||channel.value==='manual'&&(!manual||ai)||channel.value==='ai'&&(manual||!ai);
   if(!row.hidden)visible.add(method.group);
   const text=!manual?'':usable?(method.contextual?'按目标选择':'可用'):method.panel?'依面板状态':!map?'依模块状态':!received?'等待读取':inMode?'暂不可用':'需进入模式';
   if(state.textContent!==text)state.textContent=text;
   state.classList.toggle('available',usable);
  }
  for(const body of table.tBodies)body.hidden=!visible.has(body.dataset.group!);
  empty.hidden=!catalog||visible.size>0;
 }

 function renderModule(keepGroup=false){
  const previousGroup=keepGroup?group.value:'';
  group.replaceChildren(new Option('全部分类',''));rows.length=0;
  for(const body of Array.from(table.tBodies))body.remove();
  const selected=catalog?.modules.find(m=>m.id===moduleSelect.value);
  if(selected&&catalog){
   const methods=catalog.methods.filter(m=>m.module===selected.id);
   for(const [id,label] of Object.entries(selected.groups)){
    group.add(new Option(label,id));
    const items=methods.filter(m=>m.group===id);
    if(!items.length)continue;
    const body=table.createTBody();body.dataset.group=id;
    const heading=element('th',label);heading.scope='rowgroup';heading.colSpan=3;body.insertRow().append(heading);
    for(const method of items){
     const row=body.insertRow(),info=element('td'),state=element('small');
     row.dataset.tool=method.id;
     info.append(element('strong',method.label),state,element('small','v'+method.version+(method.sdk?' · SDK':'')),element('p',method.description));
     if(method.map||method.panel)info.append(element('small',[method.map?'地图 › '+method.map:'',method.panel].filter(Boolean).join(' · ')));
     info.append(contract(method));row.append(info,channelCell('人工',!!(method.map||method.panel)),channelCell('AI',method.ai.length>0));
     rows.push({method,row,state});
    }
   }
   if(Object.hasOwn(selected.groups,previousGroup))group.value=previousGroup;
  }
  filter();
 }
 async function load(){
  if(refresh.disabled)return;
  refresh.disabled=true;status.textContent='正在读取工具目录…';
  try{
   const next=await loadCatalog(),previous=moduleSelect.value;
   catalog=next;details.clear();
   moduleSelect.replaceChildren(...next.modules.map(m=>new Option(m.label+' · v'+m.version,m.id)));
   moduleSelect.value=next.modules.find(m=>m.id===previous)?.id??next.modules.find(m=>m.id==='battle')?.id??next.modules[0]?.id??'';
   renderModule(previous===moduleSelect.value);
   status.textContent=next.modules.length+' 个模块，共 '+next.methods.length+' 项方法。';
  }catch(error){status.textContent=(catalog?'刷新失败，已保留上次目录。':'工具目录读取失败，可点击刷新重试。')+String(error);}
  finally{refresh.disabled=false;}
 }
 refresh.onclick=()=>void load();moduleSelect.onchange=()=>renderModule();group.onchange=channel.onchange=available.onchange=filter;
 function sync(s:ViewerSnapshot){
  const next=availability(s),hasSnapshot=s.availableBattleTools!==undefined;
  const key=JSON.stringify([s.settings.combatVisible,hasSnapshot,next]);
  if(previousState===key)return;
  previousState=key;enabled=next;received=hasSnapshot;inMode=s.settings.combatVisible;
  filter();
 }
 return {sync,open(){if(!catalog)void load();}};
}
