import {createHash,randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir,readFile,rename,rm,stat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {gzip,gunzip} from 'node:zlib';
import type {BattleOrderEntry,BattleScript} from '../contracts/battle-script.js';
import {accumulateSettlementBorders,eventDuration,semanticSettlement} from '../contracts/battle-script.js';
import type {Settlement} from '../contracts/settlement.js';
import {restoreKnownStatusQuo} from './director-territories.js';

export interface DirectorCheckpointEntry {
 id:string;
 baseKey:string;
 prefixHash:string;
 cameraHash:string;
 directorGrid?:boolean;
 gridHash?:string;
 anchor?:{file:string;sources:string[];bytes:number};
 epochIndex:number;
 epochGridVersion?:number;
 time:number;
 file:string;
 bytes:number;
 compression?:'gzip';
 createdAt:number;
}

interface CheckpointIndexFile {
 version:1;
 entries:DirectorCheckpointEntry[];
}

const MAX_CHECKPOINT_ENTRIES=48;
const MAX_CHECKPOINT_BYTES=768*1024*1024;
const EPOCH_GRID_VERSION=16;
function compatibleGrid(entry:DirectorCheckpointEntry){
 // Spatial control checkpoints preserve classifications and timer order.
 return entry.epochGridVersion===EPOCH_GRID_VERSION;
}

function sha256Hex(data:string|Buffer,len=24):string{
 return createHash('sha256').update(data).digest('hex').slice(0,len);
}

function roundTime(t:number):number{
 return Number.isInteger(t)?t:Number(t.toFixed(2));
}

function round2(n:number):number{
 return Number(n.toFixed(2));
}

function roundPt(p:[number,number]):[number,number]{
 return [Math.round(p[0]),Math.round(p[1])];
}

function summarizeOrderForHash(o:BattleOrderEntry,batchTimes:Set<number>){
 const isPointOrder=o.kind==='pressure'||o.kind==='encircle';
 const isBatchPressure=isPointOrder&&o.kind==='pressure'&&batchTimes.has(roundTime(o.time))
  &&Boolean(o.id&&o.point&&o.side&&!o.target&&!o.actor&&!o.caption&&o.sectorMetres===undefined&&!o.cityPush);
 return{
  ...(isPointOrder?{id:o.id}:{id:null}),
  time:roundTime(o.time),
  kind:o.kind,
  ...(o.actor?{actor:o.actor}:{}),
  ...(o.side?{side:o.side}:{}),
  ...(o.point?{point:isBatchPressure?o.point:roundPt(o.point)}:{}),
  ...(o.target?{target:roundPt(o.target)}:{}),
  ...(o.from?{from:roundPt(o.from)}:{}),
  ...(o.to?{to:roundPt(o.to)}:{}),
  ...(o.origins?{origins:o.origins.map(roundPt)}:{}),
  ...(o.vectors?{vectors:o.vectors.map(v=>({from:roundPt(v.from),to:roundPt(v.to)}))}:{}),
  ...(o.targetPolyline?{targetPolyline:o.targetPolyline.map(roundPt)}:{}),
  ...(o.launchPolyline?{launchPolyline:o.launchPolyline.map(roundPt)}:{}),
  ...(o.path?{path:o.path.map(roundPt)}:{}),
  ...(isPointOrder?{pressure:o.pressure!==undefined?Math.max(0,Math.min(100,o.pressure)):(o.kind==='encircle'?75:50)}:{}),
  ...(o.kind==='pressure'&&o.cityPush?{cityPush:true}:{}),
  ...(o.cityAttackLayout?{cityAttackLayout:roundPt(o.cityAttackLayout)}:{}),
  ...(o.duration!==undefined?{duration:roundTime(o.duration)}:{}),
  ...(o.sectorMetres!==undefined?{sectorMetres:Math.round(o.sectorMetres)}:{}),
  ...(!isPointOrder&&o.pressureGroundMetresPerSecond!==undefined?{pressureGroundMetresPerSecond:Math.round(o.pressureGroundMetresPerSecond)}:{}),
  ...(o.caption?{caption:o.caption}:{})
 };
}

function summarizeSettlementForHash(s?:Settlement){
 if(!s)return null;
 if(s.topology)return semanticSettlement(s);
 return{
  time:s.time,
  pair:s.pair,
  factions:s.factions??null,
  annex:s.annex??null,
  claims:s.claims.map(c=>({region:c.region,point:c.point,level:c.level,geometry:c.geometry,from:c.from,to:c.to,cut:c.cut??null})),
  borderCounts:s.borders.map(b=>b.length),
  countryBorderKeys:s.countryBorders?Object.keys(s.countryBorders).sort():[]
 };
}

export function computeScriptBaseKey(script:BattleScript):string{
 const f=script.meta.factions;
 const factions=f&&(f.red.length||f.blue.length)?f:null;
 return sha256Hex(JSON.stringify({
  pair:script.meta.pair??null,
  factions,
  scenario:script.meta.scenario??null,
  ...(script.meta.landscapeModel?{landscapeModel:script.meta.landscapeModel}:{}),
  thermalDamping:2,
  ...(script.meta.trafficRevision?{trafficRevision:script.meta.trafficRevision,trafficResistanceModel:2}:{}),
  seed:script.meta.seed,
  initialDynamics:{
   fieldStrength:round2(script.initialDynamics.fieldStrength),
   temperature:round2(script.initialDynamics.temperature),
   ...(script.initialDynamics.surgeKm!==undefined?{surgeKm:script.initialDynamics.surgeKm}:{}),
   ...(script.initialDynamics.temperatureMin!==undefined?{temperatureMin:round2(script.initialDynamics.temperatureMin)}:{})
  }
 }),16);
}

export function computeScriptPrefixHash(script:BattleScript,upToTime:number):string{
 const baseKey=computeScriptBaseKey(script);
 const eps=1e-6;
 const transitions=(script.transitions??[])
  .filter(tr=>tr.time<=upToTime+eps)
  .map(tr=>({
   id:tr.id,
   time:tr.time,
   duration:tr.duration,
   kind:tr.kind??null,
   country:tr.country,
   targetCountry:tr.targetCountry??null,
   fromSide:tr.fromSide,
   toSide:tr.toSide,
   changes:tr.changes??null,
   attackers:tr.attackers??null,
   defenders:tr.defenders??null,
   joinedRed:tr.joinedRed??null,
   joinedBlue:tr.joinedBlue??null,
   declaration:tr.declaration??null,
   split:tr.split??null,
   merge:tr.merge??null,
   settlement:summarizeSettlementForHash(tr.settlement)
  }));
 const compact=Boolean(script.settlement?.topology||script.transitions?.some(t=>t.settlement?.topology));
 const ordersInRange=script.orders.filter(o=>o.time<=upToTime+eps);
 const batchTimes=new Set<number>();
 if(compact){
  const counts=new Map<number,number>();
  for(const o of ordersInRange){
   if(o.kind==='pressure'&&o.id&&o.point&&o.side&&!o.target&&!o.actor&&!o.caption&&o.sectorMetres===undefined&&!o.cityPush){
    const rt=roundTime(o.time);
    counts.set(rt,(counts.get(rt)??0)+1);
   }
  }
  for(const [rt,n]of counts)if(n>=2)batchTimes.add(rt);
 }
 const orders=ordersInRange.map(o=>summarizeOrderForHash(o,batchTimes));
 const dynamicsChanges=script.dynamicsChanges
  .filter(d=>d.time<=upToTime+eps)
  .filter(d=>d.fieldStrength!==undefined||d.temperature!==undefined||d.surgeKm!==undefined||d.temperatureMin!==undefined)
  .map(d=>({
   time:roundTime(d.time),
   ...(d.fieldStrength!==undefined?{fieldStrength:round2(d.fieldStrength)}:{}),
   ...(d.temperature!==undefined?{temperature:round2(d.temperature)}:{}),
   ...(d.surgeKm!==undefined?{surgeKm:d.surgeKm}:{}),
   ...(d.temperatureMin!==undefined?{temperatureMin:round2(d.temperatureMin)}:{})
  }));
 const freezes=script.chronicles?.filter(e=>e.freeze&&e.time<=upToTime+eps)
  .map(e=>[roundTime(e.time),roundTime(eventDuration(e))]);
 const peace=script.settlement;
 // Signing without awards at the captured tick changes the map timeline, not the solver state.
 const settlement=peace&&peace.time<=upToTime+eps&&(peace.annex||peace.claims.length||upToTime>peace.time+eps)
  ?summarizeSettlementForHash(peace):null;
 return sha256Hex(JSON.stringify({baseKey,transitions,orders,dynamicsChanges,settlement,...(freezes?.length?{freezes}:{})}),24);
}

function computeGridHash(script:BattleScript,time:number){
 const hash=createHash('sha256');
 for(const {settlement,...tr} of script.transitions??[]){
  if(tr.time>time+1e-6)continue;
  hash.update(JSON.stringify(tr));
  if(settlement&&!settlement.topology)hash.update(JSON.stringify([settlement.countryBorders,settlement.borders]));
 }
 return hash.digest('hex');
}

export function computeScriptCameraHash(script:BattleScript,upToTime:number):string{
 const cams=script.cameras.filter(c=>c.time<=upToTime+1e-6);
 return sha256Hex(JSON.stringify(cams.map(c=>({
  time:roundTime(c.time),
  mode:c.mode,
  ...(c.center?{center:roundPt(c.center)}:{}),
  ...(c.scale!==undefined?{scale:round2(c.scale)}:{})
 }))),16);
}

const compress=promisify(gzip),decompress=promisify(gunzip);

// Completed treaties contribute only their latest ownership. Keep event metadata for the
// clock and chronicles, and preserve the active transition and all future animation geometry.
export function compactResumeScript(script:BattleScript,time:number):BattleScript{
 const sorted=[...script.transitions??[]].sort((a,b)=>a.time-b.time||a.id.localeCompare(b.id));
 const completed=sorted.filter(tr=>tr.settlement&&tr.time+tr.duration<=time+1e-6);
 const latest=completed.at(-1);
 if(!latest)return script;
 const borders:NonNullable<Settlement['countryBorders']>={};
 for(const tr of completed)accumulateSettlementBorders(borders,tr.settlement);
 const finished=new Set(completed);
 const compact:BattleScript={...script,transitions:sorted.map(tr=>{
  if(!finished.has(tr))return tr;
  const s=tr.settlement!;
  return {...tr,settlement:{...s,borders:[[],[]],countryBorders:tr===latest?borders:{},
   sequence:s.sequence?{...s.sequence,shapes:{}}:undefined}};
 })};
 const settlement=compact.settlement;
 if(settlement&&restoreKnownStatusQuo({...compact,settlement:{...settlement}})){
  compact.settlement={...settlement,borders:[[],[]],countryBorders:undefined,
   sequence:settlement.sequence&&{...settlement.sequence,shapes:{}}};
 }
 return compact;
}

export async function resumeSourceStamp(path:string){
 const identity=async(file:string)=>{
  try{
   const s=await stat(file,{bigint:true});
   return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/');
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
 };
 const [script,assets]=await Promise.all([identity(path),identity(path+'.assets.json')]);
 return script?JSON.stringify([resolve(path),script,assets]):null;
}

export class DirectorCheckpointStore {
 readonly dir:string;
 private indexPath:string;
 constructor(draftDirectory:string){
  this.dir=join(draftDirectory,'checkpoints');
  this.indexPath=join(this.dir,'index.json');
 }

 private async readIndex():Promise<CheckpointIndexFile>{
  try{
   if(!existsSync(this.indexPath))return{version:1,entries:[]};
   const parsed=JSON.parse(await readFile(this.indexPath,'utf8')) as CheckpointIndexFile;
   if(parsed?.version===1&&Array.isArray(parsed.entries))return parsed;
  }catch{}
  return{version:1,entries:[]};
 }

 private async writeIndex(index:CheckpointIndexFile){
  await mkdir(this.dir,{recursive:true});
  const tmp=this.indexPath+'.tmp';
  await writeFile(tmp,JSON.stringify(index,null,2),'utf8');
  await rename(tmp,this.indexPath);
 }

 private async readPayload(entry:DirectorCheckpointEntry){
  const data=await readFile(join(this.dir,entry.file));
  if(data.length!==entry.bytes)throw Error('Incomplete director checkpoint');
  return entry.compression==='gzip'?decompress(data):data;
 }

 async save(script:BattleScript,epochIndex:number,time:number,payload:Buffer,directorGrid=false):Promise<DirectorCheckpointEntry>{
  await mkdir(this.dir,{recursive:true});
  const baseKey=computeScriptBaseKey(script);
  const prefixHash=computeScriptPrefixHash(script,time);
  const cameraHash=computeScriptCameraHash(script,time);
  const index=await this.readIndex();

  const gridHash=directorGrid?computeGridHash(script,time):undefined;
  const existingIdx=index.entries.findIndex(e=>e.baseKey===baseKey&&e.prefixHash===prefixHash&&e.epochIndex===epochIndex&&Math.abs(e.time-time)<1e-4);
  const replaced=index.entries[existingIdx];
  if(existingIdx>=0){
   const prev=index.entries[existingIdx];
   if(compatibleGrid(prev)&&existsSync(join(this.dir,prev.file))&&prev.cameraHash===cameraHash&&(!directorGrid||prev.gridHash===gridHash)){
    prev.createdAt=Date.now();
    prev.cameraHash=cameraHash;
    await this.writeIndex(index);
    return prev;
   }
   index.entries.splice(existingIdx,1);
  }

  const id=`ep${epochIndex}-t${Math.round(time*10)}-${randomUUID().slice(0,8)}`;
  const file=`${id}.ckpt.gz`;
  const abs=join(this.dir,file);
  const tmp=abs+'.tmp';
  const packed=await compress(payload,{level:1});
  await writeFile(tmp,packed);
  await rename(tmp,abs);

  const entry:DirectorCheckpointEntry={
   id,
   baseKey,
   prefixHash,
   ...(directorGrid?{directorGrid,gridHash}:{}),
   cameraHash,
   epochIndex,
   epochGridVersion:EPOCH_GRID_VERSION,
   time,
   file,
   bytes:packed.byteLength,
   compression:'gzip',
   createdAt:Date.now()
  };
  index.entries.push(entry);

  // Enforce LRU cap by entry count and total disk bytes.
  index.entries.sort((a,b)=>b.createdAt-a.createdAt);
  let totalBytes=0;
  const kept:DirectorCheckpointEntry[]=[];
  // Keep recently used epochs and their entry points before filling the rest of the cache.
  const firstByEpoch=new Map<string,DirectorCheckpointEntry>();
  const lastByEpoch=new Map<string,DirectorCheckpointEntry>();
  for(const item of index.entries){
   const key=item.baseKey+'/'+item.epochIndex;
   if(!firstByEpoch.has(key))firstByEpoch.set(key,item);
   const earliest=lastByEpoch.get(key);
   if(!earliest||item.time<earliest.time)lastByEpoch.set(key,item);
  }
  const preferred=new Set([...firstByEpoch.values(),...lastByEpoch.values()]);
  for(const item of [...preferred,...index.entries.filter(item=>!preferred.has(item))]){
   if(kept.length<MAX_CHECKPOINT_ENTRIES&&totalBytes+item.bytes+(item.anchor?.bytes??0)<=MAX_CHECKPOINT_BYTES){
    kept.push(item);
    totalBytes+=item.bytes+(item.anchor?.bytes??0);
   }else{
    if(item.anchor)await rm(join(this.dir,item.anchor.file),{force:true}).catch(()=>{});
    await rm(join(this.dir,item.file),{force:true}).catch(()=>{});
   }
  }
  index.entries=kept.sort((a,b)=>b.createdAt-a.createdAt);
  await this.writeIndex(index);
  if(replaced){
   await rm(join(this.dir,replaced.file),{force:true});
   if(replaced.anchor)await rm(join(this.dir,replaced.anchor.file),{force:true});
  }
  return entry;
 }

 async bindAnchor(entry:DirectorCheckpointEntry,script:BattleScript,path:string,origin?:string){
  const stamp=()=>Promise.all((origin&&origin!==path?[path,origin]:[path]).map(resumeSourceStamp));
  const sources=(await stamp()).filter((v):v is string=>v!==null);
  if(!sources.length)return;
  const index=await this.readIndex(),item=index.entries.find(row=>row.id===entry.id);
  if(!item?.directorGrid||sources.every(value=>item.anchor?.sources?.includes(value)))return;
  if(computeScriptPrefixHash(script,item.time)!==item.prefixHash||computeScriptCameraHash(script,item.time)!==item.cameraHash||computeGridHash(script,item.time)!==item.gridHash)return;
  const buf=await compress(JSON.stringify(compactResumeScript(script,entry.time)),{level:1});
  if(item.bytes+buf.length>MAX_CHECKPOINT_BYTES||JSON.stringify(await stamp())!==JSON.stringify(sources))return;
  const file=item.id+'-'+randomUUID().slice(0,8)+'.resume.gz';
  const previous=item.anchor;
  await writeFile(join(this.dir,file),buf,{flag:'wx'});
  item.anchor={sources,file,bytes:buf.length};
  let total=index.entries.reduce((n,row)=>n+row.bytes+(row.anchor?.bytes??0),0);
  const evicted:DirectorCheckpointEntry[]=[];
  for(const row of [...index.entries].reverse()){
   if(total<=MAX_CHECKPOINT_BYTES)break;
   if(row===item)continue;
   total-=row.bytes+(row.anchor?.bytes??0);
   evicted.push(row);
  }
  index.entries=index.entries.filter(row=>!evicted.includes(row));
  await this.writeIndex(index);
  for(const row of evicted){
   await rm(join(this.dir,row.file),{force:true});
   if(row.anchor)await rm(join(this.dir,row.anchor.file),{force:true});
  }
  if(previous)await rm(join(this.dir,previous.file),{force:true});
 }

 async readAnchor(path:string,maxTime:number,draft?:string){
  const source=await resumeSourceStamp(path);
  const current=draft?await resumeSourceStamp(draft):source;
  if(!source||!current)return null;
  const index=await this.readIndex();
  const matches=index.entries.filter(e=>compatibleGrid(e)&&e.directorGrid&&e.anchor?.sources?.includes(source)&&e.anchor.sources.includes(current)&&e.time<=maxTime+1e-6)
   .sort((a,b)=>b.time-a.time||b.createdAt-a.createdAt);
  for(const entry of matches){
   try{
    const [packed,data]=await Promise.all([readFile(join(this.dir,entry.anchor!.file)),this.readPayload(entry)]);
    const script=JSON.parse((await decompress(packed)).toString()) as BattleScript;
    if(script.settlement&&!script.settlement.countryBorders)restoreKnownStatusQuo(script);
    if(script.meta&&await resumeSourceStamp(path)===source&&(!draft||await resumeSourceStamp(draft)===current))return {script,entry,data,stamp:current};
   }catch{/* Older or incomplete checkpoints use the ordinary reconstruction path. */}
  }
  return null;
 }

 async findBest(script:BattleScript,maxTime:number,maxEpochIndex:number):Promise<{entry:DirectorCheckpointEntry;data:Buffer}|null>{
  const index=await this.readIndex();
  if(!index.entries.length)return null;
  const baseKey=computeScriptBaseKey(script);
  const candidates=index.entries
   .filter(e=>compatibleGrid(e)&&e.baseKey===baseKey&&e.time<=maxTime+1e-6&&e.epochIndex<=maxEpochIndex)
   .sort((a,b)=>b.time-a.time||b.epochIndex-a.epochIndex||b.createdAt-a.createdAt);
  for(const entry of candidates){
   if(computeScriptPrefixHash(script,entry.time)!==entry.prefixHash)continue;
   if(entry.directorGrid&&(computeScriptCameraHash(script,entry.time)!==entry.cameraHash||computeGridHash(script,entry.time)!==entry.gridHash))continue;
   try{
    const data=await this.readPayload(entry);
    return{entry,data};
   }catch{}
  }
  return null;
 }
}
