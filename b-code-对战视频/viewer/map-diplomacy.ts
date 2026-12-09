import {battleToolGroups} from '../contracts/tool-groups.js';
import type {WarFactions} from '../contracts/settlement.js';
import {allianceChanges,applyAllianceChanges} from '../contracts/settlement.js';
import {alliancePicker,type AllianceSelection} from './alliance-picker.js';
import {COUNTRY_ZH_NAMES,type TimelineClockState} from '../contracts/battle-script.js';
import type {CombatLayer} from './combat-layer.js';
import type {Arbitration} from './arbitration.js';

type Side='red'|'blue';

export class MapDiplomacy {
 private busy=false;
 private menu=document.createElement('div');
 private roster=document.createElement('p');
 private start:HTMLButtonElement;
 private armistice:HTMLButtonElement;
 private edit:HTMLButtonElement;
 private editor?:HTMLFormElement;
 private editGroup:HTMLElement;
 private editActive=false;

 constructor(private layer:CombatLayer,private arb:Arbitration,private clock:()=>TimelineClockState,private redraw:()=>void,private resume:()=>void){
  const row=document.createElement('div');
  row.className='choice-row';
  const button=(label:string,run:()=>void)=>{
   const el=document.createElement('button');
   el.type='button';el.textContent=label;el.onclick=run;row.append(el);return el;
  };
  this.start=layer.createDeclareWarButton();row.append(this.start);
  this.edit=button('编辑联盟',()=>this.editor?this.closeEditor():this.openEditor());
  this.edit.dataset.battleTool='faction';this.edit.setAttribute('aria-expanded','false');
  this.armistice=button('停战仲裁',()=>void this.perform(()=>arb.run({action:'begin'})));
  this.roster.className='diplomacy-roster';
  this.armistice.dataset.battleTool='armistice';
  const group=document.createElement('section'),label=document.createElement('h3');
  group.className='battle-tool-group';label.textContent=battleToolGroups.diplomacy;
  group.append(label,row,this.roster);layer.diplomacyPage.append(group);
  this.editGroup=group;
  this.menu.className='surface diplomacy-menu';this.menu.hidden=true;
  this.menu.setAttribute('role','menu');document.body.append(this.menu);
  document.addEventListener('pointerdown',e=>{if(!this.menu.contains(e.target as Node))this.dismiss();},true);
  document.addEventListener('keydown',e=>{
   if(e.key==='Escape'&&!this.menu.hidden){
    this.dismiss();e.preventDefault();
   }
  });
  window.addEventListener('blur',()=>this.dismiss());
  window.addEventListener('resize',()=>this.dismiss());
  this.update();
 }
 get acceptsRightClick(){
  return this.layer.layerVisible&&!this.layer.arrowMode&&!this.layer.pickingCity&&!this.locked;
 }
 private get locked(){
  return this.busy||this.layer.modePreparing||this.layer.busy||this.layer.saving||!!this.arb.settlement||this.arb.current?.phase==='draft';
 }
 private get factions():WarFactions{
  return this.layer.active?this.arb.factions:{red:this.layer.redSelection,blue:this.layer.blueSelection};
 }
 private name(id:string){return this.layer.data?.aliases?.[id]||COUNTRY_ZH_NAMES[id]||this.layer.get(id)?.name||id;}
 dismiss(){this.menu.hidden=true;}
 private closeEditor(){
  this.editor?.remove();this.editor=undefined;this.edit.setAttribute('aria-expanded','false');
 }
 private openEditor(){
  if(this.locked||!this.layer.data)return;
  const active=this.layer.active,clock=active?this.clock():undefined,f=this.factions;
  const excluded=new Set(clock?.annexed),red=new Set(f.red),blue=new Set(f.blue);
  const names=new Map<string,string>();
  const aliases:Record<string,string>=this.layer.data.aliases??{};
  for(const {id,name} of this.layer.data.countries)names.set(id,aliases[id]||COUNTRY_ZH_NAMES[id]||name||id);
  for(const [id,entity] of Object.entries(clock?.splitEntities??{}))names.set(id,entity.name||id);
  const countries=Array.from(names,([id,name])=>({id,name,side:red.has(id)?'red' as const:blue.has(id)?'blue' as const:undefined}))
   .filter(c=>!excluded.has(c.id)).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
  this.editActive=active;
  this.editor=alliancePicker(countries,active,selection=>void this.perform(async()=>{
   if(!this.editor||active!==this.layer.active||this.arb.current?.phase==='draft'||this.arb.settlement)throw Error('战局已变化，请重新编辑联盟');
   await this.assign(selection);this.closeEditor();
   if(active)this.resume();
  }),()=>{this.closeEditor();this.edit.focus();});
  this.editGroup.append(this.editor);this.edit.setAttribute('aria-expanded','true');this.editor.querySelector('input')?.focus();
 }
 update(){
  const active=this.layer.active,f=this.factions,locked=this.locked;
  this.start.parentElement!.hidden=this.arb.current?.phase==='draft';

  this.armistice.disabled=!active||locked;
  this.edit.disabled=locked||!this.layer.data;
  this.start.disabled=active||!this.layer.coalitionReady||locked;
  this.start.textContent=active?'已开战':'开战';
  if(this.editor&&(!this.layer.layerVisible||active!==this.editActive||this.arb.current?.phase==='draft'||this.arb.settlement))this.closeEditor();
  if(this.editor)this.editor.inert=!!locked;
  if(!this.acceptsRightClick)this.dismiss();
  const names=(side:Side)=>f[side].map(id=>this.name(id)).join('、')||'待选';
  const hint=active?'编辑联盟可批量选边，右键国家可单独操作。':this.layer.recording?'录制中：编辑联盟或右键国家选边后，点击「开战」即可从当前时刻进入战局。':'编辑联盟或右键国家选边，完成后在外交系统点击「开战」。';
  const description=[hint,'红方联盟 · '+names('red'),'蓝方联盟 · '+names('blue')].join('\n');
  if(this.roster.textContent!==description)this.roster.textContent=description;
  this.roster.hidden=this.arb.current?.phase==='draft';
 }
 private async perform(run:()=>Promise<unknown>){
  if(this.busy)return;
  this.dismiss();this.busy=true;this.layer.error='';this.update();
  try{await run();}catch(e){this.layer.error=(e as Error).message;}
  finally{this.busy=false;this.layer.update();this.redraw();}
 }
 private async assign(selection:Partial<AllianceSelection>){
  if(this.layer.active)return this.arb.setAlliance({...selection,mapMarker:true});
  const current=this.factions,changed=applyAllianceChanges(current,allianceChanges(current,selection));
  this.preselect(changed);
 }
 private preselect(selection:WarFactions){
  const layer=this.layer;
  layer.redSelection=selection.red;layer.blueSelection=selection.blue;
  layer.selected=layer.redSelection[0]||'';layer.opponent=layer.blueSelection[0]||'';
 }
 open(id:string,x:number,y:number){
  this.dismiss();
  if(!id||!this.acceptsRightClick)return;
  const active=this.layer.active,clock=active?this.clock():undefined;
  if(clock?.annexed.includes(id))return;
  const f=this.factions,side=f.red.includes(id)?'red':f.blue.includes(id)?'blue':undefined;
  const last=!!side&&f[side].length===1;
  const heading=document.createElement('strong');
  heading.textContent=this.name(id)+' · '+(side==='red'?'红方联盟':side==='blue'?'蓝方联盟':'中立');
  this.menu.setAttribute('aria-label',heading.textContent);this.menu.replaceChildren(heading);
  const item=(label:string,disabled:boolean,run:()=>Promise<unknown>|void,opensDraft=false)=>{
   const b=document.createElement('button');b.type='button';b.textContent=label;b.setAttribute('role','menuitem');
   b.disabled=disabled||!!clock?.activeTransition;
   b.onclick=()=>void this.perform(async()=>{
    if(!active){await run();return;}
    const now=this.factions;
    if(!this.layer.active||!!this.arb.settlement||this.arb.current?.phase==='draft'||this.clock().activeTransition||
     (now.red.includes(id)?'red':now.blue.includes(id)?'blue':undefined)!==side||!!side&&(now[side].length===1)!==last)throw Error('战局已变化，请重新右键选择国家');
    await run();if(!opensDraft)this.resume();
   });
   this.menu.append(b);
  };
  for(const dest of ['red','blue'] as const){
   item(dest==='red'?'加入红方联盟':'加入蓝方联盟',dest===side||active&&last,()=>{
    return this.assign({[dest]:[id]});
   });
  }
  if(side&&!active)item('移出联盟',false,()=>this.preselect({red:f.red.filter(c=>c!==id),blue:f.blue.filter(c=>c!==id)}));
  if(side&&active){
   const leave=async(surrender:boolean)=>{
    this.layer.activateTab(3);
    await this.arb.run({action:'begin',subject:id,exitReason:surrender?'surrender':'peace'});
   };
   item('单独媾和',false,()=>leave(false),true);
   item('投降',false,()=>leave(true),true);
  }
  this.menu.hidden=false;
  const box=this.menu.getBoundingClientRect();
  this.menu.style.left=Math.max(4,Math.min(x,innerWidth-box.width-4))+'px';
  this.menu.style.top=Math.max(4,Math.min(y,innerHeight-box.height-4))+'px';
  this.menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({preventScroll:true});
 }
}
