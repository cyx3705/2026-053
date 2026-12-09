import {createHash} from 'node:crypto';
import type {BattleScript} from '../contracts/battle-script.js';
import type {Settlement} from '../contracts/settlement.js';
import {replayTerritories,type LoadTopology} from '../contracts/territory-replay.js';

const legacyShape=/^(?:ring:|[A-Z]{3}-[12]-[1-9][0-9]*(?:$|[-@]))/;

/** Keep animation order and the related base, cut and award layers together. */
function materializedSequence(sequence:Settlement['sequence'],owners:Set<string>){
 if(!sequence)return;
 const shapes=Object.entries(sequence.shapes),groups=new Map<string,typeof shapes>();
 const stem=(key:string)=>key.replace(/-(?:award|cut)$/,'');
 for(const [key,paths] of shapes){
  const base=stem(key);
  if(!legacyShape.test(base)||owners.has(base))continue;
  let group=groups.get(base);
  if(!group)groups.set(base,group=[]);
  group.push([key,paths]);
 }
 if(!groups.size)return sequence;
 const used=new Set(shapes.map(([key])=>key));
 const refs=new Map<string,string>();
 for(const [base,layers] of groups){
  const content=JSON.stringify(layers.map(([key,paths])=>[key.slice(base.length),paths]));
  let ref='geometry:'+createHash('sha256').update(content).digest('hex').slice(0,24);
  // Identical layers may both be drawn, which affects flash opacity.
  while(layers.some(([key])=>used.has(ref+key.slice(base.length))))ref+='_';
  for(const [key] of layers){
   const next=ref+key.slice(base.length);
   refs.set(key,next);used.add(next);
  }
 }
 return {...sequence,shapes:Object.fromEntries(shapes.map(([key,paths])=>[refs.get(key)??key,paths])),
  steps:sequence.steps.map(step=>({...step,marks:step.marks.map(mark=>({...mark,shape:refs.get(mark.shape)??mark.shape}))}))};
}

export function hasLegacyTerritories(script:BattleScript){
 return script.settlement?.topology==='adm-v1'||Boolean(script.transitions?.some(t=>t.settlement?.topology==='adm-v1'));
}

export async function migrateTerritories(script:BattleScript,codeFor:(id:string)=>string|undefined,load:LoadTopology){
 if(!hasLegacyTerritories(script))return {script,settlements:0,claims:0};
 const clone=(s:Settlement|undefined)=>s?.topology?{...s}:s;
 const terminal=clone(script.settlement);
 const transitions=script.transitions?.map(t=>t.settlement?.topology?{...t,settlement:clone(t.settlement)}:t);
 const awards=new Map<Settlement,Settlement['claims']>();
 await replayTerritories(transitions??[],terminal,codeFor,load,undefined,undefined,undefined,awards);
 let settlements=0,claims=0;
 const convert=(s:Settlement)=>{
  if(!s.topology){
   if(!s.geometryRef)return s;
   // The input reader has already hydrated the sidecar into the record.
   const {geometryRef:_ref,...inline}=s;
   return inline;
  }
  const resolved=awards.get(s);
  if(!s.countryBorders||!resolved||resolved.length!==s.claims.length)throw Error('割地几何未完整复原，时刻 '+s.time);
  settlements++;claims+=resolved.length;
  const {topology:_topology,geometryRef:_geometryRef,sequence,...state}=s;
  const owners=new Set([...Object.keys(s.countryBorders),...s.pair]);
  return {...state,claims:resolved,...(sequence?{sequence:materializedSequence(sequence,owners)}:{})};
 };
 return {script:{...script,
  ...(transitions?{transitions:transitions.map(t=>{
   if(!t.settlement)return t;
   const settlement=convert(t.settlement);
   if(!t.settlement.topology)return settlement===t.settlement?t:{...t,settlement};
   const {split,...terms}=t;
   if(!split)return {...terms,settlement};
   const {regions:_regions,...entity}=split;
   return {...terms,settlement,split:entity};
  })}:{}),
  ...(terminal?{settlement:convert(terminal)}:{})
 },settlements,claims};
}
