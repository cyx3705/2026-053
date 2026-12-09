import {createHash,randomUUID} from 'node:crypto';
import {readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {gzip,gunzip} from 'node:zlib';
import {resolveTimelineClock,scriptFactions,semanticSettlement,type BattleScript} from '../contracts/battle-script.js';
import type {Settlement,SettlementGeometryAsset} from '../contracts/settlement.js';
import {lookupCountryCode,replayTerritories,useKnownFrozenBorders,type LoadTopology} from '../contracts/territory-replay.js';
import {TerritoryTopology,type TerritoryAtlas} from '../contracts/territory-topology.js';

const compress=promisify(gzip),decompress=promisify(gunzip);
type RecordEntry={key:string;geometry:SettlementGeometryAsset};
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const stable=(value:unknown)=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
 ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
function geometry(s:Settlement):SettlementGeometryAsset{
 return {borders:s.borders,countryBorders:s.countryBorders,shapes:s.sequence?.shapes};
}
function complete(s:Settlement,g:SettlementGeometryAsset){
 return g.countryBorders&&Array.isArray(g.borders)&&g.borders.length===2&&
  s.affectedIds?.every(id=>Array.isArray(g.countryBorders![id]))&&
  (!s.sequence||s.sequence.steps.every(step=>step.marks.every(m=>Array.isArray(g.shapes?.[m.shape]))));
}

export function restoreKnownStatusQuo(script:BattleScript){
 const s=script.settlement;
 if(!s?.topology||s.annex||s.claims.length)return false;
 const clock=resolveTimelineClock(s.time,scriptFactions(script.meta),script.transitions,undefined,script.chronicles);
 return useKnownFrozenBorders(s,clock.cumulativeBorders);
}

/** Only the current draft owns this disposable cache. The portable script stays semantic. */
export class DirectorTerritories{
 private readonly path:string;
 private lastKey='';
 private legacyHashes=new WeakMap<Settlement,string>();
 constructor(dir:string){this.path=join(dir,'current.territories.v1.gz');}

 private entries(script:BattleScript){
  const rows:{s:Settlement;key:string}[]=[];
  let prefix='nomos-territories-v1';
  const mergeTargets=new Set<string>();
  const add=(s:Settlement,context:unknown)=>{
   if(s.topology){
    prefix=hash(prefix+stable([context,semanticSettlement(s)]));
    rows.push({s,key:prefix});
   }else{
    // Hash the actual geometry, including legacy inline files without an asset ID.
    let digest=this.legacyHashes.get(s);
    if(!digest){digest=hash(JSON.stringify(geometry(s)));this.legacyHashes.set(s,digest);}
    prefix=hash(prefix+stable([context,s.pair,s.annex,s.claims.length,digest]));
   }
  };
  for(const {settlement,...tr} of [...script.transitions??[]].sort((a,b)=>a.time-b.time||a.id.localeCompare(b.id))){
   if(tr.kind==='merge'&&tr.merge&&settlement?.topology){
    const target=JSON.stringify([tr.time,tr.merge.id]);
    if(mergeTargets.has(target))prefix=hash(prefix+'cumulative-merge-members-v2');
    mergeTargets.add(target);
   }
   if(settlement)add(settlement,tr);
   else prefix=hash(prefix+stable(tr));
  }
  if(script.settlement)add(script.settlement,'terminal');
  return rows;
 }

 async save(script:BattleScript){
  if(!script.settlement?.topology&&!script.transitions?.some(t=>t.settlement?.topology))return;
  const records:RecordEntry[]=[];
  for(const {s,key} of this.entries(script)){
   if(s===script.settlement&&restoreKnownStatusQuo({...script,settlement:{...s}}))break;
   const g=geometry(s);
   if(!complete(s,g))break;
   records.push({key,geometry:g});
  }
  const key=records.at(-1)?.key;
  if(!key||key===this.lastKey)return;
  const temp=this.path+'.'+randomUUID()+'.tmp';
  await writeFile(temp,await compress(JSON.stringify(records),{level:1}));
  await rename(temp,this.path);
  this.lastKey=key;
 }

 async restore(script:BattleScript,resolveAtlas:()=>Promise<{codeFor:(id:string)=>string|undefined;load:LoadTopology}>){
  if(!script.settlement?.topology&&!script.transitions?.some(t=>t.settlement?.topology))return false;
  const rows=this.entries(script),confirmed=new Set<Settlement>();
  let records:RecordEntry[]=[];
  try{records=JSON.parse((await decompress(await readFile(this.path))).toString());}
  catch(error){
   const code=(error as NodeJS.ErrnoException).code;
   if(code!=='ENOENT'&&code!=='Z_DATA_ERROR'&&code!=='Z_BUF_ERROR'&&!(error instanceof SyntaxError))throw error;
  }
  this.lastKey='';
  for(const [i,{s,key}] of rows.entries()){
   const r=records?.[i];
   if(r?.key!==key||!r.geometry||!complete(s,r.geometry))break;
   s.countryBorders=r.geometry.countryBorders;s.borders=r.geometry.borders;
   if(s.sequence)s.sequence={...s.sequence,shapes:r.geometry.shapes??{}};
   confirmed.add(s);
   this.lastKey=key;
  }
  if(confirmed.size===rows.length-1&&rows.at(-1)?.s===script.settlement&&restoreKnownStatusQuo(script))return true;
  if(confirmed.size<rows.length){
   const {codeFor,load}=await resolveAtlas();
   await replayTerritories(script.transitions??[],script.settlement,codeFor,load,undefined,confirmed);
  }
  return true;
 }
}

export async function directorAtlas(url:string){
 const response=await fetch(url+'/combat-country-codes');
 if(!response.ok)throw Error('无法读取行政底图目录 '+response.status);
 const countries=await response.json() as {countryCodes:Record<string,string>};
 const load:LoadTopology=async spec=>{
  const r=await fetch(url+'/territory-atlas',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(spec),signal:AbortSignal.timeout(200000)});
  if(!r.ok)throw Error(await r.text());
  return new TerritoryTopology(await r.json() as TerritoryAtlas);
 };
 return {codeFor:(id:string)=>lookupCountryCode(countries,id),load};
}
