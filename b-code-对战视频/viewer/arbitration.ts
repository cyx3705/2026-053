import {resolveCityCapital,resolveSplitTemporaryCapital} from './combat-builder.js';
import {battleToolGroups} from '../contracts/tool-groups.js';
import {allianceChanges,applyAllianceChanges,closedDraft,finishedFactionTransition,finishedTreaty,directAnnexSequence,mergeCountriesSequence,settlementEnd,settlementSubject} from '../contracts/settlement.js';
import type {AreaSelection,ArbitrationCandidate,ArbitrationCommand,ArbitrationState,FactionSide,FactionTransition,MergeEntitySpec,Settlement,SplitEntitySpec,WarFactions} from '../contracts/settlement.js';
import type {Bounds,Point} from '../contracts/battle-types.js';
import {freezeOccupation,occupationExtent} from '../contracts/frozen-control.js';
import type {NomosFrontline} from './frontline.js';
import {loadLiveTerritoryAtlas,loadTerritoryAtlas} from './territory-atlas.js';
import {ArbitrationParcelLayer,loadParcels} from './arbitration-parcels.js';
import type {Camera,MapState} from '../contracts/battle-types.js';
import {LiveTerritorySnapshots,useKnownFrozenBorders} from '../contracts/territory-replay.js';

import {EVENT_DISPLAY_SECONDS,allianceMarkerSpec,confirmedDraftMarker,countryMarkerPlacement,declarationMarkerPlacement,arbitrationScript,COUNTRY_ZH_NAMES,resolveMapMarkerOption,type BattleChronicleEvent,type BattleChronicleKind,type BattleMapMarkerKind,type BattleScript,type MapMarkerOption} from '../contracts/battle-script.js';
type Front = InstanceType<typeof NomosFrontline>;
async function requestUrl(url:string,cmd:object){
 const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(cmd)});
 const result=await r.json();if(!r.ok)throw Error(result.error);return result;
}
const request=(cmd:object)=>requestUrl('/arbitration',cmd);

function sampleArbitrationFront(front:Front):Point[]{
 const {width,height,bounds,domain,sea,phi}=front.modelData;
 const field=front.colors?.field as Float32Array|undefined;
 const dx=(bounds[2]-bounds[0])/(width-1),dy=(bounds[3]-bounds[1])/(height-1);
 const samples=new Map<string,Point>();
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=y*width+x;
  if(!domain[i]||sea?.[i])continue;
  const red=(field?field[5*i]:phi[i])<0;
  const across=x+1<width&&domain[i+1]&&!sea?.[i+1]&&((field?field[5*(i+1)]:phi[i+1])<0)!==red;
  const down=y+1<height&&domain[i+width]&&!sea?.[i+width]&&((field?field[5*(i+width)]:phi[i+width])<0)!==red;
  if(!across&&!down)continue;
  const wx=bounds[0]+(x+(across ? .5 : 0))*dx,wy=bounds[3]-(y+(across ? 0 : .5))*dy;
  const key=Math.floor(wx/20000)+':'+Math.floor(wy/20000);
  if(!samples.has(key))samples.set(key,[wx,wy]);
 }
 return [...samples.values()];
}

export class Arbitration {
 state?:ArbitrationState;
 private scene?:Front['scene'];
 private busy=false;
 private wasPlaying=false;
 private territorySnapshots=new WeakMap<NonNullable<Front['scene']>,LiveTerritorySnapshots>();
 remote?:(action:string,args:any)=>Promise<any>;
 mirror(s?:ArbitrationState){this.scene=this.front.scene;this.state=s;this.changed?.();}
 changed?:()=>void;
 constructor(
  private front:Front,
  private codes:(p:string[])=>Record<string,string|undefined>|Array<string|undefined>,
  private script:()=>BattleScript|null,
  private confirmed:(s:Settlement)=>void,
  private transitionConfirmed?:(tr:FactionTransition)=>void|Promise<void>,
  private baseBordersAt?:(time:number)=>Record<string,Point[][][]>|undefined,
  private countryAnchorResolver?:(countryId:string)=>Point|undefined,
  private territorySourceBounds?:(countryId:string,sourceCode:string)=>readonly Bounds[]|undefined,
  private countryId?:(id:string)=>string|undefined,
  private citiesResolver?:()=>any[]
 ){}
 async attach(session:string,load:(s:BattleScript,t:number)=>Promise<void>){
  const {state,script}=await request({action:'open',session});
  await load(script,state.time);this.scene=this.front.scene;this.wasPlaying=false;this.apply(state);
 }
 get current(){return this.front.scene===this.scene?this.state:undefined;}
 get settlement():Settlement|undefined{return this.front.scene?.settlement;}
 get factions():WarFactions{return this.front.activeFactions();}
 announceOpening(factions:WarFactions){
  if(!factions.red.length||!factions.blue.length||this.front.chronicles.some(event=>event.kind==='war_decl'&&event.time<=1))return;
  const placement=declarationMarkerPlacement(factions.red.map(id=>this.resolveAnchor(id)),factions.blue.map(id=>this.resolveAnchor(id)));
  if(!placement.point)return;
  const names=(ids:string[])=>ids.map(id=>COUNTRY_ZH_NAMES[id]||id).join('·');
  this.emitMarker({...placement,point:placement.point,id:'auto-war-decl',time:0.2,kind:'war_decl',defaultMarker:'war_decl',
   title:names(factions.red)+'向'+names(factions.blue)+'宣战',side:'red',countries:[...factions.red,...factions.blue],option:true});
 }
 private apply(s:ArbitrationState){
  if(this.scene!==this.front.scene)return;
  if(this.state?.session===s.session&&this.state.revision>=s.revision)return;
  this.state=s;
  this.front.frozen=s.phase==='draft';
  this.scene.preview=s.phase==='draft'?s.preview:undefined;
  if(s.phase==='confirmed'){
   const tr=finishedFactionTransition(s,id=>COUNTRY_ZH_NAMES[id]||id);
   if(tr){
    this.scene.preview=undefined;
    this.front.frozen=false;
    this.scene.transitions=[...(this.scene.transitions??[]),tr];
    void Promise.resolve(this.transitionConfirmed?.(tr)).finally(()=>{
     if(this.wasPlaying)this.front.play();
     this.changed?.();this.front.redraw();
    });
    return;
   }else{
    this.scene.settlement=finishedTreaty(s);
    this.scene.scenario.duration=settlementEnd(s.preview);
    this.front.openEnded=false;this.confirmed(this.scene.settlement);
   }
  }
  if(s.phase==='cancelled'&&this.wasPlaying)this.front.play();
  this.changed?.();this.front.redraw();
 }
 async promoteSettlementToTransition():Promise<FactionTransition|null>{
  const f=this.front;
  const sc=f.scene;
  const s=sc?.settlement;
  if(!f.active||!sc||!s||sc.showcase)return null;
  const clock=f.clockAt(s.time);
  const cur=clock.activeFactions;
  const dur=s.sequence?.duration??(s.annex||s.claims.length?3.0:2.0);
  let country:string;
  let targetCountry:string|undefined;
  let kind:'annex'|'switch'='switch';
  let fromSide:FactionSide='blue';
  let toSide:FactionSide='neutral';
  if(s.annex){
   country=s.annex.from;
   targetCountry=s.annex.to;
   kind='annex';
   fromSide=cur.red.includes(country)?'red':cur.blue.includes(country)?'blue':'neutral';
   toSide=cur.red.includes(targetCountry)?'red':cur.blue.includes(targetCountry)?'blue':'neutral';
  }else{
   country=settlementSubject(s);
   fromSide=cur.red.includes(country)?'red':cur.blue.includes(country)?'blue':'neutral';
   toSide='neutral';
  }
  const tr:FactionTransition={
   id:`tr-settle-${Date.now().toString(36)}`,
   time:Number(s.time.toFixed(3)),
   duration:dur,
   kind,
   country,
   ...(targetCountry?{targetCountry}:{}),
   fromSide,
   toSide,
   settlement:{...s}
  };
  this.scene=sc;
  sc.settlement=undefined;
  sc.preview=undefined;
  sc.transitions=[...(sc.transitions??[]),tr];
  sc.scenario.duration=Math.max(sc.scenario.duration,tr.time+tr.duration);
  f.frozen=false;
  f.openEnded=true;
  if(f.time<tr.time+tr.duration)f.time=tr.time+tr.duration;
  await this.transitionConfirmed?.(tr);
  this.changed?.();f.redraw();
  return tr;
 }
 async quickSwitch(subject:string,fromSide:'red'|'blue'|undefined,toSide:FactionSide,opts?:{title?:string;summary?:string;mapMarker?:MapMarkerOption}){
  if(this.front.remote&&this.remote)return this.remote('faction',{action:'leave',includeImage:false,subject,fromSide,toSide,...opts});
  if(this.busy)throw Error('正在处理仲裁');
  const f=this.front;
  if(!f.active||!f.scene||f.scene.showcase||f.scene.settlement)throw Error('请先开始一场尚未终局的交战');
  if(this.current?.phase==='draft')throw Error('请先完成或取消当前草案');
  const cur=f.activeFactions();
  const resolvedFrom:'red'|'blue'|undefined=fromSide??(cur.red.includes(subject)?'red':cur.blue.includes(subject)?'blue':undefined);
  if(!resolvedFrom||!cur[resolvedFrom].includes(subject))throw Error('阵营转换必须指定有效的参战国及其所属阵营');
  if(cur[resolvedFrom].length<2)throw Error('该阵营仅剩 1 个国家，不允许转换阵营，只能使用停战仲裁/投降');
  if(toSide!=='neutral'&&toSide!=='red'&&toSide!=='blue')throw Error('目标阵营必须为 red、blue 或 neutral');
  if(toSide===resolvedFrom)throw Error('目标阵营不能与原阵营相同');
  const tr:FactionTransition={
   id:`tr-switch-${subject}-${Date.now().toString(36)}`,
   time:Number(f.time.toFixed(3)),
   duration:2.0,
   kind:'switch',
   country:subject,
   fromSide:resolvedFrom,
   toSide,
   ...(opts?.title?{title:opts.title}:{}),
   ...(opts?.summary?{summary:opts.summary}:{})
  };
  this.scene=f.scene;
  f.scene.transitions=[...(f.scene.transitions??[]),tr];
  const isNeutral=toSide==='neutral';
  const subName=COUNTRY_ZH_NAMES[subject]||subject;
  this.emitMarker({
   id:'auto-tr-'+tr.id,
   time:tr.time,
   kind:isNeutral?'treaty':'switch',
   defaultMarker:isNeutral?'peace':'twist',
   title:opts?.title||(isNeutral?`${subName}单独停战`:`${subName}阵前转投`),
   point:this.resolveAnchor(subject),
   side:isNeutral?resolvedFrom:toSide,
   countries:[subject],
   option:opts?.mapMarker
  });
  await this.transitionConfirmed?.(tr);
  this.changed?.();f.redraw();
  return tr;
 }
 async joinNeutral(country:string,toSide:'red'|'blue',mapMarker?:MapMarkerOption){
  if(this.front.remote&&this.remote)return this.remote('faction',{action:'join',includeImage:false,country,toSide,mapMarker});
  if(this.busy)throw Error('正在处理仲裁');
  const f=this.front;
  if(!f.active||!f.scene||f.scene.showcase)throw Error('请先开始一场尚未终局的交战');
  if(this.current?.phase==='draft')throw Error('请先完成或取消当前草案');
  if(f.scene.settlement)await this.promoteSettlementToTransition();
  const cur=f.activeFactions();
  if(cur.red.includes(country)||cur.blue.includes(country))throw Error(`${country} 已在交战阵营中`);
  const annexed=new Set<string>(f.clockAt(f.time).annexed);
  if(annexed.has(country))throw Error(`${country} 已被吞并，无法入场`);
  const tr:FactionTransition={
   id:`tr-join-${country}-${Date.now().toString(36)}`,
   time:Number(f.time.toFixed(3)),
   duration:2.0,
   country,
   fromSide:'neutral',
   toSide
  };
  this.scene=f.scene;
  f.scene.transitions=[...(f.scene.transitions??[]),tr];
  this.emitMarker({
   id:'auto-tr-'+tr.id,
   time:tr.time,
   kind:'war_decl',
   defaultMarker:'war_decl',
   title:`${COUNTRY_ZH_NAMES[country]||country}宣战入场`,
   point:this.resolveAnchor(country),
   side:toSide,
   countries:[country],
   option:mapMarker
  });
  await this.transitionConfirmed?.(tr);
  this.changed?.();f.redraw();
  return tr;
 }
 async setAlliance(cmd:Partial<WarFactions>&{declaration?:'red'|'blue';title?:string;summary?:string;mapMarker?:MapMarkerOption}):Promise<FactionTransition|null>{
  if(this.front.remote&&this.remote)return this.remote('faction',{...cmd,action:'assign',includeImage:false});
  const f=this.front,scene=f.scene;
  if(this.busy||this.current?.phase==='draft')throw Error('请先完成或取消当前仲裁');
  if(!scene||scene.showcase||(!f.active&&!scene.peacetime))throw Error('请先开始交战或进入战前录制');
  const clock=f.clockAt(f.time);
  if(clock.activeTransition)throw Error('请等待当前转场结束再调整联盟');
  // A continued settlement removes its subject. Validate against that future roster before mutating the scene.
  const settlement=scene.settlement,removed=settlement&&(settlement.annex?.from||settlementSubject(settlement));
  const current=clock.activeFactions;
  const projected=removed?{red:current.red.filter(id=>id!==removed),blue:current.blue.filter(id=>id!==removed)}:current;
  const canonical=(ids:string[]|undefined)=>{
   if(ids===undefined)return [];
   if(!Array.isArray(ids))throw Error('目标阵营须提供国家 ID 数组');
   return ids.map(value=>{
    if(typeof value!=='string'||!value.trim())throw Error('须提供非空国家 ID');
    const id=value.trim();
    if(Object.hasOwn(clock.splitEntities,id)||current.red.includes(id)||current.blue.includes(id))return id;
    const known=this.countryId?.(id)??(this.resolveCode(id,clock)?id:undefined);
    if(!known)throw Error('未知国家 '+id);
    return known;
   });
  };
  const teams={red:canonical(cmd.red),blue:canonical(cmd.blue)};
  const changes=allianceChanges(projected,teams);
  const declaration=cmd.declaration;
  if(declaration!==undefined&&((declaration!=='red'&&declaration!=='blue')||!teams.red.length||!teams.blue.length)){
   throw Error('宣战须指定发起方 red 或 blue，并在双方各选择至少一个国家');
  }
  for(const id of [...teams.red,...teams.blue]){
   if(clock.annexed.includes(id)||settlement?.annex?.from===id)throw Error(id+' 已被吞并');
  }
  if(!changes.length&&!declaration)return null;
  const next=applyAllianceChanges(projected,changes);
  if((projected.red.length&&!next.red.length)||(projected.blue.length&&!next.blue.length))throw Error('调整后原有阵营至少须保留一个国家');
  this.busy=true;
  try{
   if(settlement)await this.promoteSettlementToTransition();
   const first=changes[0],side=declaration??first.toSide;
   const tr:FactionTransition={
    id:'tr-alliance-'+crypto.randomUUID(),kind:'alliance',time:Number(f.time.toFixed(3)),
    duration:EVENT_DISPLAY_SECONDS,
    changes,attackers:teams[side],defenders:teams[side==='red'?'blue':'red'],
    country:first?.country??teams[side][0],fromSide:first?.fromSide??side,toSide:first?.toSide??side,
    ...(declaration?{declaration}:{}),...(cmd.title?.trim()?{title:cmd.title.trim()}:{}),...(cmd.summary?.trim()?{summary:cmd.summary.trim()}:{}),
   };
   this.scene=scene;scene.transitions=[...(scene.transitions??[]),tr];
   if(cmd.mapMarker!==false){
    const marker=allianceMarkerSpec(tr,id=>this.resolveAnchor(id),id=>COUNTRY_ZH_NAMES[id]||id);
    this.emitMarker({...marker,id:'auto-tr-'+tr.id,time:tr.time,option:cmd.mapMarker??true});
   }
   await this.transitionConfirmed?.(tr);this.changed?.();f.redraw();return tr;
  }finally{this.busy=false;}
 }
 private resolveAnchor(countryId?:string,borders?:Record<string,Point[][][]>):Point{
  if(countryId&&this.countryAnchorResolver){
   const resolved=this.countryAnchorResolver(countryId);
   if(resolved)return resolved;
  }
  const sc=this.front.scene as any;
  const cities=sc?.cities as Array<{x:number;y:number;owner?:string;capital?:boolean}>|undefined;
  if(countryId&&Array.isArray(cities)){
   const cap=cities.find(c=>c.owner===countryId&&c.capital);
   if(cap)return[cap.x,cap.y];
   const anyCity=cities.find(c=>c.owner===countryId);
   if(anyCity)return[anyCity.x,anyCity.y];
  }
  const polys=countryId?borders?.[countryId]:undefined;
  if(polys?.length){
   let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
   for(const poly of polys)for(const ring of poly)for(const p of ring){
    if(p[0]<x0)x0=p[0];if(p[0]>x1)x1=p[0];if(p[1]<y0)y0=p[1];if(p[1]>y1)y1=p[1];
   }
   if(Number.isFinite(x0)&&Number.isFinite(y0))return[(x0+x1)*0.5,(y0+y1)*0.5];
  }
  const b=sc?.bounds as [number,number,number,number]|undefined;
  return b?[(b[0]+b[2])*0.5,(b[1]+b[3])*0.5]:[0,0];
 }
 private emitMarker(opts:{
  id:string;
  time:number;
  kind:BattleChronicleKind;
  defaultMarker:BattleMapMarkerKind;
  title:string;
  point?:Point;
  to?:Point;
  origins?:Point[];
  targets?:Point[];
  side?:FactionSide;
  countries?:string[];
  borders?:Record<string,Point[][][]>;
  option?:MapMarkerOption;
 }){
  const resolved=resolveMapMarkerOption(opts.option,opts.defaultMarker);
  if(!resolved)return;
  const at=(resolved.point as {world?:Point}|undefined)?.world;
  const placement=countryMarkerPlacement(resolved.marker,id=>this.resolveAnchor(id,opts.borders),resolved.country,resolved.targetCountry);
  const useExplicitTarget=Boolean(resolved.targetCountry||(resolved.country&&opts.countries?.length&&resolved.country!==opts.countries[opts.countries.length-1]));
  const point=Array.isArray(at)&&at.length===2&&at.every(Number.isFinite)?at:(useExplicitTarget?placement.point??opts.point:opts.point??placement.point);
  if(!point)return;
  const to=(resolved.to as {world?:Point}|undefined)?.world??placement.to??opts.to;
  const origins=placement.origins?.length?placement.origins:opts.origins;
  const targets=placement.targets?.length?placement.targets:opts.targets;
  this.front.writeChronicle({
   id:opts.id,
   time:opts.time,
   kind:opts.kind,
   title:resolved.title||opts.title,
   marker:resolved.marker,
   point,
   ...(to?{to}:{}),
   ...(origins?.length?{origins}:{}),
   ...(targets?.length?{targets}:{}),
   ...(resolved.scale!==undefined?{scale:resolved.scale}:{}),
   ...(opts.side?{side:opts.side}:{}),
   ...(opts.countries?.length?{countries:opts.countries}:{})
  });
 }
 private resolveCode(id:string,clock?:ReturnType<Front['clockAt']>){
  const codeMap=this.codes([id]);
  const direct=Array.isArray(codeMap)?codeMap[0]:codeMap?.[id];
  if(direct)return direct;
  const transitions=[...(this.front.scene?.transitions??[]),...(this.script()?.transitions??[])];
  const trSplit=transitions.find(tr=>tr.split?.id===id)?.split;
  const sp=clock?.splitEntities?.[id]??trSplit;
  if(sp){
   const pc=sp.parentCode||trSplit?.parentCode;
   if(pc)return pc;
   const pMap=this.codes([sp.parentCountry]);
   const pr=Array.isArray(pMap)?pMap[0]:pMap?.[sp.parentCountry];
   if(pr)return pr;
  }
  const mg=transitions.find(tr=>tr.merge?.id===id)?.merge;
  if(mg?.countries?.length){
   for(const c of mg.countries){const rc=this.resolveCode(c,clock);if(rc)return rc;}
   for(const tr of transitions){
    for(const c of [tr.country,tr.targetCountry,...(tr.settlement?.pair??[])]){
     if(c&&c!==id){const rc=this.codes([c]);const d=Array.isArray(rc)?rc[0]:rc?.[c];if(d)return d;}
    }
   }
  }
  return undefined;
 }
 parcels(s:ArbitrationState,level:AreaSelection['level']){
  const clock=this.front.clockAt(s.time),bases=this.baseBordersAt?.(s.time);
  const owners=s.subject?[s.subject]:[...(s.factions?.red??[s.pair[0]]),...(s.factions?.blue??[s.pair[1]])];
  const sources=owners.flatMap(from=>{
   const codes=new Set(s.candidates.flatMap(c=>c.from===from&&c.sourceCountry?[c.sourceCountry]:[]));
   const native=this.resolveCode(from,clock);
   if(native)codes.add(native);
   return [...codes].map(code=>({from,code,base:bases?.[from]}));
  });
  return loadParcels(level,sources);
 }
 async pickArea(selection:AreaSelection,session:string,revision:number):Promise<Partial<ArbitrationCandidate>>{
  return this.run({action:'hit',selection,session,revision}) as unknown as Promise<Partial<ArbitrationCandidate>>;
 }

 private snapshots(){
  const scene=this.front.scene!;
  let snapshots=this.territorySnapshots.get(scene);
  if(!snapshots)this.territorySnapshots.set(scene,snapshots=new LiveTerritorySnapshots());
  return snapshots;
 }
 private async materialize(tr:FactionTransition){
  const clock=this.front.clockAt(tr.time);
  await this.snapshots().materialize(this.front.scene?.transitions??[],tr,id=>this.resolveCode(id,clock),loadLiveTerritoryAtlas,
   ()=>this.baseBordersAt?.(tr.time));
 }
 async directAnnex(cmd:{from:string;to:string;title?:string;summary?:string;mapMarker?:MapMarkerOption}){
  if(this.front.remote&&this.remote)return this.remote('annex',cmd);
  if(this.busy)throw Error('正在处理仲裁');
  const f=this.front;
  if((!f.active&&!f.scene?.peacetime)||!f.scene||f.scene.showcase||f.scene.settlement)throw Error('请先开始一场尚未终局的交战或战前录制');
  if(this.current?.phase==='draft')throw Error('请先完成或取消当前草案');
  const {from,to}=cmd;
  if(!from||!to||from===to)throw Error('直接吞并须指定不同的被吞并国 from 与吞并方 to');
  const clock=f.clockAt(f.time);
  if(clock.annexed.includes(from))throw Error(`${from} 已被吞并`);
  const cur=clock.activeFactions;
  this.busy=true;
  try{
   const tNow=Number(f.time.toFixed(3));
   const fromSide:FactionSide=cur.red.includes(from)?'red':cur.blue.includes(from)?'blue':'neutral';
   const toSide:FactionSide=cur.red.includes(to)?'red':cur.blue.includes(to)?'blue':'neutral';
   const settlement:Settlement={
    time:tNow,
    pair:[from,to],
    factions:cur,
    claims:[],
    topology:'adm-v1',affectedIds:[from,to],borders:[[],[]],
    annex:{from,to},
    sequence:directAnnexSequence(from,to)
   };
   const tr:FactionTransition={
    id:`tr-annex-${from}-${Date.now().toString(36)}`,
    time:tNow,
    duration:2,
    kind:'annex',
    country:from,
    targetCountry:to,
    fromSide,
    toSide,
    ...(cmd.title?{title:cmd.title}:{}),
    ...(cmd.summary?{summary:cmd.summary}:{}),
    settlement
   };
   await this.materialize(tr);
   this.scene=f.scene;
   f.scene.transitions=[...(f.scene.transitions??[]),tr];
   this.emitMarker({
    id:'auto-tr-'+tr.id,
    time:tr.time,
    kind:'annex',
    defaultMarker:'surrender',
    title:cmd.title||`${COUNTRY_ZH_NAMES[to]||to}吞并${COUNTRY_ZH_NAMES[from]||from}`,
    point:this.resolveAnchor(from,settlement.countryBorders),
    side:toSide!=='neutral'?toSide:fromSide,
    countries:[to,from],
    option:cmd.mapMarker
   });
   await this.transitionConfirmed?.(tr);
   this.changed?.();f.redraw();
   return tr;
  }finally{this.busy=false;}
 }
 async splitCountry(cmd:{country:string;newName:string;newId?:string;side?:FactionSide;capital?:string|{city?:string;point?:Point};remainId?:string;remainName?:string;remainSide?:FactionSide;remainCapital?:string|{city?:string;point?:Point};regions?:(AreaSelection|string)[];direction?:'east'|'west'|'north'|'south';title?:string;summary?:string;mapMarker?:MapMarkerOption}){
  if(this.front.remote&&this.remote)return this.remote('split',cmd);
  if(this.busy)throw Error('正在处理仲裁');
  const f=this.front;
  if((!f.active&&!f.scene?.peacetime)||!f.scene||f.scene.showcase||f.scene.settlement)throw Error('请先开始一场尚未终局的交战或战前录制');
  if(this.current?.phase==='draft')throw Error('请先完成或取消当前草案');
  const country=cmd.country?.trim();
  const newName=cmd.newName?.trim();
  if(!country||!newName)throw Error('国家分裂须指定原国家与新政权名称');
  const slug=country.replace(/[^a-zA-Z0-9_-]/g,'')||'state';
  const newId=(cmd.newId?.trim()||`split-${slug}-${Date.now().toString(36)}`);
  const side:FactionSide=cmd.side==='red'||cmd.side==='blue'||cmd.side==='neutral'?cmd.side:'neutral';
  const clock=f.clockAt(f.time);
  if(clock.annexed.includes(country))throw Error(`${country} 已被吞并，无法分裂`);
  this.busy=true;
  try{
   const code=this.resolveCode(country,clock);
   const tNow=Number(f.time.toFixed(3));
   const cur=clock.activeFactions;
   const fromSide:FactionSide=cur.red.includes(country)?'red':cur.blue.includes(country)?'blue':'neutral';
   if(!code||country===newId||clock.splitEntities[newId]||this.resolveCode(newId,clock))throw Error('分裂须指定已有母国和未使用的新政权编号');
   const hasRemain=Boolean(cmd.remainId?.trim()||cmd.remainName?.trim());
   const remId=hasRemain?(cmd.remainId?.trim()||`remain-${slug}-${Date.now().toString(36)}`):undefined;
   const remName=hasRemain?(cmd.remainName?.trim()||remId!):undefined;
   const remSide:FactionSide=cmd.remainSide==='red'||cmd.remainSide==='blue'||cmd.remainSide==='neutral'?cmd.remainSide:fromSide;
   if(remId&&(remId===country||remId===newId||clock.splitEntities[remId]||this.resolveCode(remId,clock))){
    throw Error('留存政权编号 remainId 须为未使用的新政权编号');
   }
   const direction=cmd.direction??'east';
   const frozen=this.baseBordersAt?.(tNow)?.[country];
   const geometry:Pick<Settlement,'borders'|'countryBorders'|'sequence'>=await requestUrl('/political-event',{
    action:'split_country',country,code,newId,newName,direction,regions:cmd.regions,
    ...(frozen?{baseBorders:{[country]:frozen}}:{})
   });
   const citiesList=this.citiesResolver?.()??(this.front.scene as any)?.cities??[];
   const splitCapital=cmd.capital
    ?resolveCityCapital(geometry.countryBorders?.[newId],citiesList,cmd.capital)
    :resolveSplitTemporaryCapital(geometry.countryBorders?.[newId],citiesList,cmd.regions,newName);
   const split:SplitEntitySpec={id:newId,name:newName,parentCountry:country,parentCode:code,side,direction,...(splitCapital?{capital:splitCapital}:{})};
   let splitRemain:SplitEntitySpec|undefined;
   const countryBorders={...(geometry.countryBorders??{})};
   const affectedIds=[country,newId];
   if(remId&&remName){
    if(countryBorders[country])countryBorders[remId]=countryBorders[country];
    affectedIds.push(remId);
    const remCap=cmd.remainCapital
     ?resolveCityCapital(countryBorders[remId],citiesList,cmd.remainCapital)
     :resolveSplitTemporaryCapital(countryBorders[remId],citiesList,undefined,remName);
    splitRemain={id:remId,name:remName,parentCountry:country,parentCode:code,side:remSide,...(remCap?{capital:remCap}:{})};
   }
   const settlement:Settlement={
    time:tNow,pair:[remId||country,newId],factions:cur,claims:[],affectedIds,...geometry,countryBorders
   };
   const tr:FactionTransition={
    id:`tr-split-${newId}-${Date.now().toString(36)}`,
    time:tNow,
    duration:2.6,
    kind:'split',
    country,
    fromSide,
    toSide:side,
    split,
    ...(splitRemain?{splitRemain}:{}),
    ...(cmd.title?{title:cmd.title}:{}),
    ...(cmd.summary?{summary:cmd.summary}:{}),
    settlement
   };
   this.scene=f.scene;
   f.scene.transitions=[...(f.scene.transitions??[]),tr];
   this.emitMarker({
    id:'auto-tr-'+tr.id,
    time:tr.time,
    kind:'split',
    defaultMarker:'coup',
    title:cmd.title||`${newName}分裂独立`,
    point:split.capital?.point??this.resolveAnchor(newId,settlement.countryBorders),
    side,
    countries:[remId||country,newId],
    borders:settlement.countryBorders,
    option:cmd.mapMarker
   });
   await this.transitionConfirmed?.(tr);
   this.changed?.();f.redraw();
   return tr;
  }finally{this.busy=false;}
 }
 async setCapital(cmd:{country:string;city:string|{city?:string;point?:Point};title?:string;text?:string;mapMarker?:MapMarkerOption}){
  if(this.front.remote&&this.remote)return this.remote('capital',cmd);
  if(this.busy)throw Error('正在处理仲裁');
  const f=this.front;
  if((!f.active&&!f.scene?.peacetime)||!f.scene||f.scene.showcase||f.scene.settlement)throw Error('请先开始一场尚未终局的交战或战前录制');
  if(this.current?.phase==='draft')throw Error('请先完成或取消当前草案');
  const country=cmd.country?.trim();
  if(!country||!cmd.city)throw Error('重定都须指定国家与目标首都城市');
  const clock=f.clockAt(f.time);
  if(clock.annexed.includes(country))throw Error(`${country} 已被吞并，无法重定都`);
  this.busy=true;
  try{
   const tNow=Number(f.time.toFixed(3));
   const cur=clock.activeFactions;
   const curSide:FactionSide=cur.red.includes(country)?'red':cur.blue.includes(country)?'blue':'neutral';
   const citiesList=this.citiesResolver?.()??(this.front.scene as any)?.cities??[];
   const polys=this.baseBordersAt?.(tNow)?.[country];
   const cap=resolveCityCapital(polys,citiesList,cmd.city);
   const zhCountry=clock.splitEntities[country]?.name||COUNTRY_ZH_NAMES[country]||country;
   const tr:FactionTransition={
    id:`tr-cap-${country.replace(/[^a-zA-Z0-9_-]/g,'')||'state'}-${Date.now().toString(36)}`,
    time:tNow,
    duration:0.2,
    kind:'capital',
    country,
    fromSide:curSide,
    toSide:curSide,
    capital:cap,
    title:cmd.title||`${zhCountry}定都${cap.name}`,
    summary:cmd.text||`${zhCountry}正式宣布定都${cap.name}`
   };
   this.scene=f.scene;
   f.scene.transitions=[...(f.scene.transitions??[]),tr];
   this.emitMarker({
    id:'auto-tr-'+tr.id,
    time:tr.time,
    kind:'custom',
    defaultMarker:'mobilize',
    title:tr.title!,
    point:cap.point,
    side:curSide,
    countries:[country],
    option:cmd.mapMarker
   });
   await this.transitionConfirmed?.(tr);
   this.changed?.();f.redraw();
   return tr;
  }finally{this.busy=false;}
 }
 async mergeCountries(cmd:{countries:string[];newName:string;newId?:string;side?:FactionSide;color?:[number,number,number];title?:string;summary?:string;mapMarker?:MapMarkerOption}){
  if(this.front.remote&&this.remote)return this.remote('merge',cmd);
  if(this.busy)throw Error('正在处理仲裁');
  const f=this.front;
  if((!f.active&&!f.scene?.peacetime)||!f.scene||f.scene.showcase||f.scene.settlement)throw Error('请先开始一场尚未终局的交战或战前录制');
  if(this.current?.phase==='draft')throw Error('请先完成或取消当前草案');
  const countries=[...new Set((cmd.countries||[]).map(s=>String(s).trim()).filter(Boolean))];
  const newName=cmd.newName?.trim();
  if(countries.length<2||!newName)throw Error('整体合并须指定至少两个源国家与新政权名称');
  const clock=f.clockAt(f.time);
  const pendingMergers=(f.scene.transitions??[]).filter(tr=>tr.merge&&tr.time<=f.time&&tr.time+tr.duration>f.time);
  for(const cid of countries){
   if(clock.annexed.includes(cid)||pendingMergers.some(tr=>tr.merge!.countries.includes(cid)))throw Error(`${cid} 已被合并或吞并`);
   if(!this.resolveCode(cid,clock)&&!clock.splitEntities[cid]&&!this.baseBordersAt?.(f.time)?.[cid]?.length){
    throw Error(`未找到可合并国家 ${cid}`);
   }
  }
  const slug=newName.replace(/[^a-zA-Z0-9_-]/g,'')||'union';
  const newId=(cmd.newId?.trim()||`merge-${slug}-${Date.now().toString(36)}`);
  if(countries.includes(newId)||clock.splitEntities[newId]||pendingMergers.some(tr=>tr.merge!.id===newId)||this.resolveCode(newId,clock)){
   throw Error('整体合并须使用未占用的新政权编号 newId');
  }
  const cur=clock.activeFactions;
  const sideOf=(id:string):FactionSide=>cur.red.includes(id)?'red':cur.blue.includes(id)?'blue':'neutral';
  const prevSides=countries.map(sideOf);
  const allSame=prevSides.every(s=>s===prevSides[0]);
  const fromSide:FactionSide=allSame?prevSides[0]:'neutral';
  const hasRed=prevSides.includes('red'),hasBlue=prevSides.includes('blue');
  const side:FactionSide=cmd.side==='red'||cmd.side==='blue'||cmd.side==='neutral'
   ?cmd.side
   :(hasBlue&&!hasRed?'blue':hasRed&&!hasBlue?'red':'neutral');
  const rgb=Array.isArray(cmd.color)&&cmd.color.length===3&&cmd.color.every(n=>Number.isFinite(Number(n)))
   ?cmd.color.map(n=>Math.max(0,Math.min(255,Math.round(Number(n))))) as [number,number,number]
   :undefined;
  this.busy=true;
  try{
   const tNow=Number(f.time.toFixed(3));
   const merge:MergeEntitySpec={
    id:newId,
    name:newName,
    countries,
    side,
    ...(rgb?{rgb}:{})
   };
   const settlement:Settlement={
    time:tNow,
    pair:[countries[0],newId],
    factions:cur,
    claims:[],
    topology:'adm-v1',
    affectedIds:[...countries,newId],
    borders:[[],[]],
    sequence:mergeCountriesSequence(countries,newId,newName)
   };
   const tr:FactionTransition={
    id:`tr-merge-${newId}-${Date.now().toString(36)}`,
    time:tNow,
    duration:2.6,
    kind:'merge',
    country:countries[0],
    fromSide,
    toSide:side,
    merge,
    ...(cmd.title?{title:cmd.title}:{}),
    ...(cmd.summary?{summary:cmd.summary}:{}),
    settlement
   };
   await this.materialize(tr);
   this.scene=f.scene;
   f.scene.transitions=[...(f.scene.transitions??[]),tr];
   this.emitMarker({
    id:'auto-tr-'+tr.id,
    time:tr.time,
    kind:'annex',
    defaultMarker:'coup',
    title:cmd.title||`${newName}成立`,
    point:this.resolveAnchor(newId,settlement.countryBorders),
    side,
    countries:[newId,...countries],
    option:cmd.mapMarker
   });
   await this.transitionConfirmed?.(tr);
   this.changed?.();f.redraw();
   return tr;
  }finally{this.busy=false;}
 }
 addChronicleEvent(entry:{kind:BattleChronicleKind;title:string;text?:string;time?:number;badge?:string;side?:FactionSide;marker?:BattleMapMarkerKind;point?:Point;to?:Point;scale?:number}){
  if(this.front.remote&&this.remote)return this.remote('chronicle',{...entry,point:entry.point&&{world:entry.point},to:entry.to&&{world:entry.to}});
  const f=this.front;
  if(!f.active||!f.scene)throw Error('请先开始交战');
  const res=f.writeChronicle(entry);
  this.changed?.();
  return res;
 }
 async sync(){
  const current=this.current;
  if(this.front.remote)return;
  if(this.busy||current?.phase!=='draft')return;
  const result=await request({action:'status',session:current.session,since:current.revision});
  if(result.phase&&this.current===current)this.apply(result);
 }
 confirmFrozenStatusQuo(state:ArbitrationState){
  const time=this.front.time;
  if(Math.abs(state.time-time)>1e-6||!useKnownFrozenBorders(state.preview,this.baseBordersAt?.(time)??{})){
   throw Error('当前冻结版图已变化');
  }
  this.scene=this.front.scene;
  this.front.pause();
  this.apply(state);
 }
 async finish(cmd:{action:'confirm'|'cancel';session?:string;revision?:number;mapMarker?:MapMarkerOption}){
  const s=this.current;
  if(s?.phase!=='draft')throw Error('当前没有待确认的停战仲裁草案');
  if((cmd.session!==undefined&&cmd.session!==s.session)||(cmd.revision!==undefined&&cmd.revision!==s.revision))throw Error('仲裁草案已更新');
  const command={...cmd,session:s.session,revision:s.revision};
  if(this.front.remote&&this.remote){await this.remote('finish_settlement',{...command,includeImage:false});return;}
  await this.run(command);
 }
 async run(cmd:ArbitrationCommand&{mapMarker?:MapMarkerOption}):Promise<ArbitrationState>{
  if(this.front.remote&&this.remote)return this.remote('arbitration',cmd);
  if(this.busy)throw Error('正在处理仲裁');
  let froze=false;
  this.busy=true;
  try{
   if(cmd.action==='begin'){
    if(this.current?.phase==='draft'){
     if(cmd.exitReason&&(this.current.subject!==cmd.subject||this.current.exitReason!==cmd.exitReason))
      throw Error('已有其他仲裁草案，请先确认或取消');
     return this.current;
    }
    const f=this.front;
    if(!f.active||!f.scene||f.scene.showcase||f.scene.settlement)throw Error('请先开始一场尚未仲裁的交战');
    const factions=f.activeFactions();
    if(cmd.exitReason){
     if(cmd.exitReason!=='peace'&&cmd.exitReason!=='surrender'||cmd.confirmOnBegin)throw Error('请先创建单独停战草案，再确认国界');
     if(f.clockAt(f.time).activeTransition)throw Error('请等待当前阵营过渡结束');
     const subject=cmd.subject;
     const side=subject&&factions.red.includes(subject)?'red':subject&&factions.blue.includes(subject)?'blue':undefined;
     if(!side)throw Error('单独媾和或投降只适用于当前参战国');
     cmd={...cmd,fromSide:side,toSide:'neutral',mode:factions[side].length===1?'terminal':'switch'};
    }
    const mode=cmd.mode==='switch'?'switch':'terminal';
    if(mode==='switch'){
     if(!cmd.subject||!cmd.fromSide||!cmd.toSide)throw Error('阵营转换必须指定 subject、fromSide 与 toSide');
     if(cmd.fromSide!=='red'&&cmd.fromSide!=='blue')throw Error('只有当前交战国需要走割地换边流程；中立国请直接入场');
     if(!factions[cmd.fromSide].includes(cmd.subject))throw Error(`${cmd.subject} 不在 ${cmd.fromSide} 阵营中`);
     if(cmd.toSide!=='neutral'&&cmd.toSide===(cmd.fromSide as FactionSide))throw Error('目标阵营不能与原阵营相同');
    }
    this.state=undefined;this.scene=f.scene;this.wasPlaying=f.playing;f.pause();f.frozen=true;froze=true;
    const time=f.time;
    const statusQuoOnly=cmd.statusQuoOnly&&mode==='terminal'&&!cmd.exitReason;
    const occupation=statusQuoOnly?undefined:await this.frozenOccupation(time,Boolean(cmd.localFrontline));
    const allCountries=[...new Set([...factions.red,...factions.blue])];
    const pair:[string,string]=mode==='switch'&&cmd.subject
     ?[cmd.subject,(cmd.fromSide==='red'?factions.blue[0]:factions.red[0])||cmd.subject]
     :[factions.red[0],factions.blue[0]];
    const codeMap=this.codes(allCountries);
    const clock=f.clockAt(time);
    const historic=new Set(allCountries);
    for(const t of f.scene.transitions??[]){
     if(t.time>time)continue;
     historic.add(t.country);
     if(t.targetCountry)historic.add(t.targetCountry);
     for(const id of t.merge?.countries??[])historic.add(id);
     for(const id of t.settlement?.affectedIds??[])historic.add(id);
     for(const c of t.settlement?.claims??[]){historic.add(c.from);historic.add(c.to);}
    }
    const frozen=this.baseBordersAt?.(time);
    const baseBorders=frozen&&Object.fromEntries(allCountries.filter(id=>Object.hasOwn(frozen,id)).map(id=>[id,frozen[id]]));
    const script=(cmd as ArbitrationCommand & {script?:BattleScript}).script??this.script();
    const territoryCodes=Object.fromEntries([...historic].map(id=>[id,this.resolveCode(id,clock)]));
    const frontline=cmd.localFrontline&&!statusQuoOnly?sampleArbitrationFront(f):undefined;
    const windows=frontline?.map(([x,y])=>{
     const r=182000*Math.cosh(y/6378137);
     return [x-r,y-r,x+r,y+r];
    });
    const occupiedExtent=occupation&&occupationExtent(occupation);
    if(windows&&occupiedExtent)windows.push(occupiedExtent);
    const candidateCodes=windows&&[...new Set([...historic].flatMap(id=>{
     const code=territoryCodes[id];
     if(!code)return [];
     const bounds=this.territorySourceBounds?.(id,code);
     if(!bounds?.length||bounds.some(b=>windows.some(w=>b[0]<=w[2]&&b[1]<=w[3]&&b[2]>=w[0]&&b[3]>=w[1])))return [code];
     return [];
    }))];
    const shared=cmd.frozenRef&&baseBorders&&allCountries.every(id=>Object.hasOwn(baseBorders,id))?cmd.frozenRef:undefined;
    const snapshot={
     ...cmd,
     frozenRef:shared,
     mode,
     time,
     pair,
     factions,
     script:script&&arbitrationScript(script),
     codes:codeMap,
     territoryCodes,
     ...(!shared&&baseBorders?{baseBorders}:{}),
     ...(frontline?{frontline,candidateCodes}:{}),
     occupation
    };
    let result;
    try{result=await request(snapshot);}
    catch(e){
     if(!shared||!(e instanceof Error)||!e.message.includes('FROZEN_REF_UNAVAILABLE'))throw e;
     result=await request({...snapshot,frozenRef:undefined,baseBorders});
    }
    if(result.frozenRef&&baseBorders)useKnownFrozenBorders(result.preview,baseBorders);
    this.apply(result);
   }else if(cmd.action==='counties'||cmd.action==='hit'){
    const s=this.current;if(!s)throw Error('请先冻结战局');
    if(cmd.session&&cmd.session!==s.session)throw Error('仲裁草案已变化');
    return await request({...cmd,session:s.session,revision:cmd.revision??s.revision,...await this.deferredFront(s)});
   }else{
    const s=this.current;if(!s)throw Error('请先冻结战局');
    if(cmd.session&&cmd.session!==s.session)throw Error('仲裁草案已变化');
    const {mapMarker,...restCmd}=cmd;
    const finishing=cmd.action==='confirm'||cmd.action==='cancel';
    if(finishing&&(s.phase!=='draft'||(cmd.revision!==undefined&&cmd.revision!==s.revision)))throw Error('草案已更新，请重新查看');
    const closeReceipt=finishing&&!restCmd.statusQuoOnly;
    const wire=await request({...restCmd,session:s.session,revision:cmd.revision??s.revision,...(closeReceipt?{closeReceipt:true}:{}),
     ...(!finishing&&cmd.action!=='status'?await this.deferredFront(s):{})});
    if(cmd.action==='status'&&!wire.phase)return s;
    // Older local hosts return the full state even if asked for a receipt.
    const res:ArbitrationState=closeReceipt&&!wire.preview?closedDraft(s,wire):wire;
    if(res.phase==='confirmed'&&mapMarker){
     const marker=confirmedDraftMarker(res,id=>COUNTRY_ZH_NAMES[id]||id);
     this.emitMarker({...marker,point:this.resolveAnchor(marker.focus,res.preview.countryBorders),option:mapMarker});
    }
    this.apply(res);
   }
   return this.current!;
  }catch(e){
   if(froze&&this.scene===this.front.scene&&!this.current?.preview){
    this.front.frozen=false;if(this.wasPlaying)this.front.play();
   }
   throw e;
  }finally{this.busy=false;}
 }
 private async frozenOccupation(time:number,allowMissing:boolean){
  const f=this.front,scene=f.scene,deadline=performance.now()+120000;
  const simTime=f.getSimTime(time);
  while(!f.colors||f.colors.revision!==f.colorRevision||Math.abs(f.colors.requestedTime-simTime)>1e-7){
   if(f.error||performance.now()>deadline||scene!==f.scene||Math.abs(f.time-time)>1e-7)throw Error(f.error||'冻结时刻尚未算完');
   if(!f.colorPending){f.colorRevision++;f.updateColors();}
   await new Promise(r=>setTimeout(r,15));
  }
  if(Math.abs(f.time-time)>1e-7)throw Error('冻结时刻已变化');
  if(f.colors.occupationError&&!allowMissing)throw Error(f.colors.occupationError);
  return f.modelData?freezeOccupation(time,f.modelData,f.colors.controlPaint,f.colors.highlightAt):undefined;
 }

 private async deferredFront(s:ArbitrationState){
  if(!s.deferredCandidates)return;
  const occupation=await this.frozenOccupation(s.time,true);
  return {frontline:sampleArbitrationFront(this.front),occupation};
 }
}

export function settlementAt(front:Front,time:number):Settlement|undefined{
 const s=front.scene?.preview||front.scene?.settlement;
 return s&&time>=s.time-1e-8?s:undefined;
}

export function arbitrationPanel(panel:HTMLElement,arb:Arbitration,pick:(cb:(p:Point)=>void)=>void,showDraft:()=>void,resume:()=>void,redraw:()=>void){
 const box=document.createElement('section'),levels=document.createElement('div'),note=document.createElement('p');
 const extra=document.createElement('details'),summary=document.createElement('summary'),tools=document.createElement('div');
 const menu=document.createElement('div');
 box.className='arbitration battle-tool-group';box.hidden=true;levels.className=tools.className='choice-row';
 summary.textContent='草案操作';extra.append(summary,tools);const title=document.createElement('h3');title.textContent=battleToolGroups.draft;box.append(title,levels,note,extra);panel.append(box);
 menu.className='surface diplomacy-menu';menu.setAttribute('role','menu');menu.hidden=true;document.body.append(menu);
 let level:AreaSelection['level']=1,session='',processing=false;
 const parcels=new ArbitrationParcelLayer(),layers=new Map<AreaSelection['level'],ReturnType<Arbitration['parcels']>>();
 let menuRequest=0;
 let edits=Promise.resolve(),latestEdit:ArbitrationState|undefined;
 let selected:(AreaSelection&{from:string;to?:string})|undefined;
 let message='';
 const say=(text:string)=>{message=text;note.textContent=text;};
 const name=(id:string)=>COUNTRY_ZH_NAMES[id]||id;
 const close=()=>{menu.hidden=true;menuRequest++;};
 window.addEventListener('pointerdown',e=>{if(!menu.contains(e.target as Node))close();},true);
 window.addEventListener('keydown',e=>{if(e.key==='Escape')close();});
 window.addEventListener('blur',close);window.addEventListener('resize',close);
 const button=(parent:HTMLElement,label:string,fn:()=>unknown,id?:string)=>{
  const b=document.createElement('button');b.type='button';b.textContent=label;
  if(id)b.dataset.battleTool=id;
  if(parent===menu)b.setAttribute('role','menuitem');
  b.onclick=async()=>{
   if(processing)return;
   close();b.disabled=true;
   const exclusive=parent!==menu;
   if(exclusive)processing=true;
   try{if(exclusive)await edits;await fn();}catch(e){say((e as Error).message);}
   finally{if(exclusive)processing=false;b.disabled=false;}
  };parent.append(b);return b;
 };
 const prov=button(levels,'按省',()=>setLevel(1),'province'),county=button(levels,'按县',()=>setLevel(2),'county');
 function setLevel(value:AreaSelection['level']){
  level=value;prov.setAttribute('aria-pressed',String(value===1));county.setAttribute('aria-pressed',String(value===2));
  selected=undefined;close();parcels.set();
  const s=arb.current;if(!s)return;
  const label=value===1?'省':'县';
  say('右键地图上的'+label+'选择割让。');
  const pending=layers.get(value)??arb.parcels(s,value);
  layers.set(value,pending);
  void pending.then(items=>{
   if(s.session!==session||value!==level)return;
   parcels.set(items);say(items.length?'右键地图上的'+label+'选择割让。':'当前割让方没有这一级行政区。');redraw();
  },e=>{
   if(layers.get(value)===pending)layers.delete(value);
   if(s.session===session&&value===level)say(e.message);
  });
 }
 button(tools,'分县',()=>{
  const s=arb.current,item=selected;
  if(!s||!item||item.level!==2)throw Error('请先按县右键选择目标县');
  const points:Point[]=[];
  const step=()=>{
   say(['点击县界起点','点击县界终点','点击划走一侧的内部点'][points.length]);
   pick(p=>{
    if(arb.current?.session!==s.session||arb.current?.revision!==s.revision||arb.current.phase!=='draft')return;
    points.push(p);if(points.length<3){step();return;}
    const {point,level,to}=item;
    void arb.run({action:'preview',session:s.session,revision:s.revision,
     editParcel:{point,level,to,cut:{start:points[0],end:points[1],inside:points[2]}}}).catch(e=>say(e.message));
   });
  };step();
 },'split');
 button(tools,'吞并飞地',()=>arb.run({action:'fill_enclaves',to:selected?.to}),'enclaves');
 button(tools,'预览整国吞并',()=>{
  const s=arb.current!,from=s.subject||selected?.from;
  if(!from)throw Error('请先右键选择割让方的地区');
  const opposite=s.factions?.red.includes(from)?s.factions.blue:s.factions?.red;
  const to=selected?.to||opposite?.[0];if(!to||!opposite?.includes(to))throw Error('请在地图上为该国选择敌对阵营的接收国');
  return arb.run({action:'annex',from,to,session:s.session,revision:s.revision});
 },'annex');
 button(tools,'清空选地',()=>arb.run({action:'preview',session:arb.current!.session,revision:arb.current!.revision}),'clear');
 button(tools,'复制草案链接',async()=>{
  const link=new URL('/',location.origin);link.searchParams.set('arbitration',arb.current!.session);
  await navigator.clipboard.writeText(link.href);say('已复制当前仲裁草案链接');
 },'copy');
 button(tools,'确认国界',async()=>{
  const s=arb.current!;
  const mapMarker=s.exitReason&&s.subject?{marker:s.exitReason==='surrender'?'surrender' as const:'peace' as const,title:name(s.subject)+(s.exitReason==='surrender'?'投降':'单独媾和')}:true;
  await arb.finish({action:'confirm',session:s.session,revision:s.revision,mapMarker});
  if(s.exitReason)resume();
 },'finish');
 button(tools,'取消仲裁',()=>{
  const s=arb.current!;
  return arb.finish({action:'cancel',session:s.session,revision:s.revision});
 },'finish');
 arb.changed=()=>{
  const s=arb.current;box.hidden=s?.phase!=='draft';
  if(!s||s.phase!=='draft'){session='';layers.clear();parcels.set();close();return;}
  if(session!==s.session){
   session=s.session;layers.clear();latestEdit=undefined;extra.open=true;
   if(s.deferredCandidates){level=1;parcels.set();say('点击按省或按县选地，也可直接确认或取消。');}
   else setLevel(1);
   showDraft();
  }
  const hint=s.subject?name(s.subject)+'的停战仲裁':'停战仲裁';
  note.textContent=hint+' · '+s.preview.claims.length+' 项割让\n'+message;
 };
 const timer=setInterval(()=>void arb.sync().catch(e=>say(e.message)),1200);
 window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
 async function open(point:Point,x:number,y:number){
   close();const s=arb.current;
   if(!s||s.phase!=='draft'||processing)return;
   const serial=menuRequest,selection:AreaSelection={point,level};
   try{
    await edits;
    const live=arb.current;
    if(menuRequest!==serial||live?.session!==s.session||live.phase!=='draft')return;
    const hit=await arb.pickArea(selection,live.session,live.revision);
    if(menuRequest!==serial||arb.current?.session!==live.session||arb.current.revision!==live.revision)return;
    if(!hit.from){say('此处没有可割让的'+(level===1?'省':'县'));return;}
    const {from,to:existing,cut}=hit;
    const recipients=[...(live.factions?.red||[live.pair[0]]),...(live.factions?.blue||[live.pair[1]])].filter(id=>id!==from);
    const label=hit.name||(level===1?'省':'县');
    const assign=(to?:string)=>{
     say((to?'正在割让 ':'正在撤销割让 ')+label+'…');
     const apply=async()=>{
      const current=arb.current;
      if(!current||current.session!==live.session||current.phase!=='draft')return;
      const draft=latestEdit?.session===current.session&&latestEdit.revision>current.revision?latestEdit:current;
      latestEdit=await arb.run({action:'preview',session:draft.session,revision:draft.revision,
       editParcel:{...selection,to,remove:!to,...(cut?{cut}:{})}});
      if(session===live.session)say(to?label+' → '+name(to):'已取消割让 '+label);
     };
     edits=edits.then(apply).catch(e=>{if(session===live.session)say(e.message);});
     selected={...selection,from,to};return edits;
    };
    selected={...selection,from,to:existing};
    if(!existing&&recipients.length===1){await assign(recipients[0]);return;}
    const title=document.createElement('strong');title.textContent=label+(existing?' → '+name(existing):'');
    menu.replaceChildren(title);
    for(const id of recipients)button(menu,(existing?'改割让给':'割让给')+name(id),()=>assign(id));
    if(existing)button(menu,'取消割让',()=>assign());
    menu.hidden=false;const bounds=menu.getBoundingClientRect();
    menu.style.left=Math.max(4,Math.min(x,innerWidth-bounds.width-4))+'px';
    menu.style.top=Math.max(4,Math.min(y,innerHeight-bounds.height-4))+'px';
    menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({preventScroll:true});
   }catch(e){say((e as Error).message);}
 }
 return {
  get active(){return arb.current?.phase==='draft'&&!panel.hidden;},
  get owners(){return parcels.owners;},
  open,
  draw(ctx:CanvasRenderingContext2D,cam:Camera,state:MapState){
   const s=arb.current;
   if(s?.phase!=='draft'||panel.hidden)return;
   parcels.draw(ctx,cam,state,s);
  }
 };
}
