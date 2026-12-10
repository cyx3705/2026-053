import {apiFetch,loadEuropeCities,loadHistoricalCities} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';
import {lonLatToMercator} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import type {Bounds,GridModel} from '../contracts/battle-types.js';

type Grid = {width:number;height:number;bounds:Bounds;domain:ArrayLike<number>;sea?:ArrayLike<number>;cities?:GridModel['cities'];pocketGeography?:GridModel['pocketGeography']};
const SMALL_POCKET_AREA_SHARE=0.02;

function capitalCells(grid:Grid, capitals:Iterable<{x:number;y:number}>){
 const [west,south,east,north]=grid.bounds,ids=new Set<number>();
 for(const {x,y} of capitals){
  if(x<west||x>east||y<south||y>north)continue;
  const i=Math.round((north-y)/(north-south)*(grid.height-1))*grid.width+Math.round((x-west)/(east-west)*(grid.width-1));
  if(grid.domain[i]&&!grid.sea?.[i])ids.add(i);
 }
 return [...ids];
}

// Index original coastline segments in short runs. Scanlines only visit runs that
// can contribute a crossing to the right of some cell in the requested window.
function indexCoast(data:DataView){
 const runs:{start:number;end:number;east:number;south:number;north:number}[]=[];
 let offset=4;
 for(let r=0;r<data.getUint32(0,true);r++){
  const count=data.getUint32(offset,true);offset+=4;
  const end=offset+count*16;
  if(count<2||end>data.byteLength)throw Error('海岸线数据不完整');
  for(let start=offset;start+16<end;start+=64*16){
   const last=Math.min(start+64*16,end-16);
   let east=-Infinity,south=Infinity,north=-Infinity;
   for(let at=start;at<=last;at+=16){
    const x=data.getFloat64(at,true),y=data.getFloat64(at+8,true);
    east=Math.max(east,x);south=Math.min(south,y);north=Math.max(north,y);
   }
   runs.push({start,end:last,east,south,north});
  }
  offset=end;
 }
 return {data,runs};
}

const coastIndexes=new WeakMap<typeof apiFetch,Promise<ReturnType<typeof indexCoast>>>();
function loadCoastIndex(fetcher:typeof apiFetch){
 let pending=coastIndexes.get(fetcher);
 if(!pending){
  pending=fetcher('/_engine/water/coast.bin').then(async res=>{
   if(!res.ok)throw Error('无法读取包围圈判定所需的海岸线数据');
   return indexCoast(new DataView(await res.arrayBuffer()));
  }).catch(error=>{coastIndexes.delete(fetcher);throw error;});
  coastIndexes.set(fetcher,pending);
 }
 return pending;
}

function rasterizeCoastIndex(coast:ReturnType<typeof indexCoast>,bounds:Bounds,w:number,h:number){
 const {data,runs}=coast;
 const [west,south,east,north]=bounds;
 const dx=(east-west)/Math.max(1,w-1),dy=(north-south)/Math.max(1,h-1);
 const rows=Array.from({length:h},()=>[] as number[]);
 for(const run of runs){
  if(run.east<west||run.north<south||run.south>north)continue;
  for(let a=run.start;a<run.end;a+=16){
   const ax=data.getFloat64(a,true),ay=data.getFloat64(a+8,true),bx=data.getFloat64(a+16,true),by=data.getFloat64(a+24,true);
   if(ay===by||Math.max(ax,bx)<west)continue;
   const first=Math.max(0,Math.floor((north-Math.max(ay,by))/dy)+1),last=Math.min(h-1,Math.floor((north-Math.min(ay,by))/dy));
   for(let row=first;row<=last;row++)rows[row].push(ax+(north-row*dy-ay)*(bx-ax)/(by-ay));
  }
 }
 const sea=new Uint8Array(w*h);
 for(let y=0;y<h;y++){
  const hits=rows[y].sort((a,b)=>a-b);
  let j=hits.length;
  for(let x=w-1;x>=0;x--){
   while(j>0&&hits[j-1]>west+x*dx)j--;
   sea[y*w+x]=1-((hits.length-j)%2);
  }
 }
 return sea;
}

export async function rasterizeCoastSea(bounds:Bounds,w:number,h:number,fetcher=apiFetch):Promise<Uint8Array>{
 const coast=await loadCoastIndex(fetcher);
 return rasterizeCoastIndex(coast,bounds,w,h);
}

const sources=new WeakMap<typeof apiFetch,Map<string,ReturnType<typeof loadSources>>>();
async function loadSources(fetcher:typeof apiFetch,historicalYear:number|null=null){
 if(historicalYear!==null){
  const [coast,hist]=await Promise.all([loadCoastIndex(fetcher),loadHistoricalCities(historicalYear,fetcher)]);
  const capitals=(hist.cities as {capital?:boolean;x:number;y:number}[]).filter(c=>c.capital).map(c=>({x:c.x,y:c.y}));
  return {coast,capitals};
 }
 const [coast,cities,europe]=await Promise.all([loadCoastIndex(fetcher),fetcher('/_engine/cities/global'),loadEuropeCities(fetcher)]);
 if(!cities.ok)throw Error('无法读取包围圈判定所需的海岸线或首都数据');
 const catalog=await cities.json();
 const capitals=(catalog.cities as {capital:boolean;lon:number;lat:number}[]).filter(c=>c.capital)
  .map(c=>lonLatToMercator(c.lon*Math.PI/180,c.lat*Math.PI/180));
 capitals.push(...europe.cities.filter((c:{capital?:boolean})=>c.capital));
 return {coast,capitals};
}

export async function preparePocketGeography(grid:Grid,thirdCountries:Uint8Array,fetcher=apiFetch,historicalYear:number|null=null,precomputedCoastSea?:Uint8Array){
 if(grid.pocketGeography?.externalEdges)return;
 const key=historicalYear===null?'modern':String(Math.round(historicalYear));
 let byYear=sources.get(fetcher);
 if(!byYear){byYear=new Map();sources.set(fetcher,byYear);}
 let pending=byYear.get(key);
 if(!pending){
  pending=loadSources(fetcher,historicalYear).catch(error=>{byYear!.delete(key);throw error;});
  byYear.set(key,pending);
 }
 const {coast,capitals}=await pending;
 const {bounds,width:w,height:h,domain}=grid;
 const sea=precomputedCoastSea&&precomputedCoastSea.length===w*h?precomputedCoastSea:rasterizeCoastIndex(coast,bounds,w,h);
 const externalEdges:number[]=[];
 const isLand=(i:number)=>Boolean(domain[i])&&!grid.sea?.[i];
 const isExternal=(i:number)=>Boolean(sea[i]||(!domain[i]&&thirdCountries[i]));
 for(let i=0;i<domain.length;i++){
  if(!isLand(i))continue;
  const x=i%w;
  const v=Number(x>0&&isExternal(i-1))+Number(x<w-1&&isExternal(i+1));
  const hEdges=Number(i>=w&&isExternal(i-w))+Number(i+w<domain.length&&isExternal(i+w));
  if(v||hEdges)externalEdges.push(i,v,hEdges);
 }
 grid.pocketGeography={capitals:capitalCells(grid,[...capitals,...(grid.cities??[]).filter(c=>c.capital)]),externalEdges};
}

/** Only sea and third-country sides enter the numerator. The full grid
 * perimeter enters the denominator, weighted by the two side lengths. */
export function protectedPocketComponents(grid:Grid,labels:Int32Array,componentSizes:readonly number[],mainRed:number,mainBlue:number){
 const protectedIds=new Uint8Array(componentSizes.length);
 if(componentSizes.length===Number(mainRed>=0)+Number(mainBlue>=0))return protectedIds;
 const capitals=grid.pocketGeography?.capitals??capitalCells(grid,(grid.cities??[]).filter(c=>c.capital));
 for(const i of capitals)if(labels[i]>=0)protectedIds[labels[i]]=1;
 const edges=grid.pocketGeography?.externalEdges??grid.pocketGeography?.coastEdges??[];
 if(!edges.length)return protectedIds;
 // The grid cells have a uniform projected area. Only the controlled land enters this total.
 const smallArea=componentSizes.reduce((total,size)=>total+size,0)*SMALL_POCKET_AREA_SHARE;
 const external=new Map<number,{vertical:number;horizontal:number;perimV:number;perimH:number}>();
 for(let j=0;j<edges.length;j+=3){
  const id=labels[edges[j]];
  if(id<0||id===mainRed||id===mainBlue||protectedIds[id]||componentSizes[id]<smallArea)continue;
  let lengths=external.get(id);
  if(!lengths){lengths={vertical:0,horizontal:0,perimV:0,perimH:0};external.set(id,lengths);}
  lengths.vertical+=edges[j+1];lengths.horizontal+=edges[j+2];
 }
 if(external.size){
  const {width:w,bounds:b,sea}=grid,dx=(b[2]-b[0])/(w-1),dy=(b[3]-b[1])/(grid.height-1);
  for(let i=0;i<labels.length;i++){
   if(sea?.[i])continue;
   const id=labels[i],lengths=external.get(id);
   if(!lengths)continue;
   const x=i%w;
   lengths.perimV+=Number(x===0||labels[i-1]!==id||Boolean(sea?.[i-1]))+Number(x===w-1||labels[i+1]!==id||Boolean(sea?.[i+1]));
   lengths.perimH+=Number(i<w||labels[i-w]!==id||Boolean(sea?.[i-w]))+Number(i+w>=labels.length||labels[i+w]!==id||Boolean(sea?.[i+w]));
  }
  for(const [id,e] of external){
   const excess=(5*e.vertical-2*e.perimV)*dy+(5*e.horizontal-2*e.perimH)*dx;
   if(excess>Number.EPSILON*8*(e.perimV*dy+e.perimH*dx))protectedIds[id]=1;
  }
 }
 return protectedIds;
}
