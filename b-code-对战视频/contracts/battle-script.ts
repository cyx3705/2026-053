import {BATTLE_DIPLOMATIC_MARKER_KINDS,BATTLE_FRONTLINE_MARKER_KINDS,BATTLE_MAP_MARKER_KINDS,type BattleDiplomaticMarkerKind,type BattleFrontlineMarkerKind,type BattleMapMarkerKind} from './map-markers.js';
import {applyAllianceChanges,changesBattlefield,claimMarks,directAnnexSequence,readSettlement,readTransition,settlementEnd,settlementSubject,transitionEnd,type FactionSide,type FactionTransition,type Settlement,type SettlementGeometryAsset,type SplitEntitySpec,type WarFactions} from './settlement.js';
import type {Bounds,Point,ViewSettings} from '../../b-code-对战宿主/contracts/index.js';
import {isTrafficRevision} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/traffic-field.js';

const SHA256_K=new Uint32Array([
 0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
 0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
 0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
 0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
 0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
 0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
 0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
 0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);

function sha256Hex(input:string):string{
 const bytes=new TextEncoder().encode(input);
 const bitLen=bytes.length*8;
 const paddedLen=(((bytes.length+8)>>6)+1)<<6;
 const buf=new Uint8Array(paddedLen);
 buf.set(bytes);
 buf[bytes.length]=0x80;
 const dv=new DataView(buf.buffer);
 dv.setUint32(paddedLen-8,Math.floor(bitLen/0x100000000),false);
 dv.setUint32(paddedLen-4,bitLen>>>0,false);
 let h0=0x6a09e667,h1=0xbb67ae85,h2=0x3c6ef372,h3=0xa54ff53a,h4=0x510e527f,h5=0x9b05688c,h6=0x1f83d9ab,h7=0x5be0cd19;
 const w=new Uint32Array(64);
 const rotr=(x:number,n:number)=>(x>>>n)|(x<<(32-n));
 for(let off=0;off<paddedLen;off+=64){
  for(let i=0;i<16;i++)w[i]=dv.getUint32(off+i*4,false);
  for(let i=16;i<64;i++){
   const s0=rotr(w[i-15],7)^rotr(w[i-15],18)^(w[i-15]>>>3);
   const s1=rotr(w[i-2],17)^rotr(w[i-2],19)^(w[i-2]>>>10);
   w[i]=(w[i-16]+s0+w[i-7]+s1)>>>0;
  }
  let a=h0,b=h1,c=h2,d=h3,e=h4,f=h5,g=h6,h=h7;
  for(let i=0;i<64;i++){
   const S1=rotr(e,6)^rotr(e,11)^rotr(e,25);
   const ch=(e&f)^((~e)&g);
   const temp1=(h+S1+ch+SHA256_K[i]+w[i])>>>0;
   const S0=rotr(a,2)^rotr(a,13)^rotr(a,22);
   const maj=(a&b)^(a&c)^(b&c);
   const temp2=(S0+maj)>>>0;
   h=g;g=f;f=e;e=(d+temp1)>>>0;d=c;c=b;b=a;a=(temp1+temp2)>>>0;
  }
  h0=(h0+a)>>>0;h1=(h1+b)>>>0;h2=(h2+c)>>>0;h3=(h3+d)>>>0;
  h4=(h4+e)>>>0;h5=(h5+f)>>>0;h6=(h6+g)>>>0;h7=(h7+h)>>>0;
 }
 return [h0,h1,h2,h3,h4,h5,h6,h7].map(v=>v.toString(16).padStart(8,'0')).join('');
}

/** Draft saves may reuse hashes for the immutable geometry of accepted treaties. */
export type SettlementGeometryCache=WeakMap<Settlement,{ref:string;blob:SettlementGeometryAsset}>;

export function externalizeSettlement(s:Settlement,assets:Record<string,SettlementGeometryAsset>,geometryCache?:SettlementGeometryCache):Settlement{
 const claimGeometries=s.claims.some(c=>c.geometry)?s.claims.map(c=>c.geometry??null):undefined;
 let asset=geometryCache?.get(s);
 const previous=asset?.blob;
 if(!asset||previous?.borders!==s.borders||previous.countryBorders!==s.countryBorders||
    previous.shapes!==s.sequence?.shapes||previous.claimGeometries?.length!==claimGeometries?.length||
    claimGeometries?.some((geometry,i)=>geometry!==previous.claimGeometries?.[i])){
  const blob:SettlementGeometryAsset={
   borders:s.borders,
   ...(s.countryBorders?{countryBorders:s.countryBorders}:{}),
   ...(s.sequence?.shapes?{shapes:s.sequence.shapes}:{}),
   ...(claimGeometries?{claimGeometries}:{})
  };
  asset={ref:'sha256-'+sha256Hex(JSON.stringify(blob)).slice(0,24),blob};
  geometryCache?.set(s,asset);
 }
 assets[asset.ref]=asset.blob;
 const {borders:_b,countryBorders:_cb,sequence,claims,...rest}=s;
 const compactSeq=sequence?{
  duration:sequence.duration,
  ratify:sequence.ratify,
  steps:sequence.steps
 }:undefined;
 return{
  ...rest,
  geometryRef:asset.ref,
  claims:claims.map(({geometry:_,...claim})=>claim),
  ...(compactSeq?{sequence:compactSeq}:{})
 } as Settlement;
}

/** Compact an adm-v1 record for replay from the historical atlas. */
export function semanticSettlement(s:Settlement,packMarks=false){
 const {borders,countryBorders,geometryRef,sequence,...rest}=s;
 const affectedIds=s.affectedIds??Object.keys(countryBorders??{});
 const steps=packMarks&&sequence&&s.claims.length&&!s.claims.some(c=>c.cut)?sequence.steps.map(step=>{
  for(const group of ['awards','claims'] as const){
   const marks=claimMarks(s.claims,group);
   if(marks.length===step.marks.length&&marks.every((m,i)=>m.shape===step.marks[i].shape&&m.kind===step.marks[i].kind))return {...step,marks:group};
  }
  return step;
 }):sequence?.steps;
 const annex=packMarks&&s.annex&&directAnnexSequence(s.annex.from,s.annex.to);
 const timing=annex&&sequence?.duration===annex.duration&&sequence.ratify===annex.ratify&&JSON.stringify(steps)===JSON.stringify(annex.steps)?
  {preset:'direct-annex'}:sequence&&{duration:sequence.duration,ratify:sequence.ratify,steps};
 return {...rest,topology:'adm-v1' as const,affectedIds,...(timing?{sequence:timing}:{})};
}

/** Historical ADM settlements can be rebuilt from their terms. Keep legacy
 * inline boundaries, which may be the only record of their geometry. */
export function arbitrationScript(script:BattleScript):BattleScript{
 const compact=(s:Settlement):Settlement=>s.topology?{...s,affectedIds:s.affectedIds??Object.keys(s.countryBorders??{}),
  borders:[[],[]],countryBorders:undefined,sequence:s.sequence&&{...s.sequence,shapes:{}}}:s;
 return {...script,transitions:script.transitions?.map(t=>t.settlement?{...t,settlement:compact(t.settlement)}:t),
  settlement:script.settlement&&compact(script.settlement)};
}

/** Resolve the playback rules once, before building any epoch or loading saved grid state. */
export function applyCurrentBattleRules(script:BattleScript,viewerSurgeKm?:number){
 script.meta.thermalDamping=2;
 if(viewerSurgeKm!==undefined)script.initialDynamics.surgeKm=viewerSurgeKm;
 // Whole-country surrender and white peace are fully specified by their terms.
 // Replaying their archived world outlines would restore obsolete national borders.
 function useCurrentBorders(s:Settlement|undefined){
  if(!s||s.topology||!s.countryBorders||s.claims.length||!s.subject||
    !(s.annex||s.exitReason==='peace'))return;
  const ids=Object.keys(s.countryBorders);
  if(!ids.length||s.sequence?.steps.some(step=>step.marks.some(mark=>!ids.includes(mark.shape))))return;
  s.topology='adm-v1';s.affectedIds=ids;
  delete s.geometryRef;delete s.countryBorders;
  s.borders=[[],[]];
  if(s.sequence)s.sequence={...s.sequence,shapes:{}};
 }
 for(const tr of script.transitions??[])if(!tr.split&&!tr.merge)useCurrentBorders(tr.settlement);
 useCurrentBorders(script.settlement);
 return script;
}

export function battleScriptForStorage(script:BattleScript){
 return {...script,
  ...(script.transitions?{transitions:script.transitions.map(tr=>tr.settlement?.topology?{...tr,settlement:semanticSettlement(tr.settlement)}:tr)}:{}),
  ...(script.settlement?.topology?{settlement:semanticSettlement(script.settlement)}:{})};
}

export type BattleOrderKind='pressure'|'encircle'|'attack'|'defend'|'multi_attack'|'front_advance'|'pincer'|'spearhead'|'fortify';

export const REFERENCE_GRID_CELL_METRES=3800;
const EARTH_RADIUS_METRES=6378137;
const PRESSURE_FINE_GRID_METRES=1100;
const PRESSURE_PEAK_GRID_METRES=1800;
const PRESSURE_PEAK_GAIN=1.15;
const PRESSURE_PEAK_SECTOR_GAIN=0.42;

/** True ground cell size in metres (accounting for Web Mercator cos(lat) at theater midpoint). */
export function geographicLatitudeScale(mercatorY:number):number{
 return Math.max(0.15,Math.min(1,1/Math.cosh(mercatorY/EARTH_RADIUS_METRES)));
}

export function computeGeographicGridCellMetres(
 bounds:Bounds|readonly [number,number,number,number]|null|undefined,
 width:number,
 height:number
):number{
 if(!bounds||width<2||height<2)return REFERENCE_GRID_CELL_METRES;
 const spanX=Math.max(1000,bounds[2]-bounds[0]);
 const spanY=Math.max(1000,bounds[3]-bounds[1]);
 const mercCell=Math.min(spanX/Math.max(1,width-1),spanY/Math.max(1,height-1));
 const midY=(bounds[1]+bounds[3])*0.5;
 const latScale=geographicLatitudeScale(midY);
 return Math.max(800,Math.round(mercCell*latScale));
}

export function computeGeographicDistanceMetres(
 a:Point|readonly [number,number]|{x:number;y:number},
 b:Point|readonly [number,number]|{x:number;y:number}
):number{
 const ax=Array.isArray(a)?a[0]:(a as {x:number;y:number}).x;
 const ay=Array.isArray(a)?a[1]:(a as {x:number;y:number}).y;
 const bx=Array.isArray(b)?b[0]:(b as {x:number;y:number}).x;
 const by=Array.isArray(b)?b[1]:(b as {x:number;y:number}).y;
 const midY=(ay+by)*0.5;
 const latScale=geographicLatitudeScale(midY);
 return Math.hypot(bx-ax,by-ay)*latScale;
}

export function computeMaxCityAdvanceDistanceFromCellMetres(
 bounds:Bounds|readonly [number,number,number,number]|null|undefined,
 geoCellMetres:number
):number{
 if(!bounds)return 90000;
 const geoCell=Number.isFinite(geoCellMetres)&&geoCellMetres>0?geoCellMetres:REFERENCE_GRID_CELL_METRES;
 const diagGeo=computeGeographicDistanceMetres([bounds[0],bounds[1]],[bounds[2],bounds[3]]);
 return Math.round(Math.max(55000,Math.min(120000,Math.min(geoCell*19,diagGeo*0.11))));
}

export function computeMaxCityAdvanceDistanceMetres(
 bounds:Bounds|readonly [number,number,number,number]|null|undefined,
 width:number,
 height:number
):number{
 if(!bounds||width<2||height<2)return 90000;
 return computeMaxCityAdvanceDistanceFromCellMetres(bounds,computeGeographicGridCellMetres(bounds,width,height));
}

export function computeGridScaleAttenuation(cellMetres:number):number{
 const c=Number.isFinite(cellMetres)&&cellMetres>0?cellMetres:REFERENCE_GRID_CELL_METRES;
 return Math.max(0.18,Math.min(1.2,Math.pow(REFERENCE_GRID_CELL_METRES/Math.max(2400,c),0.65)));
}

export function computeEncirclementJudgmentMetres(cellMetres:number):number{
 const c=Number.isFinite(cellMetres)&&cellMetres>0?cellMetres:REFERENCE_GRID_CELL_METRES;
 const cells=Math.max(4,Math.min(10,7.5*Math.pow(REFERENCE_GRID_CELL_METRES/Math.max(2400,c),0.18)));
 return Math.round(Math.min(240000,Math.max(c*3.5,c*cells)));
}

export function computeFrontlineSpanScale(spanKm:number):number{
 if(!Number.isFinite(spanKm)||spanKm<=300)return 1;
 const s=Math.min(1,(spanKm-300)/3200);
 return 1+5.5*s*(2-s);
}

export function computeAdaptiveSurgeKm(baseSurgeKm:number,spanKm:number):number{
 if(!Number.isFinite(baseSurgeKm)||baseSurgeKm<=0||baseSurgeKm>=101)return baseSurgeKm;
 if(Number.isFinite(spanKm)&&spanKm>0&&spanKm<250){
  // Prevent a small isolated pocket (radius ~ spanKm/2) from being wiped out by an inward half-period thermal surge.
  return Math.min(baseSurgeKm,Math.max(8,spanKm*0.16));
 }
 return Math.min(Math.max(baseSurgeKm,300),baseSurgeKm*computeFrontlineSpanScale(spanKm));
}

export function computeFrontlineOrderModifiers(spanKm:number):{frontScale:number;speedScale:number;sectorScale:number}{
 const frontScale=computeFrontlineSpanScale(spanKm);
 const speedScale=1+(frontScale-1)*0.45;
 const sectorScale=1+(frontScale-1)*0.55;
 return {frontScale,speedScale,sectorScale};
}

export function computePointPressurePhysics(pressure0to100:number,geoCellMetres:number,solverCellMetres=geoCellMetres){
 const p=clampNum(pressure0to100,0,100,50);
 const geo=Number.isFinite(geoCellMetres)&&geoCellMetres>0?geoCellMetres:REFERENCE_GRID_CELL_METRES;
 const sol=Number.isFinite(solverCellMetres)&&solverCellMetres>0?solverCellMetres:geo;
 const scaleAttenuation=computeGridScaleAttenuation(geo);
 // Use physical grid size so zooming cannot change the outcome of an order.
 const gainRamp=Math.max(0,Math.min(
  (geo-PRESSURE_FINE_GRID_METRES)/(PRESSURE_PEAK_GRID_METRES-PRESSURE_FINE_GRID_METRES),
  (REFERENCE_GRID_CELL_METRES-geo)/(REFERENCE_GRID_CELL_METRES-PRESSURE_PEAK_GRID_METRES)
 ));
 const scaleGain=gainRamp*gainRamp*(3-2*gainRamp);
 const pressureSpeedMultiplier=scaleAttenuation*(1+PRESSURE_PEAK_GAIN*scaleGain);
 const baseSpeed=p<=0?0:2*(54*p+0.22*p*p);
 const pressureGroundMetresPerSecond=Math.round(baseSpeed*pressureSpeedMultiplier);
 const baseSector=clampNum(Math.max(14000,sol*3.3)*(0.78+0.48*(p/100)),sol*2.4,Math.min(88000,sol*5.8),16000);
 const sectorBoost=baseSector*PRESSURE_PEAK_SECTOR_GAIN*scaleGain*(p/100);
 const sectorMetres=Math.round(baseSector+Math.min(Math.max(0,88000-baseSector),sectorBoost));
 return{pressure:p,pressureGroundMetresPerSecond,sectorMetres,scaleAttenuation,pressureSpeedMultiplier};
}

export const AUTO_EVENT_FILLERS=new Set([
 '战局纪要',
 '战局态势',
 '战线推进',
 '口袋合围',
 '战线推进压力',
 '包围合围施压',
 '手绘推进箭头',
 '手绘进攻箭头',
 '手绘防线'
]);

/** Normalizes surface label text for comparisons (whitespace collapsed, trailing punctuation stripped). */
export function normalizeEventLabelText(raw?:string):string{
 return String(raw||'').trim().replace(/\s+/g,' ').replace(/[。！？!.;；，,]+$/u,'');
}

/** Returns true when a label is empty or matches legacy auto-generated tactical filler phrases. */
export function isAutoEventFiller(raw?:string):boolean{
 const clean=normalizeEventLabelText(raw);
 return !clean||AUTO_EVENT_FILLERS.has(clean);
}

/** True when a situation carries at least one non-filler text or title for map baking. */
export function hasModelEventText(sit:{title?:string;text?:string}):boolean{
 return !isAutoEventFiller(sit.text)||!isAutoEventFiller(sit.title);
}

export interface BattleDynamicsParams {
 fieldStrength:number;
 temperature:number;
 surgeKm?:number;
 temperatureMin?:number;
}

export interface BattleMeta {
 pair?:[string,string];
 factions?:WarFactions;
 names?:[string,string];
 scenario?:string;
 title:string;
 seed:number;
 duration:number;
 fps:number;
 resolution:[number,number];
 includeIntro:boolean;
 trafficRevision?:string;
 landscapeModel?:1;
 thermalDamping?:1|2;
 historicalYear?:number;
 inheritViewerDynamics?:boolean;
 view?:ViewSettings;
}

export function scriptFactions(meta:Pick<BattleMeta,'pair'|'factions'|'scenario'>):WarFactions{
 if(meta.factions?.red?.length&&meta.factions?.blue?.length){
  return{red:[...meta.factions.red],blue:[...meta.factions.blue]};
 }
 if(meta.pair?.length===2)return{red:[meta.pair[0]],blue:[meta.pair[1]]};
 if(meta.scenario==='peacetime'||meta.scenario==='peacetime-v1'||(meta.factions&&!meta.factions.red?.length&&!meta.factions.blue?.length&&!meta.pair?.length))return{red:[],blue:[]};
 return{red:['Austria'],blue:['Hungary']};
}

export interface BattleOrderEntry {
 id:string;
 time:number;
 kind:BattleOrderKind;
 /** Use the same city-pressure physics as a map click. Older target orders retain their historical speed. */
 cityPush?:true;
 /** Intermediate objectives for a sequential city attack. An empty list means only the final stage is needed. */
 cityWaypoints?:Point[];
 actor?:string;
 side?:'red'|'blue';
 point?:Point;
 pressure?:number;
 from?:Point;
 to?:Point;
 origins?:Point[];
 target?:Point;
 vectors?:Array<{from:Point;to:Point}>;
 targetPolyline?:Point[];
 launchPolyline?:Point[];
 path?:Point[];
 sectorMetres?:number;
 pressureGroundMetresPerSecond?:number;
 duration?:number;
 untilTarget?:boolean;
 guaranteed?:boolean;
 caption?:string;
}

export function hasBattleOrderFaction(order:{actor?:string;side?:string}){
 return order.side==='red'||order.side==='blue'||typeof order.actor==='string'&&Boolean(order.actor.trim());
}

export function isUnaffiliatedArrowOrder(order:Pick<BattleOrderEntry,'kind'|'actor'|'side'>){
 return order.kind!=='pressure'&&order.kind!=='encircle'&&!hasBattleOrderFaction(order);
}

export interface BattleDynamicChange {
 id:string;
 time:number;
 fieldStrength?:number;
 temperature?:number;
 surgeKm?:number;
 temperatureMin?:number;
}

export type BattleEventSide='red'|'blue'|'neutral';

export type MusicFadeCurve='qsin'|'tri'|'exp'|'log';
export type BattleMusicAnchor='battle'|'intro';

export interface BattleMusicCue {
 id:string;
 time:number;
 kind:'play'|'silence';
 track?:string;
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

export const EVENT_DISPLAY_SECONDS=2.5;
export const SITUATION_DISPLAY_SECONDS=8;

export function defaultRoundEventOffset(index:number):number{
 return Math.floor(index/3)*SITUATION_DISPLAY_SECONDS+(index%3)*0.5;
}
export {BATTLE_INTRO_DURATION} from './video-timing.js';
export {DEFAULT_TERRAIN_LAYERS as BATTLE_TERRAIN_LAYERS} from '../../b-code-对战宿主/contracts/viewer-settings.js';
export {viewerSettingsToDefaults} from './viewer-settings.js';

export interface BattleSituationEntry {
 id:string;
 time:number;
 title:string;
 text:string;
 point?:Point;
 to?:Point;
 side?:BattleEventSide;
 marker?:BattleMapMarkerKind;
 countries?:string[];
 orderId?:string;
 scale?:number;
 angle?:number;
 curvature?:number;
}

export interface UnifiedBattleEvent {
 id:string;
 time:number;
 duration:number;
 source:'front'|'diplomatic';
 kind?:BattleChronicleKind;
 title:string;
 subtext?:string;
 marker:BattleMapMarkerKind;
 badge?:string;
 side:BattleEventSide;
 point?:Point;
 to?:Point;
 origins?:Point[];
 targets?:Point[];
 countries?:string[];
 scale?:number;
 angle?:number;
 curvature?:number;
 orderId?:string;
 fillColor?:[number,number,number];
 freeze?:boolean;
}

/** Resolves a unified (title + optional subtext) pair from any frontline or diplomatic event. */
export function resolveEventDisplayText(ev:{title?:string;text?:string}):{title:string;subtext?:string}{
 const norm=(raw?:string)=>String(raw||'').trim().replace(/\s+/g,' ');
 const rawTitle=norm(ev.title);
 const rawText=norm(ev.text);
 const hasTitle=!isAutoEventFiller(rawTitle);
 const hasText=!isAutoEventFiller(rawText);
 if(hasTitle&&hasText){
  if(normalizeEventLabelText(rawTitle)===normalizeEventLabelText(rawText))return{title:rawTitle};
  return{title:rawTitle,subtext:rawText};
 }
 if(hasTitle)return{title:rawTitle};
 if(hasText)return{title:rawText};
 return{title:''};
}

/** Resolves a copperplate map marker kind for every event (both diplomatic and frontline). */
export function resolveEventMarkerKind(
 ev:{id?:string;kind?:BattleChronicleKind;marker?:BattleMapMarkerKind;title?:string;text?:string;badge?:string;orderId?:string},
 hint?:{orderKind?:BattleOrderKind|string}
):BattleMapMarkerKind{
 if(ev.marker&&BATTLE_MAP_MARKER_KINDS.includes(ev.marker))return ev.marker;
 if(ev.id?.startsWith('siege-'))return 'siege';
 if(ev.kind){
  if(ev.kind==='war_decl')return 'war_decl';
  if(ev.kind==='treaty')return (ev.badge?.includes('投降')||ev.title?.includes('投降'))?'surrender':'peace';
  if(ev.kind==='split')return 'coup';
  if(ev.kind==='annex')return (ev.badge?.includes('合并')||ev.title?.includes('合并')||ev.title?.includes('成立'))?'coup':'surrender';
  if(ev.kind==='switch')return ev.badge?.includes('联盟')?'mobilize':'twist';
 }
 const ok=hint?.orderKind;
 if(ok==='encircle'||ok==='pincer')return 'encircle';
 if(ok==='defend'||ok==='fortify')return 'defend';
 if(ok==='attack'||ok==='pressure'||ok==='spearhead'||ok==='multi_attack'||ok==='front_advance')return 'attack';
 const combined=`${ev.title||''} ${ev.text||''}`;
 if(/围困|围城|孤城|受困/.test(combined))return 'siege';
 if(/合围|包围|钳形|合拢/.test(combined))return 'encircle';
 if(/防线|固守|筑垒|阻击|守势|依托/.test(combined))return 'defend';
 if(/进攻|突破|强渡|推进|反攻|总攻|穿插|突击|施压|攻势/.test(combined))return 'attack';
 if(ev.kind==='custom')return 'mobilize';
 return 'front';
}

export function situationEndTime(s:Pick<BattleSituationEntry,'time'>):number{
 return s.time+SITUATION_DISPLAY_SECONDS;
}

export function isSituationActiveAt(s:Pick<BattleSituationEntry,'time'>,t:number):boolean{
 return s.time<=t+1e-6&&t<situationEndTime(s)-1e-6;
}

/** Chronicle cards and legacy scenario cues may have a recorded duration. */
export function eventDuration(event:Pick<BattleChronicleEvent,'duration'>):number{
 return typeof event.duration==='number'&&Number.isFinite(event.duration)&&event.duration>0?event.duration:EVENT_DISPLAY_SECONDS;
}

export function eventEndTime(s:Pick<BattleChronicleEvent,'time'|'duration'>):number{
 return s.time+eventDuration(s);
}

export function isEventActiveAt(s:Pick<BattleChronicleEvent,'time'|'duration'>,t:number):boolean{
 return s.time<=t+1e-6&&t<eventEndTime(s)-1e-6;
}

export interface BattleEventTelemetry {
 id:string;
 time:number;
 duration:number;
 endTime:number;
 remainingSeconds:number;
 title:string;
 text:string;
 side:BattleEventSide;
 point:Point|null;
 norm:[number,number]|null;
 inView:boolean;
 orderId?:string;
}

export interface BattleConcurrencyTelemetry {
 activeCount:number;
 targetMin:number;
 targetMax:number;
 minRequired:number;
 status:'optimal'|'under_target'|'zero_gap'|'over_crowded';
 nextEventEndTime:number|null;
 hint:string;
}

export function summarizeEventConcurrency(active:Array<Pick<BattleSituationEntry,'time'>>,duration?:number):BattleConcurrencyTelemetry{
 const activeCount=active.length;
 let nextEventEndTime:number|null=null;
 for(const ev of active){
  const end=situationEndTime(ev);
  if(nextEventEndTime===null||end<nextEventEndTime)nextEventEndTime=end;
 }
 if(nextEventEndTime!==null){
  if(duration!==undefined)nextEventEndTime=Math.min(duration,nextEventEndTime);
  nextEventEndTime=Number(nextEventEndTime.toFixed(2));
 }
 const status:BattleConcurrencyTelemetry['status']=activeCount===0?'zero_gap':activeCount<2?'under_target':activeCount>3?'over_crowded':'optimal';
 const hint=activeCount===0
  ?'当前活跃事件数为 0（违反最少 1 个活跃事件约束），请立即补充 2-3 个带点位的并发事件再推进。'
  :activeCount<2
   ?`当前仅 ${activeCount} 个活跃事件，建议再补充 1-2 个其他方向/点位的并发事件以保持 2-3 线并行。`
   :activeCount>3
    ?`当前同时存在 ${activeCount} 个事件（略多于 2-3 个建议区间），可先推进至最近到期事件 t=${nextEventEndTime}s 收尾再新增。`
    :`并发数理想（${activeCount}/2-3 个活跃事件），可步进至最近事件结束点 t=${nextEventEndTime}s 继续规划下一步。`;
 return{activeCount,targetMin:2,targetMax:3,minRequired:1,status,nextEventEndTime,hint};
}

export interface BattleCameraKeyframe {
 id:string;
 time:number;
 mode:'auto'|'overview'|'focus'|'theater';
 center?:Point;
 scale?:number;
}

export type BattleChronicleKind='war_decl'|'treaty'|'split'|'annex'|'switch'|'custom';
export {BATTLE_DIPLOMATIC_MARKER_KINDS,BATTLE_FRONTLINE_MARKER_KINDS,BATTLE_MAP_MARKER_KINDS,type BattleDiplomaticMarkerKind,type BattleFrontlineMarkerKind,type BattleMapMarkerKind} from './map-markers.js';
export interface MapMarkerParamObject {
 marker?:BattleMapMarkerKind;
 title?:string;
 country?:string;
 targetCountry?:string;
 point?:unknown;
 to?:unknown;
 scale?:number;
}
export type MapMarkerOption=boolean|BattleMapMarkerKind|MapMarkerParamObject;

export interface ResolvedMapMarkerOption {
 marker:BattleMapMarkerKind;
 title?:string;
 country?:string;
 targetCountry?:string;
 point?:unknown;
 to?:unknown;
 scale?:number;
}

export function resolveMapMarkerOption(
 opt:MapMarkerOption|undefined,
 defaultKind:BattleMapMarkerKind
):ResolvedMapMarkerOption|null{
 if(opt===undefined||opt===false||(typeof opt==='string'&&!opt.trim()))return null;
 if(opt===true)return {marker:defaultKind};
 if(typeof opt==='string'){
  if(!BATTLE_MAP_MARKER_KINDS.includes(opt as BattleMapMarkerKind)){
   throw Error(`Unknown mapMarker kind: ${opt}. Expected one of ${BATTLE_MAP_MARKER_KINDS.join(', ')}`);
  }
  return {marker:opt as BattleMapMarkerKind};
 }
 if(typeof opt==='object'&&opt!==null&&!Array.isArray(opt)){
  const kind=opt.marker??defaultKind;
  if(!BATTLE_MAP_MARKER_KINDS.includes(kind as BattleMapMarkerKind)){
   throw Error(`Unknown mapMarker.marker kind: ${String(kind)}`);
  }
  const sc=typeof opt.scale==='number'&&Number.isFinite(opt.scale)?Math.max(0.5,Math.min(2.5,opt.scale)):undefined;
  return {
   marker:kind as BattleMapMarkerKind,
   ...(typeof opt.title==='string'&&opt.title.trim()?{title:opt.title.trim()}:{}),
   ...(typeof opt.country==='string'&&opt.country.trim()?{country:opt.country.trim()}:{}),
   ...(typeof opt.targetCountry==='string'&&opt.targetCountry.trim()?{targetCountry:opt.targetCountry.trim()}:{}),
   ...(opt.point!==undefined?{point:opt.point}:{}),
   ...(opt.to!==undefined?{to:opt.to}:{}),
   ...(sc!==undefined?{scale:sc}:{})
  };
 }
 throw Error('Invalid mapMarker option');
}

export interface BattleChronicleEvent {
 id:string;
 time:number;
 duration?:number;
 kind:BattleChronicleKind;
 title:string;
 text?:string;
 badge?:string;
 side?:BattleEventSide;
 countries?:string[];
 marker?:BattleMapMarkerKind;
 point?:Point;
 to?:Point;
 origins?:Point[];
 targets?:Point[];
 scale?:number;
 fillColor?:[number,number,number];
 freeze?:boolean;
}

export function isOnMapChronicleEvent(
 ev:Pick<BattleChronicleEvent,'marker'|'point'>
):ev is BattleChronicleEvent&{marker:BattleMapMarkerKind;point:Point}{
 return Boolean(
  ev.marker
  &&BATTLE_MAP_MARKER_KINDS.includes(ev.marker)
  &&Array.isArray(ev.point)
  &&ev.point.length===2
  &&Number.isFinite(ev.point[0])
  &&Number.isFinite(ev.point[1])
 );
}

export interface BattleScript {
 settlement?:Settlement;
 version:1;
 meta:BattleMeta;
 initialDynamics:BattleDynamicsParams;
 orders:BattleOrderEntry[];
 dynamicsChanges:BattleDynamicChange[];
 situations:BattleSituationEntry[];
 chronicles?:BattleChronicleEvent[];
 cameras:BattleCameraKeyframe[];
 music?:BattleMusicCue[];
 transitions?:FactionTransition[];
}

export interface BattleAnchorInfo {
 id:string;
 side?:'red'|'blue';
 role?:'concave'|'encircle';
 pocketKind?:'closed_pocket'|'jaw_pinch'|'edge_pinch';
 norm:[number,number];
 world:Point;
 targetWorld?:Point;
 pinchDistanceKm?:number;
 concavity?:number;
}

export const COUNTRY_ZH_NAMES:Record<string,string>={
 Albania:'阿尔巴尼亚',Algeria:'阿尔及利亚',Andorra:'安道尔',Armenia:'亚美尼亚',Austria:'奥地利',
 Azerbaijan:'阿塞拜疆',Belarus:'白俄罗斯',Belgium:'比利时',Bosnia:'波黑','Bosnia and Herz.':'波黑',
 Bulgaria:'保加利亚',China:'中国',Croatia:'克罗地亚',Cyprus:'塞浦路斯',Czechia:'捷克','Czech Republic':'捷克',
 Denmark:'丹麦',Egypt:'埃及',Estonia:'爱沙尼亚',Finland:'芬兰',France:'法国',Georgia:'格鲁吉亚',
 Germany:'德国',Greece:'希腊',Hungary:'匈牙利',Iceland:'冰岛',Iraq:'伊拉克',Ireland:'爱尔兰',
 Israel:'以色列',Italy:'意大利',Jordan:'约旦',Latvia:'拉脱维亚',Lebanon:'黎巴嫩',
 Libya:'利比亚',Liechtenstein:'列支敦士登',Lithuania:'立陶宛',Luxembourg:'卢森堡',Malta:'马耳他',
 Moldova:'摩尔多瓦',Monaco:'摩纳哥',Montenegro:'黑山',Morocco:'摩洛哥',Netherlands:'荷兰',
 'North Macedonia':'北马其顿',Macedonia:'北马其顿',Norway:'挪威',Palestine:'巴勒斯坦',Poland:'波兰',
 Portugal:'葡萄牙',Romania:'罗马尼亚',Russia:'俄罗斯','San Marino':'圣马力诺',Serbia:'塞尔维亚',
 Slovakia:'斯洛伐克',Slovenia:'斯洛文尼亚',Spain:'西班牙',Sweden:'瑞典',Switzerland:'瑞士',
 Syria:'叙利亚',Tunisia:'突尼斯',Turkey:'土耳其',Türkiye:'土耳其',Ukraine:'乌克兰',
 'United Kingdom':'英国',UK:'英国'
};

export const CITY_ZH_NAMES:Record<string,string>={
 Vienna:'维也纳',Budapest:'布达佩斯',Gyor:'杰尔','Győr':'杰尔',Bratislava:'布拉迪斯拉发',
 Graz:'格拉茨',Pecs:'佩奇','Pécs':'佩奇',Innsbruck:'因斯布鲁克',Salzburg:'萨尔茨堡',Linz:'林茨',
 Prague:'布拉格',Munich:'慕尼黑',Berlin:'柏林',Brussels:'布鲁塞尔',Amsterdam:'阿姆斯特丹',
 Rotterdam:'鹿特丹',Antwerpen:'安特卫普',Gent:'根特',Paris:'巴黎',Rome:'罗马',Milan:'米兰',
 Venice:'威尼斯',Madrid:'马德里',Barcelona:'巴塞罗那',Warsaw:'华沙',Zurich:'苏黎世',
 Ljubljana:'卢布尔雅那',Vaduz:'瓦杜兹',Zagreb:'萨格勒布',
 'Poznań':'波兹南',Poznan:'波兹南','Wrocław':'弗罗茨瓦夫',Wroclaw:'弗罗茨瓦夫',
 'Kraków':'克拉科夫',Krakow:'克拉科夫','Gdańsk':'格但斯克',Gdansk:'格但斯克',
 Szczecin:'什切青','Łódź':'罗兹',Lodz:'罗兹',Lublin:'卢布林',Bydgoszcz:'比得哥什',
 Katowice:'卡托维兹','Białystok':'比亚韦斯托克',Bialystok:'比亚韦斯托克',
 'Toruń':'托伦',Torun:'托伦','Rzeszów':'热舒夫',Rzeszow:'热舒夫',
 'Zielona Góra':'绿山城','Gorzów Wielkopolski':'戈茹夫',Gorzow:'戈茹夫',
 Opole:'奥波莱',Kielce:'凯尔采',Olsztyn:'奥尔什丁',
 Hamburg:'汉堡',Frankfurt:'法兰克福','Frankfurt am Main':'法兰克福',
 Cologne:'科隆','Köln':'科隆',Dresden:'德累斯顿',Leipzig:'莱比锡',
 Stuttgart:'斯图加特',Nuremberg:'纽伦堡','Nürnberg':'纽伦堡',
 Hannover:'汉诺威',Bremen:'不来梅','Düsseldorf':'杜塞尔多夫',Dortmund:'多特蒙德',Essen:'埃森'
};

export interface BattleCityTelemetry {
 name:string;
 id?:string;
 zhName?:string;
 capital?:boolean;
 provincial?:boolean;
 minor?:boolean;
 pop?:number;
 owner:string;
 homeSide?:'red'|'blue'|'neutral';
 inView:boolean;
 norm:[number,number];
 world:Point;
 frontDistanceKm?:number;
 reachable?:boolean;
}

export interface BattleArbitrationMark {
 label:string;
 kind:'province'|'county';
 name:string;
 world:Point;
 norm?:[number,number];
 ownerSide:'red'|'blue';
 originalSide:'red'|'blue';
 selected:boolean;
 occupied?:boolean;
 bordersEnemy?:boolean;
}

export interface BattleTelemetry {
 time:number;
 duration:number;
 participants:[string,string];
 factions:WarFactions;
 annexed?:string[];
 transitionsCount:number;
 names:[string,string];
 shares:{red:number;blue:number;redLabel:string;blueLabel:string};
 frontBounds:Bounds|null;
 activeFrontBounds?:Bounds|null;
 sceneBounds:Bounds;
 gridCellMetres?:number;
 camera:{x:number;y:number;scale:number;width:number;height:number;projection?:'globe'|'flat'};
 anchors:BattleAnchorInfo[];
 cities:BattleCityTelemetry[];
 capturedCities?:Array<{name:string;zhName?:string;from:string;to:string}>;
 newSiegeEvents?:Array<{id:string;anchor:string;side:BattleEventSide;city?:string;km?:number}>;
 pockets:{red:number;blue:number;cellsRed:number;cellsBlue:number};
 situation:{title:string;text:string;time:number}|null;
 activeEvents:BattleEventTelemetry[];
 recentlyCompletedEvents?:BattleEventTelemetry[];
 concurrency:BattleConcurrencyTelemetry;
 momentum?:{redDeltaPct:number;redRatePctPerSec:number;elapsedStepSeconds:number};
 arbitrationMarks?:BattleArbitrationMark[];
}

export function createEmptyBattleScript(meta:Partial<BattleMeta>&{pair?:[string,string];factions?:WarFactions;scenario?:string;names?:[string,string];title?:string},dynamics?:Partial<BattleDynamicsParams>):BattleScript{
 const factions=meta.factions?.red?.length&&meta.factions?.blue?.length?{red:[...meta.factions.red],blue:[...meta.factions.blue]}:undefined;
 const pair:[string,string]|undefined=factions?[factions.red[0],factions.blue[0]]:meta.pair;
 const title=meta.title||(meta.names?`${meta.names[0]} VS ${meta.names[1]}`:factions?(factions.red.length===1&&factions.blue.length===1?`${factions.red[0]} VS ${factions.blue[0]}`:`${factions.red.join('·')} VS ${factions.blue.join('·')}`):pair?`${pair[0]} VS ${pair[1]}`:meta.scenario==='peacetime'?'战前态势':'奥地利 VS 匈牙利');
 return{
  version:1,
  meta:{
   ...(pair?{pair}:{}),
   ...(factions?{factions}:{}),
   ...(meta.names?{names:meta.names}:{}),
   ...(meta.scenario?{scenario:meta.scenario}:{}),
   title,
   seed:Number.isInteger(meta.seed)?meta.seed!:47,
   duration:Number.isFinite(meta.duration)&&meta.duration!>0?meta.duration!:120,
   fps:Number.isInteger(meta.fps)&&meta.fps!>=1?meta.fps!:30,
   resolution:meta.resolution||[2560,1440],
   includeIntro:meta.includeIntro??true,
   ...(meta.landscapeModel===1?{landscapeModel:1 as const}:{}),
   ...(isThermalDamping(meta.thermalDamping)?{thermalDamping:meta.thermalDamping}:{}),
   ...(Number.isInteger(meta.historicalYear)?{historicalYear:meta.historicalYear}:{}),
   ...(meta.trafficRevision?{trafficRevision:meta.trafficRevision}:{}),
   ...(meta.inheritViewerDynamics?{inheritViewerDynamics:true}:{}),
   ...(meta.view?{view:meta.view}:{})
  },
  initialDynamics:{
   fieldStrength:clampNum(dynamics?.fieldStrength,0,2.5,1),
   temperature:clampNum(dynamics?.temperature,0,5,1),
   ...(dynamics?.surgeKm!==undefined?{surgeKm:clampNum(dynamics.surgeKm,0,101,101)}:{}),
   ...(dynamics?.temperatureMin!==undefined?{temperatureMin:clampNum(dynamics.temperatureMin,0,clampNum(dynamics.temperature,0,5,1),0)}:{})
  },
  orders:[],
  dynamicsChanges:[],
  situations:[],
  chronicles:[],
  cameras:[],
  music:[],
  transitions:[]
 };
}

function clampNum(v:unknown,min:number,max:number,fallback:number){
 return typeof v==='number'&&Number.isFinite(v)?Math.max(min,Math.min(max,v)):fallback;
}

function fmtPt(p:Point):string{return `[${Math.round(p[0])},${Math.round(p[1])}]`;}
function fmtTime(t:number):string{return Number.isInteger(t)?t.toFixed(1):Number(t.toFixed(2)).toString();}

export function formatDynamicStatement(d:BattleDynamicChange):string{
 const parts:string[]=[];
 if(d.fieldStrength!==undefined)parts.push(`field=${Number(d.fieldStrength.toFixed(2))}`);
 if(d.temperature!==undefined)parts.push(`temp=${Number(d.temperature.toFixed(2))}`);
 if(d.surgeKm!==undefined)parts.push(`surgeKm=${d.surgeKm}`);
 if(d.temperatureMin!==undefined)parts.push(`tempMin=${Number(d.temperatureMin.toFixed(2))}`);
 return `@${fmtTime(d.time)} param ${parts.join(' ')}`.trim();
}

export function formatSituationStatement(s:BattleSituationEntry,omitDefaults=false):string{
 const parts=[`@${fmtTime(s.time)} situation`,
  `id=${JSON.stringify(s.id)}`,
  ...(omitDefaults&&s.title==='战局纪要'?[]:[`title=${JSON.stringify(s.title)}`]),
  ...(s.text?[`text=${JSON.stringify(s.text)}`]:[])
 ];
 if(s.marker)parts.push(`marker=${JSON.stringify(s.marker)}`);
 if(s.point)parts.push(`point=${fmtPt(s.point)}`);
 if(s.to)parts.push(`to=${fmtPt(s.to)}`);
 if(s.side)parts.push(`side=${JSON.stringify(s.side)}`);
 if(s.countries?.length)parts.push(`countries=${JSON.stringify(s.countries)}`);
 if(s.orderId)parts.push(`order=${JSON.stringify(s.orderId)}`);
 if(typeof s.scale==='number'&&Number.isFinite(s.scale))parts.push(`scale=${Number(s.scale.toFixed(2))}`);
 if(typeof s.angle==='number'&&Number.isFinite(s.angle))parts.push(`angle=${Math.round(s.angle)}`);
 if(typeof s.curvature==='number'&&Number.isFinite(s.curvature))parts.push(`curvature=${Number(s.curvature.toFixed(2))}`);
 return parts.join(' ');
}

export function formatCameraStatement(c:BattleCameraKeyframe):string{
 const parts=[`@${fmtTime(c.time)} camera`,`mode=${JSON.stringify(c.mode)}`];
 if(c.center)parts.push(`center=${fmtPt(c.center)}`);
 if(c.scale!==undefined)parts.push(`scale=${Number(c.scale.toFixed(2))}`);
 return parts.join(' ');
}

export function formatMusicStatement(m:BattleMusicCue):string{
 const parts=[`@${fmtTime(m.time)} music`,`id=${JSON.stringify(m.id)}`,`kind=${JSON.stringify(m.kind)}`];
 if(m.track)parts.push(`track=${JSON.stringify(m.track)}`);
 if(typeof m.clipStart==='number'&&Number.isFinite(m.clipStart)&&m.clipStart>0)parts.push(`clipStart=${fmtTime(m.clipStart)}`);
 if(typeof m.duration==='number'&&Number.isFinite(m.duration)&&m.duration>0)parts.push(`duration=${fmtTime(m.duration)}`);
 if(typeof m.fadeIn==='number'&&Number.isFinite(m.fadeIn))parts.push(`fadeIn=${fmtTime(m.fadeIn)}`);
 if(typeof m.fadeOut==='number'&&Number.isFinite(m.fadeOut))parts.push(`fadeOut=${fmtTime(m.fadeOut)}`);
 if(typeof m.crossfade==='number'&&Number.isFinite(m.crossfade))parts.push(`crossfade=${fmtTime(m.crossfade)}`);
 if(m.curve)parts.push(`curve=${JSON.stringify(m.curve)}`);
 if(typeof m.volume==='number'&&Number.isFinite(m.volume))parts.push(`volume=${Number(m.volume.toFixed(2))}`);
 if(m.loop)parts.push('loop=1');
 if(m.anchor&&m.anchor!=='battle')parts.push(`anchor=${JSON.stringify(m.anchor)}`);
 if(m.note)parts.push(`note=${JSON.stringify(m.note)}`);
 return parts.join(' ');
}

export function formatChronicleStatement(e:BattleChronicleEvent):string{
 const parts=[`@${fmtTime(e.time)} event`,
  `id=${JSON.stringify(e.id)}`,
  `kind=${JSON.stringify(e.kind)}`,
  `title=${JSON.stringify(e.title)}`
 ];
 if(e.text)parts.push(`text=${JSON.stringify(e.text)}`);
 parts.push(`duration=${fmtTime(eventDuration(e))}`);
 if(e.badge)parts.push(`badge=${JSON.stringify(e.badge)}`);
 if(e.side)parts.push(`side=${JSON.stringify(e.side)}`);
 if(e.countries?.length)parts.push(`countries=${JSON.stringify(e.countries)}`);
 if(e.marker)parts.push(`marker=${JSON.stringify(e.marker)}`);
 if(e.point)parts.push(`point=${fmtPt(e.point)}`);
 if(e.to)parts.push(`to=${fmtPt(e.to)}`);
 if(e.origins?.length)parts.push(`origins=[${e.origins.map(fmtPt).join(',')}]`);
 if(e.targets?.length)parts.push(`targets=[${e.targets.map(fmtPt).join(',')}]`);
 if(typeof e.scale==='number'&&Number.isFinite(e.scale))parts.push(`scale=${Number(e.scale.toFixed(2))}`);
 if(Array.isArray(e.fillColor)&&e.fillColor.length===3)parts.push(`fillColor=${JSON.stringify(e.fillColor)}`);
 if(e.freeze)parts.push('freeze=1');
 return parts.join(' ');
}

export function formatOrderStatement(o:BattleOrderEntry):string{
 const parts=[`@${fmtTime(o.time)} ${o.kind}`];
 if(o.actor)parts.push(`actor=${JSON.stringify(o.actor)}`);
 if(o.side)parts.push(`side=${JSON.stringify(o.side)}`);
 if(o.kind==='pressure'||o.kind==='encircle'){
  if(o.point)parts.push(`point=${fmtPt(o.point)}`);
  if(o.target)parts.push(`target=${fmtPt(o.target)}`);
  if(o.pressure!==undefined)parts.push(`pressure=${clampNum(o.pressure,0,100,50)}`);
  if(o.kind==='pressure'&&o.cityPush)parts.push('cityPush=1');
  if(o.cityWaypoints)parts.push(`cityWaypoints=[${o.cityWaypoints.map(fmtPt).join(',')}]`);
  if(o.untilTarget)parts.push('untilTarget=1');
  if(o.guaranteed)parts.push('guaranteed=1');
  if(o.id)parts.push(`id=${JSON.stringify(o.id)}`);
 }else if((o.kind==='attack'||o.kind==='defend')&&o.from&&o.to){
  parts.push(`from=${fmtPt(o.from)}`,`to=${fmtPt(o.to)}`);
 }else if(o.kind==='multi_attack'){
  if(o.origins?.length)parts.push(`origins=[${o.origins.map(fmtPt).join(',')}]`);
  if(o.target)parts.push(`target=${fmtPt(o.target)}`);
  if(o.vectors?.length)parts.push(`vectors=[${o.vectors.map(v=>`[${fmtPt(v.from)},${fmtPt(v.to)}]`).join(',')}]`);
 }else if(o.kind==='front_advance'){
  if(o.targetPolyline?.length)parts.push(`target=[${o.targetPolyline.map(fmtPt).join(',')}]`);
  if(o.launchPolyline?.length)parts.push(`launch=[${o.launchPolyline.map(fmtPt).join(',')}]`);
 }else if(o.kind==='pincer'){
  if(o.origins?.length)parts.push(`origins=[${o.origins.map(fmtPt).join(',')}]`);
  if(o.target)parts.push(`target=${fmtPt(o.target)}`);
  if(o.vectors?.length)parts.push(`vectors=[${o.vectors.map(v=>`[${fmtPt(v.from)},${fmtPt(v.to)}]`).join(',')}]`);
  if(o.from)parts.push(`from=${fmtPt(o.from)}`);
  if(o.to)parts.push(`to=${fmtPt(o.to)}`);
 }else if(o.kind==='spearhead'||o.kind==='fortify'){
  if(o.path?.length)parts.push(`path=[${o.path.map(fmtPt).join(',')}]`);
  if(o.from)parts.push(`from=${fmtPt(o.from)}`);
  if(o.to)parts.push(`to=${fmtPt(o.to)}`);
 }
 if(o.duration!==undefined)parts.push(`duration=${fmtTime(o.duration)}`);
 if(o.sectorMetres!==undefined)parts.push(`sector=${Math.round(o.sectorMetres)}`);
 if(o.kind!=='pressure'&&o.kind!=='encircle'&&o.pressureGroundMetresPerSecond!==undefined)parts.push(`pressure=${Math.round(o.pressureGroundMetresPerSecond)}`);
 if(o.caption)parts.push(`caption=${JSON.stringify(o.caption)}`);
 return parts.join(' ');
}

export function formatBattleScript(script:BattleScript,options?:{externalizeAssets?:Record<string,SettlementGeometryAsset>;geometryCache?:SettlementGeometryCache}):string{
 const m=script.meta;
 const lines:string[]=['# Nomos Battle Script v1'];
 const multi=m.factions&&(m.factions.red.length>1||m.factions.blue.length>1);
 const head=multi
  ?`battle ${JSON.stringify(m.factions!.red)} vs ${JSON.stringify(m.factions!.blue)}`
  :m.pair
   ?`battle ${JSON.stringify(m.pair[0])} vs ${JSON.stringify(m.pair[1])}`
   :`battle scenario=${JSON.stringify(m.scenario||'austria-hungary')}`;
 const headArgs=[head,`title=${JSON.stringify(m.title)}`,`seed=${m.seed}`,`duration=${fmtTime(m.duration)}`,`fps=${m.fps}`,`size=${m.resolution[0]}x${m.resolution[1]}`,`intro=${m.includeIntro?1:0}`];
 if(m.trafficRevision)headArgs.push(`traffic=${JSON.stringify(m.trafficRevision)}`);
 if(m.landscapeModel===1)headArgs.push('landscape=1');
 if(m.thermalDamping)headArgs.push('thermalDamping='+m.thermalDamping);
 if(Number.isInteger(m.historicalYear))headArgs.push('historicalYear='+m.historicalYear);
 if(m.inheritViewerDynamics)headArgs.push('viewerDynamics=1');
 lines.push(headArgs.join(' '));
 const id=script.initialDynamics;
 lines.push(`param field=${Number(id.fieldStrength.toFixed(2))} temp=${Number(id.temperature.toFixed(2))}${id.surgeKm===undefined?'':` surgeKm=${id.surgeKm}`}${id.temperatureMin===undefined?'':` tempMin=${Number(id.temperatureMin.toFixed(2))}`}`);

 const ext=options?.externalizeAssets;
 const compact=Boolean(script.settlement?.topology||script.transitions?.some(t=>t.settlement?.topology));
 type Entry={time:number;order:number;line:string;pressure?:BattleOrderEntry};
 const timed:Entry[]=[];
 script.dynamicsChanges.forEach((d,i)=>timed.push({time:d.time,order:i,line:formatDynamicStatement(d)}));
 script.cameras.forEach((c,i)=>timed.push({time:c.time,order:100+i,line:formatCameraStatement(c)}));
 script.situations.forEach((s,i)=>timed.push({time:s.time,order:200+i,line:formatSituationStatement(s,compact)}));
 (script.chronicles||[]).forEach((e,i)=>timed.push({time:e.time,order:250+i,line:formatChronicleStatement(e)}));
 script.orders.forEach((o,i)=>timed.push({time:o.time,order:300+i,line:formatOrderStatement(o),
  pressure:compact&&o.kind==='pressure'&&o.id&&o.point&&o.side&&!o.target&&!o.actor&&!o.caption&&o.sectorMetres===undefined&&!o.cityPush&&!o.untilTarget?o:undefined}));
 (script.music||[]).forEach((m,i)=>timed.push({time:m.time,order:350+i,line:formatMusicStatement(m)}));
 (script.transitions||[]).forEach((tr,i)=>{
  const s=tr.settlement;
  const outTr=s?.topology?{...tr,settlement:semanticSettlement(s,true)}:ext&&s?{...tr,settlement:externalizeSettlement(s,ext,options?.geometryCache)}:tr;
  timed.push({time:tr.time,order:400+i,line:`@${fmtTime(tr.time)} transition ${JSON.stringify(outTr)}`});
 });
 timed.sort((a,b)=>a.time!==b.time?a.time-b.time:a.order-b.order);
 for(let i=0;i<timed.length;i++){
  const item=timed[i];
  if(!item.pressure||!timed[i+1]?.pressure||timed[i+1].time!==item.time){lines.push(item.line);continue;}
  const orders=[];
  do{
   const o=timed[i].pressure!;
   orders.push([o.id,o.side,...o.point!,o.pressure??50,o.duration??null]);
   i++;
  }while(timed[i]?.time===item.time&&timed[i].pressure);
  lines.push(`@${fmtTime(item.time)} pressure orders=${JSON.stringify(orders)}`);
  i--;
 }
 if(script.settlement){
  const outSettle=script.settlement.topology?semanticSettlement(script.settlement,true):ext?externalizeSettlement(script.settlement,ext,options?.geometryCache):script.settlement;
  lines.push('settlement '+JSON.stringify(outSettle));
 }
 return lines.join('\n')+'\n';
}

export function formatBattleScriptWithAssets(script:BattleScript,geometryCache?:SettlementGeometryCache):{code:string;assets:Record<string,SettlementGeometryAsset>}{
 const assets:Record<string,SettlementGeometryAsset>={};
 const code=formatBattleScript(script,{externalizeAssets:assets,geometryCache});
 return{code,assets};
}

function tokenizeLine(line:string):string[]{
 const tokens:string[]=[];
 let i=0;
 while(i<line.length){
  while(i<line.length&&/\s/.test(line[i]))i++;
  if(i>=line.length||line[i]==='#')break;
  let tok='';
  let inQuote=false,bracketDepth=0;
  while(i<line.length){
   const ch=line[i];
   if(inQuote){
    tok+=ch;
    if(ch==='\\'&&i+1<line.length){i++;tok+=line[i];}
    else if(ch==='"')inQuote=false;
    i++;continue;
   }
   if(ch==='"'){inQuote=true;tok+=ch;i++;continue;}
   if(ch==='['){bracketDepth++;tok+=ch;i++;continue;}
   if(ch===']'){bracketDepth=Math.max(0,bracketDepth-1);tok+=ch;i++;continue;}
   if(bracketDepth===0&&/\s/.test(ch))break;
   tok+=ch;i++;
  }
  if(tok)tokens.push(tok);
 }
 return tokens;
}

function parseValue(raw:string):any{
 if(raw.startsWith('"')||raw.startsWith('['))return JSON.parse(raw);
 if(/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(raw))return Number(raw);
 return raw;
}

const isPoint=(value:unknown):value is Point=>Array.isArray(value)&&value.length===2&&value.every(Number.isFinite);
const isText=(value:unknown):value is string=>typeof value==='string'&&Boolean(value.trim());
const isTextList=(value:unknown):value is string[]=>Array.isArray(value)&&value.length>0&&value.every(isText);
const isPointList=(value:unknown)=>Array.isArray(value)&&value.length>0&&value.every(isPoint);
const isPath=(value:unknown)=>Array.isArray(value)&&value.length>=2&&value.every(isPoint);
const isCityWaypointList=(value:unknown):value is Point[]=>Array.isArray(value)&&value.length<=5&&value.every(isPoint);
const isVectorList=(value:unknown)=>Array.isArray(value)&&value.length>0&&value.every(v=>Array.isArray(v)&&v.length===2&&v.every(isPoint));
function isThermalDamping(value:unknown):value is 1|2{return value===1||value===2;}
const isIntroFlag=(value:unknown)=>[true,false,0,1,'true','false','0','1'].includes(value as boolean|number|string);
const introEnabled=(value:unknown)=>value==null||(value!=='false'&&value!=='0'&&Boolean(value));
const positive=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>0;
const nonnegative=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const inRange=(min:number,max:number)=>(value:unknown)=>typeof value==='number'&&value>=min&&value<=max;
const oneOf=(...values:string[])=>(value:unknown)=>typeof value==='string'&&values.includes(value);
const eventSide=oneOf('red','blue','neutral');
const chronicleKind=oneOf('war_decl','treaty','split','annex','switch','custom');
const isMarkerKind=oneOf(...BATTLE_MAP_MARKER_KINDS);
type ScriptFieldRules=Record<string,(value:unknown)=>boolean>;
// Legacy `tug` / `tugDensity` fields remain accepted and ignored for backwards compatibility with existing scripts.
const dynamicsFields={field:inRange(0,2.5),temp:inRange(0,5),tempMin:inRange(0,5),surgeKm:inRange(0,101),tug:inRange(0,3)};
const commonOrderFields={actor:isText,duration:positive,sector:positive,caption:isText};
const vectorOrderFields={...commonOrderFields,side:oneOf('red','blue'),pressure:nonnegative};
const pointOrderFields={...commonOrderFields,side:oneOf('red','blue'),point:isPoint,pressure:inRange(0,100)};
function isPressureBatch(value:unknown){
 return Array.isArray(value)&&value.length>0&&value.every(row=>Array.isArray(row)&&row.length===6&&
  isText(row[0])&&(row[1]==='red'||row[1]==='blue')&&Number.isFinite(row[2])&&Number.isFinite(row[3])&&
  inRange(0,100)(row[4])&&(row[5]===null||positive(row[5])));
}
const exportSize=(value:unknown)=>typeof value==='string'&&/^\d+x\d+$/.test(value)&&value.split('x').map(Number).every(n=>n>=16&&n<=4096&&n%2===0);
const validFps=(value:unknown)=>Number.isInteger(value)&&inRange(1,120)(value);
const isOrderKind=oneOf('pressure','encircle','attack','defend','multi_attack','front_advance','pincer','spearhead','fortify');
const scriptFieldRules:Record<string,ScriptFieldRules>={
 battle:{scenario:isText,title:isText,seed:Number.isInteger,duration:positive,fps:validFps,size:exportSize,intro:isIntroFlag,traffic:isTrafficRevision,landscape:(v:unknown)=>v===1,thermalDamping:isThermalDamping,historicalYear:(v:unknown)=>Number.isInteger(v)&&(v as number)>=0&&(v as number)<=2000,viewerDynamics:isIntroFlag},
 param:dynamicsFields,
 // Accept the legacy duration field when reading old text scripts.
 situation:{id:isText,title:isText,text:isText,duration:positive,marker:isMarkerKind,point:isPoint,to:isPoint,side:eventSide,countries:isTextList,order:isText,scale:positive,angle:Number.isFinite,curvature:inRange(-1.5,1.5)},
 camera:{mode:oneOf('auto','overview','focus','theater'),center:isPoint,scale:positive},
 pressure:{...pointOrderFields,id:isText,target:isPoint,cityPush:value=>value===1,cityWaypoints:isCityWaypointList,untilTarget:value=>value===1,guaranteed:value=>value===1,orders:isPressureBatch},
 encircle:{...pointOrderFields,id:isText,target:isPoint,untilTarget:value=>value===1},
 attack:{...vectorOrderFields,from:isPoint,to:isPoint},
 defend:{...vectorOrderFields,from:isPoint,to:isPoint},
 multi_attack:{...vectorOrderFields,origins:isPointList,target:isPoint,vectors:isVectorList},
 front_advance:{...vectorOrderFields,target:isPath,launch:isPath},
 pincer:{...vectorOrderFields,origins:isPointList,target:isPoint,vectors:isVectorList,from:isPoint,to:isPoint},
 spearhead:{...vectorOrderFields,path:isPath,from:isPoint,to:isPoint},
 fortify:{...vectorOrderFields,path:isPath,from:isPoint,to:isPoint},
 event:{id:isText,kind:chronicleKind,title:isText,text:isText,duration:positive,badge:isText,side:eventSide,countries:isTextList,marker:isMarkerKind,point:isPoint,to:isPoint,origins:isPointList,targets:isPointList,scale:inRange(0.5,2.5),freeze:isIntroFlag,fillColor:(v:unknown)=>Array.isArray(v)&&v.length===3&&v.every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=255)},
 music:{id:isText,kind:oneOf('play','silence'),track:isText,clipStart:nonnegative,duration:positive,
  fadeIn:inRange(0,15),fadeOut:inRange(0,15),crossfade:inRange(0,12),curve:oneOf('qsin','tri','exp','log'),
  volume:inRange(0.05,2),loop:isIntroFlag,anchor:oneOf('battle','intro'),note:isText}
};

function scriptLineError(line:number,message:string):never{
 throw Error(`Line ${line}: ${message}`);
}

function readScriptValue(raw:string,line?:number){
 if(line===undefined)return parseValue(raw);
 try{return parseValue(raw);}
 catch {return scriptLineError(line,'Invalid quoted string or array');}
}

function readDirectiveJson<T>(raw:string,read:(value:unknown)=>T,line?:number):T{
 try{return read(JSON.parse(raw));}
 catch(error){
  if(line===undefined)throw error;
  return scriptLineError(line,error instanceof Error?error.message:String(error));
 }
}

function parseKVs(tokens:string[],kind:string,line?:number):Record<string,any>{
 const out:Record<string,any>=Object.create(null);
 const rules=Object.hasOwn(scriptFieldRules,kind)?scriptFieldRules[kind]:undefined;
 for(const tok of tokens){
  const eq=tok.indexOf('=');
  if(eq<=0){
   if(line!==undefined)scriptLineError(line,`Expected field=value in ${kind}`);
   continue;
  }
  const key=tok.slice(0,eq);
  if(line!==undefined&&rules){
   if(!Object.hasOwn(rules,key))scriptLineError(line,`Unknown field ${key} in ${kind}`);
   if(Object.hasOwn(out,key))scriptLineError(line,`Duplicate field ${key} in ${kind}`);
  }
  const value=readScriptValue(tok.slice(eq+1),line);
  if(line!==undefined&&rules&&!rules[key](value)){
   const hint=rules[key]===isPoint?' (expected [x,y] numeric coordinates)':'';
   scriptLineError(line,`Invalid value for ${key} in ${kind}${hint}`);
  }
  out[key]=value;
 }
 return out;
}

export function sortBattleScript(script:BattleScript):BattleScript{
 let minEnd=0;
 if(script.transitions?.length){
  script.transitions.sort((a,b)=>a.time-b.time||a.id.localeCompare(b.id));
  for(const tr of script.transitions)minEnd=Math.max(minEnd,transitionEnd(tr));
 }
 if(script.settlement)minEnd=Math.max(minEnd,settlementEnd(script.settlement));
 if(script.settlement)script.meta.duration=Math.max(minEnd,settlementEnd(script.settlement));
 else if(minEnd>script.meta.duration)script.meta.duration=minEnd;
 script.orders=script.orders.filter(order=>!isUnaffiliatedArrowOrder(order)).sort((a,b)=>a.time-b.time);
 script.dynamicsChanges.sort((a,b)=>a.time-b.time);
 script.situations.sort((a,b)=>a.time!==b.time?a.time-b.time:a.id.localeCompare(b.id));
 if(script.chronicles?.length)script.chronicles.sort((a,b)=>a.time!==b.time?a.time-b.time:a.id.localeCompare(b.id));
 script.cameras.sort((a,b)=>a.time-b.time);
 if(script.music?.length)script.music.sort((a,b)=>a.time!==b.time?a.time-b.time:a.id.localeCompare(b.id));
 return script;
}

function parseMusicCurve(v:unknown):MusicFadeCurve|undefined{
 return v==='qsin'||v==='tri'||v==='exp'||v==='log'?v:undefined;
}

function normalizeMusicCue(raw:any,fallbackId:string):BattleMusicCue{
 const kind:'play'|'silence'=raw?.kind==='silence'?'silence':'play';
 const clipStart=typeof raw?.clipStart==='number'&&Number.isFinite(raw.clipStart)?Math.max(0,raw.clipStart):undefined;
 const duration=typeof raw?.duration==='number'&&Number.isFinite(raw.duration)&&raw.duration>0?raw.duration:undefined;
 const fadeIn=typeof raw?.fadeIn==='number'&&Number.isFinite(raw.fadeIn)?clampNum(raw.fadeIn,0,15,2):undefined;
 const fadeOut=typeof raw?.fadeOut==='number'&&Number.isFinite(raw.fadeOut)?clampNum(raw.fadeOut,0,15,2.5):undefined;
 const crossfade=typeof raw?.crossfade==='number'&&Number.isFinite(raw.crossfade)?clampNum(raw.crossfade,0,12,0):undefined;
 const curve=parseMusicCurve(raw?.curve);
 const volume=typeof raw?.volume==='number'&&Number.isFinite(raw.volume)?clampNum(raw.volume,0.05,2.0,0.85):undefined;
 const loop=raw?.loop===true||raw?.loop===1||raw?.loop==='1'||raw?.loop==='true';
 const anchor:BattleMusicAnchor|undefined=raw?.anchor==='intro'?'intro':(raw?.anchor==='battle'?'battle':undefined);
 return{
  id:raw?.id?String(raw.id):fallbackId,
  time:Math.max(0,Number(raw?.time)||0),
  kind,
  ...(kind==='play'&&raw?.track?{track:String(raw.track)}:{}),
  ...(clipStart!==undefined&&clipStart>0?{clipStart}:{}),
  ...(duration!==undefined?{duration}:{}),
  ...(fadeIn!==undefined?{fadeIn}:{}),
  ...(fadeOut!==undefined?{fadeOut}:{}),
  ...(crossfade!==undefined?{crossfade}:{}),
  ...(curve?{curve}:{}),
  ...(volume!==undefined?{volume}:{}),
  ...(loop?{loop:true}:{}),
  ...(anchor?{anchor}:{}),
  ...(raw?.note?{note:String(raw.note)}:{})
 };
}

export function normalizeBattleScript(raw:any,assets?:Record<string,SettlementGeometryAsset>,requireAssets=false):BattleScript{
 if(!raw||raw.version!==1||!raw.meta)throw Error('Invalid battle script JSON (expected version=1)');
 const script=createEmptyBattleScript({...raw.meta,includeIntro:introEnabled(raw.meta.includeIntro)},raw.initialDynamics);
 if(raw.settlement)script.settlement=readSettlement(raw.settlement,assets,requireAssets);
 if(Array.isArray(raw.orders))script.orders=raw.orders.map((o:any,idx:number)=>({...o,id:o.id||`ord-${idx+1}`}));
 if(Array.isArray(raw.dynamicsChanges))script.dynamicsChanges=raw.dynamicsChanges
  .map((d:any,idx:number)=>{const{tugDensity:_ignored,...rest}=d||{};return{...rest,id:d?.id||`dyn-${idx+1}`};})
  .filter((d:any)=>d.fieldStrength!==undefined||d.temperature!==undefined||d.temperatureMin!==undefined||d.surgeKm!==undefined);
 if(Array.isArray(raw.situations))script.situations=raw.situations.map((s:any,idx:number)=>{
  const {duration:_legacyDuration,...entry}=s;
  return {
   ...entry,
   id:entry.id||`sit-${idx+1}`,
   ...(BATTLE_MAP_MARKER_KINDS.includes(entry.marker)?{marker:entry.marker as BattleMapMarkerKind}:{})
  };
 });
 if(Array.isArray(raw.chronicles))script.chronicles=raw.chronicles.map((e:any,idx:number)=>({
  ...e,
  id:e.id||`evt-${idx+1}`,
  time:Math.max(0,Number(e.time)||0),
  kind:(['war_decl','treaty','split','annex','switch','custom'].includes(e.kind)?e.kind:'custom') as BattleChronicleKind,
  title:String(e.title||'战局事件'),
  ...(BATTLE_MAP_MARKER_KINDS.includes(e.marker)?{marker:e.marker as BattleMapMarkerKind}:{}),
  ...(isPoint(e.point)?{point:e.point as Point}:{}),
  ...(isPoint(e.to)?{to:e.to as Point}:{}),
  ...(Array.isArray(e.origins)&&e.origins.every(isPoint)?{origins:e.origins as Point[]}:{}),
  ...(Array.isArray(e.targets)&&e.targets.every(isPoint)?{targets:e.targets as Point[]}:{}),
  ...(typeof e.scale==='number'&&Number.isFinite(e.scale)&&e.scale>=0.5&&e.scale<=2.5?{scale:e.scale}:{}),
  ...(e.freeze?{freeze:true}:{})
 }));
 if(Array.isArray(raw.cameras))script.cameras=raw.cameras.map((c:any,idx:number)=>({...c,id:c.id||`cam-${idx+1}`}));
 if(Array.isArray(raw.music))script.music=raw.music.map((m:any,idx:number)=>normalizeMusicCue(m,`mus-${idx+1}`));
 if(Array.isArray(raw.transitions))script.transitions=raw.transitions.map((tr:any)=>readTransition(tr,assets,requireAssets));
 return sortBattleScript(script);
}

const jsonTracks=['orders','dynamicsChanges','situations','chronicles','cameras','music','transitions'];

function checkJsonFields(value:Record<string,unknown>,fields:string[],prefix=''){
 for(const key of Object.keys(value)){
  if(!fields.includes(key))throw Error(`Unknown JSON field ${prefix}${key}`);
 }
}

function checkScriptJson(raw:any){
 if(raw?.version!==1||!raw.meta||typeof raw.meta!=='object'||Array.isArray(raw.meta))throw Error('Invalid battle script JSON (expected version=1 and meta object)');
 checkJsonFields(raw,['version','meta','initialDynamics','settlement',...jsonTracks]);
 const {meta}=raw;
 checkJsonFields(meta,['pair','factions','names','scenario','title','seed','duration','fps','resolution','includeIntro','view','trafficRevision','landscapeModel','thermalDamping','historicalYear','inheritViewerDynamics'],'meta.');
 for(const [key,rule] of Object.entries({
  duration:positive,fps:validFps,seed:Number.isInteger,includeIntro:isIntroFlag,
  resolution:(value:unknown)=>Array.isArray(value)&&value.length===2&&value.every(Number.isInteger)&&exportSize(value.join('x')),
  scenario:isText,title:isText,trafficRevision:isTrafficRevision,landscapeModel:(v:unknown)=>v===1,thermalDamping:isThermalDamping,historicalYear:(v:unknown)=>Number.isInteger(v)&&(v as number)>=0&&(v as number)<=2000,inheritViewerDynamics:(value:unknown)=>typeof value==='boolean'
 })){
  if(Object.hasOwn(meta,key)&&!rule(meta[key]))throw Error(`Invalid JSON field meta.${key}`);
 }
 if(meta.pair!==undefined&&(!isTextList(meta.pair)||meta.pair.length!==2||meta.pair[0]===meta.pair[1])){
  throw Error('Invalid JSON field meta.pair');
 }
 if(meta.factions!==undefined){
  const red=meta.factions?.red,blue=meta.factions?.blue;
  if(!isTextList(red)||!isTextList(blue)||new Set([...red,...blue]).size!==red.length+blue.length){
   throw Error('Invalid JSON field meta.factions');
  }
 }
 if(raw.initialDynamics!==undefined){
  const rules={fieldStrength:dynamicsFields.field,temperature:dynamicsFields.temp,temperatureMin:dynamicsFields.tempMin,surgeKm:dynamicsFields.surgeKm,tugDensity:dynamicsFields.tug};
  if(!raw.initialDynamics||typeof raw.initialDynamics!=='object'||Array.isArray(raw.initialDynamics))throw Error('Invalid JSON field initialDynamics');
  checkJsonFields(raw.initialDynamics,Object.keys(rules),'initialDynamics.');
  for(const [key,rule] of Object.entries(rules)){
   if(Object.hasOwn(raw.initialDynamics,key)&&!rule(raw.initialDynamics[key]))throw Error(`Invalid JSON field initialDynamics.${key}`);
  }
 }
 for(const track of jsonTracks){
  const items=raw[track];
  if(items===undefined)continue;
  if(!Array.isArray(items))throw Error(`Expected JSON array ${track}`);
  for(const [index,item] of items.entries()){
   const field=`${track}[${index}]`;
   if(!item||!nonnegative(item.time))throw Error(`Invalid JSON field ${field}.time`);
   if(item.duration!==undefined&&!positive(item.duration))throw Error(`Invalid JSON field ${field}.duration`);
   if(track==='orders'){
    if(!isOrderKind(item.kind))throw Error(`Unknown JSON order kind in ${field}`);
    if((item.kind==='pressure'||item.kind==='encircle')&&!isPoint(item.point))throw Error(`Missing or invalid JSON field ${field}.point`);
    if(item.cityWaypoints!==undefined&&(item.kind!=='pressure'||item.cityPush!==true||!isPoint(item.target)||!isCityWaypointList(item.cityWaypoints)))throw Error(`Invalid JSON field ${field}.cityWaypoints`);
    if((item.kind==='attack'||item.kind==='defend')&&(!isPoint(item.from)||!isPoint(item.to)))throw Error(`Missing or invalid JSON endpoints in ${field}`);
    if(item.kind==='front_advance'&&!isPath(item.targetPolyline))throw Error(`Missing or invalid JSON field ${field}.targetPolyline`);
   }
   if(track==='situations'){
    if(!isText(item.text)&&!isText(item.title))throw Error(`Invalid JSON field ${field}.title`);
    if(item.marker!==undefined&&!isMarkerKind(item.marker))throw Error(`Invalid JSON field ${field}.marker`);
   }
   if(track==='chronicles'){
    if(item.marker!==undefined&&!isMarkerKind(item.marker))throw Error(`Invalid JSON field ${field}.marker`);
    if(item.scale!==undefined&&!inRange(0.5,2.5)(item.scale))throw Error(`Invalid JSON field ${field}.scale`);
    if(item.origins!==undefined&&!isPointList(item.origins))throw Error(`Invalid JSON field ${field}.origins`);
    if(item.targets!==undefined&&!isPointList(item.targets))throw Error(`Invalid JSON field ${field}.targets`);
   }
   for(const key of ['point','from','to','center','target']){
    if(item[key]!==undefined&&!isPoint(item[key]))throw Error(`Invalid JSON field ${field}.${key}`);
   }
  }
 }
}

export function parseBattleScript(source:string,options?:{strict?:boolean;requireAssets?:boolean;assets?:Record<string,SettlementGeometryAsset>}):BattleScript{
 const trimmed=source.trim();
 if(trimmed.startsWith('{')){
  const raw=JSON.parse(trimmed);
  if(options?.strict)checkScriptJson(raw);
  return normalizeBattleScript(raw,options?.assets,options?.requireAssets);
 }
 const lines=source.split(/\r?\n/);
 let script:BattleScript|null=null;
 let seq=0;
 let hasHeader=false;
 const ensure=()=>script||(script=createEmptyBattleScript({scenario:'austria-hungary'}));
 for(let lineNo=0;lineNo<lines.length;lineNo++){
  const line=lines[lineNo].trim();
  if(!line||line.startsWith('#'))continue;
  const strictLine=options?.strict?lineNo+1:undefined;
  if(strictLine!==undefined&&!hasHeader&&!/^battle(?:\s|$)/.test(line))scriptLineError(strictLine,'Expected battle header first');
  if(line.startsWith('settlement ')){
   const s=ensure();
   if(strictLine!==undefined&&s.settlement)scriptLineError(strictLine,'Duplicate settlement');
   s.settlement=readDirectiveJson(line.slice(11),v=>readSettlement(v,options?.assets,options?.requireAssets),strictLine);
   continue;
  }
  const trMatch=/^@(-?\d+(?:\.\d+)?)\s+transition\s+(\{.*\})$/.exec(line);
  if(trMatch){
   const s=ensure();
   s.transitions??=[];
   const transition=readDirectiveJson(trMatch[2],v=>readTransition(v,options?.assets,options?.requireAssets),strictLine);
   if(strictLine!==undefined&&Number(trMatch[1])!==transition.time&&Number(trMatch[1])!==Number(fmtTime(transition.time))){
    scriptLineError(strictLine,'Transition timestamp does not match its time');
   }
   s.transitions.push(transition);
   continue;
  }
  const tokens=tokenizeLine(line);
  if(!tokens.length)continue;
  const head=tokens[0];
  if(head==='battle'){
   if(strictLine!==undefined&&hasHeader)scriptLineError(strictLine,'Duplicate battle header');
   hasHeader=true;
   let idx=1;
   let pair:[string,string]|undefined;
   let factions:WarFactions|undefined;
   if(tokens[2]==='vs'&&tokens[1]&&tokens[3]){
    const left=readScriptValue(tokens[1],strictLine),right=readScriptValue(tokens[3],strictLine);
    if(strictLine!==undefined){
     const red=Array.isArray(left)?left:[left],blue=Array.isArray(right)?right:[right];
     if(!isTextList(red)||!isTextList(blue)||new Set([...red,...blue]).size!==red.length+blue.length){
      scriptLineError(strictLine,'Expected two nonempty, disjoint sides');
     }
    }
    if(Array.isArray(left)||Array.isArray(right)){
     const red=(Array.isArray(left)?left:[left]).map(String);
     const blue=(Array.isArray(right)?right:[right]).map(String);
     factions={red,blue};
     pair=[red[0],blue[0]];
    }else{
     pair=[String(left),String(right)];
    }
    idx=4;
   }
   const kv=parseKVs(tokens.slice(idx),'battle',strictLine);
   if(strictLine!==undefined&&idx===4&&kv.scenario!==undefined)scriptLineError(strictLine,'Use a country pair or a scenario');
   const sizeStr=typeof kv.size==='string'?kv.size:'2560x1440';
   const [rw,rh]=sizeStr.split('x').map(Number);
   script=createEmptyBattleScript({
    ...(factions?{factions}:pair?{pair}:{scenario:String(kv.scenario||'austria-hungary')}),
    ...(kv.title?{title:String(kv.title)}:{}),
    seed:Number.isFinite(kv.seed)?kv.seed:47,
    duration:Number.isFinite(kv.duration)?kv.duration:120,
    fps:Number.isFinite(kv.fps)?kv.fps:30,
    resolution:[Number.isInteger(rw)&&rw>=16?rw:2560,Number.isInteger(rh)&&rh>=16?rh:1440],
    includeIntro:introEnabled(kv.intro),
    ...(kv.viewerDynamics!==undefined&&introEnabled(kv.viewerDynamics)?{inheritViewerDynamics:true}:{}),
    ...(kv.landscape===1?{landscapeModel:1 as const}:{}),
    ...(isThermalDamping(kv.thermalDamping)?{thermalDamping:kv.thermalDamping}:{}),
    ...(Number.isInteger(kv.historicalYear)?{historicalYear:kv.historicalYear}:{}),
    ...(isTrafficRevision(kv.traffic)?{trafficRevision:kv.traffic}:{})
   });
   continue;
  }
  if(head==='param'){
   const s=ensure(),kv=parseKVs(tokens.slice(1),'param',strictLine);
   if(kv.field!==undefined)s.initialDynamics.fieldStrength=clampNum(kv.field,0,2.5,1);
   if(kv.surgeKm!==undefined)s.initialDynamics.surgeKm=clampNum(kv.surgeKm,0,101,101);
   if(kv.tempMin!==undefined)s.initialDynamics.temperatureMin=clampNum(kv.tempMin,0,5,0);
   if(kv.temp!==undefined)s.initialDynamics.temperature=clampNum(kv.temp,0,5,1);
   continue;
  }
  if(!head.startsWith('@'))throw Error(`Line ${lineNo+1}: expected @<time>, battle, or param`);
  const time=Number(head.slice(1));
  if(!Number.isFinite(time)||time<0||(strictLine!==undefined&&head.length===1))throw Error(`Line ${lineNo+1}: invalid timestamp ${head}`);
  const op=tokens[1];
  const isShorthandSilence=op==='music'&&tokens[2]==='silence';
  const kv=parseKVs(tokens.slice(isShorthandSilence?3:2),op,strictLine);
  const affiliation={...(kv.actor?{actor:String(kv.actor)}:{}),...(kv.side==='red'||kv.side==='blue'?{side:kv.side as 'red'|'blue'}:{})};
  const s=ensure();
  seq++;
  if(op==='param'){
   if(kv.field!==undefined||kv.temp!==undefined||kv.tempMin!==undefined||kv.surgeKm!==undefined){
    s.dynamicsChanges.push({
     id:`dyn-${seq}`,time,
     ...(kv.field!==undefined?{fieldStrength:clampNum(kv.field,0,2.5,1)}:{}),
     ...(kv.surgeKm!==undefined?{surgeKm:clampNum(kv.surgeKm,0,101,101)}:{}),
     ...(kv.tempMin!==undefined?{temperatureMin:clampNum(kv.tempMin,0,5,0)}:{}),
     ...(kv.temp!==undefined?{temperature:clampNum(kv.temp,0,5,1)}:{})
    });
   }
  }else if(op==='situation'){
   if(strictLine!==undefined&&kv.text===undefined&&kv.title===undefined)scriptLineError(strictLine,'situation requires title or text');
   const side=kv.side==='red'||kv.side==='blue'||kv.side==='neutral'?kv.side:undefined;
   const validMarker=BATTLE_MAP_MARKER_KINDS.includes(kv.marker)?kv.marker as BattleMapMarkerKind:undefined;
   s.situations.push({
    id:kv.id?String(kv.id):`sit-${seq}`,time,
    title:String(kv.title||'战局纪要'),
    text:String(kv.text||''),
    ...(validMarker?{marker:validMarker}:{}),
    ...(Array.isArray(kv.point)?{point:kv.point as Point}:{}),
    ...(Array.isArray(kv.to)?{to:kv.to as Point}:{}),
    ...(side?{side}:{}),
    ...(Array.isArray(kv.countries)?{countries:kv.countries.map(String)}:{}),
    ...(kv.order?{orderId:String(kv.order)}:{})
    ,...(Number.isFinite(kv.scale)?{scale:Number(kv.scale)}:{})
    ,...(Number.isFinite(kv.angle)?{angle:Number(kv.angle)}:{})
    ,...(Number.isFinite(kv.curvature)?{curvature:Number(kv.curvature)}:{})
   });
  }else if(op==='camera'){
   s.cameras.push({
    id:`cam-${seq}`,time,
    mode:(kv.mode==='overview'||kv.mode==='focus'||kv.mode==='theater')?kv.mode:'auto',
    ...(Array.isArray(kv.center)?{center:kv.center as Point}:{}),
    ...(Number.isFinite(kv.scale)?{scale:Number(kv.scale)}:{})
   });
  }else if(op==='pressure'||op==='encircle'){
   if(op==='pressure'&&kv.orders!==undefined){
    if(!isPressureBatch(kv.orders)||Object.keys(kv).length!==1)scriptLineError(lineNo+1,'Invalid pressure batch');
    for(const [id,side,x,y,pressure,duration] of kv.orders)s.orders.push({id,side,time,kind:'pressure',point:[x,y],pressure,...(duration===null?{}:{duration})});
    seq+=kv.orders.length-1;
    continue;
   }
   if(!Array.isArray(kv.point))throw Error(`Line ${lineNo+1}: ${op} requires point=[x,y]`);
   if(kv.cityPush===1&&!Array.isArray(kv.target))scriptLineError(lineNo+1,'cityPush requires a target city point');
   if(kv.cityWaypoints!==undefined&&(op!=='pressure'||kv.cityPush!==1||!isCityWaypointList(kv.cityWaypoints)))scriptLineError(lineNo+1,'cityWaypoints requires a city push with at most five waypoints');
   const side=kv.side==='red'||kv.side==='blue'?kv.side:undefined;
   s.orders.push({
    id:isText(kv.id)?String(kv.id):`ord-${seq}`,time,kind:op,
    ...(kv.actor?{actor:String(kv.actor)}:{}),
    ...(side?{side}:{}),
    point:kv.point as Point,
    ...(Array.isArray(kv.target)?{target:kv.target as Point}:{}),
    pressure:Number.isFinite(kv.pressure)?clampNum(kv.pressure,0,100,op==='encircle'?75:50):(op==='encircle'?75:50),
    ...(op==='pressure'&&kv.cityPush===1?{cityPush:true}:{}),
    ...(isCityWaypointList(kv.cityWaypoints)?{cityWaypoints:kv.cityWaypoints}:{}),
    ...(kv.untilTarget===1?{untilTarget:true}:{}),
    ...(kv.guaranteed===1?{guaranteed:true}:{}),
    ...(Number.isFinite(kv.duration)?{duration:Number(kv.duration)}:{}),
    ...(Number.isFinite(kv.sector)?{sectorMetres:Number(kv.sector)}:{}),
    ...(kv.caption?{caption:String(kv.caption)}:{})
   });
  }else if(op==='attack'||op==='defend'){
   if(!Array.isArray(kv.from)||!Array.isArray(kv.to))throw Error(`Line ${lineNo+1}: ${op} requires from and to`);
   s.orders.push({
    id:`ord-${seq}`,time,kind:op,
    ...affiliation,
    from:kv.from as Point,to:kv.to as Point,
    ...(Number.isFinite(kv.duration)?{duration:Number(kv.duration)}:{}),
    ...(Number.isFinite(kv.sector)?{sectorMetres:Number(kv.sector)}:{}),
    ...(Number.isFinite(kv.pressure)?{pressureGroundMetresPerSecond:Number(kv.pressure)}:{}),
    ...(kv.caption?{caption:String(kv.caption)}:{})
   });
  }else if(op==='multi_attack'){
   if(strictLine!==undefined&&!kv.vectors&&!(kv.origins&&kv.target))scriptLineError(strictLine,'multi_attack requires vectors or origins+target');
   s.orders.push({
    id:`ord-${seq}`,time,kind:'multi_attack',
    ...affiliation,
    ...(Array.isArray(kv.origins)?{origins:kv.origins as Point[]}:{}),
    ...(Array.isArray(kv.target)?{target:kv.target as Point}:{}),
    ...(Array.isArray(kv.vectors)?{vectors:(kv.vectors as [Point,Point][]).map(pair=>({from:pair[0],to:pair[1]}))}:{}),
    ...(Number.isFinite(kv.duration)?{duration:Number(kv.duration)}:{}),
    ...(Number.isFinite(kv.sector)?{sectorMetres:Number(kv.sector)}:{}),
    ...(Number.isFinite(kv.pressure)?{pressureGroundMetresPerSecond:Number(kv.pressure)}:{}),
    ...(kv.caption?{caption:String(kv.caption)}:{})
   });
  }else if(op==='front_advance'){
   if(!Array.isArray(kv.target))throw Error(`Line ${lineNo+1}: front_advance requires target polyline`);
   s.orders.push({
    id:`ord-${seq}`,time,kind:'front_advance',
    ...affiliation,
    targetPolyline:kv.target as Point[],
    ...(Array.isArray(kv.launch)?{launchPolyline:kv.launch as Point[]}:{}),
    ...(Number.isFinite(kv.duration)?{duration:Number(kv.duration)}:{}),
    ...(Number.isFinite(kv.sector)?{sectorMetres:Number(kv.sector)}:{}),
    ...(Number.isFinite(kv.pressure)?{pressureGroundMetresPerSecond:Number(kv.pressure)}:{}),
    ...(kv.caption?{caption:String(kv.caption)}:{})
   });
  }else if(op==='event'){
   const validKind:BattleChronicleKind=(['war_decl','treaty','split','annex','switch','custom'].includes(kv.kind)?kv.kind:'custom') as BattleChronicleKind;
   const side=kv.side==='red'||kv.side==='blue'||kv.side==='neutral'?kv.side:undefined;
   s.chronicles??=[];
   const validMarker=BATTLE_MAP_MARKER_KINDS.includes(kv.marker)?kv.marker as BattleMapMarkerKind:undefined;
   const pt=Array.isArray(kv.point)?kv.point as Point:undefined;
   const toPt=Array.isArray(kv.to)?kv.to as Point:undefined;
   const origPts=Array.isArray(kv.origins)?kv.origins as Point[]:undefined;
   const targPts=Array.isArray(kv.targets)?kv.targets as Point[]:undefined;
   s.chronicles.push({
    id:kv.id?String(kv.id):`evt-${seq}`,
    time,
    kind:validKind,
    title:String(kv.title||'战局事件'),
    ...(kv.text?{text:String(kv.text)}:{}),
    duration:Number.isFinite(kv.duration)?Number(kv.duration):EVENT_DISPLAY_SECONDS,
    ...(kv.badge?{badge:String(kv.badge)}:{}),
    ...(side?{side}:{}),
    ...(Array.isArray(kv.countries)?{countries:kv.countries.map(String)}:{}),
    ...(validMarker?{marker:validMarker}:{}),
    ...(pt?{point:pt}:{}),
    ...(toPt?{to:toPt}:{}),
    ...(origPts?.length?{origins:origPts}:{}),
    ...(targPts?.length?{targets:targPts}:{}),
    ...(Number.isFinite(kv.scale)?{scale:clampNum(kv.scale,0.5,2.5,1)}:{}),
    ...(Array.isArray(kv.fillColor)&&kv.fillColor.length===3?{fillColor:kv.fillColor.map((n:unknown)=>clampNum(n,0,255,245)) as [number,number,number]}:{}),
    ...(kv.freeze?{freeze:true}:{})
   });
  }else if(op==='pincer'){
   if(strictLine!==undefined&&!kv.vectors&&!(kv.origins&&kv.target)&&!(kv.from&&kv.to))scriptLineError(strictLine,'pincer requires vectors, origins+target or from+to');
   s.orders.push({
    id:`ord-${seq}`,time,kind:'pincer',
    ...affiliation,
    ...(Array.isArray(kv.from)?{from:kv.from as Point}:{}),
    ...(Array.isArray(kv.to)?{to:kv.to as Point}:{}),
    ...(Array.isArray(kv.origins)?{origins:kv.origins as Point[]}:{}),
    ...(Array.isArray(kv.target)?{target:kv.target as Point}:{}),
    ...(Array.isArray(kv.vectors)?{vectors:(kv.vectors as [Point,Point][]).map(pair=>({from:pair[0],to:pair[1]}))}:{}),
    ...(Number.isFinite(kv.duration)?{duration:Number(kv.duration)}:{}),
    ...(Number.isFinite(kv.sector)?{sectorMetres:Number(kv.sector)}:{}),
    ...(Number.isFinite(kv.pressure)?{pressureGroundMetresPerSecond:Number(kv.pressure)}:{}),
    ...(kv.caption?{caption:String(kv.caption)}:{})
   });
  }else if(op==='spearhead'||op==='fortify'){
   if(!Array.isArray(kv.path)&&(!Array.isArray(kv.from)||!Array.isArray(kv.to))){
    throw Error(`Line ${lineNo+1}: ${op} requires path or from+to`);
   }
   s.orders.push({
    id:`ord-${seq}`,time,kind:op,
    ...affiliation,
    ...(Array.isArray(kv.path)?{path:kv.path as Point[]}:{}),
    ...(Array.isArray(kv.from)?{from:kv.from as Point}:{}),
    ...(Array.isArray(kv.to)?{to:kv.to as Point}:{}),
    ...(Number.isFinite(kv.duration)?{duration:Number(kv.duration)}:{}),
    ...(Number.isFinite(kv.sector)?{sectorMetres:Number(kv.sector)}:{}),
    ...(Number.isFinite(kv.pressure)?{pressureGroundMetresPerSecond:Number(kv.pressure)}:{}),
    ...(kv.caption?{caption:String(kv.caption)}:{})
   });
  }else if(op==='music'){
   const mkv=kv;
   const kind:'play'|'silence'=isShorthandSilence||mkv.kind==='silence'?'silence':'play';
   if(kind==='play'&&!mkv.track)throw Error(`Line ${lineNo+1}: music kind="play" requires track`);
   s.music??=[];
   s.music.push(normalizeMusicCue({...mkv,kind,time},`mus-${seq}`));
  }else{
   throw Error(`Line ${lineNo+1}: unknown directive ${op}`);
  }
 }
 if(options?.strict&&!hasHeader)scriptLineError(1,'Expected battle header');
 return sortBattleScript(ensure());
}

export interface TimelineClockState {
 epochIndex:number;
 simTime:number;
 frozen:boolean;
 activeTransition:FactionTransition|null;
 transitionElapsed:number;
 activeFactions:WarFactions;
 epochFactions:WarFactions;
 annexed:string[];
 splitEntities:Record<string,SplitEntitySpec>;
 cumulativeBorders:Record<string,Point[][][]>;
}

export function confirmedDraftMarker(s:import('./settlement.js').ArbitrationState,name:(id:string)=>string){
 const p=s.preview,subject=s.subject,exiting=Boolean(subject&&s.exitReason);
 const changing=s.mode==='switch'&&subject&&s.toSide!=='neutral';
 const kind:BattleChronicleKind=changing?'switch':p.annex?'annex':'treaty';
 const defaultMarker:BattleMapMarkerKind=p.annex||s.exitReason==='surrender'?'surrender':changing?'twist':'peace';
 const title=exiting?name(subject!)+(s.exitReason==='surrender'?'投降':'单独媾和'):
  s.mode==='switch'&&subject?name(subject)+(changing?'阵前转投':'单独停战'):
  p.annex?name(p.annex.to)+'吞并'+name(p.annex.from):p.pair.map(name).join('·')+'签署和约';
 return {id:s.mode==='switch'?'auto-tr-'+s.session:'auto-settlement',time:s.time,kind,defaultMarker,title,
  focus:subject||p.annex?.from||settlementSubject(p),side:(s.mode==='switch'?(changing?s.toSide:s.fromSide):'neutral')??'neutral',
  countries:s.mode==='switch'&&subject?[subject]:p.annex?[p.annex.to,p.annex.from]:[...p.pair]};
}

export function declarationMarkerPlacement(origins:Point[],targets:Point[]){
 return {point:targets[0]??origins[0],to:targets[0],origins,targets};
}

/** For a declared war the label uses the destination, while its arc retains the source. */
export function countryMarkerPlacement(marker:BattleMapMarkerKind,anchor:(id:string)=>Point|undefined,country?:string,targetCountry?:string){
 const source=country?anchor(country):undefined;
 const target=targetCountry&&(marker==='war_decl'||marker==='exile')?anchor(targetCountry):undefined;
 if(marker==='war_decl')return declarationMarkerPlacement(source?[source]:[],target?[target]:[]);
 return {point:source,to:marker==='exile'?target:undefined,origins:undefined,targets:undefined};
}

export function allianceMarkerSpec(tr:FactionTransition,anchor:(id:string)=>Point,name:(id:string)=>string){
 const changes=tr.changes??[];
 const source=tr.attackers?.length?tr.attackers:changes.filter(c=>c.toSide===tr.toSide).map(c=>c.country);
 const target=tr.defenders??changes.filter(c=>c.toSide!==tr.toSide).map(c=>c.country);
 const hasSwitch=changes.some(c=>c.fromSide!=='neutral');
 const declaration=Boolean(tr.declaration);
 const kind:BattleChronicleKind=declaration?'war_decl':'switch';
 const defaultMarker:BattleMapMarkerKind=declaration?'war_decl':hasSwitch?'twist':'mobilize';
 const title=declaration?source.map(name).join('·')+'对'+target.map(name).join('·')+'宣战':
  (target.length?'调整双方联盟':source.map(name).join('·')+(hasSwitch?'调整联盟':'加入联盟'));
 const focus=changes.find(c=>c.fromSide!=='neutral')??changes[0];
 const placement=declaration
  ?declarationMarkerPlacement(source.map(anchor),target.map(anchor))
  :{point:anchor(focus?.country??tr.country),to:undefined,origins:undefined,targets:undefined};
 return {kind,defaultMarker,title:tr.title||title,...placement,side:tr.declaration??focus?.toSide??tr.toSide,countries:[...source,...target]};
}

export function applyFactionTransition(factions:WarFactions,annexed:Set<string>,splitEntities:Record<string,SplitEntitySpec>,tr:FactionTransition){
 const kind=tr.kind??(tr.fromSide==='neutral'?'join':'switch');
 if(kind==='alliance'&&tr.changes){
  if(tr.changes.length)Object.assign(factions,applyAllianceChanges(factions,tr.changes));
  return;
 }
 const annexedFrom=kind==='annex'?(tr.settlement?.annex?.from||tr.country):tr.settlement?.annex?.from;
 if(annexedFrom){
  factions.red=factions.red.filter(c=>c!==annexedFrom);
  factions.blue=factions.blue.filter(c=>c!==annexedFrom);
  annexed.add(annexedFrom);
  return;
 }
 if(kind==='split'&&tr.split){
  splitEntities[tr.split.id]=tr.split;
  factions.red=factions.red.filter(c=>c!==tr.split!.id);
  factions.blue=factions.blue.filter(c=>c!==tr.split!.id);
  if(tr.split.side==='red'&&!factions.red.includes(tr.split.id))factions.red.push(tr.split.id);
  else if(tr.split.side==='blue'&&!factions.blue.includes(tr.split.id))factions.blue.push(tr.split.id);
  if(tr.splitRemain){
   const sr=tr.splitRemain;
   factions.red=factions.red.filter(c=>c!==tr.country&&c!==sr.id);
   factions.blue=factions.blue.filter(c=>c!==tr.country&&c!==sr.id);
   annexed.add(tr.country);
   splitEntities[sr.id]=sr;
   if(sr.side==='red'&&!factions.red.includes(sr.id))factions.red.push(sr.id);
   else if(sr.side==='blue'&&!factions.blue.includes(sr.id))factions.blue.push(sr.id);
  }
  return;
 }
 if(kind==='capital'&&tr.capital){
  const prev=splitEntities[tr.country];
  const side:FactionSide=factions.red.includes(tr.country)?'red':factions.blue.includes(tr.country)?'blue':(prev?.side??tr.toSide);
  splitEntities[tr.country]=prev
   ?{...prev,capital:tr.capital}
   :{id:tr.country,name:COUNTRY_ZH_NAMES[tr.country]||tr.country,parentCountry:tr.country,side,capital:tr.capital};
  return;
 }
 if(kind==='merge'&&tr.merge){
  const m=tr.merge;
  const mergedSet=new Set(m.countries);
  factions.red=factions.red.filter(c=>!mergedSet.has(c)&&c!==m.id);
  factions.blue=factions.blue.filter(c=>!mergedSet.has(c)&&c!==m.id);
  for(const cid of m.countries)annexed.add(cid);
  splitEntities[m.id]={
   id:m.id,
   name:m.name,
   parentCountry:m.countries[0],
   side:m.side,
   ...(m.rgb?{rgb:[...m.rgb] as [number,number,number]}:{})
  };
  if(m.side==='red')factions.red.push(m.id);
  else if(m.side==='blue')factions.blue.push(m.id);
  return;
 }
 if(kind==='war_decl'){
  const addRed=tr.joinedRed??(tr.fromSide==='neutral'&&tr.toSide==='red'?(tr.attackers??[tr.country]):[]);
  const addBlue=tr.joinedBlue??(tr.fromSide==='neutral'&&tr.toSide==='blue'?(tr.attackers??[tr.country]):[]);
  for(const id of addRed){
   if(!id||annexed.has(id))continue;
   factions.blue=factions.blue.filter(c=>c!==id);
   if(!factions.red.includes(id))factions.red.push(id);
  }
  for(const id of addBlue){
   if(!id||annexed.has(id))continue;
   factions.red=factions.red.filter(c=>c!==id);
   if(!factions.blue.includes(id))factions.blue.push(id);
  }
  return;
 }
 factions.red=factions.red.filter(c=>c!==tr.country);
 factions.blue=factions.blue.filter(c=>c!==tr.country);
 if(tr.toSide==='red')factions.red.push(tr.country);
 else if(tr.toSide==='blue')factions.blue.push(tr.country);
}

export function accumulateSettlementBorders(acc:Record<string,Point[][][]>,s?:Settlement){
 if(!s)return;
 if(s.countryBorders){
  for(const [id,polys] of Object.entries(s.countryBorders))acc[id]=polys;
  return;
 }
 if(s.annex||s.claims.length){
  acc[s.pair[0]]=s.borders[0];
  acc[s.pair[1]]=s.borders[1];
 }
}

/** Deterministic clock mapping between continuous video timeline and frozen-window epoch simulation time. */
export function resolveTimelineClock(
 videoTime:number,
 initialFactions:WarFactions,
 transitions:FactionTransition[]=[],
 settlement?:Settlement,
 chronicles:readonly BattleChronicleEvent[]=[]
):TimelineClockState{
 const t=Math.max(0,videoTime);
 const sorted=[...transitions].sort((a,b)=>a.time-b.time||a.id.localeCompare(b.id));
 let epochIndex=0;
 let activeTransition:FactionTransition|null=null;
 let transitionElapsed=0;
 const epochFactions:WarFactions={red:[...initialFactions.red],blue:[...initialFactions.blue]};
 const activeFactions:WarFactions={red:[...initialFactions.red],blue:[...initialFactions.blue]};
 const annexedSet=new Set<string>();
 const splitEntities:Record<string,SplitEntitySpec>={};
 const cumulativeBorders:Record<string,Point[][][]>={};

 const rawIntervals:Array<[number,number]>=[];
 for(const tr of sorted){
  if(tr.duration>0)rawIntervals.push([tr.time,tr.time+tr.duration]);
 }
 let chronicleFrozen=false;
 for(const ev of chronicles){
  if(!ev?.freeze)continue;
  const dur=eventDuration(ev);
  if(dur>0){
   rawIntervals.push([ev.time,ev.time+dur]);
   if(ev.time<=t+1e-6&&t<ev.time+dur-1e-6)chronicleFrozen=true;
  }
 }
 rawIntervals.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
 const mergedIntervals:Array<[number,number]>=[];
 for(const iv of rawIntervals){
  const prev=mergedIntervals.at(-1);
  if(prev&&iv[0]<=prev[1]+1e-6)prev[1]=Math.max(prev[1],iv[1]);
  else mergedIntervals.push([iv[0],iv[1]]);
 }
 const frozenBeforeAt=(x:number)=>{
  let sum=0;
  for(const [s,e] of mergedIntervals){
   if(s>=x)break;
   sum+=Math.min(x,e)-s;
  }
  return sum;
 };

 for(const tr of sorted){
  const end=tr.time+tr.duration;
  const ratifyAt=tr.time+(tr.settlement?.sequence?.ratify??tr.duration*0.7);
  if(end<=t+1e-6){
   if(changesBattlefield(tr))epochIndex++;
   applyFactionTransition(epochFactions,annexedSet,splitEntities,tr);
   applyFactionTransition(activeFactions,annexedSet,splitEntities,tr);
   accumulateSettlementBorders(cumulativeBorders,tr.settlement);
  }else if(tr.time<=t+1e-6){
   activeTransition=tr;
   transitionElapsed=Math.max(0,t-tr.time);
   if(t>=ratifyAt-1e-6){
    if(changesBattlefield(tr))epochIndex++;
    applyFactionTransition(activeFactions,annexedSet,splitEntities,tr);
    accumulateSettlementBorders(cumulativeBorders,tr.settlement);
   }
   break;
  }else{
   break;
  }
 }
 if(settlement){
  const settleRatify=settlement.time+(settlement.sequence?.ratify??0);
  if(t>=settleRatify-1e-6){
   accumulateSettlementBorders(cumulativeBorders,settlement);
   if(settlement.annex)annexedSet.add(settlement.annex.from);
  }
 }
 let simRaw=Math.max(0,t-frozenBeforeAt(t));
 if(settlement){
  const maxSim=Math.max(0,settlement.time-frozenBeforeAt(settlement.time));
  simRaw=Math.min(simRaw,maxSim);
 }
 return{
  epochIndex,
  simTime:simRaw,
  frozen:Boolean(activeTransition)||chronicleFrozen||Boolean(settlement&&t>=settlement.time-1e-6),
  activeTransition,
  transitionElapsed,
  activeFactions,
  epochFactions,
  annexed:[...annexedSet],
  splitEntities,
  cumulativeBorders
 };
}

export interface CollectChronicleInput {
 initialFactions:WarFactions;
 transitions?:FactionTransition[];
 settlement?:Settlement;
 chronicles?:BattleChronicleEvent[];
 aliases?:Record<string,string>;
 splitEntities?:Record<string,SplitEntitySpec>;
}

/** Synthesizes the unified bottom-left chronicle event stream from war declarations, treaties, splits, annexations, switches, and explicit custom events. */
export function collectChronicleEvents(input:CollectChronicleInput):BattleChronicleEvent[]{
 const splitMap:Record<string,SplitEntitySpec>={...(input.splitEntities||{})};
 for(const tr of input.transitions||[]){
  if(tr.split)splitMap[tr.split.id]=tr.split;
  if(tr.merge)splitMap[tr.merge.id]={id:tr.merge.id,name:tr.merge.name,parentCountry:tr.merge.countries[0],side:tr.merge.side,...(tr.merge.rgb?{rgb:tr.merge.rgb}:{})};
 }
 const nameOf=(id:string)=>splitMap[id]?.name||input.aliases?.[id]||COUNTRY_ZH_NAMES[id]||id;
 const sideText=(s:FactionSide)=>s==='red'?'红方阵营':s==='blue'?'蓝方阵营':'中立阵营';
 const byId=new Map<string,BattleChronicleEvent>();

 const explicit=input.chronicles||[];
 const hasOpeningDecl=explicit.some(e=>e.kind==='war_decl'&&e.time<=1.0);
 if(!hasOpeningDecl&&input.initialFactions.red.length&&input.initialFactions.blue.length){
  const rNames=input.initialFactions.red.map(nameOf).join('·');
  const bNames=input.initialFactions.blue.map(nameOf).join('·');
  byId.set('auto-war-decl',{
   id:'auto-war-decl',
   time:0.2,
   duration:EVENT_DISPLAY_SECONDS,
   kind:'war_decl',
   badge:'宣战',
   title:`${rNames} 向 ${bNames} 宣战`,
   text:'战局正式爆发，前线接触带进入交战状态。',
   side:'red',
   countries:[...input.initialFactions.red,...input.initialFactions.blue]
  });
 }

 const sortedTr=[...(input.transitions||[])].sort((a,b)=>a.time-b.time||a.id.localeCompare(b.id));
 for(const tr of sortedTr){
  const kind=tr.kind??(tr.fromSide==='neutral'?'join':'switch');
  const cName=nameOf(tr.country);
  if(kind==='alliance'&&tr.changes&&!tr.declaration){
   byId.set(`auto-tr-${tr.id}`,{
    id:`auto-tr-${tr.id}`,time:tr.time,duration:EVENT_DISPLAY_SECONDS,kind:'switch',badge:'联盟',
    title:tr.title||'联盟变更',text:tr.summary||tr.changes.map(c=>nameOf(c.country)+(c.fromSide==='neutral'?'加入':'转入')+sideText(c.toSide)).join('，'),
    side:tr.toSide,countries:tr.changes.map(c=>c.country)
   });
  }else if(kind==='war_decl'||tr.declaration){
   const atkIds=tr.attackers?.length?tr.attackers:[tr.country];
   const defIds=tr.defenders?.length?tr.defenders:(tr.targetCountry?[tr.targetCountry]:[]);
   const atkNames=atkIds.map(nameOf).join('·');
   const defNames=defIds.map(nameOf).join('·');
   byId.set(`auto-tr-${tr.id}`,{
    id:`auto-tr-${tr.id}`,
    time:tr.time,
    duration:EVENT_DISPLAY_SECONDS,
    kind:'war_decl',
    badge:'宣战',
    title:tr.title||(defNames?`${atkNames} 对 ${defNames} 宣战`:`${atkNames} 宣战加入${sideText(tr.toSide)}`),
    text:tr.summary||(defNames?`${atkNames} 联合向 ${defNames} 正式宣战，多路参战同步投入${sideText(tr.declaration??tr.toSide)}。`:`原中立国 ${atkNames} 同步投入${sideText(tr.toSide)}参战。`),
    side:tr.declaration??tr.toSide,
    countries:[...new Set([...atkIds,...defIds])]
   });
  }else if(kind==='join'){
   byId.set(`auto-tr-${tr.id}`,{
    id:`auto-tr-${tr.id}`,
    time:tr.time,
    duration:EVENT_DISPLAY_SECONDS,
    kind:'war_decl',
    badge:'宣战',
    title:tr.title||`${cName} 宣战加入${sideText(tr.toSide)}`,
    text:tr.summary||`原中立国 ${cName} 投入${sideText(tr.toSide)}参战。`,
    side:tr.toSide,
    countries:[tr.country]
   });
  }else if(kind==='annex'){
   const targetId=tr.targetCountry||tr.settlement?.annex?.to||'';
   const tName=targetId?nameOf(targetId):sideText(tr.toSide);
   byId.set(`auto-tr-${tr.id}`,{
    id:`auto-tr-${tr.id}`,
    time:tr.time,
    duration:EVENT_DISPLAY_SECONDS,
    kind:'annex',
    badge:'直接吞并',
    title:tr.title||`${tName} 直接吞并 ${cName}`,
    text:tr.summary||`${cName} 全境并入 ${tName} 版图，原交界转为内部省界。`,
    side:tr.toSide!=='neutral'?tr.toSide:tr.fromSide,
    countries:targetId?[targetId,tr.country]:[tr.country]
   });
  }else if(kind==='split'&&tr.split){
   const sp=tr.split;
   byId.set(`auto-tr-${tr.id}`,{
    id:`auto-tr-${tr.id}`,
    time:tr.time,
    duration:EVENT_DISPLAY_SECONDS,
    kind:'split',
    badge:'国家分裂',
    title:tr.title||`${cName} 发生分裂：${sp.name} 独立`,
    text:tr.summary||`${sp.name} 自 ${cName} 析出，加入${sideText(sp.side)}。`,
    side:sp.side,
    countries:[tr.country,sp.id]
   });
  }else if(kind==='merge'&&tr.merge){
   const m=tr.merge;
   byId.set(`auto-tr-${tr.id}`,{
    id:`auto-tr-${tr.id}`,
    time:tr.time,
    duration:EVENT_DISPLAY_SECONDS,
    kind:'annex',
    badge:'整体合并',
    title:tr.title||`${m.countries.map(nameOf).join('·')} 合并成立 ${m.name}`,
    text:tr.summary||`${m.countries.length} 国同步合体为统一政治实体 ${m.name}，内部国界消融。`,
    side:m.side,
    countries:[m.id,...m.countries],
    ...(m.rgb?{fillColor:[...m.rgb] as [number,number,number]}:{})
   });
  }else if(tr.toSide==='neutral'){
   const nClaims=tr.settlement?.claims?.length??0;
   byId.set(`auto-tr-${tr.id}`,{
    id:`auto-tr-${tr.id}`,
    time:tr.time,
    duration:EVENT_DISPLAY_SECONDS,
    kind:'treaty',
    badge:tr.settlement?.exitReason==='surrender'?'投降':'停战条约',
    title:tr.title||(tr.settlement?.exitReason?cName+(tr.settlement.exitReason==='surrender'?'投降':'单独媾和'):`${cName} 签署单独停战条约`),
    text:tr.summary||(nClaims?`移交 ${nClaims} 项省县领土后退出战局恢复中立。`:'达成无割地单独停战并恢复中立。'),
    side:tr.fromSide,
    countries:[tr.country]
   });
  }else{
   const nClaims=tr.settlement?.claims?.length??0;
   byId.set(`auto-tr-${tr.id}`,{
    id:`auto-tr-${tr.id}`,
    time:tr.time,
    duration:EVENT_DISPLAY_SECONDS,
    kind:'switch',
    badge:'阵营转换',
    title:tr.title||`${cName} 转投${sideText(tr.toSide)}`,
    text:tr.summary||(nClaims?`移交 ${nClaims} 项省县领土后改旗加入${sideText(tr.toSide)}。`:`脱离原阵营转投${sideText(tr.toSide)}。`),
    side:tr.toSide,
    countries:[tr.country]
   });
  }
 }

 if(input.settlement){
  const s=input.settlement;
  if(s.annex){
   const fromN=nameOf(s.annex.from),toN=nameOf(s.annex.to);
   byId.set('auto-settlement',{
    id:'auto-settlement',
    time:s.time,
    duration:EVENT_DISPLAY_SECONDS,
    kind:'annex',
    badge:'吞并条约',
    title:`${toN} 终局吞并 ${fromN}`,
    text:`停战仲裁确立 ${fromN} 全境并入 ${toN}。`,
    side:'neutral',
    countries:[s.annex.to,s.annex.from]
   });
  }else{
   const p0=nameOf(s.pair[0]),p1=nameOf(s.pair[1]);
   const nClaims=s.claims.length;
   byId.set('auto-settlement',{
    id:'auto-settlement',
    time:s.time,
    duration:EVENT_DISPLAY_SECONDS,
    kind:'treaty',
    badge:s.exitReason==='surrender'?'投降':'和平条约',
    title:s.subject&&s.exitReason?nameOf(s.subject)+(s.exitReason==='surrender'?'投降':'单独媾和'):`${p0} · ${p1} 签署和平条约`,
    text:nClaims?`依据战线稳控仲裁裁定 ${nClaims} 项省县新国界生效。`:'双方停火维持原国界并结束战事。',
    side:'neutral',
    countries:[...s.pair]
   });
  }
 }

 for(const e of explicit){
  const prev=byId.get(e.id);
  byId.set(e.id,{
   ...e,
   ...(prev?.fillColor&&!e.fillColor?{fillColor:prev.fillColor}:{}),
   duration:eventDuration(e)
  });
 }

 return [...byId.values()].sort((a,b)=>a.time!==b.time?a.time-b.time:a.id.localeCompare(b.id));
}

export interface CollectUnifiedEventsInput {
 situations?:readonly BattleSituationEntry[];
 chronicles?:readonly BattleChronicleEvent[];
 orders?:readonly BattleOrderEntry[];
 anchorForCountry?:(id:string)=>Point|undefined;
 fallbackPoint?:Point;
}

/** Merges frontline situations and diplomatic chronicles into one unified on-map event stream. */
export function collectUnifiedBattleEvents(input:CollectUnifiedEventsInput):UnifiedBattleEvent[]{
 const orderKindById=new Map<string,BattleOrderKind>();
 for(const o of input.orders||[])if(o.id)orderKindById.set(o.id,o.kind);
 const byId=new Map<string,UnifiedBattleEvent>();

 for(const sit of input.situations||[]){
  const display=resolveEventDisplayText(sit);
  if(!display.title)continue;
  const orderKind=sit.orderId?orderKindById.get(sit.orderId):undefined;
  const marker=resolveEventMarkerKind(sit,{orderKind});
  const point=sit.point??(sit.countries?.[0]?input.anchorForCountry?.(sit.countries[0]):undefined)??input.fallbackPoint;
  byId.set(sit.id,{
   id:sit.id,
   time:sit.time,
   duration:SITUATION_DISPLAY_SECONDS,
   source:'front',
   title:display.title,
   ...(display.subtext?{subtext:display.subtext}:{}),
   marker,
   side:sit.side??'neutral',
   ...(point?{point}:{}),
   ...(sit.to?{to:sit.to}:{}),
   ...(sit.countries?.length?{countries:sit.countries}:{}),
   ...(sit.scale!==undefined?{scale:sit.scale}:{}),
   ...(sit.angle!==undefined?{angle:sit.angle}:{}),
   ...(sit.curvature!==undefined?{curvature:sit.curvature}:{}),
   ...(sit.orderId?{orderId:sit.orderId}:{})
  });
 }

 for(const ev of input.chronicles||[]){
  const display=resolveEventDisplayText(ev);
  if(!display.title)continue;
  const marker=resolveEventMarkerKind(ev);
  let point=ev.point;
  let to=ev.to;
  let origins=ev.origins;
  let targets=ev.targets;
  if(!point&&ev.countries?.length&&input.anchorForCountry){
   if(marker==='war_decl'&&ev.countries.length>=2){
    const pts=ev.countries.map(c=>input.anchorForCountry!(c)).filter((p):p is Point=>Boolean(p));
    if(pts.length>=2){
     const placed=declarationMarkerPlacement(pts.slice(0,1),pts.slice(1));
     point=placed.point;
     to=to??placed.to;
     origins=origins??placed.origins;
     targets=targets??placed.targets;
    }else if(pts.length===1)point=pts[0];
   }else{
    for(const cid of ev.countries){
     const a=input.anchorForCountry(cid);
     if(a){point=a;break;}
    }
   }
  }
  point??=input.fallbackPoint;
  byId.set(ev.id,{
   id:ev.id,
   time:ev.time,
   duration:eventDuration(ev),
   source:'diplomatic',
   kind:ev.kind,
   title:display.title,
   ...(display.subtext?{subtext:display.subtext}:{}),
   marker,
   ...(ev.badge?{badge:ev.badge}:{}),
   side:ev.side??'neutral',
   ...(point?{point}:{}),
   ...(to?{to}:{}),
   ...(origins?.length?{origins}:{}),
   ...(targets?.length?{targets}:{}),
   ...(ev.countries?.length?{countries:ev.countries}:{}),
   ...(ev.scale!==undefined?{scale:ev.scale}:{}),
   ...(ev.fillColor?{fillColor:ev.fillColor}:{}),
   ...(ev.freeze?{freeze:true}:{})
  });
 }

 return [...byId.values()].sort((a,b)=>a.time!==b.time?a.time-b.time:a.id.localeCompare(b.id));
}
