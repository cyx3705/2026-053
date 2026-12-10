import {COUNTRY_ALIASES,ISO_COUNTRY_META} from '../../b-code-对战宿主/src/country-names.js';
import {cityAttackOrder,countryColorChronicle,CITY_EVENT_WINDOW_SECONDS,DIRECTOR_ROUND_SECONDS,MAX_CITY_EVENT_GAP_SECONDS,MAX_CITY_EVENTS_PER_WINDOW,MIN_AI_CITY_TARGETS,type CountryColorInput} from '../contracts/director.js';
import {allianceChanges,applyAllianceChanges,closedDraft,finishedFactionTransition,finishedTreaty,inSettlementTheater,type WarFactions,settlementEnd,settlementSubject,statusQuoPreview,type AreaSelection,type ArbitrationCandidate,type ArbitrationCommand,type ArbitrationCountyListResult,type ArbitrationState,type ParcelEdit,type FactionSide,type FactionTransition,type Settlement} from '../contracts/settlement.js';
import {launchRenderBrowser,type Browser,type Page} from '../../b-code-对战宿主/src/render-browser.js';
import {randomUUID} from 'node:crypto';
import {createServer as createHttpServer} from 'node:http';
import {mkdir,readFile,rename,rm,stat,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import type {BattleGuidance,BilibiliPublishConfig,Bounds,Point,FrameConfig,RenderAPI,SharedMapFrame,ViewSettings} from '../../b-code-对战宿主/contracts/index.js';
import type {CountryDirectoryEntry} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/country-directory.js';
import {useKnownFrozenBorders} from '../contracts/territory-replay.js';
import {withFrozenDraft} from './arbitration.js';
import {
 allianceMarkerSpec,confirmedDraftMarker,countryMarkerPlacement,declarationMarkerPlacement,
 BATTLE_MAP_MARKER_KINDS,
 COUNTRY_ZH_NAMES,
 EVENT_DISPLAY_SECONDS,
 REFERENCE_GRID_CELL_METRES,
 SITUATION_DISPLAY_SECONDS,
 computeEncirclementJudgmentMetres,
 computePointPressurePhysics,
 createEmptyBattleScript,
 defaultRoundEventOffset,
 situationEndTime,
 formatBattleScript,
 arbitrationScript,
 battleScriptForStorage,
 formatCameraStatement,
 formatChronicleStatement,
 formatDynamicStatement,
 formatMusicStatement,
 formatOrderStatement,
 formatSituationStatement,
 hasModelEventText,
 isAutoEventFiller,
 isUnaffiliatedArrowOrder,
 isSituationActiveAt,
 parseBattleScript,
 resolveEventDisplayText,
 resolveEventMarkerKind,
 resolveMapMarkerOption,
 resolveTimelineClock,
 scriptFactions,
 sortBattleScript,
 viewerSettingsToDefaults,
 type BattleArbitrationMark,
 type BattleCameraKeyframe,
 type BattleChronicleEvent,
 type BattleChronicleKind,
 type BattleCityTelemetry,
 type BattleDynamicChange,
 type BattleEventSide,
 type BattleEventTelemetry,
 type BattleMapMarkerKind,
 type BattleMusicAnchor,
 type BattleMusicCue,
 type BattleOrderEntry,
 type BattleOrderKind,
 type BattleScript,
 type BattleSituationEntry,
 type BattleTelemetry,
 type MapMarkerOption,
 type MusicFadeCurve
} from '../contracts/battle-script.js';
import {DATA,EXPORTS,ROOT,RUNTIME} from '../../b-code-对战宿主/src/paths.js';
import {isTrafficRevision} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/traffic-field.js';
import {BgmAuditionLedger,auditionBgmTrack,listBgmCatalog,probeAudioDuration,renderBattleSoundtrack,resolveBgmTrack,resolveMusicTimeline} from './bgm.js';
import type {ExportConfig} from '../../b-code-对战宿主/contracts/index.js';
import {generateExportCover,getBilibiliStatus,publishBilibiliVideo,startBilibiliLogin} from '../../b-code-对战宿主/src/bilibili.js';
import {ensureHostHandle,type HostHandle} from '../../b-code-对战宿主/src/host-client.js';
import {DirectorCheckpointStore,resumeSourceStamp,type DirectorCheckpointEntry} from './director-checkpoints.js';
import {DirectorTerritories,directorAtlas} from './director-territories.js';
import {applyCurrentBattleRules} from '../contracts/battle-script.js';
import {readBattleScriptFile,writeBattleScriptFile,type DraftGeometryAssets} from './script-assets.js';
import {clamp,GlobeCamera,sunsetLongitudeForView} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import {terminatorSunLon} from '../contracts/terminator.js';

export type CoordInput =
 | Point
 | string
 | {norm:[number,number]}
 | {anchor:string}
 | {city:string}
 | {world:Point};

export interface DirectorEventInput {
 id?:string;
 delaySeconds?:number;
 title?:string;
 text?:string;
 point?:CoordInput;
 atTime?:number;
 side?:BattleEventSide;
 scale?:number;
 angle?:number;
 curvature?:number;
 mapMarker?:MapMarkerOption;
}

type ChronicleInput={id?:string;kind:BattleChronicleKind;title:string;text?:string;atTime?:number;badge?:string;side?:BattleEventSide;countries?:string[];marker?:BattleMapMarkerKind;point?:CoordInput;to?:CoordInput;scale?:number;fillColor?:[number,number,number];freeze?:boolean;mapMarker?:MapMarkerOption;overlay?:boolean;includeImage?:boolean};

interface SituationDefaults {
 time:number;point:Point;minTime?:number;title?:string;side?:BattleEventSide;orderId?:string;orderKind?:BattleOrderKind;
}

export interface MusicCueInput {
 id?:string;
 kind?:'play'|'silence';
 track?:string;
 atTime?:number;
 delaySeconds?:number;
 clipStart?:number;
 duration?:number;
 fadeIn?:number;
 fadeOut?:number;
 crossfade?:number;
 curve?:MusicFadeCurve;
 volume?:number;
 loop?:boolean;
 anchor?:BattleMusicAnchor;
 note?:string;
}

export function enrichPlaceholderRegionName(
 rawName:string,
 bounds:Bounds|undefined,
 point:Point,
 cities:BattleCityTelemetry[]|undefined,
 originalSide?:'red'|'blue'
):string{
 const t=String(rawName||'').trim();
 if(!/^(省|县)\s+\d+$/.test(t)||!cities?.length)return rawName;
 const hasBounds=Boolean(bounds);
 const b=bounds??[point[0]-25000,point[1]-25000,point[0]+25000,point[1]+25000];
 const inside=cities.filter(c=>{
  if(c.owner==='Neutral')return false;
  if(originalSide&&c.homeSide&&c.homeSide!==originalSide)return false;
  if(hasBounds){
   return c.world[0]>=b[0]&&c.world[0]<=b[2]&&c.world[1]>=b[1]&&c.world[1]<=b[3];
  }
  return c.world[0]>=b[0]-5000&&c.world[0]<=b[2]+5000&&c.world[1]>=b[1]-5000&&c.world[1]<=b[3]+5000;
 });
 if(!inside.length)return rawName;
 inside.sort((a,c2)=>{
  const ca=a.capital?1:0,cb=c2.capital?1:0;
  if(ca!==cb)return cb-ca;
  return Math.hypot(a.world[0]-point[0],a.world[1]-point[1])-Math.hypot(c2.world[0]-point[0],c2.world[1]-point[1]);
 });
 const rep=inside[0];
 const label=rep.zhName||rep.name;
 return label?`${label}(${t.replace(/\s+/g,'')})`:rawName;
}

function defaultPointForOrder(order:BattleOrderEntry):Point|undefined{
 if(order.point)return order.point;
 if(order.to)return order.to;
 if(order.target)return order.target;
 if(order.path?.length)return order.path[order.path.length-1];
 if(order.vectors?.length)return order.vectors[0].to;
 if(order.targetPolyline?.length){
  const mid=order.targetPolyline[Math.floor(order.targetPolyline.length/2)];
  return mid;
 }
 if(order.from)return order.from;
 return undefined;
}

function inferEventSide(actor:string|undefined,participants:[string,string],explicitSide?:'red'|'blue'):BattleEventSide{
 if(explicitSide==='red'||explicitSide==='blue')return explicitSide;
 if(!actor)return 'neutral';
 const lower=actor.trim().toLowerCase();
 if(participants[0].toLowerCase()===lower)return 'red';
 if(participants[1].toLowerCase()===lower)return 'blue';
 return 'neutral';
}

function assertModelEventContent(title:unknown,text:unknown):{title:string;text:string}{
 const t=typeof title==='string'?title.trim():'';
 const s=typeof text==='string'?text.trim():'';
 if(isAutoEventFiller(t)&&isAutoEventFiller(s)){
  throw Error('事件标题与说明不能同时留空或使用「战线推进 / 口袋合围 / 战局纪要」等自动占位词；请填写具体事件标题或说明。');
 }
 return{title:t,text:s};
}

function assertNoZeroEventGap(situations:BattleSituationEntry[],fromTime:number,toTime:number,allowZeroEvents=false){
 if(allowZeroEvents||toTime<=fromTime+1e-4)return;
 const activePool=situations.filter(hasModelEventText);
 const pts=new Set<number>([fromTime,toTime]);
 for(const s of activePool){
  const end=situationEndTime(s);
  if(s.time>fromTime+1e-6&&s.time<toTime-1e-6)pts.add(s.time);
  if(end>fromTime+1e-6&&end<toTime-1e-6)pts.add(end);
 }
 const sorted=[...pts].sort((a,b)=>a-b);
 for(let i=0;i+1<sorted.length;i++){
  const a=sorted[i],b=sorted[i+1];
  if(b-a<=0.25)continue;
  const mid=(a+b)*0.5;
  if(!activePool.some(s=>isSituationActiveAt(s,mid))){
   throw Error(`不允许 0 事件推进：时间段 [${a.toFixed(1)}s, ${b.toFixed(1)}s] 没有活跃的事件纪要。请在 commands[].event、events 或 nomos_write_situation 中至少保持 1 个活跃事件（建议 2–3 个并发事件）覆盖该推演时段；仅当确需收尾留白时可传 allowZeroEvents: true。`);
  }
 }
}

function timelineTarget(situations:BattleSituationEntry[],now:number,limit:number,fallback:number,mode:'fixed'|'none'|'next_event'|'all_events',allowZeroEvents=false){
 let target=Math.min(limit,fallback);
 if(mode==='next_event'||mode==='all_events'){
  let endTime:number|undefined;
  for(const event of situations){
   if(!hasModelEventText(event))continue;
   const end=situationEndTime(event);
   if(end>now+0.15)endTime=endTime===undefined?end:mode==='next_event'?Math.min(endTime,end):Math.max(endTime,end);
  }
  if(endTime!==undefined)target=Math.min(limit,endTime);
  else assertNoZeroEventGap(situations,now,Math.min(limit,now+1),allowZeroEvents);
 }
 assertNoZeroEventGap(situations,now,target,allowZeroEvents);
 return target;
}

type CameraInput={mode:'auto'|'overview'|'focus'|'theater';center?:CoordInput;scale?:number;zoom?:number;paddingRatio?:number;countries?:string[]};

function pressureAnchorId(input:CoordInput){
 return typeof input==='string'?input.trim():(input&&typeof input==='object'&&'anchor' in input?String(input.anchor).trim():'');
}

function pressureFrameKey(tel:BattleTelemetry){
 return JSON.stringify([tel.time,tel.anchors.map(a=>[a.id,a.world,a.targetWorld])]);
}

function assertPressureCoverage(tel:BattleTelemetry,assigned=new Set<string>()){
 const missing=tel.anchors.filter(a=>!assigned.has(a.id.toLowerCase())).map(a=>a.id);
 if(missing.length)throw Error(`请在 nomos_issue_commands 的 commands 中逐点填写力度（可填 0）。缺少锚点：${missing.join('、')}`);
}

function inferPointSide(
 input:CoordInput,
 explicitSide:'red'|'blue'|undefined,
 actor:string|undefined,
 tel:BattleTelemetry
):'red'|'blue'|undefined{
 if(explicitSide==='red'||explicitSide==='blue')return explicitSide;
 const id=pressureAnchorId(input);
 if(id){
  const matched=tel.anchors.find(a=>a.id.toLowerCase()===id.toLowerCase());
  if(matched?.side)return matched.side;
  if(/^e?r\d+$/i.test(id))return 'red';
  if(/^e?b\d+$/i.test(id))return 'blue';
 }
 if(actor){
  const lower=actor.trim().toLowerCase();
  const redSet=new Set((tel.factions?.red??[tel.participants[0]]).map(s=>s.toLowerCase()));
  const blueSet=new Set((tel.factions?.blue??[tel.participants[1]]).map(s=>s.toLowerCase()));
  if(redSet.has(lower))return 'red';
  if(blueSet.has(lower))return 'blue';
 }
 return undefined;
}

function collectCapturedCities(
 prevCities:BattleCityTelemetry[],
 nextCities:BattleCityTelemetry[]
):Array<{name:string;zhName?:string;from:string;to:string}>{
 if(!prevCities.length||!nextCities.length)return [];
 const prevByName=new Map(prevCities.map(c=>[c.name,c.owner]));
 const out:Array<{name:string;zhName?:string;from:string;to:string}>=[];
 for(const c of nextCities){
  const prev=prevByName.get(c.name);
  if(prev&&prev!==c.owner){
   out.push({name:c.name,...(c.zhName?{zhName:c.zhName}:{}),from:prev,to:c.owner});
  }
 }
 return out;
}

function collectCompletedEvents(situations:BattleSituationEntry[],prevTime:number,newTime:number):BattleEventTelemetry[]{
 if(newTime<=prevTime+1e-6)return [];
 const done:BattleEventTelemetry[]=[];
 for(const s of situations){
  const end=situationEndTime(s);
  if(end>prevTime+1e-6&&end<=newTime+1e-6){
   done.push({
    id:s.id,
    time:s.time,
    duration:SITUATION_DISPLAY_SECONDS,
    endTime:end,
    remainingSeconds:0,
    title:s.title,
    text:s.text,
    side:s.side||'neutral',
    point:s.point??null,
    norm:null,
    inView:true,
    ...(s.orderId?{orderId:s.orderId}:{})
   });
  }
 }
 done.sort((a,b)=>a.endTime-b.endTime||a.id.localeCompare(b.id));
 return done;
}

function upsertById<T extends {id:string}>(list:T[],entry:T){
 const idx=list.findIndex(s=>s.id===entry.id);
 if(idx>=0)list[idx]=entry;else list.push(entry);
}

function computeBattleGuidance(tel:BattleTelemetry,_duration:number):BattleGuidance{
 const b=tel.sceneBounds;
 const widthMeters=Math.max(1000,b[2]-b[0]),heightMeters=Math.max(1000,b[3]-b[1]);
 const spanWorld=Math.max(widthMeters,heightMeters);
 const cellMetres=tel.gridCellMetres&&tel.gridCellMetres>0?tel.gridCellMetres:Math.max(REFERENCE_GRID_CELL_METRES,Math.round(spanWorld/260));
 const {scaleAttenuation,pressureSpeedMultiplier}=computePointPressurePhysics(50,cellMetres);
 const encirclementJudgmentKm=Number((computeEncirclementJudgmentMetres(cellMetres)/1000).toFixed(1));
 return{
  theaterSpanKm:{width:Math.round(widthMeters/1000),height:Math.round(heightMeters/1000)},
  gridCellKm:Number((cellMetres/1000).toFixed(2)),
  scaleAttenuation:Number(scaleAttenuation.toFixed(3)),
  pressureSpeedMultiplier:Number(pressureSpeedMultiplier.toFixed(3)),
  encirclementJudgmentKm,
  pressureRange:[0,100],
  recommendedProbePressure0to100:[20,35],
  recommendedSteadyPressure0to100:[45,65],
  recommendedBreakthroughPressure0to100:[75,95],
  defaultPushDuration:18,
  notes:[
   '箭头工具已移除，改为在战线可选点施加 0–100 推进压力（point + pressure）。双方使用各自不同的候选点分布，均位于自己地图凹陷处（R0..Rn 为红方凹陷处，B0..Bn 为蓝方凹陷处），不在突出部布点，从而避免长纵深尖刺战线。',
   `当前地面网格约 ${(cellMetres/1000).toFixed(2)} km，点位施压速度乘数为 ${pressureSpeedMultiplier.toFixed(3)}。口袋与边缘包围判定距离约 ${encirclementJudgmentKm} km。`,
   '使用 nomos_attack_city 进攻战区内的城市。推进分阶段执行，地图显示当前阶段的阵营箭头，攻占目标后停止。',
   '仅需在 commands 或 pressures 中填写本轮需要施压的 R*/B*/ER*/EB* 锚点，未提及的锚点默认 0（不推进）；也可填 0 显式确认不动。',
   '战线施压（commands / pressures）只做推演、不再自动生成「战线推进 / 口袋合围」等默认字样；地图烘焙字样只能由模型通过 commands[].event、events 或 nomos_write_situation 主动指定具体战况短句。',
   '一次城市进攻推进20秒。至少填写三座不同城市，每座可用 delaySeconds 指定本轮内的开始秒数，省略时立即下令。',
   '每条连续战线（及孤立起义口袋）按自身跨度独立缩放推进尺度与作用半径：小口袋维持精细小尺度，大跨度主战线自动放大；支持直接对远端孤立口袋传入 world 坐标与 side 发起 push / pincer 扩张。'
  ]
 };
}

interface FinishSettlementOptions {
 action:'confirm'|'cancel';
 session?:string;
 revision?:number;
 mapMarker?:MapMarkerOption;
 continueAfter?:boolean;
 includeImage?:boolean;
}
export interface DirectorOptions {
 externalUrl?:string;
 draftDirectory?:string;
 countryDirectory?:()=>Promise<CountryDirectoryEntry[]>;
 exportVideo?:(url:string,config:ExportConfig,signal:AbortSignal,progress:(value:number,message:string)=>void)=>Promise<string>;
}

let rosterCountries:Map<string,string>|undefined;
function rosterCountryId(country:string){
 if(!rosterCountries){
  rosterCountries=new Map(Object.entries(COUNTRY_ALIASES).map(([name,id])=>[name.toLowerCase(),id]));
  for(const [iso,[id,name]] of Object.entries(ISO_COUNTRY_META)){
   for(const key of [iso,id,name])rosterCountries.set(key.toLowerCase(),id);
  }
 }
 const id=rosterCountries.get(country.toLowerCase());
 if(!id)throw Error('未知国家：'+country);
 return id;
}

 type PreviewSelection=AreaSelection|{label:string};
 type PreviewEdit=PreviewSelection&{to?:string};

 export class NomosDirector {
  private pendingFactions?:WarFactions;
  private arbitrationSession?:string;
  private draftArbitrationState?:ArbitrationState;
  private arbitrationViews=new Map<string,{session:string;revision:number;selections:Map<string,AreaSelection>}>();
  get activeArbitration(){return this.arbitrationSession;}
  private resetSettlementDraft(){
   this.arbitrationSession=undefined;
   this.draftArbitrationState=undefined;
   this.arbitrationViews.clear();
  }
  private recordConfirmedArbitration(s:ArbitrationState){
   if(!this.script||s.phase!=='confirmed')return;
   const tr=finishedFactionTransition(s,id=>this.countryDisplayName(id));
   if(tr){
    this.script.transitions=[...(this.script.transitions??[]).filter(t=>t.id!==tr.id),tr];
    this.script.meta.duration=Math.max(this.script.meta.duration,tr.time+tr.duration);
   }else{
    this.script.settlement=finishedTreaty(s);
    this.script.meta.duration=settlementEnd(s.preview);
   }
  }
  async arbitrate(cmd:ArbitrationCommand&{mapMarker?:MapMarkerOption}){
   return this.runLocked(async()=>{
    if(!this.script)throw Error('请先开始战局');
    if(cmd.action==='confirm'||cmd.action==='cancel'){
     const result=await this.finishExistingDraft({...cmd,action:cmd.action,includeImage:false});
     return result.state;
    }
    const page=await this.ensureSession();
    const {mapMarker,...command}=cmd;
    if(command.action==='hit'||command.action==='counties')return this.evalArbitrate(page,command);
    const s=await this.evalArbitrate(page,command.action==='begin'?{...command,script:this.script}:command);
    if(s.phase==='draft'){
     this.arbitrationSession=s.session;
     this.draftArbitrationState=s;
    }else{
     this.resetSettlementDraft();
    }
    if(s.phase==='confirmed'){
     this.recordConfirmedArbitration(s);
     const tel=await this.emitDraftMarker(page,this.frameConfig(),this.telemetry??null,s,mapMarker);
     if(tel){
    this.telemetry=tel;
    if(tel.sceneBounds)await this.alignTerminatorToBounds(tel.sceneBounds);
   }
     await this.persistDraft();
    }
    return s;
   });
  }

  async separatePeace({country,reason='peace'}:{country:string;reason?:'peace'|'surrender'}):Promise<ArbitrationState>{
   if(typeof country!=='string'||!country.trim())throw Error('请选择需要单独媾和或投降的参战国');
   if(reason!=='peace'&&reason!=='surrender')throw Error('reason 必须为 peace 或 surrender');
   return this.arbitrate({action:'begin',subject:country.trim(),exitReason:reason});
  }

  private async evalArbitrate<T=ArbitrationState>(page:Page,cmd:ArbitrationCommand&{script?:BattleScript|null},cached?:ArbitrationState):Promise<T>{
   if(cmd.action==='begin'&&cmd.script&&cmd.statusQuoOnly&&!cmd.confirmOnBegin&&!cmd.frozenRef&&this.telemetry){
    const clock=resolveTimelineClock(this.telemetry.time,scriptFactions(cmd.script.meta),cmd.script.transitions,undefined,cmd.script.chronicles);
    const countries=[...clock.activeFactions.red,...clock.activeFactions.blue];
    if(countries.every(id=>Object.hasOwn(clock.cumulativeBorders,id))){
     const borders=Object.fromEntries(countries.map(id=>[id,clock.cumulativeBorders[id]]));
     const state=await withFrozenDraft(this.telemetry.time,borders,token=>this.evalArbitrate<ArbitrationState&{frozenRef?:string}>(page,{...cmd,frozenRef:token}));
     if(state.frozenRef){useKnownFrozenBorders(state.preview,clock.cumulativeBorders);delete state.frozenRef;}
     return state as T;
    }
   }
   const payload=cmd.script?{...cmd,script:arbitrationScript(cmd.script)}:cmd;
   return this.withCheckpointServer(null,async(url,received)=>{
    const result=await page.evaluate(async({command,url,receipt})=>{
     const state=await(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.arbitrate(command);
     if(receipt&&state.session===command.session&&state.revision===(command.revision??-2)+1&&(state.phase==='confirmed'||state.phase==='cancelled'))return JSON.stringify({closedDraft:true,session:state.session,phase:state.phase,revision:state.revision});
     if(command.action==='begin'&&command.frozenRef&&(state as ArbitrationState&{frozenRef?:string}).frozenRef===command.frozenRef){
      const preview=state.preview;
      return JSON.stringify({...state,preview:{...preview,countryBorders:undefined,borders:[[],[]],sequence:preview.sequence&&{...preview.sequence,shapes:{}}}});
     }
     const json=JSON.stringify(command.action==='status'&&command.since!==undefined&&state.revision===command.since?{revision:command.since}:state);
     if(json.length<1024*1024)return json;
     const response=await fetch(url,{method:'POST',body:json});
     if(!response.ok)throw Error('停战数据传输失败 '+response.status);
     return '';
    },{command:payload,url,receipt:Boolean(cached)&&!cmd.statusQuoOnly});
    const state=JSON.parse(result||received()!.toString('utf8'));
    return (state.closedDraft&&cached?closedDraft(cached,{session:state.session,revision:state.revision,phase:state.phase}):state) as T;
   });
  }

  private async ensureSettlementDraft(page:Page,statusQuoOnly=false,localFrontline=false):Promise<ArbitrationState>{
   if(this.draftArbitrationState?.phase==='draft'&&this.arbitrationSession){
    if(this.draftArbitrationState.deferredCandidates&&!statusQuoOnly){
     this.draftArbitrationState=await this.evalArbitrate(page,{action:'candidates',session:this.arbitrationSession,revision:this.draftArbitrationState.revision});
    }
    return this.draftArbitrationState;
   }
   const s=await this.evalArbitrate(page,{action:'begin',script:this.script,statusQuoOnly,localFrontline});
   this.arbitrationSession=s.session;
   this.draftArbitrationState=s;
   return s;
  }

  getSettlementStatus(){
   const draft=this.draftArbitrationState;
   if(draft?.phase==='draft')return draft;
   const phase=this.script?.settlement?'confirmed':this.script?'no_draft':'no_battle';
   return {phase,time:this.telemetry?.time};
  }

  private resolvePreviewSelection(input:PreviewSelection,level:AreaSelection['level'],view?:string):AreaSelection{
   if(input&&typeof input==='object'&&'label' in input){
    const draft=this.draftArbitrationState,preview=typeof view==='string'?this.arbitrationViews.get(view):undefined;
    if(draft?.phase!=='draft'||!preview||draft.session!==preview.session||draft.revision!==preview.revision)
     throw Error('预览代号已过期，请获取当前草案截图并传入回执中的 view');
    const selected=preview.selections.get(input.label);
    if(selected?.level!==level)throw Error('当前预览中没有该层级的代号');
    return selected;
   }
   if(input?.level!==level||!Array.isArray(input.point)||input.point.length!==2||!input.point.every(Number.isFinite))
    throw Error('请提供世界坐标与行政层级，或预览代号和 view');
   return {point:input.point,level};
  }

  private displayAreas(candidates:ArbitrationCandidate[],s:ArbitrationState,focus?:Bounds){
   const list=candidates.map(c=>({c,to:c.awards?.[0]?.to}));
   list.sort((a,b)=>Number(Boolean(b.to))-Number(Boolean(a.to))||
    Number(Boolean(b.c.bordersRecipient))-Number(Boolean(a.c.bordersRecipient))||
    Number(Boolean(b.c.occupied))-Number(Boolean(a.c.occupied))||
    (b.c.area??0)-(a.c.area??0));
   const important=list.filter(({c,to})=>to||c.occupied||c.bordersRecipient);
   const bounds=focus??(important.length?important:list.slice(0,24)).reduce<Bounds|undefined>((acc,{c})=>acc?
    [Math.min(acc[0],c.bounds[0]),Math.min(acc[1],c.bounds[1]),Math.max(acc[2],c.bounds[2]),Math.max(acc[3],c.bounds[3])]:c.bounds,this.telemetry?.frontBounds??undefined);
   const separation=bounds?Math.max(bounds[2]-bounds[0],bounds[3]-bounds[1])*0.025:0;
   const chosen:typeof list=[];
   for(const entry of list){
    if(chosen.length>=(focus?60:48))break;
    if(!entry.to&&chosen.some(({c})=>Math.hypot(c.point[0]-entry.c.point[0],c.point[1]-entry.c.point[1])<separation))continue;
    chosen.push(entry);
   }
   const markSide=(id:string)=>((s.factions?.red??[s.pair[0]]).includes(id)?'red':'blue') as 'red'|'blue';
   const serial={1:0,2:0};
   const marks:BattleArbitrationMark[]=chosen.map(({c,to})=>({
    label:(c.level===1?'P':'C')+(++serial[c.level]),
    kind:c.level===1?'province':'county',name:c.name,world:c.point,ownerSide:markSide(to??c.from),
    originalSide:markSide(c.from),selected:Boolean(to),occupied:c.occupied,bordersEnemy:c.bordersRecipient
   }));
   const rows=chosen.map(({c,to})=>{
    const whole=Boolean(c.area&&c.awards?.length===1&&c.awards[0].area>=c.area-1);
    return {
     name:c.name,point:c.point,level:c.level,recipients:c.bordersRecipients,bounds:c.bounds,owner:whole?to:c.from,originalOwner:c.from,to,
     selected:Boolean(to),partial:Boolean(to)&&!whole,awards:c.awards,occupied:Boolean(c.occupied),
     bordersEnemy:Boolean(c.bordersRecipient),areaKm2:Math.round((c.area??0)/1e6)
    };
   });
   return {marks,rows,cameraBounds:bounds};
  }

  private async renderArbitrationAreas(page:Page,s:ArbitrationState,candidates:ArbitrationCandidate[],wantImage:boolean,bounds?:Bounds){
   const view=this.displayAreas(candidates,s,bounds);
   const telemetry=await page.evaluate(async opts=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.renderSettlementPreview!(opts),
    {config:{...this.frameConfig(true),renderSurface:wantImage},omitRaster:!wantImage,cameraBounds:view.cameraBounds,marks:view.marks});
   this.telemetry=telemetry;
   if(!wantImage)return {rows:view.rows,imageBase64:''};
   const visible=new Map(telemetry.arbitrationMarks?.map(mark=>[mark.label,mark.norm]));
   const rows=view.rows.flatMap((row,index)=>{
    const {label}=view.marks[index],norm=visible.get(label);
    return norm?[{...row,label,norm}]:[];
   });
   const imageBase64=await this.grabScreenshot(page);
   if(!imageBase64||!rows.length)return {rows:view.rows,imageBase64};
   const viewId=randomUUID();
   for(const [key,saved] of this.arbitrationViews){
    if(saved.session!==s.session||saved.revision!==s.revision)this.arbitrationViews.delete(key);
   }
   if(this.arbitrationViews.size>=8)this.arbitrationViews.delete(this.arbitrationViews.keys().next().value!);
   this.arbitrationViews.set(viewId,{session:s.session,revision:s.revision,
    selections:new Map(rows.map(({label,point,level})=>[label,{point,level}]))});
   return {rows,imageBase64,view:viewId};
  }

  private settlementSummaryPayload(s:ArbitrationState,compact=false){
   return{
    session:s.session,revision:s.revision,phase:s.phase,time:s.time,pair:s.pair,
    ...(s.preview.annex?{annex:s.preview.annex}:{}),
    claims:compact?[]:s.preview.claims.map(c=>({
     point:c.point,level:c.level,name:c.name,from:c.from,to:c.to,...(c.cut?{cut:c.cut}:{})
    }))
   };
  }

  private resolveAnnexPair(annex:boolean|string|{from:string;to?:string},s:ArbitrationState):{from:string;to:string}{
   const f=s.factions||{red:[s.pair[0]],blue:[s.pair[1]]};
   const findIn=(q:string,pool:string[])=>{
    const low=q.trim().toLowerCase();
    return pool.find(cid=>cid.toLowerCase()===low||(COUNTRY_ZH_NAMES[cid]||'').toLowerCase()===low);
   };
   if(typeof annex==='boolean'){
    if(!annex)throw Error('未启用整国吞并。');
    const subject=s.subject??settlementSubject(s.preview);
    const loserSide=f.red.includes(subject)?'red':'blue';
    const winnerSide=loserSide==='red'?'blue':'red';
    if(s.subject)return {from:s.subject,to:f[winnerSide][0]};
    if(f[loserSide].length!==1){
     throw Error(`敌对阵营共有 ${f[loserSide].length} 个国家，请显式传入被吞并国名（如 annex: "${f[loserSide][0]}"）。`);
    }
    return{from:f[loserSide][0],to:f[winnerSide][0]};
   }
   if(typeof annex==='string'){
    const inRed=findIn(annex,f.red);
    if(inRed)return{from:inRed,to:f.blue[0]};
    const inBlue=findIn(annex,f.blue);
    if(inBlue)return{from:inBlue,to:f.red[0]};
    throw Error(`未在当前参战阵营中找到被吞并国 "${annex}"。`);
   }
   const fromStr=String(annex?.from||'');
   const fromRed=findIn(fromStr,f.red);
   const fromBlue=fromRed?undefined:findIn(fromStr,f.blue);
   const fromId=fromRed||fromBlue;
   if(!fromId)throw Error(`未在当前参战阵营中找到被吞并国 "${fromStr}"。`);
   const oppPool=fromRed?f.blue:f.red;
   const toId=annex.to?findIn(annex.to,oppPool):oppPool[0];
   if(!toId)throw Error(`接收国 "${annex.to}" 不在敌对阵营中。`);
   return{from:fromId,to:toId};
  }

  private async finalizeConfirmedArmistice(page:Page,confirmed:ArbitrationState,opts:{mapMarker?:MapMarkerOption;cameraBounds?:Bounds;continueAfter?:boolean;defaultClaimDuration:number;includeImage?:boolean;compact?:boolean}){
   this.recordConfirmedArbitration(confirmed);
   this.resetSettlementDraft();
   const fc={...this.frameConfig(true),renderSurface:opts.includeImage!==false};
   const omitRaster=opts.includeImage===false&&(opts.compact||!confirmed.preview.annex&&!confirmed.preview.claims.length);
   try{
    let tel=await page.evaluate(async o=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.renderSettlementPreview!(o),{config:fc,omitRaster,...(opts.cameraBounds?{cameraBounds:opts.cameraBounds}:{})});
    tel=(await this.emitDraftMarker(page,fc,tel,confirmed,opts.mapMarker))??tel;
    if(opts.continueAfter&&confirmed.mode!=='switch'){
     const cont=await this.politicalDelta(page,'continueAfterSettlement',{},fc);
     if(this.script){
      if(cont.transition)this.script.transitions=[...(this.script.transitions??[]),cont.transition];
      delete this.script.settlement;
      this.script.meta.duration=Math.max(this.script.meta.duration,settlementEnd(confirmed.preview));
     }
     if(cont.telemetry)tel=cont.telemetry;
    }
    this.telemetry=tel;
   }finally{await this.persistDraft();}
   const imageBase64=opts.includeImage===false?'':await this.grabScreenshot(page);
   return{
    ...this.settlementSummaryPayload(confirmed,opts.compact),
    continued:Boolean(opts.continueAfter&&confirmed.mode!=='switch'),
    videoDuration:this.script?.meta.duration,
    settlementDuration:confirmed.preview.sequence?.duration??(confirmed.preview.claims.length?opts.defaultClaimDuration:2),
    imageBase64
   };
  }

  private async closeSettlementState(page:Page,draft:ArbitrationState,action:'confirm'|'cancel',statusQuoOnly?:boolean){
   return this.evalArbitrate(page,{action,session:draft.session,revision:draft.revision,...(statusQuoOnly?{statusQuoOnly}: {})},draft);
  }

  private async finishExistingDraft(params:FinishSettlementOptions){
   const draft=this.draftArbitrationState;
   if(!this.script||!draft||draft.phase!=='draft'||draft.session!==this.arbitrationSession)throw Error('当前没有待确认的停战仲裁草案');
   if(params.action!=='confirm'&&params.action!=='cancel')throw Error('请选择确认或取消草案');
   if(params.session!==undefined&&params.session!==draft.session||params.revision!==undefined&&params.revision!==draft.revision)throw Error('仲裁草案已更新，请重新查看');
   const confirm=params.action==='confirm';
   if(confirm){
    resolveMapMarkerOption(params.mapMarker,'peace');
    await this.restoreAuthoringHistory();
   }
   const page=await this.ensureSession();
   const state=await this.closeSettlementState(page,draft,params.action);
   const wantImage=params.includeImage===true;
   let imageBase64='',continued=false,settlementDuration:number|undefined;
   if(confirm){
    const finalized=await this.finalizeConfirmedArmistice(page,state,{...params,compact:true,defaultClaimDuration:6,includeImage:wantImage});
    ({imageBase64,continued,settlementDuration}=finalized);
    await this.maybeSaveCheckpoint(page,state.mode==='switch'||state.preview.claims.length>0);
   }else{
    this.resetSettlementDraft();
    const config={...this.frameConfig(true),renderSurface:wantImage};
    this.telemetry=await page.evaluate(async o=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.renderSettlementPreview!(o),{config,omitRaster:!wantImage});
    if(wantImage)imageBase64=await this.grabScreenshot(page);
   }
   const summary={action:params.action,phase:state.phase,session:state.session,revision:state.revision,time:state.time,mode:state.mode??'terminal',
    subject:state.subject,exitReason:state.exitReason,fromSide:state.fromSide,toSide:state.toSide,claimsCount:state.preview.claims.length,
    annex:state.preview.annex,continued,factions:this.telemetry?.factions??state.factions,videoDuration:this.script.meta.duration,settlementDuration};
   return {state,summary,imageBase64};
  }

  async finishSettlement(params:FinishSettlementOptions){
   return this.runLocked(async()=>{
    const current=this.draftArbitrationState;
    if(current&&(params.session===undefined||params.session===current.session)&&
      (params.revision===undefined||params.revision>current.revision))await this.refreshArbitration();
    const {summary,imageBase64}=await this.finishExistingDraft(params);
    return {summary,imageBase64};
   },false,false);
  }
  private async signFrozenStatusQuo(page:Page,script:BattleScript){
   const time=this.telemetry?.time;
   if(time===undefined)return;
   const {activeFactions:factions,cumulativeBorders}=resolveTimelineClock(time,scriptFactions(script.meta),script.transitions,undefined,script.chronicles);
   const pair:[string,string]=[factions.red[0],factions.blue[0]];
   if(!pair[0]||!pair[1])return;
   const preview=statusQuoPreview(time,pair,factions);
   if(!useKnownFrozenBorders(preview,cumulativeBorders))return;
   const state:ArbitrationState={session:randomUUID(),phase:'confirmed',mode:'terminal',revision:0,time,pair,factions,preview,candidates:[]};
   await page.evaluate(state=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.confirmFrozenStatusQuo(state),
    {...state,preview:statusQuoPreview(time,pair,factions)});
   return state;
  }

  async continueAfterSettlement(includeImage=true){
   return this.runLocked(async()=>{
    if(!this.script)throw Error('请先开始战局');
    if(!this.script.settlement)throw Error('当前没有已确认的停战协议可继续');
    const page=await this.ensureSession();
    const fc={...this.frameConfig(),renderSurface:includeImage};
    const res=await this.politicalDelta(page,'continueAfterSettlement',{},fc);
    if(res.transition)this.script.transitions=[...(this.script.transitions??[]),res.transition];
    delete this.script.settlement;
    const tel=res.telemetry??this.telemetry??null;
    if(tel){
     this.telemetry=tel;
     this.script.meta.duration=Math.max(this.script.meta.duration,tel.time);
    }
    await this.persistDraft();
    await this.maybeSaveCheckpoint(page,true);
    const imageBase64=includeImage?await this.grabScreenshot(page):'';
    return{summary:{action:'continue_after_settlement',transition:res.transition,factions:res.factions,telemetry:tel},imageBase64};
   });
  }

  async redrawProvinces(params:{
   provinces?:PreviewEdit[];
   verbose?:boolean;
   view?:string;
   annex?:boolean|string|{from:string;to?:string};
   mode?:'replace'|'add'|'remove';
   confirm?:boolean;
   continueAfter?:boolean;
   cancel?:boolean;
   includeImage?:boolean;
   mapMarker?:MapMarkerOption;
  }={}){
   return this.runLocked(async()=>{
    if(!this.script)throw Error('请先开始战局');
    if(this.script.settlement)throw Error('本场战局已完成终局停战与边界确认');
    const page=await this.ensureSession();
    const wantImage=params.includeImage!==false;
    if(params.cancel){
     const {state,imageBase64}=await this.finishExistingDraft({action:'cancel',includeImage:wantImage});
     return {phase:state.phase,session:state.session,revision:state.revision,time:state.time,telemetry:this.telemetry,imageBase64};
    }
    if(params.annex!==undefined&&params.annex!==false&&params.provinces!==undefined){
     throw Error('整国吞并 annex 与按省划界 provinces 不能同时传入');
    }
    const edits=params.provinces?.map(p=>({...this.resolvePreviewSelection(p,1,params.view),to:p.to}));
    const emptyReplacement=edits?.length===0&&(params.mode??'replace')==='replace';
    const confirm=params.confirm??emptyReplacement;
    const statusQuoOnly=confirm&&!params.annex&&(emptyReplacement||params.provinces===undefined&&!this.draftArbitrationState);
    if(statusQuoOnly&&!this.draftArbitrationState){
     const signed=await this.signFrozenStatusQuo(page,this.script)??await this.evalArbitrate<ArbitrationState>(page,{action:'begin',script:this.script,statusQuoOnly:true,confirmOnBegin:true});
     const finalized=await this.finalizeConfirmedArmistice(page,signed,{mapMarker:params.mapMarker,continueAfter:params.continueAfter,defaultClaimDuration:6,includeImage:wantImage});
     await this.maybeSaveCheckpoint(page);
     return finalized;
    }
    const emptyPreview=emptyReplacement&&!confirm&&!wantImage&&!params.annex;
    let s=await this.ensureSettlementDraft(page,statusQuoOnly||emptyPreview,true);
    if(emptyReplacement){
     const mustPreview=!confirm||s.mode==='switch'||Boolean(s.exitReason);
     if(mustPreview&&(s.preview.claims.length||s.preview.annex)){
      s=await this.evalArbitrate(page,{action:'preview',session:s.session,revision:s.revision,statusQuoOnly:true});
      this.draftArbitrationState=s;
     }
     if(emptyPreview)return {...this.settlementSummaryPayload(s),provinces:[],subject:s.subject,imageBase64:''};
    }
    if(params.annex!==undefined&&params.annex!==false){
     const pair=this.resolveAnnexPair(params.annex,s);
     s=await this.evalArbitrate(page,{action:'annex',from:pair.from,to:pair.to,revision:s.revision});
     this.draftArbitrationState=s;
    }else if(edits!==undefined&&!emptyReplacement){
     s=await this.evalArbitrate(page,{action:'preview',edits,editMode:params.mode??'replace',revision:s.revision});
     this.draftArbitrationState=s;
    }
    if(confirm){
     const bounds=statusQuoOnly?undefined:this.displayAreas(s.candidates,s).cameraBounds;
     const confirmed=await this.closeSettlementState(page,s,'confirm',statusQuoOnly);
     const finalized=await this.finalizeConfirmedArmistice(page,confirmed,{mapMarker:params.mapMarker,cameraBounds:bounds,continueAfter:params.continueAfter,defaultClaimDuration:6,includeImage:wantImage});
     await this.maybeSaveCheckpoint(page,!statusQuoOnly);
     return finalized;
    }
    const front=this.telemetry?.frontBounds??this.telemetry?.sceneBounds;
    const candidates=params.verbose?s.candidates:s.candidates.filter(c=>inSettlementTheater(c,front));
    const {rows,imageBase64,view}=await this.renderArbitrationAreas(page,s,candidates,wantImage);
    return {...this.settlementSummaryPayload(s),provinces:rows,subject:s.subject,imageBase64,view};
   });
  }

  async redrawCounties(params:{
   province:PreviewSelection;
   counties?:PreviewEdit[];
   view?:string;
   mode?:'replace_province'|'add'|'remove';
   confirm?:boolean;
   continueAfter?:boolean;
   includeImage?:boolean;
   mapMarker?:MapMarkerOption;
  }){
   return this.runLocked(async()=>{
    if(!this.script)throw Error('请先开始战局');
    if(this.script.settlement)throw Error('本场战局已完成终局停战与边界确认');
    const scope=this.resolvePreviewSelection(params?.province,1,params?.view);
    const edits=params.counties?.map(c=>({...this.resolvePreviewSelection(c,2,params.view),to:c.to}));
    const page=await this.ensureSession(),wantImage=params.includeImage!==false;
    let s=await this.ensureSettlementDraft(page);
    if(edits!==undefined){
     s=await this.evalArbitrate(page,{action:'preview',edits,editMode:params.mode??'replace_province',
      province:scope,revision:s.revision});
     this.draftArbitrationState=s;
    }
    const {province,counties}=await this.evalArbitrate<ArbitrationCountyListResult>(page,{action:'counties',province:scope});
    if(params.confirm){
     const confirmed=await this.closeSettlementState(page,s,'confirm');
     return this.finalizeConfirmedArmistice(page,confirmed,{mapMarker:params.mapMarker,cameraBounds:province.bounds,
      continueAfter:params.continueAfter,defaultClaimDuration:6,includeImage:wantImage});
    }
    const {rows,imageBase64,view}=await this.renderArbitrationAreas(page,s,counties,wantImage,province.bounds);
    return {...this.settlementSummaryPayload(s),province,counties:rows,imageBase64,view};
   });
  }

  async cutCounty(params:{
   county:PreviewSelection;
   view?:string;
   start?:Point;
   end?:Point;
   inside?:Point;
   to?:string;
   remove?:boolean;
   confirm?:boolean;
   continueAfter?:boolean;
   includeImage?:boolean;
   mapMarker?:MapMarkerOption;
  }){
   return this.runLocked(async()=>{
    if(!this.script)throw Error('请先开始战局');
    if(this.script.settlement)throw Error('本场战局已完成终局停战与边界确认');
    const selection=this.resolvePreviewSelection(params?.county,2,params?.view);
    const page=await this.ensureSession(),wantImage=params.includeImage!==false;
    let s=await this.ensureSettlementDraft(page);
    const pick=()=>this.evalArbitrate<Partial<ArbitrationCandidate>>(page,{action:'hit',selection,revision:s.revision});
    const candidate=await pick();
    if(!candidate.from)throw Error('此处没有可割让的县区');
    let county=candidate as ArbitrationCandidate;
    const {start,end,inside}=params;
    if(params.remove||start||end||inside){
     if(!params.remove&&(!start||!end||!inside))throw Error('切线需要起点、终点和拟割让侧内点的世界坐标');
     const cut=!params.remove&&start&&end&&inside?{start,end,inside}:undefined;
     const editParcel:ParcelEdit={...selection,to:params.to,remove:params.remove,removeCut:params.remove,cut};
     s=await this.evalArbitrate(page,{action:'preview',editParcel,revision:s.revision});
     this.draftArbitrationState=s;
     if(!params.confirm)county=await pick() as ArbitrationCandidate;
    }
    if(params.confirm){
     const confirmed=await this.closeSettlementState(page,s,'confirm');
     return this.finalizeConfirmedArmistice(page,confirmed,{mapMarker:params.mapMarker,cameraBounds:county.bounds,
      continueAfter:params.continueAfter,defaultClaimDuration:8,includeImage:wantImage});
    }
    const {rows,imageBase64,view}=await this.renderArbitrationAreas(page,s,[county],wantImage,county.bounds);
    return {...this.settlementSummaryPayload(s),county:rows[0],bounds:county.bounds,imageBase64,view};
   });
  }
  async switchFaction(params:Record<string,unknown>){
   return this.runLocked(async()=>{
    if(!this.script)throw Error('请先开始战局');
    const page=await this.ensureSession();
    const action=String(params?.action||'');
    const wantImage=action==='status'?params.includeImage===true:params.includeImage!==false;
    const fc={...this.frameConfig(),renderSurface:wantImage};
    if(action==='join'){
     const res=await this.politicalDelta(page,'switchFaction',params,fc);
     const tr=res.transition as FactionTransition;
     this.script.transitions=[...(this.script.transitions??[]),...(res.promoted?[res.promoted]:[]),tr];
     if(res.promoted)delete this.script.settlement;
     this.script.meta.duration=Math.max(this.script.meta.duration,tr.time+tr.duration);
     let tel=res.telemetry??this.telemetry??null;
     if(params.mapMarker!==false){
      const pt=res.countryAnchors?.[tr.country]??this.resolveCountryAnchor(tr.country,tel);
      tel=(await this.emitOnMapMarker(page,fc,tel,{
       id:'auto-tr-'+tr.id,
       time:tr.time,
       kind:'war_decl',
       defaultMarker:'war_decl',
       defaultTitle:tr.title||`${this.countryDisplayName(tr.country)}宣战入场`,
       defaultPoint:pt,
       side:tr.toSide,
       countries:[tr.country],
       option:(params.mapMarker??true) as MapMarkerOption
      }))??tel;
     }
     if(tel){
    this.telemetry=tel;
    if(tel.sceneBounds)await this.alignTerminatorToBounds(tel.sceneBounds);
   }
     await this.persistDraft();
     await this.maybeSaveCheckpoint(page);
     const imageBase64=wantImage?await this.grabScreenshot(page):'';
     return{summary:{action:'join',transition:tr,factions:res.factions,telemetry:tel},imageBase64};
    }
    const isFastLeave=action==='leave'||((action==='begin'||action==='switch')&&(params.noCession===true||params.zeroCession===true));
    if(isFastLeave){
     const res=await this.politicalDelta(page,'switchFaction',{...params,action:'leave'},fc);
     const tr=res.transition as FactionTransition;
     this.script.transitions=[...(this.script.transitions??[]),tr];
     this.script.meta.duration=Math.max(this.script.meta.duration,tr.time+tr.duration);
     let tel=res.telemetry??this.telemetry??null;
     if(params.mapMarker!==false){
      const isNeutral=tr.toSide==='neutral';
      const anchors=await this.countryMarkerAnchors(page,[tr.country]);
      const pt=anchors[tr.country]??this.resolveCountryAnchor(tr.country,tel);
      tel=(await this.emitOnMapMarker(page,fc,tel,{
       id:'auto-tr-'+tr.id,
       time:tr.time,
       kind:isNeutral?'treaty':'switch',
       defaultMarker:isNeutral?'peace':'twist',
       defaultTitle:tr.title||(isNeutral?`${this.countryDisplayName(tr.country)}单独停战`:`${this.countryDisplayName(tr.country)}阵前转投`),
       defaultPoint:pt,
       side:isNeutral?tr.fromSide:tr.toSide,
       countries:[tr.country],
       option:(params.mapMarker??true) as MapMarkerOption
      }))??tel;
     }
     if(tel){
    this.telemetry=tel;
    if(tel.sceneBounds)await this.alignTerminatorToBounds(tel.sceneBounds);
   }
     await this.persistDraft();
     await this.maybeSaveCheckpoint(page,true);
     const imageBase64=wantImage?await this.grabScreenshot(page):'';
     return{summary:{action:action==='leave'?'leave':'switch_fast',phase:'confirmed',transition:tr,factions:res.factions,telemetry:tel},imageBase64};
    }
    if(action==='confirm'||action==='cancel'){
     const {state,imageBase64}=await this.finishExistingDraft({action,session:params.session as string|undefined,revision:params.revision as number|undefined,mapMarker:params.mapMarker as MapMarkerOption,includeImage:wantImage});
     const transition=action==='confirm'?this.script.transitions?.find(tr=>tr.id===state.session):undefined;
     const preview={...state.preview,borders:undefined,polygonCounts:state.preview.borders.map(polys=>polys.length)};
     return {summary:{...state,preview,...(transition?{transition}:{}),telemetry:this.telemetry},imageBase64};
    }
    const payload=action==='begin'?{...params,mode:'switch',level:params.level??'1',script:arbitrationScript(this.script),frame:fc}:{...params,mode:'switch',frame:fc};
    const res=await this.politicalDelta(page,'switchFaction',payload,fc);
    if(res.phase==='draft'){this.arbitrationSession=res.session;this.draftArbitrationState=res;}
    else this.resetSettlementDraft();
    let imageBase64:string|undefined;
    let tel=res.telemetry??this.telemetry??null;
    if(res.phase==='confirmed'){
     this.recordConfirmedArbitration(res as ArbitrationState);
     tel=(await this.emitDraftMarker(page,fc,tel,res,params.mapMarker as MapMarkerOption))??tel;
     if(tel){
    this.telemetry=tel;
    if(tel.sceneBounds)await this.alignTerminatorToBounds(tel.sceneBounds);
   }
     await this.persistDraft();
     await this.maybeSaveCheckpoint(page,true);
     if(wantImage)imageBase64=await this.grabScreenshot(page);
    }else if(params.includeImage===true){
     imageBase64=await this.grabScreenshot(page);
    }
    const preview=res.preview?{...res.preview,borders:undefined,polygonCounts:(res.preview.borders||[]).map((p:unknown[])=>p.length)}:undefined;
    return{summary:{...res,...(preview?{preview}:{}),...(tel?{telemetry:tel}:{})},imageBase64};
   });
  }
  async setAlliance(params:Partial<WarFactions>&{declaration?:'red'|'blue';title?:string;summary?:string;mapMarker?:MapMarkerOption;includeImage?:boolean}){
   return this.runLocked(async()=>{
    if(!this.script){
     if(params.declaration!==undefined)throw Error('请先开战再发出宣战事件');
     // Validate shape before looking up names. The directory contains no border polygons.
     const empty:WarFactions={red:[],blue:[]};
     const requested=allianceChanges(empty,params);
     const canonical:WarFactions={red:[],blue:[]};
     for(const {country,toSide} of requested){
      canonical[toSide].push(rosterCountryId(country));
     }
     const current=this.pendingFactions??empty;
     this.pendingFactions=applyAllianceChanges(current,allianceChanges(current,canonical));
     return {summary:{action:'prepare',factions:{red:[...this.pendingFactions.red],blue:[...this.pendingFactions.blue]}},imageBase64:''};
    }
    if(this.arbitrationSession)throw Error('请先完成或取消当前草案');
    resolveMapMarkerOption(params.mapMarker,'mobilize');
    const page=await this.ensureSession();
    const wantImage=params.includeImage!==false;
    const fc={...this.frameConfig(),renderSurface:wantImage};
    const res=await this.politicalDelta(page,'setAlliance',params,fc);
    const tr=res.transition as FactionTransition|null;
    let tel=res.telemetry??this.telemetry??null;
    if(tr){
     this.script.transitions=[...(this.script.transitions??[]),...(res.promoted?[res.promoted]:[]),tr];
     if(res.promoted)delete this.script.settlement;
     this.script.meta.duration=Math.max(this.script.meta.duration,tr.time+tr.duration);
     if(params.mapMarker!==false){
      const marker=allianceMarkerSpec(tr,id=>res.countryAnchors?.[id]??this.resolveCountryAnchor(id,tel),id=>this.countryDisplayName(id));
      tel=(await this.emitOnMapMarker(page,fc,tel,{
       id:'auto-tr-'+tr.id,time:tr.time,...marker,defaultTitle:marker.title,defaultPoint:marker.point,defaultTo:marker.to,option:params.mapMarker??true
      }))??tel;
     }
     if(tel){
    this.telemetry=tel;
    if(tel.sceneBounds)await this.alignTerminatorToBounds(tel.sceneBounds);
   }
     await this.persistDraft();
     await this.maybeSaveCheckpoint(page,true);
    }
    return{summary:{action:'set_alliance',changed:Boolean(tr),transition:tr,factions:res.factions,...(tr?{readyAtTime:Number((tr.time+tr.duration).toFixed(3))}:{}),telemetry:tel},imageBase64:wantImage?await this.grabScreenshot(page):''};
   });
  }
  async directAnnex(params:{from:string;to:string;title?:string;summary?:string;mapMarker?:MapMarkerOption;includeImage?:boolean}){
   return this.runLocked(async()=>{
    if(!this.script)throw Error('请先开始战局');
    if(this.arbitrationSession||this.script.settlement)throw Error('请先完成或取消当前仲裁');
    const page=await this.ensureSession();
    const fc={...this.frameConfig(),renderSurface:params.includeImage!==false};
    const res=await this.politicalDelta(page,'directAnnex',params,fc);
    const tr=res.transition as FactionTransition;
    this.script.transitions=[...(this.script.transitions??[]),tr];
    this.script.meta.duration=Math.max(this.script.meta.duration,tr.time+tr.duration);
    let tel=res.telemetry??this.telemetry??null;
    if(params.mapMarker!==false){
     const targetId=tr.targetCountry||params.to;
     const anchors=await this.countryMarkerAnchors(page,[tr.country]);
     const pt=anchors[tr.country]??this.resolveCountryAnchor(tr.country,tel,tr.settlement?.countryBorders);
     tel=(await this.emitOnMapMarker(page,fc,tel,{
      id:'auto-tr-'+tr.id,
      time:tr.time,
      kind:'annex',
      defaultMarker:'surrender',
      defaultTitle:tr.title||`${this.countryDisplayName(targetId)}吞并${this.countryDisplayName(tr.country)}`,
      defaultPoint:pt,
      side:tr.toSide!=='neutral'?tr.toSide:tr.fromSide,
      countries:[targetId,tr.country],
      option:params.mapMarker??true
     }))??tel;
    }
    if(tel){
    this.telemetry=tel;
    if(tel.sceneBounds)await this.alignTerminatorToBounds(tel.sceneBounds);
   }
    await this.persistDraft();
    await this.maybeSaveCheckpoint(page,true);
    const imageBase64=fc.renderSurface?await this.grabScreenshot(page):'';
    return{summary:{action:'direct_annex',transition:tr,factions:res.factions,telemetry:tel},imageBase64};
   });
  }
  async splitCountry(params:{country:string;newName:string;newId?:string;side?:FactionSide;capital?:string|{city?:string;point?:Point};remainId?:string;remainName?:string;remainSide?:FactionSide;remainCapital?:string|{city?:string;point?:Point};regions?:(AreaSelection|string)[];direction?:'east'|'west'|'north'|'south';title?:string;summary?:string;mapMarker?:MapMarkerOption;includeImage?:boolean}){
   return this.runLocked(async()=>{
    if(!this.script)throw Error('请先开始战局');
    if(this.arbitrationSession||this.script.settlement)throw Error('请先完成或取消当前仲裁');
    const page=await this.ensureSession();
    const fc={...this.frameConfig(),renderSurface:params.includeImage!==false};
    const res=await this.politicalDelta(page,'splitCountry',params,fc);
    const tr=res.transition as FactionTransition;
    this.script.transitions=[...(this.script.transitions??[]),tr];
    this.script.meta.duration=Math.max(this.script.meta.duration,tr.time+tr.duration);
    let tel=res.telemetry??this.telemetry??null;
    if(params.mapMarker!==false){
     const splitId=tr.split?.id;
     const focus=splitId||tr.country;
     const pt=tr.split?.capital?.point??this.resolveCountryAnchor(focus,tel,tr.settlement?.countryBorders);
     const seedAnchors:Record<string,Point>={};
     if(splitId)seedAnchors[splitId]=pt;
     if(tr.splitRemain?.id){
      seedAnchors[tr.splitRemain.id]=tr.splitRemain.capital?.point??this.resolveCountryAnchor(tr.splitRemain.id,tel,tr.settlement?.countryBorders);
     }
     tel=(await this.emitOnMapMarker(page,fc,tel,{
      id:'auto-tr-'+tr.id,
      time:tr.time,
      kind:'split',
      defaultMarker:'coup',
      defaultTitle:tr.title||`${tr.split?.name||params.newName}分裂独立`,
      defaultPoint:pt,
      side:tr.split?.side??tr.toSide,
      countries:[tr.country,...(splitId?[splitId]:[])],
      seedAnchors,
      option:params.mapMarker??true
     }))??tel;
    }
    if(tel){
    this.telemetry=tel;
    if(tel.sceneBounds)await this.alignTerminatorToBounds(tel.sceneBounds);
   }
    await this.persistDraft();
    await this.maybeSaveCheckpoint(page,true);
    const imageBase64=params.includeImage===false?'':await this.grabScreenshot(page);
    return{summary:{action:'split_country',transition:tr,factions:res.factions,telemetry:tel,...(tr.split?.capital?{temporaryCapital:tr.split.capital}:{}),...(tr.splitRemain?.capital?{remainCapital:tr.splitRemain.capital}:{})},imageBase64};
   });
  }
  async setCapital(params:{country:string;city:string|{city?:string;point?:Point};title?:string;text?:string;mapMarker?:MapMarkerOption;includeImage?:boolean}){
   return this.runLocked(async()=>{
    if(!this.script)throw Error('请先开始战局');
    if(this.arbitrationSession||this.script.settlement)throw Error('请先完成或取消当前仲裁');
    const page=await this.ensureSession();
    const fc={...this.frameConfig(),renderSurface:params.includeImage!==false};
    const res=await this.politicalDelta(page,'setCapital',params,fc);
    const tr=res.transition as FactionTransition;
    this.script.transitions=[...(this.script.transitions??[]),tr];
    this.script.meta.duration=Math.max(this.script.meta.duration,tr.time+tr.duration);
    let tel=res.telemetry??this.telemetry??null;
    if(params.mapMarker!==false){
     tel=(await this.emitOnMapMarker(page,fc,tel,{
      id:'auto-tr-'+tr.id,
      time:tr.time,
      kind:'custom',
      defaultMarker:'mobilize',
      defaultTitle:tr.title||`${tr.country}重定都`,
      defaultPoint:tr.capital?.point??this.resolveCountryAnchor(tr.country,tel),
      side:tr.toSide,
      countries:[tr.country],
      option:params.mapMarker??true
     }))??tel;
    }
    if(tel){
     this.telemetry=tel;
     if(tel.sceneBounds)await this.alignTerminatorToBounds(tel.sceneBounds);
    }
    await this.persistDraft();
    await this.maybeSaveCheckpoint(page,true);
    const imageBase64=params.includeImage===false?'':await this.grabScreenshot(page);
    return{summary:{action:'set_capital',transition:tr,factions:res.factions,telemetry:tel,...(tr.capital?{capital:tr.capital}:{})},imageBase64};
   });
  }
  async mergeCountries(params:{countries:string[];newName:string;newId?:string;side?:FactionSide;color?:[number,number,number];title?:string;summary?:string;mapMarker?:MapMarkerOption;includeImage?:boolean}){
   return this.runLocked(async()=>{
    if(!this.script)throw Error('请先开始战局');
    if(this.arbitrationSession||this.script.settlement)throw Error('请先完成或取消当前仲裁');
    const page=await this.ensureSession();
    const fc={...this.frameConfig(),renderSurface:params.includeImage!==false};
    const res=await this.politicalDelta(page,'mergeCountries',params,fc);
    const tr=res.transition as FactionTransition;
    this.script.transitions=[...(this.script.transitions??[]),tr];
    this.script.meta.duration=Math.max(this.script.meta.duration,tr.time+tr.duration);
    let tel=res.telemetry??this.telemetry??null;
    if(params.mapMarker!==false){
     const mergeId=tr.merge?.id||params.newId;
     const focus=mergeId||tr.country;
     const anchors=await this.countryMarkerAnchors(page,[focus]);
     const pt=anchors[focus]??this.resolveCountryAnchor(focus,tel,tr.settlement?.countryBorders);
     tel=(await this.emitOnMapMarker(page,fc,tel,{
      id:'auto-tr-'+tr.id,
      time:tr.time,
      kind:'annex',
      defaultMarker:'coup',
      defaultTitle:tr.title||`${tr.merge?.name||params.newName}成立`,
      defaultPoint:pt,
      side:tr.merge?.side??tr.toSide,
      countries:[...(mergeId?[mergeId]:[]),...(tr.merge?.countries??params.countries)],
      option:params.mapMarker??true
     }))??tel;
    }
    if(tel){
    this.telemetry=tel;
    if(tel.sceneBounds)await this.alignTerminatorToBounds(tel.sceneBounds);
   }
    await this.persistDraft();
    await this.maybeSaveCheckpoint(page,true);
    const wantImage=params.includeImage!==false;
    const imageBase64=wantImage?await this.grabScreenshot(page):'';
    return{summary:{action:'merge_countries',transition:tr,factions:res.factions,telemetry:tel},imageBase64};
   });
  }
  private async chronicleEntry(page:Page,baseTel:BattleTelemetry,params:ChronicleInput,nextId:()=>string){
    if(!params||!['war_decl','treaty','split','annex','switch','custom'].includes(params.kind)||typeof params.title!=='string'||!params.title.trim())
     throw Error('大事记需要有效的 kind 和 title');
    if(params.atTime!==undefined&&!Number.isFinite(params.atTime))throw Error('大事记时刻须为有限数字');
    const t=params.atTime!==undefined?Math.max(0,params.atTime):baseTel.time;
    const opt=params.mapMarker!==undefined
     ?resolveMapMarkerOption(params.mapMarker,params.kind==='war_decl'?'war_decl':params.kind==='treaty'?'peace':params.kind==='annex'?'surrender':params.kind==='split'?'coup':params.kind==='switch'?'twist':'mobilize')
     :null;
    const validMarker=opt?.marker??(params.marker&&BATTLE_MAP_MARKER_KINDS.includes(params.marker)?params.marker:undefined);
    const resolveOptPt=(raw:unknown):Point|undefined=>{
     if(raw===undefined)return undefined;
     if(Array.isArray(raw)&&raw.length===2&&raw.every(Number.isFinite)){
      return this.resolveCoord(raw as Point,baseTel);
     }
     return this.resolveCoord(raw as CoordInput,baseTel);
    };
    const country=opt?.country??params.countries?.[0];
    const targetCountry=opt?.targetCountry??params.countries?.[1];
    const countries=params.countries?.length?params.countries:validMarker==='war_decl'
     ?[country,targetCountry].filter((id):id is string=>Boolean(id)):[];
    const anchors=validMarker?await this.countryMarkerAnchors(page,[country,targetCountry].filter((id):id is string=>Boolean(id))):{};
    const placement=validMarker?countryMarkerPlacement(validMarker,id=>anchors[id]??this.resolveCountryAnchor(id,baseTel),country,targetCountry):undefined;
    const pt=resolveOptPt(opt?.point??params.point)??placement?.point??(validMarker?this.resolveCountryAnchor(undefined,baseTel):undefined);
    const toPt=resolveOptPt(opt?.to??params.to)??placement?.to;
    const rawScale=opt?.scale??params.scale;
    const validScale=typeof rawScale==='number'&&Number.isFinite(rawScale)?Math.max(0.5,Math.min(2.5,rawScale)):undefined;
    const entry:BattleChronicleEvent={
     id:params.id?.trim()||nextId(),
     time:t,
     duration:EVENT_DISPLAY_SECONDS,
     kind:params.kind||'custom',
     title:opt?.title||params.title,
     ...(params.text?{text:params.text}:{}),
     ...(params.badge?{badge:params.badge}:{}),
     ...(params.side?{side:params.side}:{}),
     ...(countries.length?{countries:[...countries]}:{}),
     ...(validMarker?{marker:validMarker}:{}),
     ...(pt?{point:pt}:{}),
     ...(toPt?{to:toPt}:{}),
     ...(placement?.origins?.length?{origins:placement.origins}:{}),
     ...(placement?.targets?.length?{targets:[toPt??placement.targets[0]]}:{}),
     ...(Array.isArray(params.fillColor)&&params.fillColor.length===3?{fillColor:[...params.fillColor] as [number,number,number]}:{}),
     ...(validScale!==undefined?{scale:validScale}:{}),
     ...(params.freeze?{freeze:true}:{})
    };
    return entry;
  }
  async writeChronicle(params:ChronicleInput){
   return this.runLocked(async()=>{
    if(!this.script||!this.telemetry)throw Error('No active battle. Call nomos_start_battle first.');
    const page=await this.ensureSession();
    const baseTel=this.telemetry;
    const entry=await this.chronicleEntry(page,baseTel,params,()=>'evt-'+(++this.seq));
    this.script.chronicles??=[];
    const idx=this.script.chronicles.findIndex(e=>e.id===entry.id);
    if(idx>=0)this.script.chronicles[idx]=entry;else this.script.chronicles.push(entry);
    sortBattleScript(this.script);
    this.defaultView=(await this.readPersistedViewerDefaults()).view;
    const fc={...this.frameConfig(params.overlay),renderSurface:params.includeImage===true};
    const telemetry=await page.evaluate(async({e,c})=>await(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.writeChronicle(e,c),{e:entry,c:fc});
    this.telemetry=telemetry;
    await this.persistDraft();
    const imageBase64=params.includeImage===true?await this.grabScreenshot(page):'';
    return{id:entry.id,time:entry.time,telemetry,codeDelta:formatChronicleStatement(entry),imageBase64};
   });
  }
  async renameCity(params:{city:string;newName:string}){
   return this.runLocked(async()=>{
    if(!this.script||!this.telemetry)throw Error('请先开始推演');
    const city=typeof params?.city==='string'?params.city.trim():'';
    const newName=typeof params?.newName==='string'?params.newName.trim():'';
    if(!city||!newName)throw Error('请填写当前城市名和新名称');
    const page=await this.ensureSession();
    const target=await page.evaluate(name=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.lookupCity(name),city);
    const time=this.telemetry.time;
    if(target.name===newName)return {city:target.name,newName,time,changed:false};
    const entry:BattleChronicleEvent={
     id:'city-name-'+String(++this.seq).padStart(8,'0'),
     time,kind:'custom',title:`${target.name} 更名为 ${newName}`,
     point:[Math.round(target.x),Math.round(target.y)],
     cityRename:[target.originalName||target.name,newName]
    };
    const fc={...this.frameConfig(false),renderSurface:false};
    this.telemetry=await page.evaluate(({e,c})=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.writeChronicle(e,c),{e:entry,c:fc});
    (this.script.chronicles??=[]).push(entry);
    sortBattleScript(this.script);
    await this.persistDraft();
    return {city:target.name,newName,time,changed:true};
   });
  }
 private url='';
 private hostHandle:HostHandle|null=null;
 private browser:Browser|null=null;
 private page:Page|null=null;
 private script:BattleScript|null=null;
 private telemetry:BattleTelemetry|null=null;
 private directedThrough=0;
 private pressurePlan?:string;
 private seq=0;
 private previewWidth=1280;
 private previewHeight=720;
 private defaultOverlay=true;
 private defaultView:ViewSettings={};
 private auditionLedger=new BgmAuditionLedger();
 private busy=Promise.resolve();
 onLiveFrame?: (time:number,camera:BattleTelemetry['camera'],map:SharedMapFrame)=>boolean|Promise<boolean>;
 get currentTelemetry(){return this.telemetry;}
 get currentDisplayTime(){
  const peace=this.script?.settlement, time=this.telemetry?.time;
  // The solver stays at the ceasefire while the shared map shows the ratified treaty.
  return peace&&time!==undefined&&time>=peace.time?settlementEnd(peace):time;
 }
 private restoreRound?:()=>Promise<void>;
 get roundSnapshot(){return this.restoreRound;}
 forgetRound(){this.restoreRound=undefined;}
 private async saveRound(page:Page){
  if(!this.onLiveFrame||!this.script||!this.telemetry)return;
  const s=this.script;
  // Rounds replace or append track entries. Political geometry is immutable during a round.
  const script={...s,meta:{...s.meta},orders:s.orders.slice(),situations:s.situations.slice(),
   dynamicsChanges:s.dynamicsChanges.slice(),cameras:s.cameras.slice(),music:s.music?.slice(),
   chronicles:s.chronicles?.slice(),transitions:s.transitions?.slice()};
  const {telemetry,directedThrough,pressurePlan,seq,defaultOverlay,defaultView,
   lastGridEntry,lastCheckpointTime,lastCheckpointEpoch}=this;
  const config=this.frameConfig();
  // Rounds only edit authored tracks. Territory assets are stable. Keep exact draft
  // bytes so undo can also restore disk without encoding or compressing a new anchor.
  const draftFiles=await Promise.all(['current.nomos.assets.json','current.nomos.json','current.checkpoint.json','current.nomos'].map(async name=>{
   const path=join(this.draftDirectory,name);
   try{return (await stat(path)).size<=4*1024*1024?{path,bytes:await readFile(path)}:undefined;}
   catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return name==='current.nomos.assets.json'?{path,bytes:null}:undefined;throw error;}
  }));
  await page.evaluate(()=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.saveRound());
  this.restoreRound=async()=>{
   await page.evaluate(c=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.restoreRound(c),config);
   Object.assign(this,{script,telemetry,directedThrough,pressurePlan,seq,defaultOverlay,defaultView,
    lastGridEntry,lastCheckpointTime,lastCheckpointEpoch});
   if(draftFiles.every(file=>file!==undefined)){
    for(const {path,bytes} of draftFiles){
     if(bytes===null){await rm(path,{force:true});continue;}
     const tmp=path+'.'+randomUUID()+'.tmp';
     try{await writeFile(tmp,bytes);await rename(tmp,path);}
     finally{await rm(tmp,{force:true});}
    }
   }else await this.persistDraft();
  };
 }
 async undoRound(){
  return this.runLocked(async()=>{
   if(!this.restoreRound)throw Error('没有可撤销的上一轮推演');
   await this.restoreRound();
   return this.telemetry!;
  },false,false);
 }
 private publishedSettlement?:Settlement;
 async currentMap(resume=false){
  if(!this.page)throw Error('共享地图未打开');
  const settlement=this.script?.settlement;
  if(!settlement)this.publishedSettlement=undefined;
  const signed=settlement&&settlement!==this.publishedSettlement;
  if((resume||signed)&&this.onLiveFrame&&this.script&&this.script.meta.scenario!=='showcase'){
   const page=this.page;
   const frame=await this.withCheckpointServer(null,async(url,received)=>{
    const snapshot=await page.evaluate(async endpoint=>{
     const map=(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.sharedMap('external');
     // Move large UTF-8 terrain over the existing local buffer channel, avoiding CDP string copies.
     if(map.geometry&&map.geometry.length>1024*1024){
      const response=await fetch(endpoint,{method:'POST',body:map.geometry}).catch(()=>null);
      if(response?.ok)delete map.geometry;
     }
     return map;
    },url);
    return {...snapshot,geometry:received()??snapshot.geometry};
   });
   this.publishedSettlement=settlement;
   return {...frame,history:JSON.stringify({transitions:this.script.transitions??[],settlement})};
  }
  return this.page.evaluate(()=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.sharedMap());
 }
 async currentImage(previewWidth?:number){
  if(!this.page)return '';
  await this.page.evaluate(()=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle?.renderPreview?.());
  return this.grabScreenshot(this.page,'jpeg',previewWidth);
 }

 async drawOrders(items:Omit<BattleOrderEntry,'id'|'time'>[],offsets:number[]=[]){
  return this.runLocked(async()=>{
   if(!this.script||!this.telemetry||this.script.settlement||this.arbitrationSession)throw Error('当前无法手绘指令');
   if(items.some(isUnaffiliatedArrowOrder))throw Error('箭头必须指定红方或蓝方');
   const base=this.telemetry.time;
   const orders=items.map((item,i)=>({...item,id:'ord-'+(++this.seq),time:base+(offsets[i]||0)}));
   const page=await this.ensureSession();
   const result=await page.evaluate(({orders,c})=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.issueOrders(orders,c),{orders,c:this.frameConfig()});
   if(!result.resolvedCount)throw Error('该位置无法应用指令');
   this.script.orders.push(...orders);
   this.telemetry=result.telemetry;
   sortBattleScript(this.script);
   await this.persistDraft();
  });
 }

 private readonly draftDirectory:string;
 private readonly draftGeometryAssets:DraftGeometryAssets={cache:new WeakMap()};
 private checkpoints:DirectorCheckpointStore;
 private territories:DirectorTerritories;
 private lastCheckpointTime=-1;
 private lastCheckpointEpoch=-1;
 private lastGridEntry?:DirectorCheckpointEntry;

 constructor(private opts?:DirectorOptions){
  if(opts?.externalUrl)this.url=opts.externalUrl;
  this.draftDirectory=opts?.draftDirectory??join(RUNTIME,'director');
  this.checkpoints=new DirectorCheckpointStore(this.draftDirectory);
  this.territories=new DirectorTerritories(this.draftDirectory);
 }

 private async withCheckpointServer<T>(payload:Buffer|null,fn:(url:string,getReceived:()=>Buffer|null)=>Promise<T>):Promise<T>{
  const route='/'+randomUUID();
  let received:Buffer|null=null;
  const srv=createHttpServer(async(req,res)=>{
   res.setHeader('Access-Control-Allow-Origin','*');
   res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
   res.setHeader('Access-Control-Allow-Headers','Content-Type');
   if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
   if(req.url!==route){res.writeHead(404);res.end();return;}
   if(req.method==='GET'&&payload){
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':payload.length});
    res.end(payload);
    return;
   }
   if(req.method==='POST'&&!payload){
    const parts:Buffer[]=[];let size=0;
    for await(const part of req){
     size+=part.length;
     if(size>256*1024*1024){res.writeHead(413);res.end();return;}
     parts.push(part);
    }
    received=Buffer.concat(parts,size);
    res.writeHead(204);res.end();
    return;
   }
   res.writeHead(404);res.end();
  });
  await new Promise<void>(r=>srv.listen(0,'127.0.0.1',()=>r()));
  const port=(srv.address() as import('node:net').AddressInfo).port;
  try{
   return await fn(`http://127.0.0.1:${port}${route}`,()=>received);
  }finally{
   srv.closeAllConnections?.();
   srv.close();
  }
 }

 private async politicalDelta(page:Page,method:'switchFaction'|'setAlliance'|'directAnnex'|'splitCountry'|'setCapital'|'mergeCountries'|'continueAfterSettlement',params:Record<string,unknown>,config:FrameConfig){
  return this.withCheckpointServer(null,async(url,received)=>{
   await page.evaluate(async({url,method,params,config})=>{
    const battle=(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!;
    const delta=method==='continueAfterSettlement'?await battle.continueAfterSettlement!(config):await battle[method]!({...params,frame:config});
    const response=await fetch(url,{method:'POST',body:JSON.stringify(delta)});
    if(!response.ok)throw Error('导播转场数据传输失败 '+response.status);
   },{url,method,params,config});
   return JSON.parse(received()!.toString('utf8'));
  });
 }

 private async maybeSaveCheckpoint(page:Page,force=false,origin?:string){
  if(!this.script||!this.telemetry||this.script.meta.scenario==='showcase'||!page||page.isClosed())return;
  const t=this.telemetry.time;
  const clock=resolveTimelineClock(t,scriptFactions(this.script.meta),this.script.transitions,this.script.settlement,this.script.chronicles);
  if(!force&&((clock.epochIndex===this.lastCheckpointEpoch&&t-this.lastCheckpointTime<15)||(this.lastCheckpointEpoch<0&&clock.epochIndex===0&&t<15)))return;
  const entry=await this.captureCheckpoint(page,this.script,t,clock.epochIndex);
  if(entry){
   this.lastGridEntry=entry;
   this.lastCheckpointTime=t;
   this.lastCheckpointEpoch=clock.epochIndex;
   await this.checkpoints.bindAnchor(entry,this.script,join(this.draftDirectory,'current.nomos'),origin).catch(error=>{
    process.stderr.write(`[nomos-checkpoint] T+${t} anchor write failed: ${String(error)}\n`);
   });
  }
 }

 private async captureCheckpoint(page:Page,script:BattleScript,t:number,epochIndex:number){
  try{
   const buf=await this.withCheckpointServer(null,async(ckptUrl,getReceived)=>{
    const appliedIds={
     orders:script.orders.filter(o=>o.time<=t+1e-6).map(o=>o.id),
     dynamics:script.dynamicsChanges.filter(d=>d.time<=t+1e-6).map(d=>d.id)
    };
    const ok=await page.evaluate(async({u,ids})=>{
     const api=(window as unknown as {nomosRender?:RenderAPI}).nomosRender;
     if(!api?.captureExportCheckpoint)return false;
     await api.captureExportCheckpoint(u,ids);
     return true;
    },{u:ckptUrl,ids:appliedIds});
    return ok?getReceived():null;
   });
   if(buf?.byteLength)return await this.checkpoints.save(script,epochIndex,t,buf,true);
  }catch(error){
   process.stderr.write(`[nomos-checkpoint] T+${t} capture failed: ${String(error)}\n`);
  }
 }

 private async startReplay(page:Page,script:BattleScript,config:FrameConfig,confirmedTerritories:boolean,hit?:{entry:DirectorCheckpointEntry;data:Buffer}){
  const start=async(options?:{startEpochIndex:number;skipInitialSim:boolean;checkpointUrl?:string})=>{
   const opts=confirmedTerritories?{...options,confirmedTerritories:true}:options;
   if(!confirmedTerritories)return page.evaluate(async({s,c,opts})=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.startBattle(s,c,opts),{s:script,c:config,opts});
   return this.withCheckpointServer(Buffer.from(JSON.stringify(script)),url=>page.evaluate(async({url,c,opts})=>{
    const response=await fetch(url);
    if(!response.ok)throw Error('读取国界检查点失败');
    return (window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.startBattle(await response.json(),c,opts);
   },{url,c:config,opts}));
  };
  if(!hit)return start();
  const options={startEpochIndex:hit.entry.epochIndex,skipInitialSim:true};
  if(hit.entry.directorGrid)return this.withCheckpointServer(hit.data,checkpointUrl=>start({...options,checkpointUrl}));
  const initial=await start(options);
  await this.withCheckpointServer(hit.data,url=>page.evaluate(u=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.restoreExportCheckpoint!(u),url));
  return initial;
 }

 private async finishReplay(page:Page,script:BattleScript,from:number,target:number,config:FrameConfig){
  if(script.meta.scenario!=='showcase'&&target-from>5){
   const end=Math.min(target,script.settlement?.time??target);
   const marks=new Set((script.transitions??[]).map(tr=>tr.time+tr.duration));
   for(let t=(Math.floor(from/45)+1)*45;t<end;t+=45)marks.add(t);
   const factions=scriptFactions(script.meta);
   for(const t of [...marks].sort((a,b)=>a-b)){
    if(t<=from+1e-6||t>=end-1e-6)continue;
    await page.evaluate(({t,c})=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.advanceReplay(t,c),{t,c:config});
    const clock=resolveTimelineClock(t,factions,script.transitions,script.settlement,script.chronicles);
    const entry=await this.captureCheckpoint(page,script,t,clock.epochIndex);
    if(entry&&script===this.script){
     this.lastGridEntry=entry;
     this.lastCheckpointTime=t;
     this.lastCheckpointEpoch=clock.epochIndex;
    }
   }
  }
  return page.evaluate(({t,c})=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.stepTo(t,c),{t:target,c:config});
 }

 private async restartReplay(page:Page,script:BattleScript,target:number,config:FrameConfig){
  const clock=resolveTimelineClock(target,scriptFactions(script.meta),script.transitions,script.settlement,script.chronicles);
  const hydrated=[...script.transitions?.map(tr=>tr.settlement)??[],script.settlement]
   .every(s=>!s?.topology||Boolean(s.countryBorders));
  if(!hydrated)await this.territories.restore(script,()=>directorAtlas(this.url));
  let hit=await this.checkpoints.findBest(script,target,clock.epochIndex);
  if(hit){
   try{
    await this.startReplay(page,script,config,true,hit);
   }catch(error){
    process.stderr.write(`[nomos-checkpoint] T+${hit.entry.time} restore failed: ${String(error)}\n`);
    hit=null;
   }
  }
  if(hit){
   const telemetry=await this.finishReplay(page,script,hit.entry.time,target,config);
   return {telemetry,entry:hit.entry.directorGrid?hit.entry:undefined};
  }
  const initial=await this.startReplay(page,script,config,true);
  return {telemetry:target>0?await this.finishReplay(page,script,0,target,config):initial,entry:undefined};
 }

 private canSeekCurrentEpoch(script:BattleScript,target:number,from:number){
  if(script.settlement||script.dynamicsChanges.some(d=>d.time>target+1e-6&&d.time<=from+1e-6)||
   script.orders.some(o=>o.time>target+1e-6&&o.time<=from+1e-6))return false;
  const factions=scriptFactions(script.meta);
  const epochAt=(time:number)=>resolveTimelineClock(time,factions,script.transitions,undefined,script.chronicles).epochIndex;
  return epochAt(target)===epochAt(from);
 }

 private assertNoManualEventPoint(raw:DirectorEventInput){
  if(raw.point===undefined)return;
  if(raw.mapMarker!==undefined&&raw.mapMarker!==false)return;
  throw Error('战线事件已禁止手动指定位置(point)：位置由程序按指令点与战线锚点自动分散分配；若要为围困事件补写说明，请仅传 id 与 text。');
 }

 private collectNewSiegeEvents(baseTel:BattleTelemetry,finalTel:BattleTelemetry,existingSituations:BattleSituationEntry[],nextId:()=>string){
  const baseClosed=baseTel.anchors.filter(a=>a.pocketKind==='closed_pocket');
  const finalClosed=finalTel.anchors.filter(a=>a.pocketKind==='closed_pocket');
  if(!finalClosed.length)return{situations:[] as BattleSituationEntry[],events:[] as NonNullable<BattleTelemetry['newSiegeEvents']>};
  const dedupDist=Math.max(15000,(finalTel.gridCellMetres??20000)*1.5);
  const cityMaxDist=Math.max(60000,dedupDist*2.5);
  const situations:BattleSituationEntry[]=[];
  const events:NonNullable<BattleTelemetry['newSiegeEvents']>=[];
  for(const a of finalClosed){
   const pt=a.targetWorld??a.world;
   const existedInBase=baseClosed.some(b=>(!a.side||!b.side||a.side===b.side)&&Math.hypot((b.targetWorld??b.world)[0]-pt[0],(b.targetWorld??b.world)[1]-pt[1])<dedupDist);
   if(existedInBase)continue;
   const existedInScript=[...existingSituations,...situations].some(s=>s.id.startsWith('siege-')&&Math.abs(s.time-finalTel.time)<25&&(!a.side||s.side===a.side)&&s.point&&Math.hypot(s.point[0]-pt[0],s.point[1]-pt[1])<dedupDist);
   if(existedInScript)continue;
   let bestCity='';let bestDist=cityMaxDist;
   for(const c of finalTel.cities??[]){
    const d=Math.hypot(c.world[0]-pt[0],c.world[1]-pt[1]);
    if(d<bestDist){bestDist=d;bestCity=c.zhName||c.name;}
   }
   if(!bestCity&&(a.pinchDistanceKm===undefined||a.pinchDistanceKm<20))continue;
   const id=nextId();
   const side:BattleEventSide=a.side??'neutral';
   situations.push({
    id,
    time:finalTel.time,
    title:'围困合围',
    text:'',
    marker:'siege',
    point:[Math.round(pt[0]),Math.round(pt[1])],
    side
   });
   events.push({
    id,
    anchor:a.id,
    side,
    ...(bestCity?{city:bestCity}:{}),
    ...(a.pinchDistanceKm!==undefined?{km:a.pinchDistanceKm}:{})
   });
  }
  return{situations,events};
 }

 private situationEntry(raw:DirectorEventInput,tel:BattleTelemetry,nextId:()=>string,defaults:SituationDefaults):BattleSituationEntry&{point:Point}{
  const rawTitle=typeof raw.title==='string'?raw.title.trim():'';
  const rawText=typeof raw.text==='string'?raw.text.trim():'';
  const effectiveTitle=rawTitle||(defaults.title&&!isAutoEventFiller(defaults.title)?defaults.title:'');
  assertModelEventContent(effectiveTitle,rawText);
  const title=effectiveTitle||'战局纪要';
  const text=rawText;
  const id=raw.id?.trim()||nextId();
  const opt=raw.mapMarker!==undefined&&raw.mapMarker!==false
   ?resolveMapMarkerOption(raw.mapMarker,resolveEventMarkerKind({id,title,text,orderId:defaults.orderId},{orderKind:defaults.orderKind}))
   :null;
  const marker=opt?.marker??resolveEventMarkerKind({id,title,text,orderId:defaults.orderId},{orderKind:defaults.orderKind});
  const point=opt?.point!==undefined
   ?this.resolveCoord(opt.point as CoordInput,tel)
   :raw.point===undefined?defaults.point:this.resolveCoord(raw.point,tel);
  const toPt=opt?.to!==undefined?this.resolveCoord(opt.to as CoordInput,tel):undefined;
  const rawScale=opt?.scale??raw.scale;
  const countries=[opt?.country,opt?.targetCountry].filter((c):c is string=>Boolean(c));
  return {
   id,
   time:raw.atTime===undefined?defaults.time:Math.max(defaults.minTime??0,raw.atTime),
   title:opt?.title||title,
   text,
   marker,
   point,
   ...(toPt?{to:toPt}:{}),
   ...(countries.length?{countries}:{}),
   side:raw.side??defaults.side??'neutral',
   ...(defaults.orderId?{orderId:defaults.orderId}:{}),
   ...(typeof rawScale==='number'&&Number.isFinite(rawScale)?{scale:rawScale}:{}),
   ...(typeof raw.angle==='number'&&Number.isFinite(raw.angle)?{angle:raw.angle}:{}),
   ...(typeof raw.curvature==='number'&&Number.isFinite(raw.curvature)?{curvature:raw.curvature}:{})
  };
 }

 private async resolveAndValidateMusicInputs(input:MusicCueInput|MusicCueInput[]|undefined,baseTime:number,seqBox:{n:number}):Promise<BattleMusicCue[]>{
  const out:BattleMusicCue[]=[];
  if(!input)return out;
  for(const raw of Array.isArray(input)?input:[input]){
   const kind:'play'|'silence'=raw.kind==='silence'||(!raw.track&&raw.kind===undefined&&raw.fadeOut!==undefined)?'silence':'play';
   const cueTime=raw.atTime!==undefined?Math.max(0,raw.atTime):Math.max(0,baseTime+Math.max(0,raw.delaySeconds??0));
   const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
   const fadeOut=raw.fadeOut!==undefined&&Number.isFinite(raw.fadeOut)?clamp(raw.fadeOut,0,15):undefined;
   const curve:MusicFadeCurve|undefined=raw.curve==='qsin'||raw.curve==='tri'||raw.curve==='exp'||raw.curve==='log'?raw.curve:undefined;
   if(kind==='silence'){
    out.push({
     id:raw.id?.trim()||('mus-'+(++seqBox.n)),
     time:cueTime,
     kind:'silence',
     fadeOut:fadeOut??2.0,
     ...(curve?{curve}:{}),
     ...(raw.anchor==='intro'?{anchor:'intro'}:{}),
     ...(raw.note?{note:raw.note}:{})
    });
    continue;
   }
   if(!raw.track)throw Error('music kind="play" 必须指定 track 音轨（可先调用 nomos_list_bgm 与 nomos_listen_bgm）。');
   const {relPath,absPath}=await resolveBgmTrack(raw.track);
   const sourceDur=await probeAudioDuration(absPath);
   const clipStart=Math.max(0,Math.min(Math.max(0,sourceDur-1),Number(raw.clipStart??0)||0));
   const duration=typeof raw.duration==='number'&&Number.isFinite(raw.duration)&&raw.duration>0?raw.duration:undefined;
   this.auditionLedger.assertAuditioned(relPath,clipStart,duration,sourceDur);
   const fadeIn=raw.fadeIn!==undefined&&Number.isFinite(raw.fadeIn)?clamp(raw.fadeIn,0,15):undefined;
   const crossfade=raw.crossfade!==undefined&&Number.isFinite(raw.crossfade)?clamp(raw.crossfade,0,12):undefined;
   const volume=raw.volume!==undefined&&Number.isFinite(raw.volume)?clamp(raw.volume,0.05,2.0):undefined;
   out.push({
    id:raw.id?.trim()||('mus-'+(++seqBox.n)),
    time:cueTime,
    kind:'play',
    track:relPath,
    ...(clipStart>0?{clipStart}:{}),
    ...(duration!==undefined?{duration}:{}),
    fadeIn:fadeIn??2.0,
    fadeOut:fadeOut??2.5,
    ...(crossfade!==undefined?{crossfade}:{}),
    curve:curve??'qsin',
    volume:volume??0.85,
    ...(raw.loop?{loop:true}:{}),
    ...(raw.anchor==='intro'?{anchor:'intro'}:{}),
    ...(raw.note?{note:raw.note}:{})
   });
  }
  return out;
 }

 private async refreshArbitration(){
  if(!this.arbitrationSession||!this.script)return;
  const page=await this.ensureSession();
  try{
   const s=await this.evalArbitrate<ArbitrationState|{revision:number}>(page,{action:'status',since:this.draftArbitrationState?.revision});
   if(!('phase' in s))return;
   if(s.phase!=='draft'){
    this.resetSettlementDraft();
    if(s.phase==='confirmed'){this.recordConfirmedArbitration(s);await this.persistDraft();}
   }else{
    this.draftArbitrationState=s;
   }
  }catch(error){
   if(!(error instanceof Error)||!/找不到仲裁草案|请先冻结战局/.test(error.message))throw error;
   this.resetSettlementDraft();
  }
 }
 private deferredArchive?:{path:string;script:BattleScript;stamp:string};
 private async restoreAuthoringHistory(){
  const pending=this.deferredArchive;
  if(!pending)return;
  if(pending.script!==this.script){this.deferredArchive=undefined;return;}
  if(await resumeSourceStamp(pending.path)!==pending.stamp)throw Error('存档已被外部修改，请重新恢复战局');
  const original=await readBattleScriptFile(pending.path);
  await this.territories.restore(original,()=>directorAtlas(this.url));
  pending.script.transitions=original.transitions;
  pending.script.settlement=original.settlement;
  this.deferredArchive=undefined;
 }
 private runLocked<T>(fn:()=>Promise<T>,refresh=true,authoring=true):Promise<T>{
  const run=async()=>{if(authoring)await this.restoreAuthoringHistory();if(refresh)await this.refreshArbitration();return fn();};
  const next=this.busy.then(run,run);
  this.busy=next.then(()=>{},()=>{});
  return next;
 }

 private frameConfig(overlayOverride?:boolean):FrameConfig{
  const {camera:_cam,displayQuality:_dq,...viewRest}=this.defaultView;
  return{
   ...viewRest,
   width:this.previewWidth,
   height:this.previewHeight,
   overlay:overlayOverride??this.defaultOverlay,
   displayQuality:1
  };
 }

 private async readPersistedViewerDefaults(){
  let raw:Record<string,unknown>|null=null;
  if(this.url){
   try{
    const r=await fetch(this.url+'/viewer-settings',{signal:AbortSignal.timeout(800)});
    if(r.ok)raw=await r.json() as Record<string,unknown>;
   }catch{}
  }
  if(!raw||!Object.keys(raw).length){
   const p=join(RUNTIME,'viewer-settings.json');
   if(existsSync(p)){try{raw=JSON.parse(await readFile(p,'utf8'));}catch{}}
  }
  return viewerSettingsToDefaults(raw);
 }

 private computeTerminatorSunLon(sunBounds:Bounds):number{
  // Place the evening terminator just east (right) of all warring countries so night stays strictly to their right
  // while the theater gets dramatic low-angle golden-hour relief shadows. The offline export runs the same
  // formula from the script's own bounds, so a live session can never leave a different sun behind.
  return terminatorSunLon(sunBounds);
 }

 private async alignTerminatorToBounds(sunBounds:Bounds){
  await this.setSolarLongitude(this.computeTerminatorSunLon(sunBounds));
 }

 private async setSolarLongitude(targetSunLon:number){
  if(targetSunLon!==this.defaultView.sunLon||this.defaultView.globeLighting!=='solar'){
   this.defaultView.sunLon=targetSunLon;
   this.defaultView.globeLighting='solar';
   await this.persistSunLon(targetSunLon,'solar');
  }
 }

 private async persistSunLon(sunLon:number,globeLighting?:'studio'|'solar'){
  if(this.url){
   try{
    const payload:Record<string,unknown>={sunLon};
    if(globeLighting)payload.globeLighting=globeLighting;
    await fetch(this.url+'/viewer-settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(800)});
   }catch{}
  }
 }

 private async ensureSession():Promise<Page>{
  if(this.page&&!this.page.isClosed()&&this.browser?.isConnected())return this.page;
  if(!this.url){
   this.hostHandle=await ensureHostHandle();
   this.url=this.hostHandle.url;
  }
  const browserArgs=process.platform==='win32'
   ?['--use-gl=angle','--use-angle=vulkan','--enable-webgl','--ignore-gpu-blocklist']
   :['--enable-webgl','--ignore-gpu-blocklist'];
  this.browser=await launchRenderBrowser(browserArgs);
  const page=await this.browser.newPage({viewport:{width:this.previewWidth,height:this.previewHeight},deviceScaleFactor:1});
  if(this.onLiveFrame)await page.exposeFunction('nomosLiveFrame',(t:number,c:BattleTelemetry['camera'],map:SharedMapFrame)=>this.onLiveFrame!(t,c,map));
  page.on('pageerror',e=>process.stderr.write('[nomos-pageerror] '+e.message+'\n'));
  await page.goto(this.url+'/?render=1&director=1'+(this.onLiveFrame?'&liveHistory=1':''),{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!(window as unknown as {nomosRender?:RenderAPI}).nomosRender,{timeout:30000});
  this.page=page;
  return page;
 }

 getDirectorSummary(){
  const draftPath=join(this.draftDirectory,'current.nomos');
  return{
   hostUrl:this.url||null,
   hasActiveBattle:Boolean(this.script&&this.telemetry),
   ...(this.script?{title:this.script.meta.title,pair:this.script.meta.names||this.script.meta.pair,factions:this.telemetry?.factions??this.script.meta.factions,transitions:this.script.transitions?.length??0,duration:this.script.meta.duration,orders:this.script.orders.length,situations:this.script.situations.length,musicCues:this.script.music?.length??0,music:this.script.music||[]}:{}),
   ...(this.telemetry?{currentTime:this.telemetry.time,shares:this.telemetry.shares}:{}),
   savedDraftExists:existsSync(draftPath),
   savedDraftPath:draftPath
  };
 }

 private normToWorld(nx:number,ny:number,tel:BattleTelemetry):Point{
  return this.pointOnFrame(nx,ny,tel.camera);
 }

 pointOnFrame(nx:number,ny:number,cam:BattleTelemetry['camera'],requireHit=false):Point{
  const px=(nx/1000)*cam.width,py=(ny/1000)*cam.height;
  if(cam.projection==='globe'){
   const g=new GlobeCamera();
   g.syncFromMercator(cam);g.pitch=0;g.bearing=0;
   const gf=g.frame(cam.width,cam.height,'studio',22);
   const hit=g.unproject(px,py,gf);
   if(hit.hit)return[Math.round(hit.x),Math.round(hit.y)];
   if(requireHit)throw Error('请在地球表面落笔');
  }
  return[Math.round(cam.x+(px-cam.width/2)*cam.scale),Math.round(cam.y-(py-cam.height/2)*cam.scale)];
 }

 private async resolveCameraInput(page:Page,cam:CameraInput,baseTel:BattleTelemetry):Promise<CameraInput>{
  if(!cam.countries?.length)return cam;
  const bounds=await page.evaluate(ids=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.countryCameraBounds(ids),cam.countries);
  if(!bounds)return cam;
  const [x0,y0,x1,y1]=bounds;
  const pad=cam.paddingRatio??1.18;
  const scale=Math.max(40,Math.min(120000,Math.max((x1-x0)*pad/baseTel.camera.width,(y1-y0)*pad/baseTel.camera.height)));
  return{...cam,mode:'focus',center:[Math.round((x0+x1)*0.5),Math.round((y0+y1)*0.5)],scale};
 }

 private buildCameraKeyframe(cam:CameraInput,baseTel:BattleTelemetry,id:string,time:number):BattleCameraKeyframe{
  let effScale=cam.scale;
  if(cam.mode==='theater'&&cam.paddingRatio!==undefined&&Number.isFinite(cam.paddingRatio)&&cam.paddingRatio>1){
   const tb=baseTel.activeFrontBounds??baseTel.frontBounds??baseTel.sceneBounds;
   const padX=(tb[2]-tb[0])*cam.paddingRatio,padY=(tb[3]-tb[1])*cam.paddingRatio;
   const theaterScale=Math.max(padX/baseTel.camera.width,padY/baseTel.camera.height);
   return{
    id,
    time,
    mode:'focus',
    center:[Math.round((tb[0]+tb[2])*0.5),Math.round((tb[1]+tb[3])*0.5)],
    scale:Math.max(40,Math.min(120000,theaterScale))
   };
  }
  if(effScale===undefined&&cam.zoom!==undefined&&Number.isFinite(cam.zoom)&&cam.zoom>0){
   const sb=baseTel.sceneBounds;
   const padX=(sb[2]-sb[0])*1.08,padY=(sb[3]-sb[1])*1.08;
   const overviewScale=Math.max(padX/baseTel.camera.width,padY/baseTel.camera.height);
   effScale=Math.max(40,overviewScale/cam.zoom);
  }
  let center=cam.center?this.resolveCoord(cam.center,baseTel):undefined;
  if(cam.mode==='focus'&&!center){
   const b=(cam.zoom===undefined||cam.zoom<=1)?baseTel.sceneBounds:(baseTel.frontBounds??baseTel.sceneBounds);
   center=[Math.round((b[0]+b[2])*0.5),Math.round((b[1]+b[3])*0.5)];
  }
  return{
   id,
   time,
   mode:cam.mode,
   ...(center?{center}:{}),
   ...(effScale!==undefined?{scale:effScale}:{})
  };
 }

 private resolveCoord(input:CoordInput,tel:BattleTelemetry):Point{
  if(typeof input==='string'){
   const trimmed=input.trim();
   const anchor=tel.anchors.find(a=>a.id.toLowerCase()===trimmed.toLowerCase());
   if(anchor)return anchor.world;
   const lower=trimmed.toLowerCase();
   const cityExact=tel.cities.find(c=>
    c.name.toLowerCase()===lower||
    (c.id&&c.id.toLowerCase()===lower)||
    (c.zhName&&c.zhName.toLowerCase()===lower)
   );
   if(cityExact)return cityExact.world;
   const citySub=tel.cities.find(c=>
    c.name.toLowerCase().includes(lower)||
    (c.id&&c.id.toLowerCase().includes(lower))||
    (c.zhName&&c.zhName.toLowerCase().includes(lower))
   );
   if(citySub)return citySub.world;
   const redIds=tel.anchors.filter(a=>a.side==='red'&&a.role!=='encircle'&&!a.id.startsWith('ER')).map(a=>a.id).join(',')||'none';
   const blueIds=tel.anchors.filter(a=>a.side==='blue'&&a.role!=='encircle'&&!a.id.startsWith('EB')).map(a=>a.id).join(',')||'none';
   const encRedIds=tel.anchors.filter(a=>a.role==='encircle'&&a.side==='red').map(a=>a.id).join(',')||'none';
   const encBlueIds=tel.anchors.filter(a=>a.role==='encircle'&&a.side==='blue').map(a=>a.id).join(',')||'none';
   const citySample=tel.cities.filter(c=>c.inView).slice(0,8).map(c=>c.zhName?`${c.name}/${c.zhName}`:c.name).join(', ')||'none';
   throw Error(`Cannot resolve coordinate reference "${input}". Red concave: [${redIds}]; Blue concave: [${blueIds}]; Encircle pockets Red: [${encRedIds}], Blue: [${encBlueIds}]; visible cities: [${citySample}]; or pass [nx, ny] in 0..1000.`);
  }
  if(Array.isArray(input)&&input.length>=2){
   const [x,y]=input;
   if(!Number.isFinite(x)||!Number.isFinite(y))throw Error('Invalid numeric coordinate tuple');
   if(x>=-10&&x<=1010&&y>=-10&&y<=1010)return this.normToWorld(x,y,tel);
   return[Math.round(x),Math.round(y)];
  }
  if(input&&typeof input==='object'){
   if('anchor' in input)return this.resolveCoord(input.anchor,tel);
   if('city' in input)return this.resolveCoord(input.city,tel);
   if('world' in input)return[Math.round(input.world[0]),Math.round(input.world[1])];
   if('norm' in input)return this.normToWorld(input.norm[0],input.norm[1],tel);
  }
  throw Error('Unsupported coordinate input format');
 }

 private countryDisplayName(id:string):string{
  return COUNTRY_ZH_NAMES[id]||id;
 }

 private async countryMarkerAnchors(page:Page,countries:readonly string[]){
  const ids=[...new Set(countries)];
  if(!ids.length)return {};
  return (await page.evaluate(ids=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle?.countryMarkerAnchors?.(ids)??{},ids))??{};
 }

 private resolveCountryAnchor(
  countryId:string|undefined,
  tel:BattleTelemetry|null,
  countryBorders?:Record<string,Point[][][]>
 ):Point{
  if(countryId&&tel?.cities?.length){
   const cap=tel.cities.find(c=>c.owner===countryId&&c.capital);
   if(cap)return cap.world;
   const anyCity=tel.cities.find(c=>c.owner===countryId);
   if(anyCity)return anyCity.world;
  }
  const polys=countryId?countryBorders?.[countryId]:undefined;
  if(polys?.length){
   let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
   for(const poly of polys){
    for(const ring of poly){
     for(const p of ring){
      if(p[0]<x0)x0=p[0];if(p[0]>x1)x1=p[0];
      if(p[1]<y0)y0=p[1];if(p[1]>y1)y1=p[1];
     }
    }
   }
   if(Number.isFinite(x0)&&Number.isFinite(y0))return[Math.round((x0+x1)*0.5),Math.round((y0+y1)*0.5)];
  }
  const b=tel?.activeFrontBounds??tel?.frontBounds??tel?.sceneBounds;
  if(b)return[Math.round((b[0]+b[2])*0.5),Math.round((b[1]+b[3])*0.5)];
  return[0,0];
 }

 private buildChronicleFromMarker(
  tel:BattleTelemetry|null,
  opts:{
   id:string;
   time:number;
   kind:BattleChronicleKind;
   defaultMarker:BattleMapMarkerKind;
   defaultTitle:string;
   defaultPoint:Point;
   defaultTo?:Point;
   origins?:Point[];
   targets?:Point[];
   side?:BattleEventSide;
   countries?:string[];
   option:MapMarkerOption;
  },anchors:Record<string,Point>={}
 ):BattleChronicleEvent|null{
  const resolved=resolveMapMarkerOption(opts.option,opts.defaultMarker);
  if(!resolved)return null;
  const resolveOptPt=(raw:unknown):Point|undefined=>{
   if(raw===undefined)return undefined;
   if(tel)return this.resolveCoord(raw as CoordInput,tel);
   if(Array.isArray(raw)&&raw.length===2&&raw.every(Number.isFinite))return[Math.round(raw[0]),Math.round(raw[1])];
   return undefined;
  };
  const placement=countryMarkerPlacement(resolved.marker,id=>anchors[id]??this.resolveCountryAnchor(id,tel),resolved.country,resolved.targetCountry);
  const pt=resolveOptPt(resolved.point)??placement.point??opts.defaultPoint;
  const explicitTo=resolveOptPt(resolved.to);
  const toPt=explicitTo??placement.to??(resolved.marker==='war_decl'||resolved.marker==='exile'?opts.defaultTo:undefined);
  const origins=placement.origins?.length?placement.origins:opts.origins;
  const targets=explicitTo?[explicitTo]:placement.targets?.length?placement.targets:opts.targets;
  const countries=opts.countries?.length?opts.countries:resolved.marker==='war_decl'
   ?[resolved.country,resolved.targetCountry].filter((id):id is string=>Boolean(id)):[];
  return{
   id:opts.id,
   time:Math.max(0,opts.time),
   duration:EVENT_DISPLAY_SECONDS,
   kind:opts.kind,
   title:resolved.title||opts.defaultTitle,
   marker:resolved.marker,
   point:pt,
   ...(toPt?{to:toPt}:{}),
   ...(origins?.length?{origins}:{}),
   ...(targets?.length?{targets}:{}),
   ...(resolved.scale!==undefined?{scale:resolved.scale}:{}),
   ...(opts.side?{side:opts.side}:{}),
   ...(countries.length?{countries}:{})
  };
 }

 private async emitOnMapMarker(
  page:Page,
  fc:FrameConfig,
  tel:BattleTelemetry|null,
  opts:{
   id:string;
   time:number;
   kind:BattleChronicleKind;
   defaultMarker:BattleMapMarkerKind;
   defaultTitle:string;
   defaultPoint:Point;
   defaultTo?:Point;
   origins?:Point[];
   targets?:Point[];
   side?:BattleEventSide;
   countries?:string[];
   seedAnchors?:Record<string,Point>;
   option?:MapMarkerOption;
  }
 ):Promise<BattleTelemetry|null>{
  if(!this.script||opts.option===undefined||opts.option===false)return null;
  const selected=resolveMapMarkerOption(opts.option,opts.defaultMarker);
  const anchors={...(await this.countryMarkerAnchors(page,[selected?.country,selected?.targetCountry].filter((id):id is string=>Boolean(id)))),...opts.seedAnchors};
  const entry=this.buildChronicleFromMarker(tel,{...opts,option:opts.option},anchors);
  if(!entry)return null;
  this.script.chronicles??=[];
  const idx=this.script.chronicles.findIndex(e=>e.id===entry.id);
  if(idx>=0)this.script.chronicles[idx]=entry;else this.script.chronicles.push(entry);
  sortBattleScript(this.script);
  return await page.evaluate(async({e,c})=>await(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.writeChronicle(e,c),{e:entry,c:fc});
 }

 private async emitDraftMarker(page:Page,fc:FrameConfig,tel:BattleTelemetry|null,s:ArbitrationState,option?:MapMarkerOption){
  if(option===false)return null;
  const marker=confirmedDraftMarker(s,id=>this.countryDisplayName(id));
  const anchors=await this.countryMarkerAnchors(page,[marker.focus]);
  return this.emitOnMapMarker(page,fc,tel,{...marker,defaultTitle:marker.title,
   defaultPoint:anchors[marker.focus]??this.resolveCountryAnchor(marker.focus,tel,s.preview.countryBorders),option:option??true});
 }
 private async persistDraft(){
  if(!this.script)return;
  const dir=this.draftDirectory;
  await mkdir(dir,{recursive:true});
  await writeBattleScriptFile(join(dir,'current.nomos'),this.script,this.draftGeometryAssets);
  await writeFile(join(dir,'current.nomos.json'),JSON.stringify(battleScriptForStorage(this.script)),'utf8');
  await writeFile(join(dir,'current.checkpoint.json'),JSON.stringify({directedThrough:this.directedThrough,pressurePlan:this.pressurePlan}),'utf8');
  await this.territories.save(this.script);
  // A short forward step can change the draft between solver saves. Bind the new tail
  // only if the checkpoint still matches the unchanged prefix, geometry and camera.
  const entry=this.lastGridEntry,time=this.telemetry?.time;
  if(entry&&time!==undefined&&time>=entry.time&&time-entry.time<15){
   try{await this.checkpoints.bindAnchor(entry,this.script,join(dir,'current.nomos'));}
   catch{/* A missing disposable anchor is rebuilt at the next checkpoint. */}
  }
 }

 private async grabScreenshot(page:Page,format:'jpeg'|'png'='jpeg',previewWidth?:number):Promise<string>{
  const surface=page.locator('#renderSurface');
  if(previewWidth){
   const box=await surface.boundingBox();
   if(box&&box.width>previewWidth){
    // The director viewport is fixed and unscrolled. Scale the compositor capture only.
    const cdp=await page.context().newCDPSession(page);
    try{
     const result=await cdp.send('Page.captureScreenshot',{format,...(format==='jpeg'?{quality:72}:{}),
      clip:{...box,scale:previewWidth/box.width},fromSurface:true});
     return result.data;
    }finally{await cdp.detach();}
   }
  }
  const buf=await surface.screenshot(format==='jpeg'?{type:'jpeg',quality:72,timeout:30000}:{type:'png',timeout:30000});
  return buf.toString('base64');
 }

 async listCountries(){
  const raw=await (this.opts?.countryDirectory?.()??this.runLocked(async()=>{
   const page=await this.ensureSession();
   return page.evaluate(async()=>await(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.listCountries());
  },false));
  return raw.map(c=>({...c,zhName:COUNTRY_ZH_NAMES[c.id]||COUNTRY_ZH_NAMES[c.name]||c.name}));
 }

 async startBattle(params:{
  previewWidth?:number;
  attacker?:string;
  defender?:string;
  red?:string[];
  blue?:string[];
  scenario?:string;
  title?:string;
  seed?:number;
  duration?:number;
  fps?:number;
  resolution?:[number,number];
  includeIntro?:boolean;
  daylight?:boolean;
  sunLon?:number;
  situation?:DirectorEventInput;
  events?:DirectorEventInput[];
  music?:MusicCueInput|MusicCueInput[];
  camera?:CameraInput;
  mapMarker?:MapMarkerOption;
  overlay?:boolean;
  includeImage?:boolean;
 }){
  return this.runLocked(async()=>{
   if(this.arbitrationSession)throw Error('请先确认或取消仲裁');
   if(params.duration!==undefined&&(!Number.isFinite(params.duration)||params.duration<=0))throw Error('duration must be > 0');
   if(params.scenario!==undefined&&params.scenario!=='peacetime')throw Error('仅支持 peacetime 场景');
   const explicitPeacetime=params.scenario==='peacetime'||(Array.isArray(params.red)&&!params.red.length&&Array.isArray(params.blue)&&!params.blue.length);
   const pending=!explicitPeacetime&&[params.red,params.blue,params.attacker,params.defender,params.scenario].every(v=>v===undefined)?this.pendingFactions:undefined;
   if(pending&&(!pending.red.length||!pending.blue.length))throw Error('开战前请给红蓝双方各指定至少一个国家');
   const redList=explicitPeacetime?[]:pending?.red??(params.red?.length?params.red:(params.attacker?[params.attacker]:[]));
   const blueList=explicitPeacetime?[]:pending?.blue??(params.blue?.length?params.blue:(params.defender?[params.defender]:[]));
   if(!explicitPeacetime&&(!redList.length||!blueList.length))throw Error('请给红蓝双方各指定至少一个国家，或开启战前态势');
   const musicSeqBox={n:this.seq};
   const resolvedMusic=await this.resolveAndValidateMusicInputs(params.music,0,musicSeqBox);
   const page=await this.ensureSession();
   const persisted=await this.readPersistedViewerDefaults();
   this.defaultView=persisted.view;
   if(params.overlay!==undefined)this.defaultOverlay=params.overlay;
   const factionMeta=explicitPeacetime
    ? {scenario:'peacetime' as const}
    : redList.length>1||blueList.length>1
     ? {factions:{red:redList,blue:blueList}}
     : {pair:[redList[0],blueList[0]] as [string,string]};
   let trafficRevision:string|undefined;
   if(explicitPeacetime||(redList.length&&blueList.length)){
    const latest=await readFile(join(DATA,'交通场/latest.json'),'utf8').catch((error:NodeJS.ErrnoException)=>{
     if(error.code!=='ENOENT')throw error;
    });
    if(latest!==undefined){
     const {revision}=JSON.parse(latest);
     if(!isTrafficRevision(revision))throw Error('交通场版本无效');
     trafficRevision=revision;
    }
   }
   const script=createEmptyBattleScript({
    ...factionMeta,
    ...((explicitPeacetime||(redList.length&&blueList.length))?{landscapeModel:1 as const}:{}),
    thermalDamping:2,
    trafficRevision,
    ...(params.title?{title:params.title}:{}),
    seed:params.seed??47,
    duration:params.duration??120,
    fps:params.fps??30,
    resolution:params.resolution||[2560,1440],
    includeIntro:params.includeIntro??true
   },{temperatureMin:0,...persisted.dynamics});
   let maxSeq=Math.max(this.seq,musicSeqBox.n);
   for(const arr of [script.orders,script.situations,script.dynamicsChanges,script.cameras,script.music||[]]){
    for(const item of arr){const m=/-(\d+)$/.exec(item.id||'');if(m)maxSeq=Math.max(maxSeq,Number(m[1]));}
   }
   this.seq=maxSeq;
   if(resolvedMusic.length){
    script.music=resolvedMusic;
    sortBattleScript(script);
   }
   const fc={...this.frameConfig(params.overlay??false),renderSurface:params.includeImage===true};
   let telemetry=await page.evaluate(async({s,c})=>await(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.startBattle(s,c),{s:script,c:fc});
   this.script=script;
   this.deferredArchive=undefined;
   this.lastGridEntry=undefined;
   this.directedThrough=0;
   this.lastCheckpointTime=0;
   this.lastCheckpointEpoch=0;
   this.pressurePlan=undefined;
   this.script.meta.names=telemetry.names;
   if(telemetry.factions?.red?.length&&telemetry.factions?.blue?.length){
    if(this.script.meta.factions)this.script.meta.factions={red:[...telemetry.factions.red],blue:[...telemetry.factions.blue]};
    if(this.script.meta.pair)this.script.meta.pair=[telemetry.factions.red[0],telemetry.factions.blue[0]];
   }
   if(!params.title)this.script.meta.title=telemetry.names.length>=2?`${telemetry.names[0]} VS ${telemetry.names[1]}`:'战前态势';

   const initialCam=await this.resolveCameraInput(page,params.camera??{mode:'theater'},telemetry);
   const camKf=this.buildCameraKeyframe(initialCam,telemetry,'cam-'+(++this.seq),0);
   this.script.cameras.push(camKf);
   if(typeof params.sunLon==='number'&&Number.isFinite(params.sunLon)){
    await this.setSolarLongitude(Math.round(clamp(params.sunLon,-180,180)));
   }else if(params.daylight!==false){
    const opening=await page.evaluate(async({kf,c})=>await(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.setCamera(kf,c),{kf:camKf,c:{...fc,renderSurface:false}});
    const {width,height}=opening.camera;
    await this.setSolarLongitude(sunsetLongitudeForView(opening.camera,width,height,.94,6));
   }

   const openingFrame={...this.frameConfig(params.overlay??false),renderSurface:params.includeImage===true};
   telemetry=await page.evaluate(async({kf,c})=>await(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.setCamera(kf,c),{kf:camKf,c:openingFrame});

   const initialInputs:DirectorEventInput[]=[];
   if(params.situation)initialInputs.push(params.situation);
   if(params.events?.length)initialInputs.push(...params.events);
   if(initialInputs.length){
    const inPeacetime=telemetry.participants.length<2;
    const fallbackPt:Point=inPeacetime&&telemetry.camera
     ?[Math.round(telemetry.camera.x),Math.round(telemetry.camera.y)]
     :[Math.round((telemetry.sceneBounds[0]+telemetry.sceneBounds[2])*0.5),Math.round((telemetry.sceneBounds[1]+telemetry.sceneBounds[3])*0.5)];
    const sideCursors={red:0,blue:0,neutral:0};
    for(const raw of initialInputs){
     this.assertNoManualEventPoint(raw);
     const sideKey:BattleEventSide=raw.side==='red'||raw.side==='blue'?raw.side:'neutral';
     const pool=sideKey==='neutral'
      ?telemetry.anchors
      :telemetry.anchors.filter(a=>a.side===sideKey);
     const candidates=pool.length?pool:telemetry.anchors;
     const idx=sideCursors[sideKey]++;
     const chosen=candidates.length?candidates[Math.floor((idx*candidates.length+Math.floor(candidates.length/2))/Math.max(1,candidates.length))%candidates.length]?.world:undefined;
     const entry=this.situationEntry(raw,telemetry,()=>'sit-'+(++this.seq),{
      time:0,point:chosen??fallbackPt
     });
     upsertById(script.situations,entry);
    }
    sortBattleScript(script);
    telemetry=await page.evaluate(async({s,c})=>await(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.writeSituation(s,c),{s:script.situations,c:openingFrame});
   }
   if(params.mapMarker!==false&&telemetry.participants.length>=2&&!script.chronicles?.some(event=>event.kind==='war_decl'&&event.time<=1)){
    const activeF=telemetry.factions??{red:[telemetry.participants[0]],blue:[telemetry.participants[1]]};
    const rNames=activeF.red.map(id=>this.countryDisplayName(id)).join('·');
    const bNames=activeF.blue.map(id=>this.countryDisplayName(id)).join('·');
    const countries=[...activeF.red,...activeF.blue];
    const anchors=await this.countryMarkerAnchors(page,countries);
    const anchor=(id:string)=>anchors[id]??this.resolveCountryAnchor(id,telemetry);
    const placement=declarationMarkerPlacement(activeF.red.map(anchor),activeF.blue.map(anchor));
    telemetry=(await this.emitOnMapMarker(page,openingFrame,telemetry,{
     id:'auto-war-decl',
     time:0.2,
     kind:'war_decl',
     defaultMarker:'war_decl',
     defaultTitle:`${rNames}向${bNames}宣战`,
     defaultPoint:placement.point??this.resolveCountryAnchor(undefined,telemetry),
     defaultTo:placement.to,origins:placement.origins,targets:placement.targets,
     side:'red',
     countries,
     option:params.mapMarker??true
    }))??telemetry;
   }

   this.telemetry=telemetry;
   await this.persistDraft();
   const imageBase64=params.includeImage===true?await this.grabScreenshot(page,'jpeg',params.previewWidth):'';
   const code=formatBattleScript(this.script);
   const guidance=computeBattleGuidance(telemetry,this.script.meta.duration);
   this.pendingFactions=undefined;
   return{telemetry,guidance,music:this.script.music||[],codeDelta:code.trim(),imageBase64};
  });
 }

 /** Resume interactive directing from a .nomos script, export folder, or saved current.nomos draft. */
 async resumeBattle(params:{
  previewWidth?:number;
  scriptSource?:string;
  includeScriptCode?:boolean;
  includeImage?:boolean;
  folder?:string;
  seekTo?:number;
  rewindTo?:number;
  overlay?:boolean;
 }={}){
  return this.runLocked(async()=>{
   const previousPage=this.page;
   const page=await this.ensureSession();
   const persisted=await this.readPersistedViewerDefaults();
   this.defaultView=persisted.view;
   if(params.overlay!==undefined)this.defaultOverlay=params.overlay;
   let script:BattleScript;
   let savedTime:number|undefined;
   let savedPlan:string|undefined;
   const draftPath=join(this.draftDirectory,'current.nomos');
   let origin:string|undefined;
   let anchor:Awaited<ReturnType<DirectorCheckpointStore['readAnchor']>>=null;
   if(params.scriptSource){
    const trimmed=params.scriptSource.trim();
    if(trimmed.startsWith('{')||trimmed.startsWith('#')||trimmed.startsWith('battle ')||trimmed.startsWith('@')){
     script=parseBattleScript(params.scriptSource);
    }else{
     const candidate=existsSync(resolve(ROOT,params.scriptSource))?resolve(ROOT,params.scriptSource):resolve(params.scriptSource);
     origin=candidate;
     if(params.rewindTo===undefined)anchor=await this.checkpoints.readAnchor(candidate,params.seekTo??Infinity,draftPath);
     script=anchor?.script??await readBattleScriptFile(candidate);
    }
   }else if(params.folder){
    const nomosFile=join(EXPORTS,params.folder,'compiled-script.nomos');
    const jsonFile=join(EXPORTS,params.folder,'compiled-script.json');
    if(existsSync(nomosFile)){
     origin=nomosFile;
     if(params.rewindTo===undefined)anchor=await this.checkpoints.readAnchor(nomosFile,params.seekTo??Infinity,draftPath);
     script=anchor?.script??await readBattleScriptFile(nomosFile);
    }else script=parseBattleScript(await readFile(jsonFile,'utf8'));
   }else{
    if(!existsSync(draftPath))throw Error('未找到可恢复的剧本（current.nomos 不存在），请提供 scriptSource 或 folder，或先调用 nomos_start_battle。');
    try{
     const checkpoint=JSON.parse(await readFile(join(this.draftDirectory,'current.checkpoint.json'),'utf8'));
     if(Number.isFinite(checkpoint.directedThrough))savedTime=checkpoint.directedThrough;
     if(typeof checkpoint.pressurePlan==='string')savedPlan=checkpoint.pressurePlan;
    }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    anchor=params.rewindTo===undefined?await this.checkpoints.readAnchor(draftPath,Math.min(params.seekTo??Infinity,savedTime??Infinity)):null;
    script=anchor?.script??await readBattleScriptFile(draftPath);
   }
   if(this.arbitrationSession)throw Error('请先确认或取消仲裁');
   if(anchor&&persisted.dynamics?.surgeKm!==undefined&&persisted.dynamics.surgeKm!==script.initialDynamics.surgeKm){
    anchor=null;
    script=await readBattleScriptFile(origin??draftPath);
   }
   applyCurrentBattleRules(script,persisted.dynamics?.surgeKm);
   const replayEnd=Math.max(0,Math.min(script.meta.duration,(script.settlement?undefined:savedTime)??script.meta.duration));
   const targetTime=Math.max(0,Math.min(replayEnd,params.rewindTo??params.seekTo??replayEnd));
   if(params.rewindTo!==undefined){
    if(script.settlement)throw Error('仲裁剧本可按时间回放');
    const rt=targetTime;
    script.orders=script.orders.filter(o=>o.time<rt-1e-6);
    script.situations=script.situations.filter(s=>s.time<=rt+1e-6);
    if(script.chronicles)script.chronicles=script.chronicles.filter(e=>e.time<=rt+1e-6);
    script.dynamicsChanges=script.dynamicsChanges.filter(d=>d.time<=rt+1e-6);
    script.cameras=script.cameras.filter(k=>k.time<=rt+1e-6);
    if(script.transitions)script.transitions=script.transitions.filter(tr=>tr.time<=rt+1e-6);
    if(script.music)script.music=script.music.filter(m=>m.time<=rt+1e-6);
   }
   let maxSeq=this.seq;
   for(const arr of [script.orders,script.situations,script.dynamicsChanges,script.cameras,script.music||[]]){
    for(const item of arr){const m=/-(\d+)$/.exec(item.id||'');if(m)maxSeq=Math.max(maxSeq,Number(m[1]));}
   }
   this.seq=maxSeq;
   const fc={...this.frameConfig(),renderSurface:params.includeImage!==false};
   const targetClock=resolveTimelineClock(targetTime,scriptFactions(script.meta),script.transitions,script.settlement,script.chronicles);
   let ckptHit=anchor??(targetTime>0?await this.checkpoints.findBest(script,targetTime,targetClock.epochIndex):null);
   let hydrated=Boolean(anchor)||await this.territories.restore(script,()=>directorAtlas(this.url));
   let telemetry:BattleTelemetry|null=null;
   const physicalTarget=Math.min(targetTime,script.settlement?.time??targetTime);
   const sameFrame=anchor&&previousPage===page&&this.script&&this.lastGridEntry?.id===anchor.entry.id&&
    Math.abs((this.telemetry?.time??-1)-physicalTarget)<1e-6;
   if(sameFrame){
    script=this.script!;
    telemetry=await this.finishReplay(page,script,targetTime,targetTime,fc);
   }else if(ckptHit){
    try{
     await this.startReplay(page,script,fc,hydrated,ckptHit);
    }catch(error){
     process.stderr.write(`[nomos-checkpoint] T+${ckptHit.entry.time} restore failed: ${String(error)}\n`);
     ckptHit=null;
    }
   }
   if(!telemetry&&ckptHit)telemetry=await this.finishReplay(page,script,ckptHit.entry.time,targetTime,fc);
   else if(!telemetry){
    if(anchor){
     script=applyCurrentBattleRules(await readBattleScriptFile(origin??draftPath),persisted.dynamics?.surgeKm);
     hydrated=await this.territories.restore(script,()=>directorAtlas(this.url));
     anchor=null;
    }
    telemetry=await this.startReplay(page,script,fc,hydrated);
    if(targetTime>0)telemetry=await this.finishReplay(page,script,0,targetTime,fc);
   }
   this.script=script;
   this.lastGridEntry=ckptHit?.entry.directorGrid?ckptHit.entry:undefined;
   if(!sameFrame)this.deferredArchive=anchor?{path:draftPath,script,stamp:anchor.stamp}:undefined;
   this.directedThrough=params.rewindTo===undefined?replayEnd:targetTime;
   this.pressurePlan=params.rewindTo===undefined?savedPlan:undefined;
   this.script.meta.names=telemetry.names;
   this.telemetry=telemetry;
   if(anchor){
    if(savedTime!==this.directedThrough)await writeFile(join(this.draftDirectory,'current.checkpoint.json'),JSON.stringify({directedThrough:this.directedThrough,pressurePlan:this.pressurePlan}),'utf8');
   }else if(!params.scriptSource&&!params.folder&&params.rewindTo===undefined&&savedTime===this.directedThrough){
    await this.territories.save(script);
   }else await this.persistDraft();
   if((!ckptHit?.entry.directorGrid||telemetry.time>ckptHit.entry.time+1e-6)&&telemetry.time>0)await this.maybeSaveCheckpoint(page,true,origin);
   else if(!anchor&&ckptHit?.entry.directorGrid&&targetTime===ckptHit.entry.time)await this.checkpoints.bindAnchor(ckptHit.entry,script,draftPath,origin);
   this.lastCheckpointTime=telemetry.time;
   this.lastCheckpointEpoch=targetClock.epochIndex;
   const imageBase64=params.includeImage===true?await this.grabScreenshot(page,'jpeg',params.previewWidth):'';
   const guidance=computeBattleGuidance(telemetry,this.script.meta.duration);
   const scriptCode=params.includeScriptCode===false?'':anchor?await readFile(draftPath,'utf8'):formatBattleScript(this.script);
   const scriptBytes=scriptCode?Buffer.byteLength(scriptCode):(await stat(draftPath)).size;
   this.pendingFactions=undefined;
   return{telemetry,guidance,scriptCode,scriptBytes,imageBase64};
  },true,false);
 }

 async attackCities(params:{
  expectedRevision?:number;
  attacks:Array<{
   city:string;
   pickedWorld?:Point;
   side?:'red'|'blue';
   title:string;
   text?:string;
   delaySeconds?:number;
  }>;
  autoRebase?:boolean;
 },minimumTargets=MIN_AI_CITY_TARGETS){
  return this.runLocked(async()=>{
   if(!this.script||!this.telemetry)throw Error('No active battle. Call nomos_start_battle first.');
   if(this.arbitrationSession||this.script.settlement)throw Error('当前战局已经停战');
   if(!Array.isArray(params?.attacks)||params.attacks.length<minimumTargets)throw Error(`请至少指定 ${minimumTargets} 座不同的城市`);
   if('advanceSeconds' in params)throw Error('城市进攻每轮固定推进 20 秒');
   const baseTel=this.telemetry;
   const t=baseTel.time;
   const hasWarFactions=Boolean((baseTel.factions?.red?.length&&baseTel.factions?.blue?.length)||(!baseTel.factions&&baseTel.participants.length>=2));
   if(!hasWarFactions){
    const pendingWarTr=this.script.transitions?.find(tr=>tr.kind==='alliance'&&t>=tr.time-1e-6&&t<tr.time+tr.duration-1e-4);
    if(pendingWarTr){
     throw Error(`宣战转场尚未结束，请先推进至 T+${(pendingWarTr.time+pendingWarTr.duration).toFixed(1)}s 后再发起进攻。`);
    }
    throw Error('当前为战前和平阶段（尚未开战），请先通过 nomos_switch_faction(action="assign", red, blue) 宣布开战后再进攻城市。');
   }

   let implicitEventCount=0;
   const scheduled=params.attacks.map(atk=>{
    if(!atk||typeof atk.city!=='string'||!atk.city.trim())throw Error('attacks[].city 不能为空');
    if(atk.pickedWorld!==undefined&&(!Array.isArray(atk.pickedWorld)||atk.pickedWorld.length!==2||
     !atk.pickedWorld.every(n=>Number.isFinite(n)&&Math.abs(n)<=2.1e7)))throw Error('无效的城市位置');
    assertModelEventContent(atk.title,atk.text);
    const delay=atk.delaySeconds??0;
    if(!Number.isFinite(delay)||delay<0||delay>=DIRECTOR_ROUND_SECONDS)throw Error('delaySeconds 是轮内开始秒数，须大于等于 0、小于 20');
    const eventOffset=atk.delaySeconds===undefined?defaultRoundEventOffset(implicitEventCount++):delay;
    return {atk,delay,eventOffset};
   });
   const byEventTime=scheduled.slice().sort((a,b)=>a.eventOffset-b.eventOffset);
   for(let last=MAX_CITY_EVENTS_PER_WINDOW;last<byEventTime.length;last++){
    const first=last-MAX_CITY_EVENTS_PER_WINDOW;
    if(byEventTime[last].eventOffset-byEventTime[first].eventOffset>=CITY_EVENT_WINDOW_SECONDS-1e-6)continue;
    const crowded=byEventTime.slice(first,last+1)
     .map(({atk,eventOffset})=>`${atk.city.trim()}（+${Number(eventOffset.toFixed(2))}秒）`).join('、');
    throw Error(`战报时间过于集中：任意连续 ${CITY_EVENT_WINDOW_SECONDS} 秒最多开始 ${MAX_CITY_EVENTS_PER_WINDOW} 个战报。本轮冲突：${crowded}。请用 delaySeconds 错开开始时间后重试。`);
   }
   if(minimumTargets>=MIN_AI_CITY_TARGETS){
    const roundEnd=Math.min(t+DIRECTOR_ROUND_SECONDS,baseTel.duration);
    const eventTimes=byEventTime.map(({eventOffset})=>t+eventOffset).filter(time=>time<=roundEnd);
    let lastBeforeRound:number|undefined;
    for(const {time} of [...this.script.situations,...(this.script.chronicles??[])]){
     if(time<t)lastBeforeRound=Math.max(lastBeforeRound??time,time);
     else if(time<=roundEnd)eventTimes.push(time);
    }
    eventTimes.push(roundEnd);
    eventTimes.sort((a,b)=>a-b);
    let previous=lastBeforeRound===undefined?t:Math.max(t-MAX_CITY_EVENT_GAP_SECONDS,lastBeforeRound);
    for(const time of eventTimes){
     if(time-previous>MAX_CITY_EVENT_GAP_SECONDS+1e-6){
      const from=Number((Math.max(t,previous)-t).toFixed(2));
      const to=Number((time-t).toFixed(2));
      const available=Number((previous+MAX_CITY_EVENT_GAP_SECONDS-t).toFixed(2));
      const earliestToCloseGap=Number(Math.max(0,time-MAX_CITY_EVENT_GAP_SECONDS-t).toFixed(2));
      const hint=earliestToCloseGap<=available
       ?`可在轮内 +${earliestToCloseGap} 至 +${available} 秒之间插入战报`
       :`请从轮内 +${available} 秒或更早开始补充战报`;
      throw Error(`战报空档超限：相邻事件最多间隔 ${MAX_CITY_EVENT_GAP_SECONDS} 秒。轮内 +${from} 至 +${to} 秒有空档，${hint}。`);
     }
     previous=time;
    }
   }

   const page=await this.ensureSession();
   let localSeq=this.seq;
   const resolvedEntries:BattleOrderEntry[]=[];
   const resolvedEvents:BattleSituationEntry[]=[];
   const targetCities=new Set<string>();
   const nextEventId=()=>'sit-'+(++localSeq);

   for(const {atk,delay,eventOffset} of scheduled){
    const plan=await page.evaluate(arg=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.planCityAttack(arg),
     {city:atk.city.trim(),side:atk.side,pickedWorld:atk.pickedWorld});
    targetCities.add(plan.city.world.join(','));
    const cmdTime=t+delay;
    const entry:BattleOrderEntry={...cityAttackOrder(plan),id:'ord-'+(++localSeq),time:cmdTime};
    resolvedEntries.push(entry);

    resolvedEvents.push(this.situationEntry({
     title:atk.title,
     text:atk.text??'',
     side:plan.side
    },baseTel,nextEventId,{
     time:t+eventOffset,
     point:plan.city.world,
     side:plan.side,
     orderId:entry.id,
     orderKind:entry.kind
    }));
   }

   if(targetCities.size<minimumTargets)throw Error(`请至少指定 ${minimumTargets} 座不同的城市`);
   const targetTime=t+DIRECTOR_ROUND_SECONDS;
   await this.saveRound(page);
   const fc={...this.frameConfig(false),renderSurface:false};
   const result=await page.evaluate(async({step,c})=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.advance(step,c),{
    step:{
     to:targetTime,
     live:!!this.onLiveFrame,
     orders:resolvedEntries,
     situations:resolvedEvents
    },c:fc
   });
   this.seq=localSeq;
   const finalTel=result.telemetry;
   const resolvedOrders=result.resolvedCount;
   for(const entry of resolvedEntries)this.script.orders.push(entry);
   for(const ev of resolvedEvents)upsertById(this.script.situations,ev);

   const elapsedStep=Math.max(0,Number((finalTel.time-t).toFixed(2)));
   const redDelta=Number((finalTel.shares.red-baseTel.shares.red).toFixed(2));
   finalTel.momentum={
    redDeltaPct:redDelta,
    redRatePctPerSec:elapsedStep>0.05?Number((redDelta/elapsedStep).toFixed(4)):0,
    elapsedStepSeconds:elapsedStep
   };
   finalTel.recentlyCompletedEvents=collectCompletedEvents(this.script.situations,t,finalTel.time);
   const captured=collectCapturedCities(baseTel.cities,finalTel.cities);
   if(captured.length)finalTel.capturedCities=captured;
   sortBattleScript(this.script);
   this.script.meta.duration=resolvedEvents.reduce((end,event)=>Math.max(end,situationEndTime(event)),
    Math.max(this.script.meta.duration,finalTel.time));
   this.telemetry=finalTel;
   this.pressurePlan=undefined;
   this.directedThrough=Math.max(this.directedThrough,finalTel.time);
   await this.persistDraft();
   await this.maybeSaveCheckpoint(page,false);
   return{telemetry:finalTel,resolvedOrders,imageBase64:''};
  });
 }

 async issueCommands(params:{
  previewWidth?:number;
  chronicles?:ChronicleInput[];
  colors?:CountryColorInput[];
  commands?:Array<{
   point:CoordInput;
   pressure:number;
   mode?:'push'|'encircle'|'pincer';
   side?:'red'|'blue';
   actor?:string;
   duration?:number;
   untilTarget?:boolean;
   delaySeconds?:number;
   sectorMetres?:number;
   caption?:string;
   silent?:boolean;
   event?:DirectorEventInput;
   kind?:string;
   from?:unknown;
   to?:unknown;
   origins?:unknown;
   target?:unknown;
   vectors?:unknown;
   targetPolyline?:unknown;
   launchPolyline?:unknown;
   path?:unknown;
  }>;
  pressures?:Record<string,number>;
  dynamics?:{fieldStrength?:number;temperature?:number;temperatureMin?:number;surgeKm?:number};
  situation?:DirectorEventInput;
  events?:DirectorEventInput[];
  music?:MusicCueInput|MusicCueInput[];
  camera?:CameraInput;
  advanceSeconds?:number;
  untilOffset?:number;
  stepMode?:'next_event'|'all_events'|'fixed'|'advance'|'until_target'|'none';
  autoRebase?:boolean;
  stopOnCityCapture?:boolean;
  silent?:boolean;
  allowZeroEvents?:boolean;
  overlay?:boolean;
  includeImage?:boolean;
  imageFormat?:'jpeg'|'png';
 }){
  return this.runLocked(async()=>{
   if(!this.script||!this.telemetry)throw Error('No active battle. Call nomos_start_battle first.');
   if(this.arbitrationSession||this.script.settlement)throw Error('当前战局已经停战');
   const page=await this.ensureSession();
   const baseTel=this.telemetry;
   const t=baseTel.time;

   // Atomic validate-first phase: resolve every coordinate against baseTel (current screenshot) BEFORE mutating script/engine.
   let localSeq=this.seq;
   let dynChange:BattleDynamicChange|null=null;
   if(params.dynamics&&(params.dynamics.fieldStrength!==undefined||params.dynamics.temperature!==undefined||params.dynamics.temperatureMin!==undefined||params.dynamics.surgeKm!==undefined)){
    dynChange={
     id:'dyn-'+(++localSeq),
     time:t,
     ...(params.dynamics.fieldStrength!==undefined?{fieldStrength:params.dynamics.fieldStrength}:{}),
     ...(params.dynamics.surgeKm!==undefined?{surgeKm:params.dynamics.surgeKm}:{}),
     ...(params.dynamics.temperatureMin!==undefined?{temperatureMin:params.dynamics.temperatureMin}:{}),
     ...(params.dynamics.temperature!==undefined?{temperature:params.dynamics.temperature}:{})
    };
   }

   let camKf:BattleCameraKeyframe|null=null;
   if(params.camera){
    const resolvedCam=await this.resolveCameraInput(page,params.camera,baseTel);
    camKf=this.buildCameraKeyframe(resolvedCam,baseTel,'cam-'+(++localSeq),t);
   }

   const resolvedEntries:BattleOrderEntry[]=[];
   const resolvedEvents:BattleSituationEntry[]=[];
   const countryTargets=new Set<string>();
   const implicitEventCounts=new Map<number,number>();
   const nextEventId=()=>'sit-'+(++localSeq);
   const explicitPoints=new WeakSet<BattleSituationEntry>();
   const explicitTos=new WeakSet<BattleSituationEntry>();
   const addEvent=(raw:DirectorEventInput,defaults:SituationDefaults)=>{
    this.assertNoManualEventPoint(raw);
    const existing=raw.id?.trim()?this.script!.situations.find(s=>s.id===raw.id!.trim()):undefined;
    let mergedDefaults=defaults;
    if(existing){
     mergedDefaults={
      time:existing.time,
      title:existing.title,
      point:existing.point??defaults.point,
      side:existing.side??defaults.side,
      ...(existing.orderId?{orderId:existing.orderId}:{}),
      ...(defaults.orderKind?{orderKind:defaults.orderKind}:{})
     };
    }else if(raw.atTime===undefined&&raw.delaySeconds===undefined){
     const index=implicitEventCounts.get(defaults.time)??0;
     implicitEventCounts.set(defaults.time,index+1);
     mergedDefaults={...defaults,time:defaults.time+defaultRoundEventOffset(index)};
    }
    const entry=this.situationEntry(raw,baseTel,nextEventId,mergedDefaults);
    if(raw.point!==undefined||(raw.mapMarker&&typeof raw.mapMarker==='object'&&raw.mapMarker.point!==undefined))explicitPoints.add(entry);
    if(raw.mapMarker&&typeof raw.mapMarker==='object'&&raw.mapMarker.to!==undefined)explicitTos.add(entry);
    for(const cid of entry.countries??[])countryTargets.add(cid);
    resolvedEvents.push(entry);
   };
   const assignedPoints=new Set<string>();
   const fallbackBounds=baseTel.activeFrontBounds??baseTel.frontBounds;
   const fallbackCenter:Point=fallbackBounds
    ?[Math.round((fallbackBounds[0]+fallbackBounds[2])*0.5),Math.round((fallbackBounds[1]+fallbackBounds[3])*0.5)]
    :baseTel.participants.length<2&&baseTel.camera
     ?[Math.round(baseTel.camera.x),Math.round(baseTel.camera.y)]
     :[Math.round((baseTel.sceneBounds[0]+baseTel.sceneBounds[2])*0.5),Math.round((baseTel.sceneBounds[1]+baseTel.sceneBounds[3])*0.5)];

   const mergedCommands:NonNullable<typeof params.commands>=[
    ...(params.commands??[]),
    ...Object.entries(params.pressures??{}).map(([point,pressure])=>({point,pressure}))
   ];
   const hasWarFactions=Boolean((baseTel.factions?.red?.length&&baseTel.factions?.blue?.length)||(!baseTel.factions&&baseTel.participants.length>=2));
   if(mergedCommands.length&&!hasWarFactions){
    const pendingWarTr=this.script.transitions?.find(tr=>tr.kind==='alliance'&&t>=tr.time-1e-6&&t<tr.time+tr.duration-1e-4);
    if(pendingWarTr){
     throw Error(`宣战转场尚未结束，请先推进至 T+${(pendingWarTr.time+pendingWarTr.duration).toFixed(1)}s 获取交战锚点后再下达军事指令。`);
    }
    throw Error('当前为战前和平阶段（尚未开战），请先通过 nomos_switch_faction(action="assign", red, blue) 宣布开战后再下达军事推进指令。');
   }
   if(mergedCommands.length){
    for(const raw of mergedCommands){
     if((raw.kind&&raw.kind!=='pressure'&&raw.kind!=='encircle')||raw.from!==undefined||raw.to!==undefined||raw.origins!==undefined||raw.target!==undefined||raw.vectors!==undefined||raw.targetPolyline!==undefined||raw.launchPolyline!==undefined||raw.path!==undefined){
      throw Error('箭头指令已删除：请在 commands[] 或 pressures 中传 { point, pressure (0-100), mode? ("push"|"encircle"), side? }（常规推演用 R0..Rn / B0..Bn，形成口袋后可选专用点 ER0.. / EB0.. 发起包围）。');
     }
     if(raw.point===undefined){
      throw Error('每条指令都必须指定 point（R0..Rn / B0..Bn，或专用包围点 ER0.. / EB0..，或 [nx, ny] / 城市名）。');
     }
     const rawPressure=raw.pressure;
     if(typeof rawPressure!=='number'||!Number.isFinite(rawPressure)||rawPressure<0||rawPressure>100){
      throw Error('每条指令都必须指定 0–100 的数值 pressure。');
     }
     if(raw.event&&rawPressure<=0)throw Error('推进事件要求 pressure 大于 0；纯情势文字请通过 events 提交。');
     const cmdTime=Math.max(t,t+Math.max(0,raw.delaySeconds??0));
     const anchorId=pressureAnchorId(raw.point).toLowerCase();
     const matchedAnchor=baseTel.anchors.find(a=>a.id.toLowerCase()===anchorId);
     if(matchedAnchor){
      if(assignedPoints.has(anchorId))throw Error(`锚点 ${matchedAnchor.id} 每轮只能填写一次。`);
      if(raw.side&&matchedAnchor.side&&raw.side!==matchedAnchor.side)throw Error(`锚点 ${matchedAnchor.id} 属于 ${matchedAnchor.side}。`);
      assignedPoints.add(anchorId);
     }
     const point=this.resolveCoord(raw.point,baseTel);
     if(rawPressure===0)continue;
     if(raw.mode==='pincer'){
      const pPlan=await page.evaluate(async(arg:{point:Point;side?:'red'|'blue';pressure:number;duration?:number})=>await(window as unknown as {nomosRender:{battle?:{planPincer:(a:typeof arg)=>Promise<{side:'red'|'blue';actor:string;items:Array<{point:Point;target:Point;startOffset:number;duration:number;pressure:number}>}>}}}).nomosRender.battle!.planPincer(arg),{point,...(raw.side?{side:raw.side}:{}),pressure:rawPressure,duration:raw.duration});
      for(const item of pPlan.items){
       resolvedEntries.push({
        id:'ord-'+(++localSeq),
        time:Math.max(t,cmdTime+item.startOffset),
        kind:'encircle',
        point:item.point,
        target:item.target,
        pressure:item.pressure,
        side:pPlan.side,
        actor:pPlan.actor,
        duration:item.duration,
        caption:raw.caption||'钳形合围'
       });
      }
      if(raw.event)addEvent(raw.event,{
       time:t+Math.max(0,raw.event.delaySeconds??0),minTime:t,point,side:pPlan.side,orderId:resolvedEntries.at(-1)?.id,orderKind:'encircle'
      });
      continue;
     }
     const inferredSide=inferPointSide(raw.point,raw.side,raw.actor,baseTel);
     const isEncAnchor=matchedAnchor?.role==='encircle'||matchedAnchor?.id.startsWith('ER')||matchedAnchor?.id.startsWith('EB');
     const wantEncircle=raw.mode==='encircle'||raw.kind==='encircle'||(raw.mode===undefined&&Boolean(isEncAnchor));

     let encTarget:Point|undefined;
     if(wantEncircle){
      if(isEncAnchor&&matchedAnchor?.targetWorld){
       encTarget=matchedAnchor.targetWorld;
      }else{
       const encPool=baseTel.anchors.filter(a=>(a.role==='encircle'||a.id.startsWith('ER')||a.id.startsWith('EB'))&&(!inferredSide||a.side===inferredSide));
       if(!encPool.length){
        throw Error('当前未检测到该阵营的口袋或边缘合围条件（未生成 ER*/EB* 包围专用点位），无法执行 mode="encircle"；请先用普通凹陷点 R*/B* 推进战线。');
       }
       const maxPickDist=computeEncirclementJudgmentMetres(baseTel.gridCellMetres??REFERENCE_GRID_CELL_METRES)*2.2;
       let bestEnc=encPool[0],bestD=Math.hypot(bestEnc.world[0]-point[0],bestEnc.world[1]-point[1]);
       for(const a of encPool){
        const d=Math.hypot(a.world[0]-point[0],a.world[1]-point[1]);
        if(d<bestD){bestD=d;bestEnc=a;}
       }
       if(bestD>maxPickDist){
        throw Error(`所选点与最近的包围专用点 (${bestEnc.id}) 距离过远；执行包围请直接选专用点 ${encPool.map(a=>a.id).join(', ')}。`);
       }
       encTarget=bestEnc.targetWorld;
      }
     }

     const snapFrontlinePoint=(targetPt:Point|undefined,sideHint?:BattleEventSide):Point=>{
      const pool=sideHint==='red'||sideHint==='blue'?baseTel.anchors.filter(a=>a.side===sideHint):baseTel.anchors;
      const list=pool.length?pool:baseTel.anchors;
      if(!list.length)return targetPt??fallbackCenter;
      if(!targetPt)return list[0].world;
      let best=list[0].world,bestD=Infinity;
      for(const a of list){
       const d=Math.hypot(a.world[0]-targetPt[0],a.world[1]-targetPt[1]);
       if(d<bestD){bestD=d;best=a.world;}
      }
      return best;
     };
     const untilTarget=raw.untilTarget!==false&&raw.duration===undefined;
     const entry:BattleOrderEntry={
      id:'ord-'+(++localSeq),
      time:cmdTime,
      kind:wantEncircle?'encircle':'pressure',
      point,
      ...(wantEncircle&&encTarget?{target:encTarget}:{}),
      pressure:rawPressure,
      ...(inferredSide?{side:inferredSide}:{}),
      ...(raw.actor?{actor:raw.actor}:{}),
      ...(raw.duration!==undefined?{duration:raw.duration}:{}),
      ...(untilTarget?{untilTarget:true}:{}),
      ...(raw.sectorMetres!==undefined?{sectorMetres:raw.sectorMetres}:{}),
      ...(raw.caption?{caption:raw.caption}:{})
     };
     resolvedEntries.push(entry);
     if(raw.event){
      const evSide=inferEventSide(entry.actor,baseTel.participants,inferredSide);
      addEvent(raw.event,{
       time:cmdTime+Math.max(0,raw.event.delaySeconds??0),
       title:raw.caption,point:snapFrontlinePoint(defaultPointForOrder(entry),evSide),
       side:evSide,orderId:entry.id,orderKind:entry.kind
      });
     }
    }
   }

   const extraInputs:DirectorEventInput[]=[];
   if(params.situation)extraInputs.push(params.situation);
   if(params.events?.length)extraInputs.push(...params.events);
   const eventCandidates:Array<{point:Point;side?:BattleEventSide}>=[];
   const pushCandidate=(point:Point|undefined,side?:BattleEventSide)=>{
    if(!point)return;
    if(eventCandidates.some(c=>Math.hypot(c.point[0]-point[0],c.point[1]-point[1])<15000))return;
    eventCandidates.push({point,side});
   };
   for(const order of resolvedEntries){
    pushCandidate(defaultPointForOrder(order),order.side);
   }
   for(const anchor of baseTel.anchors){
    pushCandidate(anchor.world,anchor.side);
   }
   const extraCursors={red:0,blue:0,neutral:0};
   for(const ev of extraInputs){
    this.assertNoManualEventPoint(ev);
    const sideKey:BattleEventSide=ev.side==='red'||ev.side==='blue'?ev.side:'neutral';
    const sidePool=sideKey==='neutral'
     ?eventCandidates
     :eventCandidates.filter(c=>c.side===sideKey);
    const pool=sidePool.length?sidePool:eventCandidates;
    const idx=extraCursors[sideKey]++;
    const picked=pool.length?pool[idx%pool.length].point:fallbackCenter;
    addEvent(ev,{
     time:t+Math.max(0,ev.delaySeconds??0),point:picked
    });
   }

   if(countryTargets.size){
    const anchors=await this.countryMarkerAnchors(page,[...countryTargets]);
    for(const ev of resolvedEvents){
     if(!ev.countries?.length)continue;
     const placement=countryMarkerPlacement(ev.marker??'front',id=>anchors[id]??this.resolveCountryAnchor(id,baseTel),ev.countries[0],ev.countries[1]);
     if(placement.point&&!explicitPoints.has(ev))ev.point=placement.point;
     if(placement.to&&!explicitTos.has(ev))ev.to=placement.to;
    }
   }

   // Pre-compute projected situations & validate target step BEFORE mutating engine state.
   const candidateSituations=resolvedEvents.length?this.script.situations.slice():this.script.situations;
   for(const ev of resolvedEvents)upsertById(candidateSituations,ev);

   const maxDur=this.script.settlement?this.script.meta.duration:Infinity;
   // A new batch owns its decision point. Captions fading from the previous round do not cut it short.
   const defaultOffset=resolvedEvents.some(event=>event.time<=t+1e-6)
    ?SITUATION_DISPLAY_SECONDS/(resolvedEvents.length===1?2:1):undefined;
   const rawMode=params.stepMode??(params.untilOffset!==undefined?'fixed':params.advanceSeconds!==undefined
    ?(params.advanceSeconds>0?'fixed':'none'):defaultOffset!==undefined?'fixed':'next_event');
   const requestedMode=rawMode==='advance'
    ?((params.untilOffset!==undefined||params.advanceSeconds!==undefined)?'fixed':'next_event')
    :rawMode;
   const isUntilTarget=requestedMode==='until_target';
   const timelineMode=isUntilTarget?'fixed':requestedMode;
   const offset=isUntilTarget?(params.untilOffset??params.advanceSeconds??45):(timelineMode==='fixed'?params.untilOffset??params.advanceSeconds??(params.stepMode===undefined?defaultOffset:undefined)??0:0);
   const targetTime=timelineTarget(candidateSituations,t,maxDur,offset>0?t+offset:t,timelineMode,params.allowZeroEvents||isUntilTarget);
   const untilTargets=isUntilTarget
    ?resolvedEntries.filter(o=>o.untilTarget&&(o.target||o.point)&&o.side).map(o=>({id:o.id,point:(o.target??o.point)!,side:o.side!,label:o.caption}))
    :[];

   const musicSeqBox={n:localSeq};
   const resolvedMusic=await this.resolveAndValidateMusicInputs(params.music,t,musicSeqBox);
   localSeq=musicSeqBox.n;
   const chronicles:BattleChronicleEvent[]=[];
   const markerAnchorIds=resolvedEvents.flatMap(ev=>ev.countries??[]);
   if(markerAnchorIds.length){
    const markerAnchors=await this.countryMarkerAnchors(page,markerAnchorIds);
    for(const ev of resolvedEvents){
     if(!ev.countries?.length)continue;
     const placement=countryMarkerPlacement(ev.marker??'front',id=>markerAnchors[id]??this.resolveCountryAnchor(id,baseTel),ev.countries[0],ev.countries[1]);
     if(placement.point)ev.point=placement.point;
     if(placement.to&&!ev.to)ev.to=placement.to;
    }
   }

   for(const entry of [...(params.chronicles??[]),...(params.colors??[]).map(countryColorChronicle)]){
    upsertById(chronicles,await this.chronicleEntry(page,baseTel,entry,()=>'evt-'+(++localSeq)));
   }

   // All validations passed; commit cleanly to state & engine.
   await this.saveRound(page);
   if(params.overlay!==undefined)this.defaultOverlay=params.overlay;
   this.defaultView=(await this.readPersistedViewerDefaults()).view;
   const fc={...this.frameConfig(),renderSurface:params.includeImage!==false};
   // One worker owns the round. Shared viewers also see its intermediate frames.
   const result=await page.evaluate(async({step,c})=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.advance(step,c),{
    step:{
     to:targetTime,
     live:!!this.onLiveFrame,
     orders:resolvedEntries,
     situations:resolvedEvents,
     ...(chronicles.length?{chronicles}:{}),
     camera:camKf??undefined,
     dynamics:dynChange?params.dynamics:undefined,
     stopOnCityCapture:params.stopOnCityCapture,
     ...(untilTargets.length?{untilTargets}:{})
    },c:fc
   });
   this.seq=localSeq;
   const finalTel=result.telemetry;
   const resolvedOrders=result.resolvedCount;
   const codeLines:string[]=[];

   if(dynChange){
    this.script.dynamicsChanges.push(dynChange);
    codeLines.push(formatDynamicStatement(dynChange));
   }
   for(const entry of resolvedEntries){
    this.script.orders.push(entry);
    codeLines.push(formatOrderStatement(entry));
   }
   for(const ev of resolvedEvents){
    upsertById(this.script.situations,ev);
    codeLines.push(formatSituationStatement(ev));
   }
   for(const marker of chronicles){
    upsertById(this.script.chronicles??=[],marker);
    codeLines.push(formatChronicleStatement(marker));
   }
   if(camKf){
    this.script.cameras.push(camKf);
    codeLines.push(formatCameraStatement(camKf));
   }
   if(resolvedMusic.length){
    this.script.music??=[];
    for(const mc of resolvedMusic){
     upsertById(this.script.music,mc);
     codeLines.push(formatMusicStatement(mc));
    }
   }

   const elapsedStep=Math.max(0,Number((finalTel.time-t).toFixed(2)));
   const redDelta=Number((finalTel.shares.red-baseTel.shares.red).toFixed(2));
   finalTel.momentum={
    redDeltaPct:redDelta,
    redRatePctPerSec:elapsedStep>0.05?Number((redDelta/elapsedStep).toFixed(4)):0,
    elapsedStepSeconds:elapsedStep
   };
   finalTel.recentlyCompletedEvents=collectCompletedEvents(this.script.situations,t,finalTel.time);
   const captured=collectCapturedCities(baseTel.cities,finalTel.cities);
   if(captured.length)finalTel.capturedCities=captured;
   const newSieges=this.collectNewSiegeEvents(baseTel,finalTel,this.script.situations,()=>'siege-'+(++this.seq));
   for(const sit of newSieges.situations)upsertById(this.script.situations,sit);
   if(newSieges.events.length)finalTel.newSiegeEvents=newSieges.events;
   sortBattleScript(this.script);
   this.script.meta.duration=resolvedEvents.reduce((end,event)=>Math.max(end,situationEndTime(event)),
    Math.max(this.script.meta.duration,finalTel.time));
   this.telemetry=finalTel;
   if(finalTel.time>t+1e-4)this.pressurePlan=undefined;
   else if(params.commands?.length)this.pressurePlan=pressureFrameKey(baseTel);
   this.directedThrough=Math.max(this.directedThrough,finalTel.time);
   await this.persistDraft();
   await this.maybeSaveCheckpoint(page,false);
   const imageBase64=params.includeImage===false?'':await this.grabScreenshot(page,params.imageFormat??'jpeg',params.previewWidth);
   return{telemetry:finalTel,resolvedOrders,music:this.script.music||[],codeDelta:codeLines.join('\n'),imageBase64};
  });
 }

 async writeSituation(params:{id?:string;title?:string;text?:string;point?:CoordInput;atTime?:number;side?:BattleEventSide;scale?:number;angle?:number;curvature?:number;mapMarker?:MapMarkerOption;overlay?:boolean;includeImage?:boolean}){
  return this.runLocked(async()=>{
   if(!this.script||!this.telemetry)throw Error('No active battle. Call nomos_start_battle first.');
   const page=await this.ensureSession();
   const baseTel=this.telemetry;
   this.assertNoManualEventPoint(params);
   const bounds=baseTel.activeFrontBounds??baseTel.frontBounds??baseTel.sceneBounds;
   const fallbackPt:Point=!baseTel.activeFrontBounds&&!baseTel.frontBounds&&baseTel.participants.length<2&&baseTel.camera
    ?[Math.round(baseTel.camera.x),Math.round(baseTel.camera.y)]
    :[Math.round((bounds[0]+bounds[2])*.5),Math.round((bounds[1]+bounds[3])*.5)];
   const existing=params.id?.trim()?this.script.situations.find(s=>s.id===params.id!.trim()):undefined;
   const anchorPool=params.side==='red'||params.side==='blue'
    ?baseTel.anchors.filter(a=>a.side===params.side)
    :baseTel.anchors;
   const pool=anchorPool.length?anchorPool:baseTel.anchors;
   const autoPt=pool.length?pool[this.script.situations.length%pool.length].world:fallbackPt;
   const orderKind=existing?.orderId?this.script.orders.find(o=>o.id===existing.orderId)?.kind:undefined;
   const sit=this.situationEntry(params,baseTel,()=>'sit-'+(++this.seq),existing
    ?{time:existing.time,title:existing.title,point:existing.point??autoPt,side:existing.side,...(existing.orderId?{orderId:existing.orderId}:{}),...(orderKind?{orderKind}:{})}
    :{time:baseTel.time,point:autoPt});
   if(sit.countries?.length){
    const anchors=await this.countryMarkerAnchors(page,sit.countries);
    const placement=countryMarkerPlacement(sit.marker??'front',id=>anchors[id]??this.resolveCountryAnchor(id,baseTel),sit.countries[0],sit.countries[1]);
    if(placement.point)sit.point=placement.point;
    if(placement.to&&!sit.to)sit.to=placement.to;
   }
   this.defaultView=(await this.readPersistedViewerDefaults()).view;
   const fc={...this.frameConfig(params.overlay??false),renderSurface:params.includeImage===true};
   const telemetry=await page.evaluate(async({s,c})=>await(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.writeSituation(s,c),{s:sit,c:fc});
   upsertById(this.script.situations,sit);
   sortBattleScript(this.script);
   if(!this.script.settlement)this.script.meta.duration=Math.max(this.script.meta.duration,situationEndTime(sit));
   this.telemetry=telemetry;
   await this.persistDraft();
   const imageBase64=params.includeImage===false?'':await this.grabScreenshot(page);
   return{telemetry,codeDelta:formatSituationStatement(sit),imageBase64};
  });
 }

 async stepOrSeek(params:{previewWidth?:number;allowZeroEvents?:boolean;seekTo?:number;rewindTo?:number;overlay?:boolean;showArrows?:boolean;includeImage?:boolean;imageFormat?:'jpeg'|'png'}){
  return this.runLocked(async()=>{
   if(!this.script||!this.telemetry)throw Error('No active battle. Call nomos_start_battle first.');
   const page=await this.ensureSession();
   const prevTime=this.telemetry.time;
   if(this.arbitrationSession)throw Error('请先确认或取消仲裁');
   const maxDur=this.script.settlement?this.script.meta.duration:Infinity;
   this.defaultView=(await this.readPersistedViewerDefaults()).view;
   const fc={...this.frameConfig(params.overlay??false),renderSurface:params.includeImage===true};
   let telemetry:BattleTelemetry;
   let restored:DirectorCheckpointEntry|undefined;
   if(params.rewindTo!==undefined){
    if(this.script.settlement)throw Error('仲裁剧本可按时间回放');
    const target=Math.max(0,Math.min(this.directedThrough,params.rewindTo));
    const script={...this.script};
    script.orders=script.orders.filter(o=>o.time<target-1e-6);
    script.situations=script.situations.filter(s=>s.time<=target+1e-6);
    if(script.chronicles)script.chronicles=script.chronicles.filter(e=>e.time<=target+1e-6);
    script.dynamicsChanges=script.dynamicsChanges.filter(d=>d.time<=target+1e-6);
    script.cameras=script.cameras.filter(k=>k.time<=target+1e-6);
    if(script.music)script.music=script.music.filter(m=>m.time<=target+1e-6);
    if(script.transitions)script.transitions=script.transitions.filter(tr=>tr.time<=target+1e-6);
    const canTrim=Math.abs(target-prevTime)<1e-6&&!this.script.orders.some(order=>Math.abs(order.time-target)<1e-6);
    const trimmed=canTrim?await page.evaluate(({t,c})=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.trimCurrentReplay?.(t,c),{t:target,c:fc}):null;
    if(trimmed){
     telemetry=trimmed;
     if(this.lastGridEntry?.time===target)restored=this.lastGridEntry;
    }else ({telemetry,entry:restored}=await this.restartReplay(page,script,target,fc));
    this.script=script;
    this.directedThrough=telemetry.time;
    this.pressurePlan=undefined;
   }else{
    const target=params.seekTo!==undefined
     ?timelineTarget(this.script.situations,prevTime,maxDur,Math.max(0,params.seekTo),'fixed',params.allowZeroEvents)
     :Math.min(maxDur,prevTime+DIRECTOR_ROUND_SECONDS);
    if(target>prevTime)await this.saveRound(page);
    if(target<prevTime&&!this.canSeekCurrentEpoch(this.script,target,prevTime)){
     ({telemetry,entry:restored}=await this.restartReplay(page,this.script,target,fc));
    }
    else if(params.seekTo!==undefined)telemetry=await this.finishReplay(page,this.script,prevTime,target,fc);
    else telemetry=await page.evaluate(({t,c,live})=>(window as unknown as {nomosRender:RenderAPI}).nomosRender.battle!.stepTo(t,c,live),
     {t:target,c:fc,live:!!this.onLiveFrame});
    telemetry.recentlyCompletedEvents=collectCompletedEvents(this.script.situations,prevTime,telemetry.time);
    const captured=collectCapturedCities(this.telemetry.cities,telemetry.cities);
    if(captured.length)telemetry.capturedCities=captured;
    if(telemetry.time>prevTime+1e-4)this.pressurePlan=undefined;
    this.directedThrough=Math.max(this.directedThrough,telemetry.time);
   }
   this.telemetry=telemetry;
   this.script.meta.duration=Math.max(this.script.meta.duration,telemetry.time);
   if(restored)this.lastGridEntry=restored;
   if(params.rewindTo!==undefined||telemetry.time>prevTime+1e-6)await this.persistDraft();
   if(telemetry.time<prevTime||params.rewindTo!==undefined){
    this.lastCheckpointTime=-1;
    this.lastCheckpointEpoch=-1;
   }
   if(restored&&Math.abs(restored.time-telemetry.time)<1e-6){
    this.lastCheckpointTime=restored.time;
    this.lastCheckpointEpoch=restored.epochIndex;
   }else await this.maybeSaveCheckpoint(page,params.rewindTo!==undefined);
   const imageBase64=params.includeImage===false?'':await this.grabScreenshot(page,params.imageFormat??'jpeg',params.previewWidth);
   return{telemetry,imageBase64};
  });
 }

 async getScript(savePath?:string,summaryOnly=false){
  return this.runLocked(async()=>{
   if(!this.script)throw Error('No active battle script yet.');
   if(savePath){
    const abs=resolve(process.cwd(),savePath);
    const written=await writeBattleScriptFile(abs,this.script);
    return{code:written.code,script:this.script};
   }
   const code=summaryOnly?'':formatBattleScript(this.script);
   return{code,script:this.script};
  },Boolean(savePath),Boolean(savePath)||!summaryOnly);
 }

 async compileVideo(params:{
  scriptSource?:string;
  folder?:string;
  output?:string;
  width?:number;
  height?:number;
  fps?:number;
  start?:number;
  duration?:number;
  skipIntro?:boolean;
  resume?:boolean;
 }){
  return this.runLocked(async()=>{
   const exportVideo=this.opts?.exportVideo;
   if(!exportVideo)throw Error('Video export service unavailable');
   await this.ensureSession();
   const compiled=await this.resolveCompileScript(params);
   const requestedOutput=params.output||(params.resume&&params.folder?params.folder:undefined);
   // Release the interactive director browser before launching parallel WebGL2 export workers.
   await this.closeBrowserOnly();
   const ac=new AbortController();
   let lastPct=-1;
   const outPath=await exportVideo(this.url,{
    script:compiled,
    ...(requestedOutput?{output:requestedOutput}:{}),
    ...(params.width!==undefined?{width:params.width}:{}),
    ...(params.height!==undefined?{height:params.height}:{}),
    ...(params.fps!==undefined?{fps:params.fps}:{}),
    ...(params.start!==undefined?{start:params.start}:{}),
    ...(params.duration!==undefined?{duration:params.duration}:{}),
    ...(params.skipIntro!==undefined?{skipIntro:params.skipIntro}:{}),
    ...(params.resume!==undefined?{resume:params.resume}:{})
   },ac.signal,(p,msg)=>{
    const pct=Math.round(p*100);
    if(pct!==lastPct&&(pct%20===0||pct===100)){
     lastPct=pct;
     process.stderr.write(`[compile] ${pct}% ${msg}\n`);
    }
   });
   return{outputPath:outPath,scriptCode:formatBattleScript(compiled)};
  });
 }

 async resolveCompileScript(params:{scriptSource?:string;folder?:string}):Promise<BattleScript>{
  if(params.scriptSource){
   const trimmed=params.scriptSource.trim();
   if(trimmed.startsWith('{')||trimmed.startsWith('#')||trimmed.startsWith('battle ')||trimmed.startsWith('@')){
    return parseBattleScript(params.scriptSource);
   }
   const candidate=existsSync(resolve(ROOT,params.scriptSource))?resolve(ROOT,params.scriptSource):resolve(params.scriptSource);
   return await readBattleScriptFile(candidate);
  }
  if(params.folder){
   if(params.folder.startsWith('.')||/[\\/:]/.test(params.folder))throw Error('folder 需要导出目录全名，可用 nomos_list_exports 查找');
   const jsonFile=join(EXPORTS,params.folder,'compiled-script.json');
   if(existsSync(jsonFile))return JSON.parse(await readFile(jsonFile,'utf8')) as BattleScript;
   const nomosFile=join(EXPORTS,params.folder,'compiled-script.nomos');
   if(existsSync(nomosFile))return await readBattleScriptFile(nomosFile);
   throw Error('该目录没有已保存的剧本：'+params.folder+'。请用 nomos_list_exports 核对输入目录名。');
  }
  await this.refreshArbitration();
  if(this.script)return this.script;
  const draftPath=join(this.draftDirectory,'current.nomos');
  if(existsSync(draftPath))return await readBattleScriptFile(draftPath);
  throw Error('No active battle script and no scriptSource/folder provided.');
 }

 async generateCover(params:{folder?:string;scriptSource?:string;videoPath?:string;outputPath?:string;mode?:'auto'|'first-frame';title?:string}){
  return await generateExportCover(params);
 }

 async publishBilibili(config:BilibiliPublishConfig){
  const status=await getBilibiliStatus(true,config.account);
  if(!status.loggedIn){
   void startBilibiliLogin().catch(()=>{});
   throw Error('Bilibili session missing or expired; QR login has been started in Nomos Control Panel (${this.url}/) — scan once and retry.');
  }
  const ac=new AbortController();
  let lastPct=-1;
  return await publishBilibiliVideo(config,ac.signal,(p,msg)=>{
   const pct=Math.round(p*100);
   if(pct!==lastPct&&(pct%10===0||pct===100)){
    lastPct=pct;
    process.stderr.write(`[bilibili] ${pct}% ${msg}\n`);
   }
  });
 }

 async listBgm(filter?:{compact?:boolean;country?:string;category?:string;query?:string}){
  const tracks=await listBgmCatalog(filter);
  if(filter?.compact)return tracks;
  return tracks.map(t=>{
   const ranges=this.auditionLedger.getRanges(t.relPath);
   return ranges.length?{...t,auditionedRanges:ranges}:t;
  });
 }

 async listenBgm(params:{track:string;startSec?:number;durationSec?:number;full?:boolean;mode?:'segment'|'climax';includeAudio?:boolean}){
  return this.runLocked(()=>auditionBgmTrack(params,this.auditionLedger),false,false);
 }

 async setBgm(params:{
  action?:'upsert'|'remove'|'list'|'preview';
  cues?:MusicCueInput[];
  cue?:MusicCueInput;
  id?:string;
  previewStartSec?:number;
  previewDurationSec?:number;
  includeAudio?:boolean;
 }&Partial<MusicCueInput>){
  const action=params.action??((params.cues||params.cue||params.track||params.kind)?'upsert':'list');
  if(action==='list')return{action:'list' as const,music:this.script?.music??[]};
  return this.runLocked(async()=>{
   if(!this.script)throw Error('请先调用 nomos_start_battle 或 nomos_resume_battle 初始化战局。');
   if(action==='remove'){
    const targetId=String(params.id||'').trim();
    if(!targetId)throw Error('action="remove" 需要传入 id（或传 "*" 清空全部配乐）。');
    const before=this.script.music?.length??0;
    this.script.music=targetId==='*'?[]:(this.script.music??[]).filter(m=>m.id!==targetId);
    const removed=before-this.script.music.length;
    await this.persistDraft();
    return{action:'remove' as const,removed,music:this.script.music};
   }
   if(action==='preview'){
    const cues=this.script.music??[];
    if(!cues.length)throw Error('当前剧本尚未配置任何音乐/静默指令。');
    const startSec=Math.max(0,Number(params.previewStartSec??0)||0);
    const maxAvail=Math.max(10,this.script.meta.duration||60);
    const durSec=Math.max(5,Math.min(180,Number(params.previewDurationSec??Math.min(35,maxAvail))||35));
    const dir=this.draftDirectory;
    await mkdir(dir,{recursive:true});
    const previewPath=join(dir,'bgm-mix-preview.mp3');
    const {segments}=await renderBattleSoundtrack(cues,previewPath,{
     totalVideoDuration:durSec,
     startOffset:startSec,
     introDuration:startSec===0&&this.script.meta.includeIntro!==false?6.8:0,
     format:'mp3'
    });
    const audioBase64=params.includeAudio===false?undefined:(await readFile(previewPath)).toString('base64');
    return{
     action:'preview' as const,
     previewPath,
     window:[startSec,Number((startSec+durSec).toFixed(2))],
     segments:segments.map(s=>({id:s.id,track:s.relPath,startT:s.startT,endT:s.endT,clipStart:s.clipStart,fadeIn:s.fadeIn,fadeOut:s.fadeOut,curve:s.curve,volume:s.volume})),
     ...(audioBase64?{audioBase64}:{})
    };
   }
   const rawList=params.cues?.length?params.cues:[params.cue??params];
   const baseTime=this.telemetry?.time??0;
   const seqBox={n:this.seq};
   const resolved=await this.resolveAndValidateMusicInputs(rawList,baseTime,seqBox);
   this.seq=seqBox.n;
   this.script.music??=[];
   for(const mc of resolved){
    upsertById(this.script.music,mc);
   }
   sortBattleScript(this.script);
   await this.persistDraft();
   return{
    action:'upsert' as const,
    music:this.script.music,
    codeDelta:resolved.map(formatMusicStatement).join('\n')
   };
  });
 }

 private async closeBrowserOnly(){
  if(this.page&&!this.page.isClosed())await this.page.close().catch(()=>{});
  if(this.browser)await this.browser.close().catch(()=>{});
  this.page=null;this.browser=null;
 }

 async releaseBrowser(){
  return this.runLocked(()=>this.closeBrowserOnly(),false,false);
 }

 async close(){
  await this.closeBrowserOnly();
  if(this.hostHandle){
   await this.hostHandle.close().catch(()=>{});
   this.hostHandle=null;
  }
 }
}
