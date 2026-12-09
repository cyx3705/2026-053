import type {Settlement,WarFactions} from '../contracts/settlement.js';
import {SettlementIndex} from './settlement-index.js';
import type {Bounds,MapState,Point} from '../contracts/battle-types.js';
import type {HistoricalOwners,RegionPalette} from '../../../2026-052-NomosCore/b-code-图引擎/src/region-window.js';

interface Edge {a:Point;b:Point;owner:string}
export interface CountryBorder {left:string;right:string;points:Point[]}

const comparePoint=(a:Point,b:Point)=>a[1]-b[1]||a[0]-b[0];

// Keep consecutive edges adjacent in the draw list, including when two source
// polygons meet at a point. Archive and atlas rings can start at different vertices.
function orderedStrokes(edges:Edge[],out:Edge[]){
 const byStart=new Map<string,Edge[]>(),incoming=new Set<string>();
 const sorted=edges.sort((a,b)=>comparePoint(a.a,b.a)||comparePoint(a.b,b.b));
 for(const edge of sorted){
  const key=String(edge.a);
  const exits=byStart.get(key);
  if(exits)exits.push(edge);else byStart.set(key,[edge]);
  incoming.add(String(edge.b));
 }
 const used=new Set<Edge>();
 function follow(first:Edge){
  let edge:Edge|undefined=first;
  while(edge&&!used.has(edge)){
   out.push(edge);used.add(edge);
   edge=byStart.get(String(edge.b))?.find(e=>!used.has(e));
  }
 }
 for(const edge of sorted)if(!incoming.has(String(edge.a)))follow(edge);
 for(const edge of sorted)if(!used.has(edge))follow(edge);
}

// The same final polygons feed the ordinary country fill and the ADM0 line layer.
export class SettlementMap {
 readonly countries:{id:string;rings:Point[][];bounds:Bounds}[]=[];
 readonly boundaries:Edge[]=[];
 readonly provinceBorders:Edge[]=[];
 private readonly index:SettlementIndex;
 readonly ownerIds:string[];
 readonly affectedIds:Set<string>;
 constructor(readonly pair:[string,string],borders:Settlement['borders']|Point[][][][],readonly sourceBorders?:CountryBorder[],ownerIds?:string[],allAffectedIds?:Iterable<string>){
  const owners=ownerIds?.length?ownerIds:pair;
  this.index=new SettlementIndex(owners);
  this.ownerIds=owners;
  this.affectedIds=new Set(allAffectedIds??owners);
  const seen=new Set<string>();
  for(const [side,polygons] of borders.entries()){
   const owner=owners[side];
   if(!owner)continue;
   const strokes:Edge[]=[];
   for(const rings of polygons){
    const bounds:Bounds=[Infinity,Infinity,-Infinity,-Infinity];
    for(const ring of rings){
     this.index.addRing(owner,ring);
     for(let i=0;i<ring.length;i++){
      const a=ring[i],b=ring[(i+1)%ring.length];
      bounds[0]=Math.min(bounds[0],a[0]);bounds[1]=Math.min(bounds[1],a[1]);
      bounds[2]=Math.max(bounds[2],a[0]);bounds[3]=Math.max(bounds[3],a[1]);
      if(a[0]===b[0]&&a[1]===b[1])continue;
      const edge={a,b,owner};
      const first=String(a),last=String(b),key=first<last?first+';'+last:last+';'+first;
      if(!seen.has(key)){
       seen.add(key);strokes.push(edge);
      }
     }
    }
    this.countries.push({id:owner,rings,bounds});
   }
   // GPU alpha blending is order-sensitive. Use the same stroke order for
   // archived rings and topology faces, including point-touching islands.
   orderedStrokes(strokes,this.boundaries);
  }
  for(const border of sourceBorders??[]){
   if(!this.affectedIds.has(border.left)||!this.affectedIds.has(border.right)||border.left===border.right)continue;
   const points=border.points;
   for(let i=1;i<points.length;i++)this.classifyFormerBorder(points[i-1],points[i]);
  }
 }
 // A county cut can end midway along an old international segment. Split it at
 // the new perimeter before deciding which portions are now internal to one country.
 private classifyFormerBorder(a:Point,b:Point){
  const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
  if(!length)return;
  const west=Math.min(a[0],b[0]),east=Math.max(a[0],b[0]);
  const south=Math.min(a[1],b[1]),north=Math.max(a[1],b[1]);
  const cuts=this.index.cutsAlong(a,b);
  // Source GIS polylines travel as Float32, whereas award vertices use doubles.
  const precision=Math.max(.00001,Math.max(Math.abs(west),Math.abs(east),Math.abs(north),Math.abs(south))*2**-23);
  const nx=-dy/length*precision,ny=dx/length*precision;
  for(let i=1;i<cuts.length;i++){
   const t=cuts[i-1],end=cuts[i];
   if(end===t)continue;
   const mid=(t+end)/2,x=a[0]+dx*mid,y=a[1]+dy*mid;
   const owner=this.ownerAt(x+nx,y+ny,'');
   if(owner&&owner===this.ownerAt(x-nx,y-ny,'')){
    this.provinceBorders.push({owner,a:[a[0]+dx*t,a[1]+dy*t],b:[a[0]+dx*end,a[1]+dy*end]});
   }
  }
 }
 ownerAt(x:number,y:number,fallback:string){
  return this.index.ownerAt(x,y,fallback);
 }
}

const maps=new WeakMap<Settlement,{map:SettlementMap;base?:SettlementMap}>();
interface WarBorderCacheEntry {
 sortedKeys:string[];
 values:Point[][][][];
 sourceBorders?:CountryBorder[];
 map:SettlementMap;
}
const warBorderCache:WarBorderCacheEntry[]=[];
const MAX_WAR_BORDER_CACHE=32;
export function buildWarBorderMap(cumulativeBorders?:Record<string,Point[][][]>,sourceBorders?:CountryBorder[]):SettlementMap|undefined{
 if(!cumulativeBorders)return undefined;
 const allKeys=Object.keys(cumulativeBorders);
 if(!allKeys.length)return undefined;
 const sortedKeys=allKeys.length>1?[...allKeys].sort():allKeys;
 for(let i=warBorderCache.length-1;i>=0;i--){
  const entry=warBorderCache[i];
  if(entry.sourceBorders!==sourceBorders||entry.sortedKeys.length!==sortedKeys.length)continue;
  let match=true;
  for(let k=0;k<sortedKeys.length;k++){
   const key=sortedKeys[k];
   if(entry.sortedKeys[k]!==key||entry.values[k]!==cumulativeBorders[key]){match=false;break;}
  }
  if(match){
   if(i!==warBorderCache.length-1){
    warBorderCache.splice(i,1);
    warBorderCache.push(entry);
   }
   return entry.map;
  }
 }
 const owners=allKeys.filter(k=>(cumulativeBorders[k]?.length??0)>0);
 const pair:[string,string]=[owners[0]??allKeys[0]??'',owners[1]??allKeys[1]??''];
 const map=new SettlementMap(pair,owners.map(k=>cumulativeBorders[k]),sourceBorders,owners,allKeys);
 warBorderCache.push({sortedKeys,values:sortedKeys.map(k=>cumulativeBorders[k]),sourceBorders,map});
 if(warBorderCache.length>MAX_WAR_BORDER_CACHE)warBorderCache.shift();
 return map;
}
export function collectSameFactionBorders(sourceBorders:CountryBorder[]|undefined,countrySides:Record<string,0|1>):Array<{a:Point;b:Point;side:0|1}>{
 const out:Array<{a:Point;b:Point;side:0|1}>=[];
 for(const border of sourceBorders??[]){
  if(border.left===border.right)continue;
  const sL=countrySides[border.left],sR=countrySides[border.right];
  if(sL===undefined||sL!==sR)continue;
  const points=border.points;
  for(let i=1;i<points.length;i++)out.push({a:points[i-1],b:points[i],side:sL});
 }
 return out;
}
let lastCoalitionPaletteKey:{countriesData:any;factionKey:string;colors?:number[][];result:ReturnType<typeof createCoalitionPalette>}|null=null;
function createCoalitionPalette(countriesData:any,factions:WarFactions|null|undefined,colors?:number[][],historicalOwners?:HistoricalOwners):RegionPalette{
 const sides:Record<string,0|1>={};
 if(factions){
  for(const id of factions.red)sides[id]=0;
  for(const id of factions.blue)sides[id]=1;
 }
 return {
  aliases:countriesData?.aliases,
  countryCodes:countriesData?.countryCodes,
  participants:factions?[factions.red[0],factions.blue[0]]:undefined,
  colors,
  historicalOwners,
  sides:factions?sides:undefined,
  sameFactionBorders:factions?collectSameFactionBorders(countriesData?.borders as CountryBorder[]|undefined,sides):undefined
 };
}
export function buildCoalitionPalette(countriesData:any,factions:WarFactions|null|undefined,colors?:number[][],historicalOwners?:HistoricalOwners){
 const factionKey=factions?factions.red.join(',')+'|'+factions.blue.join(','):'';
 if(lastCoalitionPaletteKey&&lastCoalitionPaletteKey.countriesData===countriesData&&
    lastCoalitionPaletteKey.factionKey===factionKey&&lastCoalitionPaletteKey.colors===colors&&
    lastCoalitionPaletteKey.result.historicalOwners===historicalOwners){
  return lastCoalitionPaletteKey.result;
 }
 const result=createCoalitionPalette(countriesData,factions,colors,historicalOwners);
 lastCoalitionPaletteKey={countriesData,factionKey,colors,result};
 return result;
}
export function settlementFrame(state:MapState,result?:Settlement,sourceBorders?:CountryBorder[],time?:number):MapState {
 if(!result)return state;
 const cached=maps.get(result);
 let map=cached?.map;
 if((!map||map.sourceBorders!==sourceBorders||cached?.base!==state.warBorderMap)&&(result.annex||result.claims.length)){
  const merged:Record<string,Point[][][]>={};
  if(state.warBorderMap){
   for(const id of state.warBorderMap.affectedIds)merged[id]=[];
   for(const c of state.warBorderMap.countries){
    (merged[c.id]??=[]).push(c.rings);
   }
  }
  if(result.countryBorders){
   for(const [k,v] of Object.entries(result.countryBorders))merged[k]=v;
  }
  const allKeys=Object.keys(merged);
  const cbOwners=allKeys.filter(k=>(merged[k]?.length??0)>0);
  if(allKeys.length)map=new SettlementMap(result.pair,cbOwners.map(k=>merged[k]),sourceBorders,cbOwners,allKeys);
  else map=new SettlementMap(result.pair,result.borders,sourceBorders);
  maps.set(result,{map,base:state.warBorderMap});
 }
 const resolvedMap=map??state.warBorderMap;
 const confirmed=time===undefined||!result.sequence||time>=result.time+result.sequence.ratify;
 return {...state,settled:true,settlementMap:confirmed?resolvedMap:state.warBorderMap,combatActive:false,combatPair:undefined,combatCountries:undefined,
  regionControl:undefined,regionPalette:{...state.regionPalette,participants:undefined,colors:undefined,sides:undefined,sameFactionBorders:undefined}};
}
