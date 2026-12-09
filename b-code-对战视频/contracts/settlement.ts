import type {Bounds,Point} from '../../b-code-对战宿主/contracts/index.js';

export type FactionSide = 'red' | 'blue' | 'neutral';
export interface WarFactions {
 red:string[];
 blue:string[];
}
export interface AllianceChange {country:string;fromSide:FactionSide;toSide:'red'|'blue'}
/** Lists assign only the named countries. Compute the whole change before touching either side. */
export function allianceChanges(factions:WarFactions,assignments:Partial<WarFactions>):AllianceChange[]{
 const current=new Map<string,FactionSide>([...factions.red.map(id=>[id,'red'] as const),...factions.blue.map(id=>[id,'blue'] as const)]);
 const seen=new Set<string>();
 const changes:AllianceChange[]=[];
 for(const side of ['red','blue'] as const){
  const values=assignments[side];
  if(values===undefined)continue;
  if(!Array.isArray(values))throw Error(side+' 必须为国家 ID 数组');
  for(const value of values){
   if(typeof value!=='string'||!value.trim())throw Error('须提供非空国家 ID');
   const country=value.trim();
   if(seen.has(country))throw Error('国家重复或被同时分到两方：'+country);
   seen.add(country);
   const fromSide=current.get(country)??'neutral';
   if(fromSide!==side)changes.push({country,fromSide,toSide:side});
  }
 }
 if(!seen.size)throw Error('至少指定一个国家的目标阵营');
 return changes;
}
export function applyAllianceChanges(factions:WarFactions,changes:readonly AllianceChange[]):WarFactions{
 const assigned=new Set(changes.map(c=>c.country));
 const result={red:factions.red.filter(id=>!assigned.has(id)),blue:factions.blue.filter(id=>!assigned.has(id))};
 for(const {country,toSide} of changes)result[toSide].push(country);
 return result;
}

export type AdministrativeLevel=1|2;
export interface AreaSelection {point:Point;level:AdministrativeLevel}
export interface ParcelEdit extends AreaSelection {
 to?:string;
 remove?:boolean;
 removeCut?:boolean;
 cut?:{start:Point;end:Point;inside:Point};
}
export interface Claim {
 // Older adm-v1 scripts use these references during replay.
 region?:string;
 parentRegion?:string;
 excludedRegions?:string[];
 point?:Point;
 level?:AdministrativeLevel;
 name?:string;
 geometry?:Point[][][];
 to?:string;
 cut?:{start:Point;end:Point;inside:Point};
}
export interface SettlementGeometryAsset {
 borders:[Point[][][],Point[][][]];
 countryBorders?:Record<string,Point[][][]>;
 shapes?:Record<string,Point[][]>;
 claimGeometries?:Array<Point[][][]|null>;
}
export interface BattleScriptAssetsFile {
 version:1;
 blobs:Record<string,SettlementGeometryAsset>;
}
export interface Settlement {
 time:number;
 pair:[string,string];
 factions?:WarFactions;
 subject?:string;
 exitReason?:'peace'|'surrender';
 claims:Array<Claim & {from:string;to:string}>;
 annex?:{from:string;to:string};
 geometryRef?:string;
 topology?:'adm-v1';
 affectedIds?:string[];
 // Country polygons grouped by side, in projected metres, including interior rings.
 borders:[Point[][][],Point[][][]];
 countryBorders?:Record<string,Point[][][]>;
 sequence?:{
  duration:number;
  ratify:number;
  shapes:Record<string,Point[][]>;
  steps:{at:number;title:string;text:string;marks:{shape:string;kind:'proposal'|'county'|'award'|'line'}[]}[];
 };
}
export type TransitionKind = 'join' | 'switch' | 'annex' | 'split' | 'war_decl' | 'merge' | 'alliance' | 'capital';
export interface SplitEntitySpec {
 id:string;
 name:string;
 parentCountry:string;
 parentCode?:string;
 side:FactionSide;
 regions?:string[];
 direction?:'east'|'west'|'north'|'south';
 divider?:number;
 rgb?:[number,number,number];
 capital?:{name?:string;point:Point};
}
export interface MergeEntitySpec {
 id:string;
 name:string;
 countries:string[];
 side:FactionSide;
 rgb?:[number,number,number];
}
export interface FactionTransition {
 id:string;
 time:number;
 duration:number;
 kind?:TransitionKind;
 country:string;
 targetCountry?:string;
 attackers?:string[];
 defenders?:string[];
 joinedRed?:string[];
 joinedBlue?:string[];
 changes?:AllianceChange[];
 /** Explicit declaration can involve already enlisted countries and leave the grid unchanged. */
 declaration?:'red'|'blue';
 fromSide:FactionSide;
 toSide:FactionSide;
 split?:SplitEntitySpec;
 splitRemain?:SplitEntitySpec;
 capital?:{name?:string;point:Point};
 merge?:MergeEntitySpec;
 title?:string;
 summary?:string;
 settlement?:Settlement;
}
// Older scripts selected the treaty camera and continuation country from the recorded totals.
export function settlementSubject(s:Settlement):string{
 if(s.annex)return s.annex.from;
 if(s.subject)return s.subject;
 const legacy=(s as {spent?:unknown}).spent;
 if(Array.isArray(legacy)&&legacy.length===2&&legacy.every(Number.isFinite))return legacy[0]>=legacy[1]?s.pair[1]:s.pair[0];
 return s.claims[0]?.from??s.pair[1];
}
export const settlementEnd=(s:Settlement)=>s.time+(s.sequence?.duration??3);
export const transitionEnd=(tr:FactionTransition)=>tr.time+tr.duration;
export const changesBattlefield=(tr:FactionTransition)=>tr.kind!=='alliance'||Boolean(tr.changes?.length);
export function statusQuoPreview(time:number,pair:[string,string],factions:WarFactions):Settlement{
 const marks=[{shape:pair[0],kind:'proposal' as const}];
 return {time,pair,factions,claims:[],borders:[[],[]],topology:'adm-v1',affectedIds:[...factions.red,...factions.blue],
  sequence:{duration:3.8,ratify:1.4,shapes:{},steps:[
   {at:0,title:'闪烁定型',text:'目标国家闪烁褪白准备阵营变更。',marks},
   {at:1.4,title:'换边复色',text:'平滑染为新阵营或常态政区颜色。',marks}
  ]}};
}
export interface ArbitrationCommand {
 action:'begin'|'status'|'preview'|'annex'|'confirm'|'cancel'|'counties'|'candidates'|'hit'|'fill_enclaves';
 statusQuoOnly?:boolean;
 frozenRef?:string;
 confirmOnBegin?:boolean;
 localFrontline?:boolean;
 mode?:'terminal'|'switch';
 exitReason?:'surrender'|'peace';
 session?:string;
 edits?:ParcelEdit[];
 editMode?:'replace'|'replace_province'|'add'|'remove';
 editParcel?:ParcelEdit;
 selection?:AreaSelection;
 from?:string;
 to?:string;
 province?:AreaSelection;
 revision?:number;
 since?:number;
 subject?:string;
 fromSide?:'red'|'blue';
 toSide?:FactionSide;
}
export interface ArbitrationCandidate extends AreaSelection {
 name:string;
 sourceCountry?:string;
 from:string;
 point:Point;
 area?:number;
 bounds:[number,number,number,number];
 to?:string;
 cut?:ParcelEdit['cut'];
 occupied?:boolean;
 bordersRecipient?:boolean;
 bordersRecipients?:string[];
 awards?:{to:string;area:number}[];
}
export function inSettlementTheater(candidate:ArbitrationCandidate,theater?:Bounds|null){
 if(!theater||candidate.occupied||candidate.awards?.length)return true;
 const [x,y]=candidate.point;
 const [left,bottom,right,top]=candidate.bounds??[x,y,x,y];
 return left<=theater[2]&&right>=theater[0]&&bottom<=theater[3]&&top>=theater[1];
}

export interface ArbitrationCountyListResult {
 province:ArbitrationCandidate;
 counties:ArbitrationCandidate[];
}
export interface ArbitrationState {
 session:string;
 revision:number;
 deferredCandidates?:boolean;
 mode?:'terminal'|'switch';
 exitReason?:'surrender'|'peace';
 phase:'draft'|'confirmed'|'cancelled';
 time:number;
 pair:[string,string];
 factions?:WarFactions;
 subject?:string;
 fromSide?:'red'|'blue';
 toSide?:FactionSide;
 recipients?:string[];
 candidates:ArbitrationCandidate[];
 preview:Settlement;
}
export type DraftCloseReceipt=Pick<ArbitrationState,'session'|'revision'>&{phase:'confirmed'|'cancelled'};
/** A checked finish does not change the preview. Both endpoints already have the same revision. */
export function closedDraft(draft:ArbitrationState,receipt:DraftCloseReceipt):ArbitrationState{
 if(draft.phase!=='draft'||draft.session!==receipt.session||receipt.revision!==draft.revision+1||
    (receipt.phase!=='confirmed'&&receipt.phase!=='cancelled'))throw Error('草案已更新，请重新查看');
 return {...draft,...receipt,...(receipt.phase==='cancelled'?{candidates:[],preview:{time:draft.time,pair:draft.pair,claims:[],borders:[[],[]] as Settlement['borders']}}:{})};
}
export function finishedTreaty(s:ArbitrationState):Settlement{
 return s.exitReason?{...s.preview,subject:s.subject,exitReason:s.exitReason}:s.preview;
}
export function finishedFactionTransition(s:ArbitrationState,name:(id:string)=>string):FactionTransition|undefined{
 if(s.mode!=='switch'||!s.subject||!s.fromSide||!s.toSide)return;
 return {id:s.session,time:s.time,duration:s.preview.sequence?.duration??(s.preview.claims.length?6:2),
  ...(s.exitReason?{title:name(s.subject)+(s.exitReason==='surrender'?'投降':'单独媾和')}:{}),
  country:s.subject,fromSide:s.fromSide,toSide:s.toSide,settlement:{...finishedTreaty(s),time:s.time}};
}
function validPolygons(polys:unknown,point:(p:unknown)=>boolean){
 return Array.isArray(polys)&&polys.every(poly=>Array.isArray(poly)&&poly.length&&poly.every(r=>Array.isArray(r)&&r.length>=4&&r.every(point)));
}
export function claimMarks(claims:Settlement['claims'],group:'awards'|'claims'){
 const shapes=claims.flatMap(c=>c.region?[c.region]:[]);
 const awards=shapes.map(shape=>({shape,kind:'award' as const}));
 return group==='awards'?awards:[...shapes.map(shape=>({shape,kind:'county' as const})),...awards];
}
export function directAnnexSequence(from:string,to:string):NonNullable<Settlement['sequence']>{
 const marks=[{shape:from,kind:'award' as const}];
 return {duration:2,ratify:1.4,shapes:{},steps:[
  {at:0,title:'吞并宣告',text:`${from} 全境并入 ${to} 版图。`,marks},
  {at:1.4,title:'版图合并',text:'原国界转省界并复色统一。',marks}
 ]};
}
export function mergeCountriesSequence(countries:string[],newId:string,newName:string):NonNullable<Settlement['sequence']>{
 const srcMarks=countries.map(shape=>({shape,kind:'award' as const}));
 const dstMarks=[{shape:newId,kind:'award' as const}];
 return {duration:2.6,ratify:1.6,shapes:{},steps:[
  {at:0,title:'整体合并宣告',text:`${countries.join('、')} 同步合并为 ${newName}。`,marks:[...srcMarks,...dstMarks]},
  {at:1.6,title:'统一版图确立',text:`${newName} 正式成立，内部国界消融。`,marks:dstMarks}
 ]};
}
export function readSettlement(value:unknown,assets?:Record<string,SettlementGeometryAsset>,requireAssets=false,allowEmptyFactions=false):Settlement {
 let s=value as Settlement;
 const point=(p:unknown)=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite);
 if(!s||!Number.isFinite(s.time)||s.time<0||!Array.isArray(s.pair)||s.pair.length!==2||s.pair[0]===s.pair[1]||
    !Array.isArray(s.claims))throw Error('无效的停战仲裁记录');
 if(s.exitReason!==undefined&&(!['peace','surrender'].includes(s.exitReason)||typeof s.subject!=='string'||!s.subject.trim()))throw Error('无效的停战原因或退场国');
 const hasRef=typeof s.geometryRef==='string'&&Boolean(s.geometryRef.trim());
 const semantic=s.topology==='adm-v1';
 if(s.topology!==undefined&&!semantic)throw Error('未知的行政拓扑版本');
 if(semantic&&(hasRef||!Array.isArray(s.affectedIds)||s.affectedIds.some(id=>typeof id!=='string'||!id.trim())||
    s.claims.some(c=>!c||typeof c.from!=='string'||!c.from||typeof c.to!=='string'||!c.to||c.from===c.to||
      !c.region||!/^(?:[A-Z]{3}-[12]-[1-9]\d*(?:@.+)?|ring:-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?)$/.test(c.region)||
      c.parentRegion!==undefined&&!/^[A-Z]{3}-[12]-[1-9]\d*(?:@.+)?$/.test(c.parentRegion)||
      c.excludedRegions!==undefined&&(!Array.isArray(c.excludedRegions)||c.excludedRegions.some(id=>typeof id!=='string'||!/^[A-Z]{3}-[12]-[1-9]\d*(?:@.+)?$/.test(id)))||
      c.cut&&(!point(c.cut.start)||!point(c.cut.end)||!point(c.cut.inside)))||
    s.annex&&(!s.annex.from||!s.annex.to||s.annex.from===s.annex.to||s.claims.length)))throw Error('无效的行政归属操作');
 const asset=hasRef&&assets&&Object.hasOwn(assets,s.geometryRef!)?assets[s.geometryRef!]:undefined;
 if(requireAssets&&hasRef&&!asset&&s.borders===undefined)throw Error('Missing settlement geometry asset: '+s.geometryRef);
 if(asset){
  const geometries=asset.claimGeometries;
  if(geometries&&(!Array.isArray(geometries)||geometries.length!==s.claims.length))
   throw Error('割让几何与记录不匹配');
  s={
   ...s,
   borders:asset.borders,
   ...(geometries?{claims:s.claims.map((claim,index)=>{
    const geometry=geometries[index];
    return geometry?{...claim,geometry}:claim;
   })}:{}),
   ...(asset.countryBorders?{countryBorders:asset.countryBorders}:{}),
   ...(s.sequence&&asset.shapes?{sequence:{...s.sequence,shapes:asset.shapes}}:{})
  };
 }
 if(!semantic&&s.claims.some(c=>!c||!c.region&&(
    typeof c.from!=='string'||!c.from||typeof c.to!=='string'||!c.to||c.from===c.to||
    (c.level!==1&&c.level!==2)||!point(c.point)||typeof c.name!=='string'||
    (c.geometry!==undefined||!hasRef||Boolean(asset)||requireAssets)&&
     (!c.geometry?.length||!validPolygons(c.geometry,point))||
    c.cut&&(c.level!==2||!point(c.cut.start)||!point(c.cut.end)||!point(c.cut.inside)))))
  throw Error('无效的空间割让记录');
 if(!semantic&&!hasRef||asset){
  if(!Array.isArray(s.borders)||s.borders.length!==2||!s.borders.every(polys=>validPolygons(polys,point)))throw Error('无效的停战仲裁记录');
 }else if(s.borders!==undefined){
  if(!Array.isArray(s.borders)||s.borders.length!==2||!s.borders.every(polys=>validPolygons(polys,point)))throw Error('无效的停战仲裁记录');
 }else{
  s={...s,borders:[[],[]]};
 }
 if(s.factions){
  if(!Array.isArray(s.factions.red)||!Array.isArray(s.factions.blue)||(!allowEmptyFactions&&!s.factions.red.length&&!s.factions.blue.length))throw Error('无效的阵营分组');
 }
 if(s.countryBorders){
  if(typeof s.countryBorders!=='object'||!Object.values(s.countryBorders).every(polys=>validPolygons(polys,point)))throw Error('无效的国家境界几何');
 }
 if(s.sequence){
  if(semantic&&'preset' in s.sequence){
   if(s.sequence.preset!=='direct-annex'||!s.annex||Object.keys(s.sequence).length!==1)throw Error('无效的停战演示预设');
   const seq=directAnnexSequence(s.annex.from,s.annex.to);
   // Mark coordinates will be supplied by the atlas, after parsing.
   return readSettlement({...s,sequence:{duration:seq.duration,ratify:seq.ratify,steps:seq.steps}},assets,requireAssets,allowEmptyFactions);
  }
  if(semantic&&Array.isArray(s.sequence.steps)){
   s={...s,sequence:{...s.sequence,steps:s.sequence.steps.map(step=>{
    const group:unknown=step.marks;
    return (group==='awards'||group==='claims')&&!s.claims.some(c=>c.cut)?{...step,marks:claimMarks(s.claims,group)}:step;
   })}};
  }
  const {duration,ratify,shapes,steps}=s.sequence!;
  const needShapes=!semantic&&!hasRef||Boolean(asset);
  if(!Number.isFinite(duration)||duration<=0||!Number.isFinite(ratify)||ratify<0||ratify>duration||
   (needShapes&&(!shapes||!Object.values(shapes).every(paths=>Array.isArray(paths)&&paths.every(path=>Array.isArray(path)&&path.length>=2&&path.every(point)))))||
   (!needShapes&&shapes!==undefined&&!Object.values(shapes).every(paths=>Array.isArray(paths)&&paths.every(path=>Array.isArray(path)&&path.length>=2&&path.every(point))))||
   !Array.isArray(steps)||!steps.length||steps[0].at!==0||!steps.every((step,i)=>Number.isFinite(step.at)&&step.at<duration&&
    (!i||step.at>steps[i-1].at)&&typeof step.title==='string'&&typeof step.text==='string'&&Array.isArray(step.marks)&&
    step.marks.every(mark=>(shapes?Object.hasOwn(shapes,mark.shape):typeof mark.shape==='string'&&Boolean(mark.shape))&&['proposal','county','award','line'].includes(mark.kind))))throw Error('无效的割地演示时间轴');
 }
 return s;
}
export function readTransition(value:unknown,assets?:Record<string,SettlementGeometryAsset>,requireAssets=false):FactionTransition {
 const t=value as FactionTransition;
 const sides=['red','blue','neutral'];
 const kind:TransitionKind=t?.kind??(t?.fromSide==='neutral'?'join':'switch');
 const validKinds:TransitionKind[]=['join','switch','annex','split','war_decl','merge','alliance','capital'];
 const strList=(a:unknown)=>a===undefined||(Array.isArray(a)&&a.every(v=>typeof v==='string'&&Boolean(v.trim())));
 if(!t||typeof t.id!=='string'||!t.id.trim()||!Number.isFinite(t.time)||t.time<0||!Number.isFinite(t.duration)||t.duration<=0||
    typeof t.country!=='string'||!t.country.trim()||!sides.includes(t.fromSide)||!sides.includes(t.toSide)||!validKinds.includes(kind)||
    !strList(t.attackers)||!strList(t.defenders)||!strList(t.joinedRed)||!strList(t.joinedBlue)){
  throw Error('无效的战时阵营转换记录');
 }
 if((kind==='join'||kind==='switch')&&t.fromSide===t.toSide){
  throw Error('阵营转换的目标阵营不能与原阵营相同');
 }
 if(kind==='alliance'){
  const changes=t.changes;
  if(t.declaration!==undefined&&((t.declaration!=='red'&&t.declaration!=='blue')||!t.attackers?.length||!t.defenders?.length||
    new Set([...t.attackers,...t.defenders]).size!==t.attackers.length+t.defenders.length))throw Error('显式宣战必须指定发起阵营和互不重复的双方国家');
  if(!Array.isArray(changes)||(!changes.length&&!t.declaration)||changes.some(c=>!c||typeof c.country!=='string'||!c.country.trim()||
    !sides.includes(c.fromSide)||(c.toSide!=='red'&&c.toSide!=='blue')||c.fromSide===c.toSide)||
    new Set(changes.map(c=>c.country)).size!==changes.length||
    (changes.length>0&&(changes[0].country!==t.country||changes[0].fromSide!==t.fromSide||changes[0].toSide!==t.toSide)))throw Error('联盟变更必须记录各国不同的原阵营和目标阵营，每国只出现一次');
 }
 if(kind==='war_decl'){
  if((t.toSide!=='red'&&t.toSide!=='blue')||(t.attackers&&!t.attackers.length)||(t.defenders&&!t.defenders.length)){
   throw Error('多国宣战记录必须指定有效的宣战阵营与参战国');
  }
 }
 if(kind==='annex'&&(!t.targetCountry||typeof t.targetCountry!=='string'||!t.targetCountry.trim()||t.targetCountry===t.country)){
  throw Error('直接吞并必须指定合法的接收国 targetCountry');
 }
 if(kind==='split'){
  const sp=t.split;
  if(!sp||typeof sp.id!=='string'||!sp.id.trim()||typeof sp.name!=='string'||!sp.name.trim()||
     typeof sp.parentCountry!=='string'||!sp.parentCountry.trim()||!sides.includes(sp.side)){
   throw Error('国家分裂必须指定合法的分裂政权定义 split');
  }
  if(sp.capital!==undefined){
   if(!sp.capital||typeof sp.capital!=='object'||!Array.isArray(sp.capital.point)||sp.capital.point.length!==2||!sp.capital.point.every(Number.isFinite)||(sp.capital.name!==undefined&&typeof sp.capital.name!=='string')){
    throw Error('国家分裂临时首都 capital 格式无效');
   }
  }
  if(t.splitRemain!==undefined){
   const sr=t.splitRemain;
   if(!sr||typeof sr.id!=='string'||!sr.id.trim()||typeof sr.name!=='string'||!sr.name.trim()||
      typeof sr.parentCountry!=='string'||!sr.parentCountry.trim()||!sides.includes(sr.side)){
    throw Error('国家分裂留存政权 splitRemain 格式无效');
   }
   if(sr.capital!==undefined&&(!sr.capital||typeof sr.capital!=='object'||!Array.isArray(sr.capital.point)||sr.capital.point.length!==2||!sr.capital.point.every(Number.isFinite)||(sr.capital.name!==undefined&&typeof sr.capital.name!=='string'))){
    throw Error('国家分裂留存政权首都 capital 格式无效');
   }
  }
 }
 if(kind==='capital'){
  const cap=t.capital;
  if(!cap||typeof cap!=='object'||!Array.isArray(cap.point)||cap.point.length!==2||!cap.point.every(Number.isFinite)||(cap.name!==undefined&&typeof cap.name!=='string')){
   throw Error('重定都必须指定合法的首都坐标 capital');
  }
 }
 if(kind==='merge'){
  const mg=t.merge;
  const uniq=Array.isArray(mg?.countries)?[...new Set(mg.countries.map(c=>typeof c==='string'?c.trim():'').filter(Boolean))]:[];
  const validRgb=mg?.rgb===undefined||(Array.isArray(mg.rgb)&&mg.rgb.length===3&&mg.rgb.every(Number.isFinite));
  if(!mg||typeof mg.id!=='string'||!mg.id.trim()||typeof mg.name!=='string'||!mg.name.trim()||
     uniq.length<2||uniq.includes(mg.id)||!sides.includes(mg.side)||!validRgb){
   throw Error('国家整体合并必须指定至少两个源国家与合法的新实体 merge');
  }
 }
 const allowEmptyFactions=t.kind==='split'||t.kind==='merge'||t.kind==='annex';
 if(t.settlement!==undefined)t.settlement=readSettlement(t.settlement,assets,requireAssets,allowEmptyFactions);
 return t;
}
