import type {Point} from '../../b-code-对战宿主/contracts/index.js';
import type {FactionTransition,Settlement} from './settlement.js';
import {semanticSettlement} from './battle-script.js';
import {TerritoryOwners,TerritoryTopology,type AtlasRequest,type Polygons,type Transfer} from './territory-topology.js';

type Entry={s:Settlement;tr?:FactionTransition;priorMerge?:Settlement;newMembers?:string[]};
export type LoadTopology=(spec:AtlasRequest)=>Promise<TerritoryTopology>;
const baseRegion=(id:string)=>id.split('@')[0];
type TerritoryRegion={id:string;name:string;centroid:Point;area:number};

export function lookupCountryCode(data:{countryCodes?:Record<string,string>}|undefined,id:string){
 const codes=data?.countryCodes;
 if(!id||!codes)return undefined;
 for(const [code,name] of Object.entries(codes))if(name===id)return code;
 return codes[id]?id:undefined;
}

function regionRows(topology:TerritoryTopology,layer:string,selected:(id:string)=>number[]):TerritoryRegion[]{
 const {atlas}=topology;
 return Object.entries(atlas.regions).flatMap(([id,meta])=>{
  if(!id.startsWith(layer+'-'))return [];
  const faces=selected(id);
  if(!faces.length)return [];
  if(faces.length===atlas.members[id].length)return [{id,name:meta.name,centroid:meta.point,area:meta.area}];
  const largest=faces.reduce((a,b)=>atlas.samples[a][2]>=atlas.samples[b][2]?a:b);
  const [x,y]=atlas.samples[largest];
  return [{id,name:meta.name,centroid:[x,y] as Point,area:faces.reduce((sum,f)=>sum+atlas.samples[f][2],0)}];
 });
}

export async function territoryRegions(country:string,code:string,base:Polygons|undefined,load:LoadTopology){
 for(const level of [1,2]){
  const layer=code+'-'+level;
  const topology=await load({codes:[code],layers:[layer],...(base?{overrides:{[country]:base}}:{})});
  const {atlas}=topology,owned=new Set(atlas.members[base?'owner:'+country:'country:'+code]);
  const rows=regionRows(topology,layer,id=>atlas.members[id].filter(f=>owned.has(f)));
  if(rows.length)return rows;
 }
 return [];
}

export async function splitSelection(country:string,code:string,base:Polygons|undefined,
 direction:'east'|'west'|'north'|'south',requested:string[]|undefined,load:LoadTopology,
 candidatesFor=()=>territoryRegions(country,code,base,load)){
 if(requested?.length&&requested.every(r=>r.startsWith('country:'))){
  return {regions:[...new Set(requested)]};
 }
 const candidates=await candidatesFor();
 if(requested?.length){
  const regions=requested.map(r=>{
   const found=candidates.find(c=>c.id===r||c.name===r);
   if(!found)throw Error('未找到分裂行政区 '+r);
   return found.id;
  });
  return {regions:[...new Set(regions)]};
 }
 const axis=direction==='east'||direction==='west'?0:1;
 if(candidates.length>=2){
  const sign=direction==='east'||direction==='north'?-1:1;
  const regions=candidates.sort((a,b)=>sign*(a.centroid[axis]-b.centroid[axis])).slice(0,Math.floor(candidates.length/2)).map(c=>c.id);
  return {regions};
 }
 const polys=base??(await load({codes:[code],layers:[]})).sourceGeometry('country:'+code);
 let lo=Infinity,hi=-Infinity;
 for(const poly of polys??[])for(const ring of poly)for(const p of ring){lo=Math.min(lo,p[axis]);hi=Math.max(hi,p[axis]);}
 if(!(lo<hi))throw Error('目标国家版图为空');
 return {divider:(lo+hi)/2};
}

function plan(entries:Entry[],codeFor:(name:string)=>string|undefined,overrides:Record<string,Polygons>,publishFrom=0){
 const codes=new Set<string>(),layers=new Set<string>(),labels:Record<string,string>=Object.create(null);
 const cuts:NonNullable<AtlasRequest['cuts']>=[],dividers:NonNullable<AtlasRequest['dividers']>=[];
 const operations:Transfer[][]=[];
 const scopes=new Map<string,[string,string]>();
 const differences=new Map<string,[string,string,string[]]>();
 const history:Transfer[]=[];
 const splitIds=new Set(entries.flatMap(({tr})=>tr?.split?[tr.split.id]:[]));
 const mergeIds=new Set(entries.flatMap(({tr})=>tr?.merge?[tr.merge.id]:[]));
 function owner(id:string){
  if(id in labels)return;
  if(Object.hasOwn(overrides,id)){labels[id]='owner:'+id;return;}
  if(splitIds.has(id)||mergeIds.has(id)){labels[id]='owner:'+id;return;}
  const code=codeFor(id);
  if(!code)throw Error('找不到行政底图 '+id);
  codes.add(code);labels[id]='country:'+code;
 }
 function region(id:string){
  if(id.startsWith('ring:'))return id;
  if(id.startsWith('country:')){codes.add(id.slice(8));return id;}
  const [code,level]=id.split('-');
  codes.add(code);layers.add(code+'-'+level);
  return baseRegion(id);
 }
 for(const [index,{s,tr,newMembers}] of entries.entries()){
  const moves:Transfer[]=[];
  const annex=s.annex??(tr?.kind==='annex'&&tr.targetCountry?{from:tr.country,to:tr.targetCountry}:undefined);
  if(index>=publishFrom)for(const id of s.affectedIds??[])owner(id);
  if(annex)moves.push([annex.from,annex.to,null]);
  for(const c of s.claims){
   if(!c.region)throw Error('旧版行政拓扑缺少选区');
   if(c.region.startsWith('ring:')){
    const fc=codeFor(c.from);
    if(fc){codes.add(fc);layers.add(fc+'-2');}
   }
   let key=region(c.region);
   if(c.parentRegion){
    const parent=region(c.parentRegion),scoped=key+'/'+parent;
    scopes.set(scoped,[key,parent]);key=scoped;
   }
   if(c.excludedRegions?.length){
    const excluded=[...new Set(c.excludedRegions.map(region))].sort();
    const mask=key+'!'+excluded.join(',');
    differences.set(mask,[mask,key,excluded]);key=mask;
   }
   if(c.cut){
    const cutKey='cut:'+cuts.length;
    cuts.push({key:cutKey,region:key,from:c.from,cut:c.cut,owners:labels,before:history.slice()});
    key=cutKey;
   }
   moves.push([c.from,c.to,[key]]);
  }
  if(tr?.split){
   const sp=tr.split;
   let keys=sp.regions?.map(region);
   if(!keys?.length){
    if(!sp.direction||!Number.isFinite(sp.divider))throw Error('分裂记录缺少行政区或方向分界坐标');
    const key='divider:'+dividers.length;
    dividers.push([key,sp.direction,sp.divider!]);keys=[key];
   }
   moves.push([tr.country,sp.id,keys]);
  }
  if(tr?.kind==='merge'&&tr.merge){
   for(const from of newMembers??tr.merge.countries)moves.push([from,tr.merge.id,null]);
  }
  for(const [from,to] of moves){owner(from);owner(to);}
  operations.push(moves);history.push(...moves);
 }
 const used=Object.fromEntries(Object.entries(overrides).filter(([id])=>id in labels));
 const spec:AtlasRequest={codes:[...codes].sort(),layers:[...layers].sort(),
  ...(Object.keys(used).length?{overrides:used}:{}),...(scopes.size?{scopes:[...scopes.values()]}:{}),
  ...(cuts.length&&differences.size?{differences:[...differences.values()]}:{}),...(cuts.length?{cuts}:{}),...(dividers.length?{dividers}:{})};
 return {spec,labels,operations,differences};
}

function collectEntries(transitions:FactionTransition[],terminal?:Settlement){
 const entries:Entry[]=[];
 const repeated:{s:Settlement;source:Settlement}[]=[];
 const mergers=new Map<string,{members:Set<string>;last:Settlement}>();
 let previous:FactionTransition|undefined;
 for(const tr of [...transitions].sort((a,b)=>a.time-b.time||a.id.localeCompare(b.id))){
  const s=tr.settlement;
  if(s?.topology&&tr.kind==='merge'&&tr.merge&&!s.annex&&!s.claims.length){
   const key=JSON.stringify([tr.time,tr.merge.id]);
   const prior=mergers.get(key),members=prior?.members??new Set<string>();
   const newMembers=tr.merge.countries.filter(id=>!members.has(id));
   if(prior&&!newMembers.length){
    repeated.push({s,source:prior.last});
   }else{
    entries.push({s,tr,newMembers,priorMerge:prior?.last});
    for(const id of newMembers)members.add(id);
    mergers.set(key,{members,last:s});
   }
   previous=tr;
   continue;
  }
  if(s?.topology&&previous?.time===tr.time&&previous.settlement?.topology){
   const signature=(t:FactionTransition)=>JSON.stringify({...t,id:undefined,settlement:semanticSettlement(t.settlement!)});
   if(signature(tr)===signature(previous)){
    repeated.push({s,source:previous.settlement});
    continue;
   }
  }
  if(s)entries.push({s,tr});
  previous=tr;
 }
 if(terminal)entries.push({s:terminal});
 return {entries,repeated};
}

type ReplayResult={s:Settlement;geometry:Pick<Settlement,'countryBorders'|'borders'|'sequence'>};

function applyBatch(batch:Entry[],state:TerritoryOwners,labels:Record<string,string>,operations:Transfer[][],
 differences:Map<string,[string,string,string[]]>,mergeShapes:Map<Settlement,Record<string,Point[][]>>,
 begin:number,measure?:(time:number,elapsedMs:number)=>void,outputFrom=begin,
 awards?:Map<Settlement,Settlement['claims']>){
 const topology=state.topology,results:ReplayResult[]=[];
 for(let index=begin;index<batch.length;index++){
  const {s,tr,priorMerge,newMembers}=batch[index];
   const publish=index>=outputFrom;
   const start=measure?performance.now():0;
   const shapes:Record<string,Point[][]>=Object.create(null);
   if(priorMerge&&tr?.merge){
    const priorShapes=mergeShapes.get(priorMerge)??priorMerge.sequence?.shapes;
    if(priorShapes)for(const [id,rings] of Object.entries(priorShapes)){
     if(id!==tr.merge.id)shapes[id]=rings;
    }
   }
   const moves=operations[index];
   const resolved: Settlement['claims']=[];
   for(const [j,[from,to,keys]] of moves.entries()){
    if(!keys){
     const shape=state.annex(from,to,publish);
     if(publish)shapes[from]=shape;
     continue;
    }
    const difference=keys.length===1?differences.get(keys[0]):undefined;
    const faces=state.select(from,difference?[difference[1]]:keys);
    if(difference)for(const excluded of difference[2])for(const face of topology.atlas.members[excluded]??[])faces.delete(face);
    if(tr?.split&&faces.size===state.size(from))throw Error('分裂须保留原国家领土');
    const sourceKey=keys.length===1?keys[0]:undefined;
    const exact=sourceKey&&topology.atlas.members[sourceKey]?.length===faces.size&&
      topology.atlas.members[sourceKey].every(f=>faces.has(f));
    const boundary=exact?topology.mask(sourceKey):topology.boundary(faces);
    if(!publish){state.move(from,to,faces,boundary);continue;}
    const highlight=exact?topology.atlas.highlights?.[sourceKey]:undefined;
    const claim=s.claims[j];
    const geometry=(!highlight||awards&&claim?.region)?topology.paths(boundary):undefined;
    const award=highlight??geometry!.flat();
    if(awards&&claim?.region&&!tr?.split&&faces.size){
     const {region,parentRegion:_parent,excludedRegions:_excluded,...terms}=claim;
     const level=region.split('-')[1]==='1'&&!region.startsWith('ring:')?1:2;
     const label=topology.atlas.regions[baseRegion(region)]?.name;
     const name=label&&!/^(?:省|县)\s*\d+$/.test(label)?label:region.startsWith('ring:')?'飞地':level===1?'省':'县';
     let point:Point|undefined,area=-Infinity;
     for(const face of faces){
      const [x,y,size]=topology.atlas.samples[face];
      if(size>area){point=[x,y];area=size;}
     }
     resolved.push({...terms,level,name,point,geometry});
    }
    if(tr?.split){
     shapes[to]=award;
     const outside=state.perimeter(from);
     shapes[to+'-cut']=[...boundary].filter(a=>!outside.has(a)).map(a=>topology.atlas.arcs[Math.abs(a)-1]);
    }else if(claim?.cut&&claim.region){
     const countyKey=baseRegion(claim.region)+(claim.parentRegion?'/'+baseRegion(claim.parentRegion):'');
     const county=state.select(from,[countyKey]);
     const entire=county.size===topology.atlas.members[countyKey]?.length;
     shapes[claim.region]=(entire&&topology.atlas.highlights?.[countyKey])||topology.paths(topology.boundary(county)).flat();
     const prefix=Object.hasOwn(shapes,claim.region+'-award')?claim.region+'-'+(j+1):claim.region;
     shapes[prefix+'-award']=award;shapes[prefix+'-cut']=topology.atlas.seams?.[keys![0]]??[];
    }else shapes[claim?.region??from]=award;
    state.move(from,to,faces,boundary);
   }
   if(!publish)continue;
   const countryBorders:Record<string,Polygons>=Object.create(null);
   for(const id of s.affectedIds??[])countryBorders[id]=state.geometry(id);
   if(priorMerge&&tr?.merge)for(const id of Object.keys(shapes))countryBorders[id]=state.geometry(id);
   for(const step of s.sequence?.steps??[])for(const mark of step.marks){
    if(!Object.hasOwn(shapes,mark.shape)){
     if(!(mark.shape in labels))throw Error('未知的停战动画选区 '+mark.shape);
     shapes[mark.shape]=state.highlight(mark.shape);
    }
   }
   const factions=s.factions??{red:[s.pair[0]],blue:[s.pair[1]]};
   const borders:Settlement['borders']=tr?.kind==='split'||(tr?.kind==='annex'&&s.pair[0]===tr.country)?
    [countryBorders[s.pair[0]]??[],countryBorders[s.pair[1]]??[]]:
    [factions.red.flatMap(id=>countryBorders[id]??[]),factions.blue.flatMap(id=>countryBorders[id]??[])];
   const geometry={countryBorders,borders,...(s.sequence?{sequence:{...s.sequence,shapes}}:{})};
   if(newMembers)mergeShapes.set(s,shapes);
   results.push({s,geometry});
   awards?.set(s,resolved);
   measure?.(s.time,performance.now()-start);
 }
 return results;
}

function territoryParticipants(tr:FactionTransition,includeRendered=false){
 const s=tr.settlement;
 if(!s)return [];
 const annex=s.annex??(tr.kind==='annex'&&tr.targetCountry?{from:tr.country,to:tr.targetCountry}:undefined);
 return [...new Set([
  ...(includeRendered||!s.topology?s.affectedIds??s.pair:[]),...(tr.merge?.countries??[]),
  ...(tr.merge?[tr.merge.id]:[]),...(tr.split?[tr.country,tr.split.id]:[]),
  ...(annex?[annex.from,annex.to]:[]),...s.claims.flatMap(c=>[c.from,c.to])
 ])];
}

type LiveSnapshot={history:FactionTransition[];spec:AtlasRequest;key:string;owners:TerritoryOwners};
const semanticHistory=(prior:FactionTransition[])=>prior.every(tr=>tr.settlement?.topology&&
 (!tr.split||tr.split.regions?.length||tr.split.divider!==undefined));
function expandLayers(spec:AtlasRequest,previous?:AtlasRequest,code?:string,layer?:string):AtlasRequest{
 return {...spec,
  codes:[...new Set([...spec.codes,...(previous?.codes??[]),...(code?[code]:[])])].sort(),
  layers:[...new Set([...spec.layers,...(previous?.layers??[]),...(layer?[layer]:[])])].sort()
 };
}

/** Live operations advance ownership in the connected group touched by the
 * instruction. A newly requested country or layer may refine its atlas, but
 * the last committed owner membership is carried onto the refined face IDs. */
export class LiveTerritorySnapshots{
 private snapshots=new Map<Settlement,LiveSnapshot>();

 private history(transitions:FactionTransition[],time:number,countries:string[]){
  const related=new Set(countries);
  const prior:FactionTransition[]=[];
  const ordered=transitions.filter(tr=>tr.settlement&&tr.time+tr.duration<=time+1e-6)
   .sort((a,b)=>b.time-a.time||b.id.localeCompare(a.id));
  for(const tr of ordered){
   const ids=territoryParticipants(tr);
   if(!ids.some(id=>related.has(id)))continue;
   for(const id of ids)related.add(id);
   prior.push(tr);
  }
  return prior.reverse();
 }

 private find(prior:FactionTransition[]){
  const previous=prior.at(-1)?.settlement;
  const candidate=previous&&this.snapshots.get(previous);
  return candidate?.history.length===prior.length&&prior.every((tr,i)=>tr.id===candidate.history[i].id&&
   tr.settlement===candidate.history[i].settlement)?candidate:undefined;
 }

 private remember(history:FactionTransition[],spec:AtlasRequest,key:string,owners:TerritoryOwners){
  const current=history.at(-1)!.settlement!;
  for(const tr of history)this.snapshots.delete(tr.settlement!);
  if(this.snapshots.size===4)this.snapshots.delete(this.snapshots.keys().next().value!);
  this.snapshots.set(current,{history,spec,key,owners});
 }

 async regions(transitions:FactionTransition[],time:number,country:string,code:string,
  codeFor:(id:string)=>string|undefined,load:LoadTopology){
  const prior=this.history(transitions,time,[country]);
  if(!prior.length||!semanticHistory(prior))return undefined;
  const {entries}=collectEntries(prior),{spec,labels,operations,differences}=plan(entries,codeFor,{},entries.length);
  if(!(country in labels))return undefined;
  for(const level of [1,2]){
   const layer=code+'-'+level;
   const snapshot=this.find(prior),request=expandLayers(spec,snapshot?.spec,code,layer),key=JSON.stringify(request);
   const topology=snapshot?.key===key?snapshot.owners.topology:await load(request);
   const owners=snapshot?(snapshot.owners.topology===topology?snapshot.owners:snapshot.owners.rebase(topology,labels))
    :new TerritoryOwners(topology,labels);
   if(!snapshot)applyBatch(entries,owners,labels,operations,differences,new Map(),0,undefined,entries.length);
   this.remember(prior,request,key,owners);
   const rows=regionRows(topology,layer,id=>[...owners.select(country,[id])]);
   if(rows.length)return rows;
  }
  return [];
 }

 async materialize(transitions:FactionTransition[],next:FactionTransition,codeFor:(id:string)=>string|undefined,
  load:LoadTopology,frozen:()=>Record<string,Polygons>|undefined){
  if(!next.settlement?.topology)return;
  const prior=this.history(transitions,next.time,territoryParticipants(next,true));
  if(!semanticHistory(prior)){
   await replayTerritories([next],undefined,codeFor,load,undefined,undefined,frozen());
   return;
  }
  const {entries}=collectEntries([...prior,next]),last=entries.length-1;
  const {spec,labels,operations,differences}=plan(entries,codeFor,{},last);
  const snapshot=this.find(prior);
  const request=expandLayers(spec,snapshot?.spec),key=JSON.stringify(request);
  const topology=snapshot?.key===key?snapshot.owners.topology:await load(request);
  const changed=new Set(operations[last].flatMap(([from,to])=>[from,to]));
  const owners=snapshot?(topology===snapshot.owners.topology?snapshot.owners.fork(labels,changed):snapshot.owners.rebase(topology,labels))
   :new TerritoryOwners(topology,labels);
  const [result]=applyBatch(entries,owners,labels,operations,differences,new Map(),snapshot?last:0,undefined,last);
  Object.assign(next.settlement!,result.geometry);
  this.remember([...prior,next],request,key,owners);
 }
}

export async function replayTerritories(transitions:FactionTransition[],terminal:Settlement|undefined,
 codeFor:(id:string)=>string|undefined,load:LoadTopology,measure?:(time:number,elapsedMs:number)=>void,
 confirmed:ReadonlySet<Settlement>=new Set(),initialBorders:Record<string,Polygons>={},
 awards?:Map<Settlement,Settlement['claims']>){
 const {entries,repeated}=collectEntries(transitions,terminal);
 if(!entries.some(e=>e.s.topology))return;
 const overrides:Record<string,Polygons>=Object.assign(Object.create(null),initialBorders);
 const results:ReplayResult[]=[];
 const mergeShapes=new Map<Settlement,Record<string,Point[][]>>();
 for(let i=0;i<entries.length;){
  const {s}=entries[i];
  if(!s.topology||confirmed.has(s)){
   if(s.countryBorders)Object.assign(overrides,s.countryBorders);
   else if(s.annex||s.claims.length){overrides[s.pair[0]]=s.borders[0];overrides[s.pair[1]]=s.borders[1];}
   i++;continue;
  }
  const unresolved=(entry:Entry)=>entry.tr?.split&&!entry.tr.split.regions?.length&&entry.tr.split.divider===undefined;
  const current=entries[i].tr;
  if(current?.split&&unresolved(entries[i])){
   const sp=current.split,code=sp.parentCode??codeFor(current.country);
   if(!code)throw Error('缺少分裂母国行政区代码');
   const direction=sp.direction??'east';
   const choice=await splitSelection(current.country,code,overrides[current.country],direction,undefined,load);
   entries[i]={s,tr:{...current,split:{...sp,direction,...choice}}};
  }
  let end=i+1;
  while(end<entries.length&&entries[end].s.topology&&!confirmed.has(entries[end].s)&&!unresolved(entries[end]))end++;
  const batch=entries.slice(i,end),{spec,labels,operations,differences}=plan(batch,codeFor,overrides);
  const topology=Object.keys(labels).length?await load(spec):new TerritoryTopology({arcs:[],faces:[],samples:[],members:{},regions:{}});
  const state=new TerritoryOwners(topology,labels);
  const generated=applyBatch(batch,state,labels,operations,differences,mergeShapes,0,measure,0,awards);
  for(const result of generated)Object.assign(overrides,result.geometry.countryBorders);
  results.push(...generated);
  i=end;
 }
 // Publish only after the entire ordered replay has succeeded.
 for(const {s,geometry} of results)Object.assign(s,geometry);
 for(const {s,source} of repeated){
  s.countryBorders=source.countryBorders;s.borders=source.borders;
  if(s.sequence&&source.sequence)s.sequence={...s.sequence,shapes:source.sequence.shapes};
  const resolved=awards?.get(source);
  if(resolved)awards!.set(s,resolved);
 }
}

function attachFrozenBorders(s:Settlement,factions:NonNullable<Settlement['factions']>,borders:Record<string,Polygons>,shapes:Record<string,Point[][]>){
 for(const step of s.sequence?.steps??[])for(const {shape} of step.marks){
  if(!Object.hasOwn(borders,shape))throw Error('未知的停战动画选区 '+shape);
  shapes[shape]??=borders[shape].flat();
 }
 s.countryBorders=borders;
 s.borders=[factions.red.flatMap(id=>borders[id]??[]),factions.blue.flatMap(id=>borders[id]??[])];
 if(s.sequence)s.sequence={...s.sequence,shapes};
}

export function useKnownFrozenBorders(s:Settlement,base:Record<string,Polygons>){
 const factions=s.factions??{red:[s.pair[0]],blue:[s.pair[1]]};
 const ids=s.affectedIds??[...factions.red,...factions.blue];
 if(!ids.every(id=>Object.hasOwn(base,id)))return false;
 const borders:Record<string,Polygons>=Object.create(null);
 for(const id of ids)borders[id]=base[id];
 attachFrozenBorders(s,factions,borders,Object.create(null));
 return true;
}

/** A draft starts from the frozen map. Every revision is relative to that same snapshot. */
export async function hydrateFrozenSettlement(s:Settlement,base:Record<string,Polygons>,
 codeFor:(id:string)=>string|undefined,load:LoadTopology){
 if(!s.topology)return;
 if(s.annex||s.claims.length){
  await replayTerritories([],s,codeFor,load,undefined,undefined,base);
  return;
 }
 if(useKnownFrozenBorders(s,base))return;
 const factions=s.factions??{red:[s.pair[0]],blue:[s.pair[1]]};
 const ids=s.affectedIds??[...factions.red,...factions.blue];
 const borders:Record<string,Polygons>=Object.create(null);
 const shapes:Record<string,Point[][]>=Object.create(null);
 for(const id of ids){
  if(Object.hasOwn(base,id)){borders[id]=base[id];continue;}
  const code=codeFor(id);
  if(!code)throw Error('缺少冻结时刻的国家版图 '+id);
  const topology=await load({codes:[code],layers:[]});
  const owner=new TerritoryOwners(topology,{[id]:'country:'+code});
  borders[id]=owner.geometry(id);
  if(s.sequence?.steps.some(step=>step.marks.some(m=>m.shape===id)))shapes[id]=owner.highlight(id);
 }
 attachFrozenBorders(s,factions,borders,shapes);
}
