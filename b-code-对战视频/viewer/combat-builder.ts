import {fetchCombatCountries,fetchHistoricalCountries} from '../../../2026-052-NomosCore/b-code-图引擎/src/country-directory-client.js';
import {computeFrontField,type EuropeFrontField} from './front-field.js';
import {COMBAT_SIDE_TIERS,resolveControlStyleColors} from './combat-colors.js';
import {NomosFrontModel} from './frontline-model.js';
import type {Bounds,Drive,GridModel,Point,Scene} from '../contracts/battle-types.js';
import type {AreaSelection,FactionTransition,SplitEntitySpec,WarFactions} from '../contracts/settlement.js';
import {apiFetch} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';
import {preparePocketGeography,rasterizeCoastSea} from './pocket-geography.js';
import {EARTH_R,MERCATOR_WORLD_WIDTH} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import {hasHistoricalProvinces} from '../../../2026-052-NomosCore/b-code-图引擎/src/historical-administration.js';
import {battleMap} from './map-geometry.js';

const footprints=new WeakMap<object,WeakMap<typeof apiFetch,Map<string,Promise<any>>>>();

export function historicalControlPolygons(scene:Scene,model:GridModel):Record<string,Point[][][]>|undefined{
 if(!hasHistoricalProvinces(model.historicalYear)||!scene.political.countries)return undefined;
 return Object.fromEntries(Object.entries(scene.political.countries).flatMap(([id,geometry])=>
  geometry.type==='MultiPolygon'?[[id,geometry.coordinates]]:geometry.type==='Polygon'?[[id,[geometry.coordinates]]]:[]));
}

export function loadCombatFootprint(directory:any,country:any,fetcher=apiFetch){
 if(Array.isArray(country?.rings)&&country.rings.length&&Array.isArray(country?.components)&&country.components.length){
  return Promise.resolve(country);
 }
 let byFetcher=footprints.get(directory);
 if(!byFetcher)footprints.set(directory,byFetcher=new WeakMap());
 let byCountry=byFetcher.get(fetcher);
 if(!byCountry)byFetcher.set(fetcher,byCountry=new Map());
 const cached=byCountry.get(country.id);
 if(cached)return cached;
 const request=fetchCombatFootprint(directory,country,fetcher).catch(error=>{
  byCountry.delete(country.id);
  throw error;
 });
 byCountry.set(country.id,request);
 return request;
}

async function fetchCombatFootprint(directory:any,country:any,fetcher:typeof apiFetch){
 const codes=Object.keys(directory.countryCodes??{}).filter(key=>directory.countryCodes[key]===country.id);
 for(const code of codes){
  const boundary=await battleMap(fetcher).getBoundary(code);
  if(!boundary)continue;
  const {components,rings}=buildSyntheticCountryEntry(country.id,country.name,boundary.polygons);
  return {...country,bounds:boundary.bounds,components,rings};
 }
 throw Error('缺少行政区外缘：'+country.name);
}

export {decodeCombatCountriesBinary} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/country-directory.js';
export {fetchCombatCountries,fetchHistoricalCountries,fetchHistoricalCountryResponse} from '../../../2026-052-NomosCore/b-code-图引擎/src/country-directory-client.js';

function ringRowHits(rings:number[][][],bounds:number[],h:number){
 const y1=bounds[3],dy=(y1-bounds[1])/(h-1);
 const rowHits:number[][]=Array.from({length:h},()=>[]);
 for(const ring of rings){
  for(let j=1;j<ring.length;j++){
   const a=ring[j-1],b=ring[j],ay=a[1],by=b[1];
   if(ay===by)continue;
   const yMin=ay<by?ay:by,yMax=ay<by?by:ay;
   let rStart=Math.floor((y1-yMax)/dy),rEnd=Math.ceil((y1-yMin)/dy);
   if(rStart<0)rStart=0;
   if(rEnd>=h)rEnd=h-1;
   if(rStart>rEnd)continue;
   const ax=a[0],slope=(b[0]-ax)/(by-ay);
   for(let row=rStart;row<=rEnd;row++){
    const y=y1-row*dy;
    if((ay>y)!==(by>y))rowHits[row].push(ax+(y-ay)*slope);
   }
  }
 }
 return rowHits;
}

function rasterRows(rowHits:number[][],bounds:number[],w:number,h:number){
 const mask=new Uint8Array(w*h),x0=bounds[0],dx=(bounds[2]-x0)/(w-1);
 for(let row=0;row<h;row++){
  const hits=rowHits[row];
  if(hits.length<2)continue;
  hits.sort((a,b)=>a-b);
  const off=row*w;
  for(let j=0;j+1<hits.length;j+=2){
   const startX=Math.max(0,Math.ceil((hits[j]-x0)/dx)),endX=Math.min(w-1,Math.floor((hits[j+1]-x0)/dx));
   for(let x=startX;x<=endX;x++)mask[off+x]=1;
  }
 }
 return mask;
}

function rasterRings(rings:number[][][],bounds:number[],w:number,h:number){
 return rasterRows(ringRowHits(rings,bounds,h),bounds,w,h);
}

function pointInRing2D(x:number,y:number,ring:Point[]):boolean{
 let inside=false;
 for(let i=0,j=ring.length-1;i<ring.length;j=i++){
  const xi=ring[i][0],yi=ring[i][1],xj=ring[j][0],yj=ring[j][1];
  if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)inside=!inside;
 }
 return inside;
}

function pointInPolys2D(x:number,y:number,polys:Point[][][]):boolean{
 for(const poly of polys){
  if(!poly.length||!pointInRing2D(x,y,poly[0]))continue;
  let inHole=false;
  for(let h=1;h<poly.length;h++)if(pointInRing2D(x,y,poly[h])){inHole=true;break;}
  if(!inHole)return true;
 }
 return false;
}

function polygonInteriorPoint(polys:Point[][][]):Point|undefined{
 let mainPoly:Point[][]|undefined;
 let mainBox:[number,number,number,number]|undefined;
 let maxArea=-1;
 for(const poly of polys){
  if(!poly.length)continue;
  let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
  for(const ring of poly)for(const [x,y] of ring){
   if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
  }
  if(!Number.isFinite(x0))continue;
  const area=(x1-x0)*(y1-y0);
  if(area>maxArea){maxArea=area;mainPoly=poly;mainBox=[x0,y0,x1,y1];}
 }
 if(!mainPoly||!mainBox)return undefined;
 const cx=(mainBox[0]+mainBox[2])*0.5,cy=(mainBox[1]+mainBox[3])*0.5;
 if(pointInPolys2D(cx,cy,[mainPoly]))return[cx,cy];
 // Concave crescent/donut: pick midpoint of widest horizontal scanline crossing inside mainPoly.
 for(const fy of [0.5,0.35,0.65,0.2,0.8]){
  const y=mainBox[1]+(mainBox[3]-mainBox[1])*fy;
  const xs:number[]=[];
  for(const ring of mainPoly){
   for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const ay=ring[j][1],by=ring[i][1];
    if((ay>y)!==(by>y))xs.push(ring[j][0]+(y-ay)*(ring[i][0]-ring[j][0])/(by-ay));
   }
  }
  xs.sort((a,b)=>a-b);
  let bestSpan=0,bestX=cx;
  for(let k=0;k+1<xs.length;k+=2){
   const span=xs[k+1]-xs[k];
   if(span>bestSpan){bestSpan=span;bestX=(xs[k]+xs[k+1])*0.5;}
  }
  if(bestSpan>0&&pointInPolys2D(bestX,y,[mainPoly]))return[bestX,y];
 }
 const p0=mainPoly[0]?.[0];
 return p0?[p0[0],p0[1]]:[cx,cy];
}

export function resolveCityCapital(
 polys:Point[][][]|undefined,
 cities:readonly any[]=[],
 target:string|{city?:string;point?:Point}
):{name:string;point:Point}{
 const query=typeof target==='string'?target.trim():target?.city?.trim();
 const pt=typeof target==='object'&&target&&Array.isArray(target.point)&&target.point.length===2&&target.point.every(Number.isFinite)?target.point:undefined;
 const inside=(x:number,y:number)=>!polys?.length||pointInPolys2D(x,y,polys);
 if(query){
  const q=query.toLowerCase();
  const matches=cities.filter(c=>c&&Number.isFinite(c.x)&&Number.isFinite(c.y)&&
   [c.id,c.name,c.zhName].some(v=>typeof v==='string'&&v.trim().toLowerCase()===q));
  const inPoly=matches.find(c=>inside(c.x,c.y));
  const picked=inPoly??(polys?.length?undefined:matches[0]);
  if(!picked){
   if(matches.length&&polys?.length)throw Error(`目标首都城市「${query}」不在该国当前版图范围内`);
   throw Error(`未找到首都城市「${query}」`);
  }
  const label=String(picked.zhName||picked.name||query).trim();
  return{name:label,point:[Math.round(picked.x),Math.round(picked.y)]};
 }
 if(pt){
  if(!inside(pt[0],pt[1]))throw Error('目标首都坐标不在该国当前版图范围内');
  return{name:'新都',point:[Math.round(pt[0]),Math.round(pt[1])]};
 }
 throw Error('重定都必须指定有效的城市名或坐标');
}

export function resolveSplitTemporaryCapital(
 polys:Point[][][]|undefined,
 cities:readonly any[]=[],
 regions?:readonly (AreaSelection|string)[],
 fallbackName?:string
):{name?:string;point:Point}|undefined{
 if(!polys?.length)return undefined;
 const box=polygonBounds(polys);
 const inside:any[]=[];
 for(const c of cities){
  if(!c||!Number.isFinite(c.x)||!Number.isFinite(c.y))continue;
  if(c.x<box[0]||c.x>box[2]||c.y<box[1]||c.y>box[3])continue;
  if(pointInPolys2D(c.x,c.y,polys))inside.push(c);
 }
 if(inside.length){
  inside.sort((a,b)=>(
   Number(Boolean(b.capital))-Number(Boolean(a.capital))||
   Number(!b.minor)-Number(!a.minor)||
   (Number(b.pop||b.population||0)-Number(a.pop||a.population||0))
  ));
  const best=inside[0];
  const label=String(best.zhName||best.name||'').trim();
  return{...(label?{name:label}:{}),point:[Math.round(best.x),Math.round(best.y)]};
 }
 let pt:Point|undefined;
 for(const r of regions??[]){
  if(r&&typeof r==='object'&&Array.isArray(r.point)&&r.point.length>=2&&Number.isFinite(r.point[0])&&Number.isFinite(r.point[1])){
   if(pointInPolys2D(r.point[0],r.point[1],polys)){pt=[r.point[0],r.point[1]];break;}
  }
 }
 pt??=polygonInteriorPoint(polys);
 if(!pt)return undefined;
 let bestName=fallbackName?`${fallbackName}临时首府`:undefined;
 let bestDist=60_000;
 for(const c of cities){
  if(!c||!Number.isFinite(c.x)||!Number.isFinite(c.y))continue;
  const d=Math.hypot(c.x-pt[0],c.y-pt[1]);
  if(d<bestDist){
   const label=String(c.zhName||c.name||'').trim();
   if(label){bestDist=d;bestName=label;}
  }
 }
 return{...(bestName?{name:bestName}:{}),point:[Math.round(pt[0]),Math.round(pt[1])]};
}

export function registerSplitTemporaryCapitals(
 model:GridModel,
 splitEntities?:Record<string,SplitEntitySpec>,
 countryPolygons?:Record<string,Point[][][]>,
 borders?:Record<string,Point[][][]>
){
 if(!splitEntities)return;
 const participants=model.factions?[...model.factions.red,...model.factions.blue]:(model.participants??[]);
 if(!participants.length)return;
 model.pocketGeography??={capitals:[]};
 const existingCapitals=new Set(model.pocketGeography.capitals);
 const {bounds,width,height,domain}=model;
 const dx=(bounds[2]-bounds[0])/Math.max(1,width-1),dy=(bounds[3]-bounds[1])/Math.max(1,height-1);
 for(const id of participants){
  const sp=splitEntities[id];
  if(!sp)continue;
  const polys=countryPolygons?.[id]??borders?.[id];
  const mask=polys?.length?rasterRings(polys.flat(),bounds,width,height):null;
  let pick=-1;
  const capPt=sp.capital?.point;
  if(Array.isArray(capPt)&&capPt.length>=2&&Number.isFinite(capPt[0])&&Number.isFinite(capPt[1])&&
     capPt[0]>=bounds[0]&&capPt[0]<=bounds[2]&&capPt[1]>=bounds[1]&&capPt[1]<=bounds[3]){
   const gx=Math.max(0,Math.min(width-1,Math.round((capPt[0]-bounds[0])/dx)));
   const gy=Math.max(0,Math.min(height-1,Math.round((bounds[3]-capPt[1])/dy)));
   const ci=gy*width+gx;
   if(domain[ci]&&(!mask||mask[ci]))pick=ci;
   else{
    let bestD2=Infinity;
    for(let oy=-3;oy<=3;oy++){
     const ny=gy+oy;if(ny<0||ny>=height)continue;
     for(let ox=-3;ox<=3;ox++){
      const nx=gx+ox;if(nx<0||nx>=width)continue;
      const ni=ny*width+nx;
      if(!domain[ni]||(mask&&!mask[ni]))continue;
      const d2=ox*ox+oy*oy;
      if(d2<bestD2){bestD2=d2;pick=ni;}
     }
    }
   }
  }
  if(pick<0&&mask){
   let alreadyProtected=false;
   for(const ci of existingCapitals){
    if(mask[ci]){alreadyProtected=true;break;}
   }
   if(alreadyProtected)continue;
   const rankedCities=(model.cities??[]).filter(c=>c&&Number.isFinite(c.x)&&Number.isFinite(c.y)).slice().sort((a:any,b:any)=>(
    Number(Boolean(b.capital))-Number(Boolean(a.capital))||
    Number(!b.minor)-Number(!a.minor)||
    (Number(b.pop||b.population||0)-Number(a.pop||a.population||0))
   ));
   for(const city of rankedCities){
    const gx=Math.round((city.x-bounds[0])/dx),gy=Math.round((bounds[3]-city.y)/dy);
    if(gx<0||gx>=width||gy<0||gy>=height)continue;
    const ci=gy*width+gx;
    if(domain[ci]&&mask[ci]){pick=ci;break;}
   }
   if(pick<0){
    let sumX=0,sumY=0,count=0;
    for(let i=0;i<mask.length;i++){
     if(!domain[i]||!mask[i])continue;
     sumX+=i%width;sumY+=Math.floor(i/width);count++;
    }
    if(count>0){
     const cx=sumX/count,cy=sumY/count;
     let bestD2=Infinity;
     for(let i=0;i<mask.length;i++){
      if(!domain[i]||!mask[i])continue;
      const gx=i%width,gy=Math.floor(i/width);
      const d2=(gx-cx)*(gx-cx)+(gy-cy)*(gy-cy);
      if(d2<bestD2){bestD2=d2;pick=i;}
     }
    }
   }
  }
  if(sp.capital&&mask&&pick>=0){
   for(let k=model.pocketGeography.capitals.length-1;k>=0;k--){
    const ci=model.pocketGeography.capitals[k];
    if(ci!==pick&&mask[ci]){
     model.pocketGeography.capitals.splice(k,1);
     existingCapitals.delete(ci);
    }
   }
  }
  if(pick>=0&&!existingCapitals.has(pick)){
   existingCapitals.add(pick);
   model.pocketGeography.capitals.push(pick);
  }
  if(sp.capital&&mask&&(model.cities?.length??0)>0){
   const capName=(sp.capital.name||'').trim().toLowerCase();
   const capPt=sp.capital.point;
   for(const c of model.cities!){
    if(!c||!Number.isFinite(c.x)||!Number.isFinite(c.y))continue;
    const gx=Math.round((c.x-bounds[0])/dx),gy=Math.round((bounds[3]-c.y)/dy);
    if(gx<0||gx>=width||gy<0||gy>=height)continue;
    const ci=gy*width+gx;
    if(!mask[ci])continue;
    const ca=c as any;
    const isTarget=(capName&&[ca.id,ca.name,ca.zhName].some(v=>typeof v==='string'&&v.trim().toLowerCase()===capName))||
     (capPt&&Math.hypot(c.x-capPt[0],c.y-capPt[1])<15000);
    c.capital=Boolean(isTarget);
   }
  }
 }
}

function rasterThirdCountries(
 countriesData:{countries?:{id:string;bounds:Bounds;rings:Point[][];components?:{bounds:Bounds;first:number;count:number}[]}[]},
 excluded:ReadonlySet<string>,
 borders:Record<string,Point[][][]>,
 bounds:Bounds,
 width:number,
 height:number
):Uint8Array{
 const intersects=(b:Bounds)=>b[0]<=bounds[2]&&b[2]>=bounds[0]&&b[1]<=bounds[3]&&b[3]>=bounds[1];
 const thirdCountries=new Uint8Array(width*height);
 const mark=(rings:Point[][])=>{
  const mask=rasterRings(rings,bounds,width,height);
  for(let i=0;i<mask.length;i++)thirdCountries[i]|=mask[i];
 };
 for(const country of countriesData.countries??[]){
  if(excluded.has(country.id)||Object.hasOwn(borders,country.id)||!intersects(country.bounds))continue;
  const components=country.components?.filter(component=>intersects(component.bounds));
  if(components?.length===0)continue;
  const rings=country.rings;
  mark(components?components.flatMap(({first,count})=>rings.slice(first,first+count)):rings);
 }
 for(const [id,polygons] of Object.entries(borders)){
  if(!excluded.has(id)&&polygons.length&&intersects(polygonBounds(polygons)))mark(polygons.flat());
 }
 return thirdCountries;
}

export async function prepareBattlePocketGeography(model:GridModel,fetcher=apiFetch,options?:{
 countriesData?:{year?:number;countries:{id:string;bounds:Bounds;rings:Point[][];components?:{bounds:Bounds;first:number;count:number}[]}[]};
 participants?:readonly string[];
 annexedCountries?:ReadonlySet<string>;
 borders?:Record<string,Point[][][]>;
 countryPolygons?:Record<string,Point[][][]>;
 splitEntities?:Record<string,SplitEntitySpec>;
 historicalYear?:number|null;
 coastSea?:Uint8Array;
 thirdCountries?:Uint8Array;
}){
 if(model.pocketGeography?.externalEdges){
  registerSplitTemporaryCapitals(model,options?.splitEntities,options?.countryPolygons,options?.borders);
  return;
 }
 const data=options?.countriesData??(options?.historicalYear!=null?(await fetchHistoricalCountries(options.historicalYear,fetcher)).data:(await fetchCombatCountries(fetcher)).data);
 const participants=model.factions?[...model.factions.red,...model.factions.blue]:model.participants;
 const activeParticipants=options?.participants??participants??[];
 const excluded=new Set([...activeParticipants,...(options?.annexedCountries??[])]);
 const borders=options?.borders??{};
 const {bounds,width,height}=model;
 const thirdCountries=options?.thirdCountries&&options.thirdCountries.length===width*height
  ?options.thirdCountries
  :rasterThirdCountries(data,excluded,borders,bounds,width,height);
 const cityYear=options?.historicalYear??(typeof data?.year==='number'?data.year:null);
 await preparePocketGeography(model,thirdCountries,fetcher,cityYear,options?.coastSea);
 registerSplitTemporaryCapitals(model,options?.splitEntities,options?.countryPolygons,borders);
}

// Keep reusable intersections for the two most recent grids. Combining intersections
// before filling preserves the original even/odd rule for overlapping and shared rings.
const coalitionRowGrids=new Map<string,WeakMap<number[][][][],number[][]>>();
function rasterCoalition(parts:number[][][][][],bounds:Bounds,w:number,h:number){
 const key=[h,...bounds].join('/');
 let cache=coalitionRowGrids.get(key);
 coalitionRowGrids.delete(key);
 coalitionRowGrids.set(key,cache??=new WeakMap());
 if(coalitionRowGrids.size>2)coalitionRowGrids.delete(coalitionRowGrids.keys().next().value!);
 const rows=Array.from({length:h},()=>[] as number[]);
 for(const country of parts){
  let hits=cache.get(country);
  if(!hits)cache.set(country,hits=ringRowHits(country.flat(),bounds,h));
  for(let row=0;row<h;row++)for(const x of hits[row])rows[row].push(x);
 }
 return rasterRows(rows,bounds,w,h);
}

function buildAustriaCzechiaCampaign(metric:number){
 const thrust=(id:string,kind:'attack'|'defend',actor:'Austria'|'Czechia',from:[number,number],to:[number,number],start:number,duration:number,sectorWorld:number,pressureWorld:number,caption:string,rampSeconds=1)=>{
  const dx=to[0]-from[0],dy=to[1]-from[1],distWorld=Math.hypot(dx,dy);
  const headingDegrees=Math.atan2(dy,dx)*180/Math.PI;
  const drive:Drive={kind,actor,x:from[0],y:from[1],headingDegrees,start,duration,rampSeconds,lengthMetres:distWorld/metric,sectorMetres:sectorWorld/metric,pressureGroundMetresPerSecond:pressureWorld/metric};
  return{drive,command:{...drive,id,caption,from,to}};
 };
 const specs=[
  thrust('01-cz-morava-probe','attack','Czechia',[1765000,6268000],[1795000,6192000],1,13,38000,20000,'第一幕 · 捷军南压伊赫拉瓦—兹诺伊莫廊道',0.8),
  thrust('02-at-linz-feint','attack','Austria',[1595000,6190000],[1615000,6288000],6,14,42000,24000,'第一幕 · 奥军林茨前锋北推布杰约维采南麓',0.8),
  thrust('03-at-marchfeld-push','attack','Austria',[1838000,6188000],[1852000,6295000],19,16,54000,38000,'第二幕 · 奥军主力沿摩拉瓦河谷强渡直指布热茨拉夫',1.2),
  thrust('04-cz-sumava-counter','attack','Czechia',[1575000,6248000],[1588000,6168000],24,15,44000,29000,'第二幕 · 捷克西翼钳形南下反压林茨北岸',1.0),
  thrust('05-cz-dyje-defend','defend','Czechia',[1820000,6278000],[1878000,6265000],34,12,36000,24000,'第二幕 · 捷方在布尔诺南郊迪耶河网构筑反击防线',0.8),
  thrust('06-at-danube-stabilize','defend','Austria',[1560000,6195000],[1635000,6208000],45,13,38000,26000,'第三幕 · 奥军稳固多瑙河北岸林茨突出部防线',0.8),
  thrust('07-at-brno-breakthrough','attack','Austria',[1768000,6212000],[1846000,6312000],47,21,58000,48000,'第三幕 · 奥军中央集团穿透兹诺伊莫直插布尔诺',1.4),
  thrust('08-cz-ostrava-flank','attack','Czechia',[1938000,6338000],[1882000,6236000],56,16,46000,32000,'第三幕 · 捷克俄斯特拉发援军南下侧击布尔诺东翼',1.1),
  thrust('09-at-bohemia-expand','attack','Austria',[1605000,6235000],[1612000,6358000],70,16,48000,36000,'第四幕 · 奥军西线再度发力北进波希米亚高地',1.2),
  thrust('10-cz-morava-counter','attack','Czechia',[1878000,6288000],[1822000,6195000],72,16,44000,38000,'第四幕 · 捷方沿摩拉瓦走廊反攻压缩奥军突出部',1.1)
 ];
 const events=[
  {id:'ac-01',time:1,duration:10,text:'奥捷边界拉锯打响：捷方抢先南压兹诺伊莫，奥军林茨北指响应。'},
  {id:'ac-02',time:18,duration:14,text:'奥军自维也纳沿摩拉瓦河谷强攻，捷克西翼同步反击林茨北岸。'},
  {id:'ac-03',time:34,duration:11,text:'布尔诺南郊迪耶河一线筑垒相持，双方围绕河网分水岭激烈争夺。'},
  {id:'ac-04',time:47,duration:20,text:'奥军中央集团强突布尔诺外围，捷军东翼援兵南下反侧击。'},
  {id:'ac-05',time:70,duration:20,text:'终局双线攻防：波希米亚北进与摩拉瓦反攻重塑奥捷新防线。'}
 ];
 return{duration:90,drives:specs.map(s=>s.drive),commands:specs.map(s=>s.command),events};
}

export interface BuildCombatOptions {
 seed?:number;
 duration?:number;
 resolution?:[number,number];
 fps?:number;
 title?:string;
 fieldStrength?:number;
 temperature?:number;
 temperatureMin?:number;
 surgeKm?:number;
 includeDefaultCampaign?:boolean;
 skipField?:boolean;
 trafficRevision?:string;
 landscapeModel?:0|1;
 historicalYear?:number|null;
 annexedCountries?:ReadonlySet<string>;
 splitEntities?:Record<string,SplitEntitySpec>;
 bounds?:Bounds;
 requiredBounds?:Bounds|null;
 forcedBounds?:Bounds|null;
}

export function resolveCountryEntry(countriesData:any,query:string,exactOnly=false){
 if(!countriesData?.countries)return null;
 const q=query.trim().toLowerCase();
 const exact=countriesData.countries.find((c:any)=>c.id.toLowerCase()===q||c.name?.toLowerCase()===q);
 if(exact)return exact;
 const aliases:Record<string,string>=countriesData.aliases||{};
 const alias=Object.keys(aliases).find(name=>name.toLowerCase()===q);
 if(alias){
  const match=countriesData.countries.find((c:any)=>c.id===aliases[alias]);
  if(match)return match;
 }
 return exactOnly?null:countriesData.countries.find((c:any)=>c.id.toLowerCase().includes(q)||c.name?.toLowerCase().includes(q))||null;
}

const countryPartsCache=new WeakMap<object,Point[][][]>();
function countryComponents(country:any):Point[][][]{
 let polygons=countryPartsCache.get(country);
 if(!polygons){
  const rings=country.rings as Point[][];
  const components=country.components?.length?country.components:[{first:0,count:rings.length}];
  polygons=components.map(({first,count}:{first:number;count:number})=>rings.slice(first,first+count)) as Point[][][];
  countryPartsCache.set(country,polygons);
 }
 return polygons;
}

const partBounds=new WeakMap<number[][][][],Bounds>();
function polygonBounds(parts:number[][][][]):Bounds{
 let bounds=partBounds.get(parts);
 if(bounds)return bounds;
 bounds=[Infinity,Infinity,-Infinity,-Infinity];
 for(const polygon of parts)for(const ring of polygon)for(const [x,y] of ring){
  if(x<bounds[0])bounds[0]=x;if(y<bounds[1])bounds[1]=y;
  if(x>bounds[2])bounds[2]=x;if(y>bounds[3])bounds[3]=y;
 }
 partBounds.set(parts,bounds);
 return bounds;
}

// Keep national geometry intact. Only the grid and automatic camera need a regional extent.
const componentMetrics=new WeakMap<Point[][],{box:Bounds;area:number}>();
function componentMetric(polygon:Point[][]){
 let metric=componentMetrics.get(polygon);
 if(metric)return metric;
 const box=polygonBounds([polygon]);
 const shell=polygon[0]??[];
 let twiceArea=0;
 for(let i=1;i<shell.length;i++){
  const [x,y]=shell[i-1],[xx,yy]=shell[i];
  twiceArea+=(x-box[0])*(yy-box[1])-(xx-box[0])*(y-box[1]);
 }
 const projection=Math.cosh((box[1]+box[3])/(2*EARTH_R));
 metric={box,area:Math.abs(twiceArea)/(projection*projection)};
 componentMetrics.set(polygon,metric);
 return metric;
}

function boxGap(a:Bounds,b:Bounds){
 return Math.hypot(Math.max(0,a[0]-b[2],b[0]-a[2]),Math.max(0,a[1]-b[3],b[1]-a[3]));
}

function wrappedBoxGap(a:Bounds,b:Bounds){
 const ac=(a[0]+a[2])*.5,bc=(b[0]+b[2])*.5;
 const shift=Math.round((ac-bc)/MERCATOR_WORLD_WIDTH)*MERCATOR_WORLD_WIDTH;
 return shift?boxGap(a,[b[0]+shift,b[1],b[2]+shift,b[3]]):boxGap(a,b);
}

// A globe camera may cross the map seam. Remove the largest empty longitude interval.
function globeOverviewBounds(boxes:Bounds[],flat:Bounds):Bounds|undefined{
 if(flat[2]-flat[0]<MERCATOR_WORLD_WIDTH/2||!boxes.length)return;
 const sorted=boxes.slice().sort((a,b)=>a[0]-b[0]);
 let east=sorted[0][2],gap=0,west=flat[0],end=flat[2];
 for(const box of sorted){
  if(box[0]-east>gap){gap=box[0]-east;west=box[0];end=east+MERCATOR_WORLD_WIDTH;}
  east=Math.max(east,box[2]);
 }
 if(end-west>=flat[2]-flat[0])return;
 if((west+end)*.5>MERCATOR_WORLD_WIDTH/2){west-=MERCATOR_WORLD_WIDTH;end-=MERCATOR_WORLD_WIDTH;}
 return [west,flat[1],end,flat[3]];
}

function regionalPolygons(polygons:Point[][][],contacts:Bounds[]){
 if(polygons.length<=1)return polygons;
 const metrics=polygons.map(componentMetric);
 const queue:number[]=[];
 let largest=0;
 for(const [i,{area,box}] of metrics.entries()){
  if(area>metrics[largest].area)largest=i;
  if(contacts.some(edge=>boxGap(box,edge)<=100))queue.push(i);
 }
 if(!queue.length)queue.push(largest);
 const remaining=new Set(metrics.keys());
 for(const seed of queue)remaining.delete(seed);
 // Walk between adjacent islands, so an extended chain can exceed the gap limit.
 // Measure the sea gap in ground metres at the latitude between the components.
 for(let i=0;i<queue.length&&remaining.size;i++){
  const a=metrics[queue[i]].box;
  for(const j of remaining){
   const b=metrics[j].box;
   const midY=(Math.max(a[1],b[1])+Math.min(a[3],b[3]))*.5;
   if(wrappedBoxGap(a,b)>450000*Math.cosh(midY/EARTH_R))continue;
   remaining.delete(j);queue.push(j);
  }
 }
 return remaining.size?polygons.filter((_,i)=>!remaining.has(i)):polygons;
}

function regionalExtent(countries:Map<string,Point[][][]>,borders:any[],extraContact:Bounds|null=null){
 const boxes:Bounds[]=extraContact?[extraContact]:[];
 for(const [id,polygons] of countries){
  const contacts=borders.filter(line=>line.left===id||line.right===id).map(line=>line.bounds as Bounds);
  for(const polygon of regionalPolygons(polygons,contacts))boxes.push(componentMetric(polygon).box);
 }
 const flat:Bounds=[Infinity,Infinity,-Infinity,-Infinity];
 for(const [west,south,east,north] of boxes){
  flat[0]=Math.min(flat[0],west);flat[1]=Math.min(flat[1],south);
  flat[2]=Math.max(flat[2],east);flat[3]=Math.max(flat[3],north);
 }
 return {flat,globe:globeOverviewBounds(boxes,flat)};
}

export async function countryCameraBounds(directory:any,ids:string[],scene:Scene|null,globe:boolean){
 const polygons=new Map<string,Point[][][]>();
 for(const id of ids){
  const entry=resolveCountryEntry(directory,id,true);
  const key=entry?.id??id;
  const current=scene?.political.countries?.[key];
  if(current?.type==='MultiPolygon')polygons.set(key,current.coordinates);
  else if(scene?.cumulativeBorders?.[key])polygons.set(key,scene.cumulativeBorders[key]);
  else if(entry)polygons.set(key,countryComponents(await loadCombatFootprint(directory,entry)));
 }
 if(!polygons.size)return null;
 const borders=(directory.borders??[]).filter((line:any)=>polygons.has(line.left)&&polygons.has(line.right));
 const region=regionalExtent(polygons,borders);
 if(!Number.isFinite(region.flat[0]))return null;
 return globe?region.globe??region.flat:region.flat;
}

const boundaryRuns=new WeakMap<number[][][][],Bounds[]>();
function polygonBoundaryRuns(parts:number[][][][]):Bounds[]{
 let runs=boundaryRuns.get(parts);
 if(runs)return runs;
 runs=[];
 for(const polygon of parts)for(const ring of polygon){
  for(let start=0;start<ring.length-1;start+=32){
   const box:Bounds=[Infinity,Infinity,-Infinity,-Infinity];
   for(let i=start;i<=Math.min(start+32,ring.length-1);i++){
    const [x,y]=ring[i];
    box[0]=Math.min(box[0],x);box[1]=Math.min(box[1],y);
    box[2]=Math.max(box[2],x);box[3]=Math.max(box[3],y);
   }
   runs.push(box);
  }
 }
 boundaryRuns.set(parts,runs);
 return runs;
}

// Treaty footprints can share borders absent from the original country directory.
// Sweep short runs of boundary segments. Their overlapping boxes conservatively
// cover contact even when the two polygons use different vertex spacing.
function footprintContactBounds(parts:Map<string,number[][][][]>,redIds:string[],blueIds:string[]):Bounds|null{
 const runs:{box:Bounds;side:number}[]=[];
 for(const [side,ids] of [redIds,blueIds].entries()){
  for(const id of ids)for(const box of polygonBoundaryRuns(parts.get(id)!))runs.push({box,side});
 }
 runs.sort((a,b)=>a.box[0]-b.box[0]);
 const active:[Bounds[],Bounds[]]=[[],[]];
 const contact:Bounds=[Infinity,Infinity,-Infinity,-Infinity];
 for(const {box,side} of runs){
  const others=active[1-side];
  let kept=0;
  for(const other of others){
   if(other[2]<box[0]-100)continue;
   others[kept++]=other;
   const south=Math.max(box[1],other[1]),north=Math.min(box[3],other[3]);
   if(south>north+100)continue;
   const east=Math.min(box[2],other[2]);
   contact[0]=Math.min(contact[0],box[0],east);contact[1]=Math.min(contact[1],south,north);
   contact[2]=Math.max(contact[2],box[0],east);contact[3]=Math.max(contact[3],south,north);
  }
  others.length=kept;
  active[side].push(box);
 }
 return Number.isFinite(contact[0])?contact:null;
}

// Maritime pairs face each other across coastal waters beyond any short land border.
// Sweep boundary runs within regional maritime reach where coarse sea cells lie between them.
function maritimeContactBounds(
 parts:Map<string,number[][][][]>,
 redIds:string[],
 blueIds:string[],
 borders:any[],
 coarseBounds:Bounds,
 coarseSea:Uint8Array,
 cw:number,
 ch:number
):Bounds|null{
 const runs:{box:Bounds;side:number}[]=[];
 for(const [side,ids] of [redIds,blueIds].entries()){
  for(const id of ids){
   const raw=parts.get(id);
   if(!raw?.length)continue;
   const contacts=borders.filter((l:any)=>l.left===id||l.right===id).map((l:any)=>l.bounds as Bounds);
   const regional=regionalPolygons(raw as Point[][][],contacts);
   for(const box of polygonBoundaryRuns(regional))runs.push({box,side});
  }
 }
 if(!runs.length)return null;
 runs.sort((a,b)=>a.box[0]-b.box[0]);
 const cdx=(coarseBounds[2]-coarseBounds[0])/Math.max(1,cw-1);
 const cdy=(coarseBounds[3]-coarseBounds[1])/Math.max(1,ch-1);
 const hasSeaInBox=(x0:number,y0:number,x1:number,y1:number)=>{
  const gx0=Math.max(0,Math.floor((x0-coarseBounds[0])/cdx)-1);
  const gx1=Math.min(cw-1,Math.ceil((x1-coarseBounds[0])/cdx)+1);
  const gy0=Math.max(0,Math.floor((coarseBounds[3]-y1)/cdy)-1);
  const gy1=Math.min(ch-1,Math.ceil((coarseBounds[3]-y0)/cdy)+1);
  for(let gy=gy0;gy<=gy1;gy++){
   const row=gy*cw;
   for(let gx=gx0;gx<=gx1;gx++)if(coarseSea[row+gx])return true;
  }
  return false;
 };
 const active:[Bounds[],Bounds[]]=[[],[]];
 const contact:Bounds=[Infinity,Infinity,-Infinity,-Infinity];
 const maxGroundGap=220_000;
 for(const {box,side} of runs){
  const midLat=2*Math.atan(Math.exp(0.5*(box[1]+box[3])/EARTH_R))-Math.PI*0.5;
  const maxMercGap=maxGroundGap/Math.max(0.2,Math.cos(midLat));
  const others=active[1-side];
  let kept=0;
  for(const other of others){
   if(other[2]<box[0]-maxMercGap)continue;
   others[kept++]=other;
   const south=Math.max(box[1],other[1]),north=Math.min(box[3],other[3]);
   if(south>north+maxMercGap)continue;
   const wx0=Math.min(box[0],other[0]),wy0=Math.min(box[1],other[1]);
   const wx1=Math.max(box[2],other[2]),wy1=Math.max(box[3],other[3]);
   if(!hasSeaInBox(wx0,wy0,wx1,wy1))continue;
   contact[0]=Math.min(contact[0],wx0);contact[1]=Math.min(contact[1],wy0);
   contact[2]=Math.max(contact[2],wx1);contact[3]=Math.max(contact[3],wy1);
  }
  others.length=kept;
  active[side].push(box);
 }
 return Number.isFinite(contact[0])?contact:null;
}

class MinDistHeap {
 private idx:Int32Array;
 private dist:Float64Array;
 size=0;
 constructor(cap:number){
  this.idx=new Int32Array(cap);
  this.dist=new Float64Array(cap);
 }
 push(cell:number,d:number){
  if(this.size>=this.idx.length){
   const nextIdx=new Int32Array(this.idx.length*2);nextIdx.set(this.idx);this.idx=nextIdx;
   const nextDist=new Float64Array(this.dist.length*2);nextDist.set(this.dist);this.dist=nextDist;
  }
  let pos=this.size++;
  while(pos>0){
   const parent=(pos-1)>>1;
   if(this.dist[parent]<=d)break;
   this.idx[pos]=this.idx[parent];
   this.dist[pos]=this.dist[parent];
   pos=parent;
  }
  this.idx[pos]=cell;
  this.dist[pos]=d;
 }
 pop():[number,number]{
  const topIdx=this.idx[0],topDist=this.dist[0];
  const last=--this.size;
  if(last>0){
   const c=this.idx[last],d=this.dist[last];
   let pos=0;
   while(true){
    const l=pos*2+1,r=l+1;
    if(l>=last)break;
    const best=r<last&&this.dist[r]<this.dist[l]?r:l;
    if(this.dist[best]>=d)break;
    this.idx[pos]=this.idx[best];
    this.dist[pos]=this.dist[best];
    pos=best;
   }
   this.idx[pos]=c;
   this.dist[pos]=d;
  }
  return [topIdx,topDist];
 }
}

function waterDistanceField(
 w:number,
 h:number,
 bounds:Bounds,
 water:Uint8Array,
 seedMask:ArrayLike<number>,
 excludeMask:ArrayLike<number>
):Float64Array{
 const n=w*h;
 const dist=new Float64Array(n).fill(Infinity);
 const heap=new MinDistHeap(Math.max(256,w+h));
 for(let i=0;i<n;i++){
  if(seedMask[i]&&!excludeMask[i]){dist[i]=0;heap.push(i,0);}
 }
 const dxWorld=(bounds[2]-bounds[0])/Math.max(1,w-1);
 const dyWorld=(bounds[3]-bounds[1])/Math.max(1,h-1);
 const rowScale=new Float64Array(h);
 for(let y=0;y<h;y++){
  const wy=bounds[3]-y*dyWorld;
  const lat=2*Math.atan(Math.exp(wy/EARTH_R))-Math.PI*0.5;
  rowScale[y]=Math.max(0.15,Math.min(1,Math.cos(lat)));
 }
 while(heap.size>0){
  const [cur,d]=heap.pop();
  if(d>dist[cur])continue;
  const x=cur%w,y=(cur-x)/w;
  const sx=dxWorld*rowScale[y],sy=dyWorld*rowScale[y];
  for(let oy=-1;oy<=1;oy++){
   const ny=y+oy;if(ny<0||ny>=h)continue;
   for(let ox=-1;ox<=1;ox++){
    if(!ox&&!oy)continue;
    const nx=x+ox;if(nx<0||nx>=w)continue;
    const ni=ny*w+nx;
    if(!water[ni])continue;
    const step=ox&&oy?Math.hypot(sx,sy):(ox?sx:sy);
    const nd=d+step;
    if(nd<dist[ni]){dist[ni]=nd;heap.push(ni,nd);}
   }
  }
 }
 return dist;
}

function buildMaritimeTheater(
 w:number,
 h:number,
 bounds:Bounds,
 ma:Uint8Array,
 mb:Uint8Array,
 coastSea:Uint8Array,
 thirdCountries:Uint8Array
):{seaMask:Uint8Array;distRed:Float64Array;distBlue:Float64Array}|null{
 const n=w*h;
 const water=new Uint8Array(n);
 const isWarring=(i:number)=>Boolean(ma[i]||mb[i]);
 for(let y=0;y<h;y++){
  const row=y*w;
  for(let x=0;x<w;x++){
   const i=row+x;
   if(ma[i]||mb[i]||thirdCountries[i])continue;
   if(coastSea[i]){water[i]=1;continue;}
   // Seal 1-cell polygon-vs-coastline slivers along shorelines.
   let nearLand=false,nearCoast=false;
   for(const ni of [x?i-1:-1,x+1<w?i+1:-1,y?i-w:-1,y+1<h?i+w:-1]){
    if(ni<0)continue;
    if(isWarring(ni))nearLand=true;
    if(coastSea[ni])nearCoast=true;
   }
   if(nearLand&&nearCoast)water[i]=1;
  }
 }
 const distRed=waterDistanceField(w,h,bounds,water,ma,mb);
 const distBlue=waterDistanceField(w,h,bounds,water,mb,ma);
 let minGapM=Infinity;
 for(let i=0;i<n;i++){
  if(!water[i])continue;
  const s=distRed[i]+distBlue[i];
  if(s<minGapM)minGapM=s;
 }
 if(!Number.isFinite(minGapM))return null;
 const reachM=Math.max(320_000,Math.min(2_400_000,minGapM*0.75+220_000));
 const corridorM=Math.max(520_000,Math.min(4_000_000,minGapM*1.35+320_000));
 const seaMask=new Uint8Array(n);
 let any=false;
 for(let i=0;i<n;i++){
  if(water[i]&&distRed[i]<=reachM&&distBlue[i]<=reachM&&(distRed[i]+distBlue[i])<=corridorM){
   seaMask[i]=1;
   any=true;
  }
 }
 return any?{seaMask,distRed,distBlue}:null;
}

const fieldGrids=new WeakMap<typeof apiFetch,Map<string,Promise<EuropeFrontField>>>();
function coalitionFrontField(bounds:Bounds,w:number,h:number,fetcher:typeof apiFetch,trafficRevision:string|undefined,landscapeModel:0|1){
 let grids=fieldGrids.get(fetcher);
 if(!grids)fieldGrids.set(fetcher,grids=new Map());
 const key=[w,h,...bounds,trafficRevision,landscapeModel].join('/');
 const field=grids.get(key)??computeFrontField(bounds,w,h,fetcher,trafficRevision,landscapeModel).catch(error=>{
  grids.delete(key);
  throw error;
 });
 grids.delete(key);
 grids.set(key,field);
 if(grids.size>2)grids.delete(grids.keys().next().value!);
 return field;
}

export function unionBounds(a?:Bounds|null,b?:Bounds|null):Bounds|null{
 if(!a&&!b)return null;
 if(!a)return[...b!] as Bounds;
 if(!b)return[...a] as Bounds;
 return[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])];
}

export function computeCombatGridBounds(
 full:[number,number,number,number],
 edge:[number,number,number,number]|null,
 opts?:{requiredBounds?:Bounds|null;tight?:boolean}
):[number,number,number,number]{
 const fullSpan=Math.max(full[2]-full[0],full[3]-full[1],100);
 let box:[number,number,number,number]=full;
 const target=unionBounds(edge,opts?.requiredBounds);
 // Focus the solver grid around the active frontline theater (and all isolated pockets), expanding dynamically as needed.
 if(target&&(opts?.tight||fullSpan>1_100_000)){
  const targetSpan=Math.max(target[2]-target[0],target[3]-target[1],100_000);
  const margin=Math.min(900_000,Math.max(220_000,targetSpan*0.45));
  let x0=Math.max(full[0],target[0]-margin),y0=Math.max(full[1],target[1]-margin);
  let x1=Math.min(full[2],target[2]+margin),y1=Math.min(full[3],target[3]+margin);
  const minSpan=Math.min(fullSpan,Math.max(600_000,targetSpan*1.8));
  if(x1-x0<minSpan&&full[2]-full[0]>minSpan){
   const cx=(x0+x1)*0.5;
   x0=Math.max(full[0],cx-minSpan*0.5);x1=Math.min(full[2],x0+minSpan);
   if(x1-x0<minSpan)x0=Math.max(full[0],x1-minSpan);
  }
  if(y1-y0<minSpan&&full[3]-full[1]>minSpan){
   const cy=(y0+y1)*0.5;
   y0=Math.max(full[1],cy-minSpan*0.5);y1=Math.min(full[3],y0+minSpan);
   if(y1-y0<minSpan)y0=Math.max(full[1],y1-minSpan);
  }
  const fitted:[number,number,number,number]=[x0,y0,x1,y1];
  const fittedSpan=Math.max(fitted[2]-fitted[0],fitted[3]-fitted[1]);
  if(fitted[2]>fitted[0]&&fitted[3]>fitted[1]&&fittedSpan<fullSpan*0.85)box=fitted;
 }
 const pad=Math.max(box[2]-box[0],box[3]-box[1],100)*.02;
 return [box[0]-pad,box[1]-pad,box[2]+pad,box[3]+pad];
}

export function isCombatGridCropped(gridBounds:Bounds,fullBounds?:Bounds|null):boolean{
 if(!fullBounds)return false;
 const fullSpan=Math.max(fullBounds[2]-fullBounds[0],fullBounds[3]-fullBounds[1],100);
 const edgeTol=Math.max(20_000,fullSpan*0.025);
 return(
  gridBounds[0]>fullBounds[0]+edgeTol||
  gridBounds[2]<fullBounds[2]-edgeTol||
  gridBounds[1]>fullBounds[1]+edgeTol||
  gridBounds[3]<fullBounds[3]-edgeTol
 );
}

export function needsCombatGridExpansion(gridBounds:Bounds,fullBounds?:Bounds|null,probeBounds?:Bounds|null):boolean{
 if(!fullBounds||!probeBounds)return false;
 const fullSpan=Math.max(fullBounds[2]-fullBounds[0],fullBounds[3]-fullBounds[1],100);
 const edgeTol=Math.max(20_000,fullSpan*0.025);
 const gw=gridBounds[2]-gridBounds[0],gh=gridBounds[3]-gridBounds[1];
 const trigX=Math.max(40_000,gw*0.16),trigY=Math.max(40_000,gh*0.16);
 return(
  (gridBounds[0]>fullBounds[0]+edgeTol&&probeBounds[0]<=gridBounds[0]+trigX)||
  (gridBounds[2]<fullBounds[2]-edgeTol&&probeBounds[2]>=gridBounds[2]-trigX)||
  (gridBounds[1]>fullBounds[1]+edgeTol&&probeBounds[1]<=gridBounds[1]+trigY)||
  (gridBounds[3]<fullBounds[3]-edgeTol&&probeBounds[3]>=gridBounds[3]-trigY)
 );
}

export function computeExpandedCombatGridBounds(gridBounds:Bounds,fullBounds:Bounds,probeBounds?:Bounds|null):Bounds{
 const fullSpan=Math.max(fullBounds[2]-fullBounds[0],fullBounds[3]-fullBounds[1],100);
 const curSpan=Math.max(gridBounds[2]-gridBounds[0],gridBounds[3]-gridBounds[1],100_000);
 const probe=unionBounds(gridBounds,probeBounds)??gridBounds;
 const edgeTol=Math.max(20_000,fullSpan*0.025);
 const trigX=Math.max(40_000,(gridBounds[2]-gridBounds[0])*0.16);
 const trigY=Math.max(40_000,(gridBounds[3]-gridBounds[1])*0.16);
 const growMain=Math.min(1_200_000,Math.max(350_000,curSpan*0.55));
 const growSide=Math.min(600_000,Math.max(160_000,curSpan*0.22));
 let x0=gridBounds[0],y0=gridBounds[1],x1=gridBounds[2],y1=gridBounds[3];
 if(x0>fullBounds[0]+edgeTol)x0=Math.max(fullBounds[0],Math.min(x0,probe[0])-(probe[0]<=gridBounds[0]+trigX?growMain:growSide));
 else x0=fullBounds[0];
 if(x1<fullBounds[2]-edgeTol)x1=Math.min(fullBounds[2],Math.max(x1,probe[2])+(probe[2]>=gridBounds[2]-trigX?growMain:growSide));
 else x1=fullBounds[2];
 if(y0>fullBounds[1]+edgeTol)y0=Math.max(fullBounds[1],Math.min(y0,probe[1])-(probe[1]<=gridBounds[1]+trigY?growMain:growSide));
 else y0=fullBounds[1];
 if(y1<fullBounds[3]-edgeTol)y1=Math.min(fullBounds[3],Math.max(y1,probe[3])+(probe[3]>=gridBounds[3]-trigY?growMain:growSide));
 else y1=fullBounds[3];
 if(Math.max(x1-x0,y1-y0)>=fullSpan*0.85){
  x0=fullBounds[0];y0=fullBounds[1];x1=fullBounds[2];y1=fullBounds[3];
 }
 const pad=Math.max(x1-x0,y1-y0,100)*0.02;
 return[x0-pad,y0-pad,x1+pad,y1+pad];
}

export function rescaleDrivesForMetric(drives:readonly Drive[],prevMetric:number,nextMetric:number):Drive[]{
 if(!Number.isFinite(prevMetric)||!Number.isFinite(nextMetric)||prevMetric<=0||nextMetric<=0||Math.abs(prevMetric-nextMetric)<1e-9){
  return drives.map(d=>({...d}));
 }
 const r=prevMetric/nextMetric;
 return drives.map(d=>({
  ...d,
  lengthMetres:d.lengthMetres*r,
  sectorMetres:d.sectorMetres*r,
  pressureGroundMetresPerSecond:d.pressureGroundMetresPerSecond*r
 }));
}

const DEFAULT_PEACETIME_BOUNDS:Bounds=[-3757032.814272983,2504688.542848654,6261721.357121639,12523442.714243278];

export function buildPeacetimeScene(options:BuildCombatOptions={}):{scene:Scene;model:GridModel}{
 const bounds:Bounds=options.bounds??DEFAULT_PEACETIME_BOUNDS;
 const w=32,h=32,n=w*h;
 const seed=options.seed??47,duration=options.duration??120,fps=options.fps??30,resolution=options.resolution||[2560,1440];
 const factions:WarFactions={red:[],blue:[]};
 const model:GridModel={
  participants:undefined,
  factions,
  countrySides:{},
  ...(options.trafficRevision?{trafficRevision:options.trafficRevision}:{}),
  ...(options.landscapeModel?{landscapeModel:options.landscapeModel}:{}),
  thermalDamping:2,
  bounds,width:w,height:h,dt:.1,metric:1,
  domain:new Array(n).fill(0),phi:new Array(n).fill(750),evidence:new Array(n).fill(0),
  nearest:Array.from({length:n},(_,i)=>i),drives:[],
  dynamics:{
   seed,stableSeconds:3,temperature:options.temperature??1,correlationGroundMetres:10000,
   correlationSeconds:1.3,thermalSpeedGroundMetresPerSecond:2600,
   ...(options.fieldStrength!==undefined?{fieldStrength:options.fieldStrength}:{}),
   ...(options.surgeKm!==undefined?{surgeKm:options.surgeKm}:{}),
   ...(options.temperatureMin!==undefined?{temperatureMin:options.temperatureMin}:{}),
   ...(options.temperature!==undefined?{temperatureStrength:options.temperature}:{})
  },
  campaign:{enabled:false,winner:'',start:0,duration},cities:[]
 };
 const scene:Scene={
  schemaVersion:8,bounds,borderBounds:bounds,generic:true,peacetime:true,
  participants:[] as unknown as [string,string],
  factions,
  title:options.title||'战前态势',
  scenario:{
   participants:[] as unknown as [string,string],
   generator:'peacetime-v1',seed,duration,fps,resolution,commands:[],events:[]
  },
  political:{domain:{type:'MultiPolygon',coordinates:[]},borders:[],administrativeDomain:true,countries:{}},
  controlStyle:{colors:[[0,0,0],...COMBAT_SIDE_TIERS[0],...COMBAT_SIDE_TIERS[1]],opacity:.82},
  cities:[]
 };
 return{scene,model};
}

export async function buildCombatCoalition(
 countriesData:any,
 cities:any[],
 redEntries:any[],
 blueEntries:any[],
 options:BuildCombatOptions={},
 baseBorders?:Record<string,Point[][][]>,
 fetcher=apiFetch,
 prepared?:ReturnType<typeof prepareCoalitionPolygons>
):Promise<{scene:Scene;model:GridModel}>{
 if(!redEntries.length&&!blueEntries.length)throw Error('红方与蓝方不能同时为空');
 const allIds=new Set<string>();
 for(const c of [...redEntries,...blueEntries]){
  if(!c?.id)throw Error('参战国家数据缺失');
  if(allIds.has(c.id))throw Error('同一国家不能重复加入或同时位于双方阵营: '+c.id);
  allIds.add(c.id);
 }
 const redIds=redEntries.map(c=>c.id as string);
 const blueIds=blueEntries.map(c=>c.id as string);
 const participating=new Set([...redIds,...blueIds]);
 const {polygons:countryParts,relevantBorders}=prepared??prepareCoalitionPolygons(countriesData,[...redEntries,...blueEntries],baseBorders);
 const bordersByPair=relevantBorders.filter((l:any)=>
  (redIds.includes(l.left)&&blueIds.includes(l.right))||(blueIds.includes(l.left)&&redIds.includes(l.right))
 );
 const boxBorders=redIds.length&&blueIds.length?bordersByPair:relevantBorders;
 let ex0=Infinity,ey0=Infinity,ex1=-Infinity,ey1=-Infinity;
 for(const l of boxBorders)for(const p of l.points){
  if(p[0]<ex0)ex0=p[0];if(p[0]>ex1)ex1=p[0];if(p[1]<ey0)ey0=p[1];if(p[1]>ey1)ey1=p[1];
 }

 const countriesRecord:Record<string,any>={};
 const allParts:Point[][][]=[];
 for(const [id,parts] of countryParts){
  countriesRecord[id]={type:'MultiPolygon',coordinates:parts};
  allParts.push(...parts);
 }
 const changedFootprints=[...participating].some(id=>baseBorders?.[id]?.length);
 let rawEdge:Bounds|null=((changedFootprints||!Number.isFinite(ex0))&&redIds.length&&blueIds.length)
  ?footprintContactBounds(countryParts,redIds,blueIds)
  :Number.isFinite(ex0)?[ex0,ey0,ex1,ey1]:null;
 if(options.splitEntities){
  for(const id of participating){
   if(!options.splitEntities[id])continue;
   const polys=countryParts.get(id);
   if(polys?.length)rawEdge=unionBounds(rawEdge,polygonBounds(polys));
  }
 }
 const {flat:full,globe:globeBounds}=regionalExtent(countryParts,boxBorders,rawEdge);
 const isEarthMap=Boolean(countriesData.globalBounds||countriesData.crs==='EPSG:3857');
 if(isEarthMap&&!options.forcedBounds&&redIds.length&&blueIds.length){
  const coarseSea=await rasterizeCoastSea(full,64,64,fetcher).catch(()=>null);
  if(coarseSea){
   const seaEdge=maritimeContactBounds(countryParts,redIds,blueIds,boxBorders,full,coarseSea,64,64);
   if(seaEdge)rawEdge=unionBounds(rawEdge,seaEdge);
  }
 }
 const hasSplit=[...participating].some(id=>Boolean(options.splitEntities?.[id]));
 let bounds=options.forcedBounds?([...options.forcedBounds] as Bounds):computeCombatGridBounds(full,rawEdge,{requiredBounds:options.requiredBounds,tight:hasSplit});
 const edge=rawEdge??bounds;
 const computeGridDims=(b:[number,number,number,number])=>{
  const s=Math.max(b[2]-b[0],b[3]-b[1]);
  const baseGrid=256+(participating.size>2?32:0);
  const desired=participating.size>2?Math.round(s/7500):baseGrid;
  const targetGrid=Math.max(baseGrid,Math.min(512,desired));
  return {
   w:Math.max(32,Math.round(targetGrid*(b[2]-b[0])/s)),
   h:Math.max(32,Math.round(targetGrid*(b[3]-b[1])/s))
  };
 };
 let {w,h}=computeGridDims(bounds);
 const redParts=redIds.map(id=>countryParts.get(id)!);
 const blueParts=blueIds.map(id=>countryParts.get(id)!);
 let ma=rasterCoalition(redParts,bounds,w,h);
 let mb=rasterCoalition(blueParts,bounds,w,h);
 if((!ma.some(v=>v)||!mb.some(v=>v))&&rawEdge){
  bounds=computeCombatGridBounds(full,null);
  ({w,h}=computeGridDims(bounds));
  ma=rasterCoalition(redParts,bounds,w,h);
  mb=rasterCoalition(blueParts,bounds,w,h);
 }
 // A narrow archipelago can fall between sample columns at the initial resolution.
 // Refine only on a missing side and keep the usual coalition grid memory budget.
 const missingSide=()=>redIds.length>0&&!ma.some(Boolean)||blueIds.length>0&&!mb.some(Boolean);
 while(missingSide()&&Math.max(w,h)<1024&&w*h*4<=512*512){
  w*=2;h*=2;
  ma=rasterCoalition(redParts,bounds,w,h);
  mb=rasterCoalition(blueParts,bounds,w,h);
 }
 const domain=Array.from(ma,(v,i)=>v||mb[i]?1:0);
 if((redEntries.length&&!ma.some(v=>v))||(blueEntries.length&&!mb.some(v=>v)))throw Error('参战国家尺寸差异过大，当前网格无法保留小国');
 const excludedCountries=new Set([...participating,...(options.annexedCountries??[])]);
 const thirdCountries=isEarthMap?rasterThirdCountries(countriesData,excludedCountries,baseBorders??{},bounds,w,h):undefined;
 const coastSea=isEarthMap?await rasterizeCoastSea(bounds,w,h,fetcher).catch(()=>undefined):undefined;
 const maritime=coastSea&&thirdCountries&&redIds.length&&blueIds.length
  ?buildMaritimeTheater(w,h,bounds,ma,mb,coastSea,thirdCountries)
  :null;
 const seaMask=maritime?.seaMask;
 // Demote small coastal islands outside the active maritime theater so they follow adjacent mainland occupation.
 {
  const total=w*h;
  const compId=new Int32Array(total).fill(-1);
  const comps:Array<{id:number;cells:number[];red:number;blue:number;touchesSea:boolean;box:[number,number,number,number]}>=[];
  const q=new Int32Array(total);
  let totalLand=0;
  for(let i=0;i<total;i++){
   if(!domain[i]||compId[i]>=0)continue;
   const id=comps.length;
   let qh=0,qt=0,red=0,blue=0,touchesSea=false;
   let x0=w,y0=h,x1=-1,y1=-1;
   const cells:number[]=[];
   compId[i]=id;q[qt++]=i;
   while(qh<qt){
    const cur=q[qh++];
    cells.push(cur);
    if(ma[cur])red++;if(mb[cur])blue++;
    const cx=cur%w,cy=(cur-cx)/w;
    if(cx<x0)x0=cx;if(cx>x1)x1=cx;if(cy<y0)y0=cy;if(cy>y1)y1=cy;
    for(let oy=-1;oy<=1;oy++)for(let ox=-1;ox<=1;ox++){
     if(!ox&&!oy)continue;
     const nx=cx+ox,ny=cy+oy;
     if(nx<0||nx>=w||ny<0||ny>=h)continue;
     const ni=ny*w+nx;
     if(seaMask?.[ni])touchesSea=true;
     if(domain[ni]&&compId[ni]<0){compId[ni]=id;q[qt++]=ni;}
    }
   }
   totalLand+=cells.length;
   comps.push({id,cells,red,blue,touchesSea,box:[x0,y0,x1,y1]});
  }
  if(comps.length>1){
   let redMain=-1,redMax=0,blueMain=-1,blueMax=0;
   for(const c of comps){
    if(c.red>redMax){redMax=c.red;redMain=c.id;}
    if(c.blue>blueMax){blueMax=c.blue;blueMain=c.id;}
   }
   const maxCoastalCells=Math.max(40,Math.floor(totalLand*0.05));
   const midLat=2*Math.atan(Math.exp(0.5*(bounds[1]+bounds[3])/6378137))-Math.PI*0.5;
   const cellGroundKm=Math.min((bounds[2]-bounds[0])/(w-1),(bounds[3]-bounds[1])/(h-1))*Math.cos(midLat)/1000;
   const maxDistCells=Math.max(4,Math.min(48,Math.round(160/Math.max(1,cellGroundKm))));
   const demoted=new Uint8Array(comps.length);
   let changed=true;
   while(changed){
    changed=false;
    for(const c of comps){
     if(demoted[c.id]||c.touchesSea||c.id===redMain||c.id===blueMain||c.cells.length>maxCoastalCells)continue;
     const groundAreaKm2=c.cells.length*cellGroundKm*cellGroundKm;
     if(groundAreaKm2>8500)continue;
     // Check if there is a significantly larger landmass (or already-demoted coastal chain) within coastal proximity.
     let nearMainland=false;
     for(const other of comps){
      if(other.id===c.id||(!demoted[other.id]&&other.cells.length<c.cells.length*3))continue;
      const gx=Math.max(0,c.box[0]-other.box[2],other.box[0]-c.box[2]);
      const gy=Math.max(0,c.box[1]-other.box[3],other.box[1]-c.box[3]);
      if(gx>maxDistCells||gy>maxDistCells)continue;
      for(const ci of c.cells){
       const cx=ci%w,cy=(ci-cx)/w;
       for(let oy=-maxDistCells;oy<=maxDistCells&&!nearMainland;oy++){
        for(let ox=-maxDistCells;ox<=maxDistCells;ox++){
         if(ox*ox+oy*oy>maxDistCells*maxDistCells)continue;
         const nx=cx+ox,ny=cy+oy;
         if(nx<0||nx>=w||ny<0||ny>=h)continue;
         if(compId[ny*w+nx]===other.id){nearMainland=true;break;}
        }
       }
       if(nearMainland)break;
      }
      if(nearMainland)break;
     }
     if(nearMainland){
      demoted[c.id]=1;
      changed=true;
      for(const ci of c.cells)domain[ci]=0;
     }
    }
   }
  }
 }
 const landDomain=seaMask?Uint8Array.from(domain):undefined;
 if(seaMask)for(let i=0;i<domain.length;i++)if(seaMask[i])domain[i]=1;
 const metric=Math.min((bounds[2]-bounds[0])/(w-1),(bounds[3]-bounds[1])/(h-1))/1500;
 const phi=Array.from({length:w*h},(_,i)=>seaMask?.[i]
  ?(maritime!.distRed[i]<maritime!.distBlue[i]?-750:750)
  :(ma[i]&&!mb[i]?-750:750));
 const nearest=new Array(w*h).fill(-1);
 const queue=new Int32Array(w*h);let qh=0,qt=0;
 for(let i=0;i<domain.length;i++)if(domain[i]){nearest[i]=i;queue[qt++]=i;}
 while(qh<qt){
  const i=queue[qh++],x=i%w,y=(i-x)/w;
  if(x&&nearest[i-1]<0){nearest[i-1]=nearest[i];queue[qt++]=i-1;}
  if(x<w-1&&nearest[i+1]<0){nearest[i+1]=nearest[i];queue[qt++]=i+1;}
  if(y&&nearest[i-w]<0){nearest[i-w]=nearest[i];queue[qt++]=i-w;}
  if(y<h-1&&nearest[i+w]<0){nearest[i+w]=nearest[i];queue[qt++]=i+w;}
 }
 for(let i=0;i<domain.length;i++)if(!domain[i]&&nearest[i]>=0)phi[i]=phi[nearest[i]];
 const isSinglePair=redIds.length===1&&blueIds.length===1;
 const pairIds=isSinglePair?[redIds[0],blueIds[0]].sort():[];
 const isAustriaCzechia=options.includeDefaultCampaign===true&&isSinglePair&&pairIds[0]==='Austria'&&pairIds[1]==='Czechia';
 const camp=isAustriaCzechia?buildAustriaCzechiaCampaign(metric):null;
 const drives:any[]=camp?camp.drives:[];
 const duration=options.duration??(camp?camp.duration:300);
 const seed=options.seed??47;
 const localCities=cities.filter((c:any)=>c.x>=bounds[0]&&c.x<=bounds[2]&&c.y>=bounds[1]&&c.y<=bounds[3]);
 const trafficRevision=options.trafficRevision;
 const landscapeModel=options.landscapeModel??1;
 const computedField=options.skipField?null:await coalitionFrontField(bounds,w,h,fetcher,trafficRevision,landscapeModel);
 const evidence=computedField?Array.from(computedField.values):new Array(w*h).fill(0);
 if(seaMask&&landDomain){
  for(let y=0;y<h;y++){
   const row=y*w;
   for(let x=0;x<w;x++){
    const i=row+x;
    if(!seaMask[i])continue;
    const coastal=(x>0&&landDomain[i-1])||(x+1<w&&landDomain[i+1])||(y>0&&landDomain[i-w])||(y+1<h&&landDomain[i+w]);
    evidence[i]=Math.max(coastal?0.22:0.10,Math.min(0.32,evidence[i]));
   }
  }
 }
 const countrySides:Record<string,0|1>={};
 for(const id of redIds)countrySides[id]=0;
 for(const id of blueIds)countrySides[id]=1;
 const factions:WarFactions={red:[...redIds],blue:[...blueIds]};
 const pairParticipants:[string,string]=[redIds[0]||blueIds[0],blueIds[0]||redIds[0]];
 const model:GridModel={
  participants:pairParticipants,
  factions,
  countrySides,
  ...(typeof countriesData.year==='number'&&countriesData.year<2000?{historicalYear:countriesData.year}:{}),
  ...(trafficRevision?{trafficRevision}:{}),
  ...(landscapeModel?{landscapeModel}:{}),
  thermalDamping:2,
  bounds:bounds as any,
  width:w,height:h,dt:.1,metric,domain,
  ...(seaMask?{sea:Array.from(seaMask)}:{}),
  phi,
  evidence,
  nearest,drives,
  dynamics:{
   seed,stableSeconds:3,temperature:1,correlationGroundMetres:10000,correlationSeconds:1.3,thermalSpeedGroundMetresPerSecond:2600,
   ...(options.fieldStrength!==undefined?{fieldStrength:options.fieldStrength}:{}),
   ...(options.surgeKm!==undefined?{surgeKm:options.surgeKm}:{}),
   ...(options.temperatureMin!==undefined?{temperatureMin:options.temperatureMin}:{}),
   ...(options.temperature!==undefined?{temperatureStrength:options.temperature}:{})
  },
  campaign:{enabled:false,winner:redIds[0],start:0,duration},
  cities:localCities
 };
 // Real-world directories declare projected bounds (binary) or their CRS (JSON).
 // Local synthetic maps have their own geography.
 const pocketYear=options.historicalYear??(typeof countriesData?.year==='number'?countriesData.year:null);
 if(isEarthMap)await prepareBattlePocketGeography(model,fetcher,{
  countriesData,borders:baseBorders,countryPolygons:Object.fromEntries(countryParts),splitEntities:options.splitEntities,annexedCountries:options.annexedCountries,historicalYear:pocketYear,
  coastSea,thirdCountries
 });
 if(options.splitEntities)registerSplitTemporaryCapitals(model,options.splitEntities,Object.fromEntries(countryParts),baseBorders);
 const solver=new NomosFrontModel(model);solver.reinitialize();model.phi=Array.from(solver.phi);
 const defaultTitle=isSinglePair
  ? `${redEntries[0].name} VS ${blueEntries[0].name}`
  : !redEntries.length
   ? `${blueEntries.map(c=>c.name).join('·')}`
   : !blueEntries.length
    ? `${redEntries.map(c=>c.name).join('·')}`
    : `${redEntries.map(c=>c.name).join('·')} VS ${blueEntries.map(c=>c.name).join('·')}`;
 const scene:Scene={
  schemaVersion:8,bounds:bounds as any,borderBounds:edge as any,generic:true,
  participants:pairParticipants,
  factions,
  title:options.title||defaultTitle,
  scenario:{
   participants:pairParticipants,
   generator:isAustriaCzechia?'austria-czechia-v2':(isSinglePair?'neighbor-front-v1':'coalition-front-v1'),
   seed,duration,
   fps:options.fps??30,resolution:options.resolution||[2560,1440],
   commands:camp?camp.commands:[],events:camp?camp.events:[]
  },
  political:{
   domain:{type:'MultiPolygon',coordinates:allParts},
   borders:[],administrativeDomain:true,overviewBounds:full,globeOverviewBounds:globeBounds,
   countries:countriesRecord
  },
  controlStyle:{colors:[[0,0,0],...COMBAT_SIDE_TIERS[0],...COMBAT_SIDE_TIERS[1]],opacity:.82},
  cities:localCities
 };
 return{scene,model};
}

function prepareCoalitionPolygons(countriesData:any,entries:any[],baseBorders?:Record<string,Point[][][]>){
 const participating=new Set(entries.map(c=>c.id));
 const relevantBorders=(countriesData.borders||[]).filter((l:any)=>participating.has(l.left)&&participating.has(l.right));
 const polygons=new Map<string,Point[][][]>();
 for(const c of entries){
  const custom=baseBorders?.[c.id];
  polygons.set(c.id,custom?.length?custom:countryComponents(c));
 }
 return{polygons,relevantBorders};
}

export async function buildCombatPair(countriesData:any,_field:EuropeFrontField|null,cities:any[],a:any,b:any,options:BuildCombatOptions={},baseBorders?:Record<string,Point[][][]>):Promise<{scene:Scene;model:GridModel}>{
 if(!baseBorders){
  const borders=(countriesData.borders||[]).filter((l:any)=>[l.left,l.right].includes(a.id)&&[l.left,l.right].includes(b.id));
  if(!a.neighbors.includes(b.id)||!borders.length)throw Error('请选择共享陆地国界的邻国');
 }
 return buildCombatCoalition(countriesData,cities,[a],[b],options,baseBorders);
}

/**
 * Multi-source BFS inside enemy territory currently held by `fromSide`:
 * cells closer to `subjectMask` than to remaining allies (`remainingAllyMask`), or cut off from allies,
 * are returned to the opposing faction when `subject` switches sides or exits to neutral.
 */
export function computeReturnedEnemyCells(
 w:number,
 h:number,
 domain:ArrayLike<number>,
 phi:ArrayLike<number>,
 fromSide:0|1,
 subjectMask:ArrayLike<number>,
 remainingAllyMask:ArrayLike<number>,
 opposingMask:ArrayLike<number>
):Uint8Array{
 const n=w*h;
 const INF=0x3fffffff;
 const distS=new Int32Array(n).fill(INF);
 const distA=new Int32Array(n).fill(INF);
 const qS=new Int32Array(n);
 const qA=new Int32Array(n);
 let qsH=0,qsT=0,qaH=0,qaT=0;
 const controlled=(i:number)=>Boolean(domain[i])&&(fromSide===0?phi[i]<0:phi[i]>=0);
 for(let i=0;i<n;i++){
  if(!domain[i])continue;
  if(subjectMask[i]){distS[i]=0;qS[qsT++]=i;}
  else if(remainingAllyMask[i]){distA[i]=0;qA[qaT++]=i;}
 }
 while(qsH<qsT){
  const i=qS[qsH++],x=i%w,y=(i-x)/w,nd=distS[i]+1;
  for(const ni of [x?i-1:-1,x<w-1?i+1:-1,y?i-w:-1,y<h-1?i+w:-1]){
   if(ni<0||distS[ni]<=nd||!domain[ni]||remainingAllyMask[ni])continue;
   if(opposingMask[ni]&&controlled(ni)){distS[ni]=nd;qS[qsT++]=ni;}
  }
 }
 while(qaH<qaT){
  const i=qA[qaH++],x=i%w,y=(i-x)/w,nd=distA[i]+1;
  for(const ni of [x?i-1:-1,x<w-1?i+1:-1,y?i-w:-1,y<h-1?i+w:-1]){
   if(ni<0||distA[ni]<=nd||!domain[ni]||subjectMask[ni])continue;
   if(opposingMask[ni]&&controlled(ni)){distA[ni]=nd;qA[qaT++]=ni;}
  }
 }
 const returned=new Uint8Array(n);
 for(let i=0;i<n;i++){
  if(opposingMask[i]&&controlled(i)&&distS[i]<INF&&distS[i]<distA[i])returned[i]=1;
 }
 return returned;
}

function sampleGridBilinear(src:ArrayLike<number>,sw:number,sh:number,sx:number,sy:number,fallback:number){
 if(sw<=0||sh<=0||!Number.isFinite(sx)||!Number.isFinite(sy))return fallback;
 const cx=Math.max(0,Math.min(sw-1,sx)),cy=Math.max(0,Math.min(sh-1,sy));
 const x0=Math.max(0,Math.min(sw-1,Math.floor(cx))),y0=Math.max(0,Math.min(sh-1,Math.floor(cy)));
 const x1=Math.min(sw-1,x0+1),y1=Math.min(sh-1,y0+1);
 const fx=cx-x0,fy=cy-y0;
 const v00=Number(src[y0*sw+x0]),v10=Number(src[y0*sw+x1]),v01=Number(src[y1*sw+x0]),v11=Number(src[y1*sw+x1]);
 return (v00*(1-fx)+v10*fx)*(1-fy)+(v01*(1-fx)+v11*fx)*fy;
}

export function projectEpochTransitionFields(
 prevBounds:[number,number,number,number],prevW:number,prevH:number,
 prevPhi:Float32Array,prevUnbA:Float32Array,prevUnbB:Float32Array,
 prevSubjectMask:Uint8Array|null,
 nextModel:GridModel,
 countryMasks:Record<string,Uint8Array>,
 prevFactions:WarFactions,
 transition:FactionTransition,
 prevDomain?:ArrayLike<number>
):{phi:Float32Array;unbA:Float32Array;unbB:Float32Array}{
 const w=nextModel.width,h=nextModel.height,n=w*h,b=nextModel.bounds;
 const dx=(b[2]-b[0])/Math.max(1,w-1),dy=(b[3]-b[1])/Math.max(1,h-1);
 const pdx=(prevBounds[2]-prevBounds[0])/Math.max(1,prevW-1),pdy=(prevBounds[3]-prevBounds[1])/Math.max(1,prevH-1);
 const phi=new Float32Array(n),unbA=new Float32Array(n),unbB=new Float32Array(n);
 const sides=nextModel.countrySides||{};

 const dom=nextModel.domain,seaMask=nextModel.sea;
 const preLandSign=new Int8Array(n);
 for(let gy=0;gy<h;gy++){
  const wy=b[3]-gy*dy,py=(prevBounds[3]-wy)/pdy;
  for(let gx=0;gx<w;gx++){
   const i=gy*w+gx;
   if(!dom[i]){phi[i]=750;unbA[i]=750;unbB[i]=750;continue;}
   const wx=b[0]+gx*dx,px=(wx-prevBounds[0])/pdx;
   const ownerFallback=nextModel.phi[i]<0?-750:750;
   if(wx<prevBounds[0]||wx>prevBounds[2]||wy<prevBounds[1]||wy>prevBounds[3]||
      (prevDomain&&!prevDomain[Math.round(py)*prevW+Math.round(px)])){
    phi[i]=unbA[i]=unbB[i]=ownerFallback;
    continue;
   }
   phi[i]=sampleGridBilinear(prevPhi,prevW,prevH,px,py,ownerFallback);
   unbA[i]=sampleGridBilinear(prevUnbA,prevW,prevH,px,py,ownerFallback);
   unbB[i]=sampleGridBilinear(prevUnbB,prevW,prevH,px,py,ownerFallback);
   if(!seaMask?.[i])preLandSign[i]=phi[i]<0?-1:1;
  }
 }

 const kind=transition.kind??(transition.fromSide==='neutral'?'join':'switch');
 const fromSideNum:0|1|null=transition.fromSide==='red'?0:transition.fromSide==='blue'?1:null;
 const toSideNum:0|1|null=transition.toSide==='red'?0:transition.toSide==='blue'?1:null;
 if(kind==='annex'){
  if(fromSideNum!==null){
   const oppSide:0|1=(1-fromSideNum) as 0|1;
   const oppVal=oppSide===0?-750:750;
   const subjMask=prevSubjectMask||new Uint8Array(n);
   const allyMask=new Uint8Array(n);
   const oppMask=new Uint8Array(n);
   const prevFromIds=fromSideNum===0?prevFactions.red:prevFactions.blue;
   const prevOppIds=oppSide===0?prevFactions.red:prevFactions.blue;
   for(const id of prevFromIds){
    if(id===transition.country)continue;
    const m=countryMasks[id];if(m)for(let i=0;i<n;i++)if(m[i])allyMask[i]=1;
   }
   for(const id of prevOppIds){
    const m=countryMasks[id];if(m)for(let i=0;i<n;i++)if(m[i])oppMask[i]=1;
   }
   const returned=computeReturnedEnemyCells(w,h,dom,phi,fromSideNum,subjMask,allyMask,oppMask);
   for(let i=0;i<n;i++)if(returned[i]){phi[i]=oppVal;unbA[i]=oppVal;unbB[i]=oppVal;}
  }
  const targetId=transition.targetCountry||transition.settlement?.annex?.to||'';
  const targetSide=targetId?sides[targetId]:undefined;
  if(prevSubjectMask&&(targetSide===0||targetSide===1)){
   const val=targetSide===0?-750:750;
   for(let i=0;i<n;i++){
    if(dom[i]&&prevSubjectMask[i]){phi[i]=val;unbA[i]=val;unbB[i]=val;}
   }
  }
 }else if(kind==='split'&&transition.split){
  const sp=transition.split;
  if(sp.side==='red'||sp.side==='blue'){
   const mSplit=countryMasks[sp.id];
   const newVal=sp.side==='red'?-750:750;
   if(mSplit){
    for(let i=0;i<n;i++)if(dom[i]&&mSplit[i]){phi[i]=newVal;unbA[i]=newVal;unbB[i]=newVal;}
   }
  }
 }else if(kind==='merge'&&transition.merge){
  const m=transition.merge;
  if(m.side==='red'||m.side==='blue'){
   const newVal=m.side==='red'?-750:750;
   const mMerged=countryMasks[m.id];
   if(prevSubjectMask){
    for(let i=0;i<n;i++)if(dom[i]&&prevSubjectMask[i]&&(!mMerged||mMerged[i])){phi[i]=newVal;unbA[i]=newVal;unbB[i]=newVal;}
   }
  }
 }else if(kind==='alliance'&&transition.changes){
  // Classify each country mask once. For defections, return occupation sectors
  // from the same pre-event field before painting any of the new memberships.
  const changed=new Map(transition.changes.map(c=>[c.country,c]));
  const assigned=new Uint8Array(n);
  const defecting=new Set(transition.changes.filter(c=>c.fromSide!=='neutral').map(c=>c.fromSide));
  const prior=defecting.size?[new Uint8Array(n),new Uint8Array(n)]:[];
  const subjects=prior.map(()=>new Uint8Array(n)),allies=prior.map(()=>new Uint8Array(n));
  const include=(id:string,side?:0|1)=>{
   const mask=countryMasks[id],change=changed.get(id);
   if(!mask)return;
   const val=change?(change.toSide==='red'?1:2):0;
   const sector=side===undefined?undefined:(change?subjects:allies)[side];
   for(let i=0;i<n;i++)if(mask[i]){
    if(sector&&side!==undefined){prior[side][i]=1;sector[i]=1;}
    if(val)assigned[i]=val;
   }
  };
  if(defecting.size){
   for(const id of prevFactions.red)include(id,0);
   for(const id of prevFactions.blue)include(id,1);
  }
  for(const change of transition.changes)if(change.fromSide==='neutral')include(change.country);
  const returned=([0,1] as const).map(side=>defecting.has(side===0?'red':'blue')?
   computeReturnedEnemyCells(w,h,dom,phi,side,subjects[side],allies[side],prior[1-side]):undefined);
  for(let i=0;i<n;i++){
   if(!dom[i])continue;
   const side=assigned[i]||(returned[0]?.[i]?2:returned[1]?.[i]?1:0);
   if(side)phi[i]=unbA[i]=unbB[i]=side===1?-750:750;
  }
 }else if(kind==='war_decl'){
  const addRed=transition.joinedRed??(transition.fromSide==='neutral'&&toSideNum===0?(transition.attackers??[transition.country]):[]);
  const addBlue=transition.joinedBlue??(transition.fromSide==='neutral'&&toSideNum===1?(transition.attackers??[transition.country]):[]);
  for(const id of addRed){
   const mJoin=countryMasks[id];
   if(mJoin)for(let i=0;i<n;i++)if(dom[i]&&mJoin[i]){phi[i]=-750;unbA[i]=-750;unbB[i]=-750;}
  }
  for(const id of addBlue){
   const mJoin=countryMasks[id];
   if(mJoin)for(let i=0;i<n;i++)if(dom[i]&&mJoin[i]){phi[i]=750;unbA[i]=750;unbB[i]=750;}
  }
 }else if(fromSideNum===null&&toSideNum!==null){
  // Neutral country entry -> initialize joined country's territory to target faction Tier 3.
  const mJoin=countryMasks[transition.country];
  const val=toSideNum===0?-750:750;
  if(mJoin){
   for(let i=0;i<n;i++)if(dom[i]&&mJoin[i]){phi[i]=val;unbA[i]=val;unbB[i]=val;}
  }
 }else if(fromSideNum!==null){
  const oppSide:0|1=(1-fromSideNum) as 0|1;
  const oppVal=oppSide===0?-750:750;
  const subjMask=countryMasks[transition.country]||prevSubjectMask||new Uint8Array(n);
  const allyMask=new Uint8Array(n);
  const oppMask=new Uint8Array(n);
  const prevFromIds=fromSideNum===0?prevFactions.red:prevFactions.blue;
  const prevOppIds=oppSide===0?prevFactions.red:prevFactions.blue;
  for(const id of prevFromIds){
   if(id===transition.country)continue;
   const m=countryMasks[id];if(m)for(let i=0;i<n;i++)if(m[i])allyMask[i]=1;
  }
  for(const id of prevOppIds){
   const m=countryMasks[id];if(m)for(let i=0;i<n;i++)if(m[i])oppMask[i]=1;
  }
  // 1) Return enemy territory occupied by the switching country's sector via multi-source BFS.
  const bfsSubject=prevSubjectMask||subjMask;
  const returned=computeReturnedEnemyCells(w,h,dom,phi,fromSideNum,bfsSubject,allyMask,oppMask);
  for(let i=0;i<n;i++)if(returned[i]){phi[i]=oppVal;unbA[i]=oppVal;unbB[i]=oppVal;}
  // 2) Ceded counties transferred from `transition.country` to opposing recipients become recipient Tier 3.
  if(prevSubjectMask){
   for(let i=0;i<n;i++){
    if(dom[i]&&prevSubjectMask[i]&&oppMask[i]){phi[i]=oppVal;unbA[i]=oppVal;unbB[i]=oppVal;}
   }
  }
  // 3) If defected to opposing faction, set switching country's remaining territory to `toSide` Tier 3.
  if(toSideNum!==null){
   const mSub=countryMasks[transition.country];
   const newVal=toSideNum===0?-750:750;
   if(mSub){
    for(let i=0;i<n;i++)if(dom[i]&&mSub[i]){phi[i]=newVal;unbA[i]=newVal;unbB[i]=newVal;}
   }
  }
 }

 if(seaMask){
  let anyLandChanged=false;
  const srcSign=new Int8Array(n),srcChanged=new Uint8Array(n),q=new Int32Array(n);
  let qh=0,qt=0;
  for(let i=0;i<n;i++){
   if(!dom[i]||seaMask[i])continue;
   const newSign=phi[i]<0?-1:1;
   srcSign[i]=newSign;
   if(newSign!==preLandSign[i]){srcChanged[i]=1;anyLandChanged=true;}
   q[qt++]=i;
  }
  if(anyLandChanged){
   while(qh<qt){
    const cur=q[qh++],gx=cur%w,gy=(cur-gx)/w;
    const chg=srcChanged[cur],sgn=srcSign[cur];
    const visit=(ni:number)=>{
     if(!dom[ni]||!seaMask[ni]||srcSign[ni])return;
     srcSign[ni]=sgn;
     srcChanged[ni]=chg;
     if(chg){const v=sgn<0?-750:750;phi[ni]=v;unbA[ni]=v;unbB[ni]=v;}
     q[qt++]=ni;
    };
    if(gx>0)visit(cur-1);
    if(gx<w-1)visit(cur+1);
    if(gy>0)visit(cur-w);
    if(gy<h-1)visit(cur+w);
   }
  }
 }

 const tmpModel=new NomosFrontModel(nextModel);
 for(const field of [phi,unbA,unbB]){
  tmpModel.phi.set(field);
  tmpModel.reinitialize();
  field.set(tmpModel.phi);
 }
 nextModel.phi=Array.from(phi);
 return{phi,unbA,unbB};
}

export function projectExpandedGridFields(
 prevBounds:Bounds,prevW:number,prevH:number,
 prevPhi:Float32Array,prevUnbA:Float32Array,prevUnbB:Float32Array,
 nextModel:GridModel,
 prevDomain?:ArrayLike<number>,
 prevChanged?:Float32Array,
 prevAffected?:Uint8Array
):{phi:Float32Array;unbA:Float32Array;unbB:Float32Array;changed:Float32Array;affected:Uint8Array}{
 const w=nextModel.width,h=nextModel.height,n=w*h,b=nextModel.bounds;
 const dx=(b[2]-b[0])/Math.max(1,w-1),dy=(b[3]-b[1])/Math.max(1,h-1);
 const pdx=(prevBounds[2]-prevBounds[0])/Math.max(1,prevW-1),pdy=(prevBounds[3]-prevBounds[1])/Math.max(1,prevH-1);
 const phi=new Float32Array(n),unbA=new Float32Array(n),unbB=new Float32Array(n);
 const changed=new Float32Array(n).fill(-100),affected=new Uint8Array(n);
 const dom=nextModel.domain;
 for(let gy=0;gy<h;gy++){
  const wy=b[3]-gy*dy,py=(prevBounds[3]-wy)/pdy,rpy=Math.round(py);
  for(let gx=0;gx<w;gx++){
   const i=gy*w+gx;
   if(!dom[i]){phi[i]=750;unbA[i]=750;unbB[i]=750;continue;}
   const wx=b[0]+gx*dx,px=(wx-prevBounds[0])/pdx,rpx=Math.round(px);
   const ownerFallback=nextModel.phi[i]<0?-750:750;
   const inPrev=wx>=prevBounds[0]&&wx<=prevBounds[2]&&wy>=prevBounds[1]&&wy<=prevBounds[3]&&
    rpx>=0&&rpx<prevW&&rpy>=0&&rpy<prevH&&(!prevDomain||Boolean(prevDomain[rpy*prevW+rpx]));
   if(!inPrev){
    phi[i]=unbA[i]=unbB[i]=ownerFallback;
    continue;
   }
   phi[i]=sampleGridBilinear(prevPhi,prevW,prevH,px,py,ownerFallback);
   unbA[i]=sampleGridBilinear(prevUnbA,prevW,prevH,px,py,ownerFallback);
   unbB[i]=sampleGridBilinear(prevUnbB,prevW,prevH,px,py,ownerFallback);
   const pi=rpy*prevW+rpx;
   if(prevChanged)changed[i]=prevChanged[pi];
   if(prevAffected)affected[i]=prevAffected[pi];
  }
 }

 const tmpModel=new NomosFrontModel(nextModel);
 for(const field of [phi,unbA,unbB]){
  tmpModel.phi.set(field);
  tmpModel.reinitialize();
  field.set(tmpModel.phi);
 }
 nextModel.phi=Array.from(phi);
 return{phi,unbA,unbB,changed,affected};
}

function buildSyntheticCountryEntry(id:string,name:string,polys:Point[][][]){
 const rings:Point[][]=polys.flat();
 let bx0=Infinity,by0=Infinity,bx1=-Infinity,by1=-Infinity;
 let nextRing=0;
 const components=polys.map(poly=>{
  const first=nextRing;
  nextRing+=poly.length;
  let px0=Infinity,py0=Infinity,px1=-Infinity,py1=-Infinity;
  for(const ring of poly)for(const [x,y] of ring){
   if(x<px0)px0=x;if(x>px1)px1=x;if(y<py0)py0=y;if(y>py1)py1=y;
   if(x<bx0)bx0=x;if(x>bx1)bx1=x;if(y<by0)by0=y;if(y>by1)by1=y;
  }
  return{bounds:[px0,py0,px1,py1] as [number,number,number,number],first,count:poly.length};
 });
 return{id,name,bounds:[bx0,by0,bx1,by1] as [number,number,number,number],neighbors:[],components,rings};
}

export async function prepareTransitionEpoch(
 countriesData:any,
 cities:any[],
 prevFactions:WarFactions,
 transition:FactionTransition,
 nextFactions:WarFactions,
 baseBorders:Record<string,Point[][][]>,
 prevPolys?:Record<string,[number,number][][][]>,
 options:BuildCombatOptions={},
 splitEntities?:Record<string,SplitEntitySpec>,
 fetcher=apiFetch
){
 const resolveEntry=async(id:string,sideLabel:string)=>{
  const c=countriesData.countries.find((x:any)=>x.id===id);
  if(c)return baseBorders[id]?.length?c:loadCombatFootprint(countriesData,c,fetcher);
  if(baseBorders[id]?.length){
   return buildSyntheticCountryEntry(id,splitEntities?.[id]?.name||id,baseBorders[id]);
  }
  throw Error(`未找到${sideLabel}国家: `+id);
 };
 const [redEntries,blueEntries]=await Promise.all([
  Promise.all(nextFactions.red.map(id=>resolveEntry(id,'红方'))),
  Promise.all(nextFactions.blue.map(id=>resolveEntry(id,'蓝方')))
 ]);
 const prepared=prepareCoalitionPolygons(countriesData,[...redEntries,...blueEntries],baseBorders);
 const countryPolygons=Object.fromEntries(prepared.polygons);
 if(!countryPolygons[transition.country]){
  const id=transition.country,c=countriesData.countries.find((x:any)=>x.id===id);
  if(baseBorders[id])countryPolygons[id]=baseBorders[id];
  else if(c){
   const loaded=await loadCombatFootprint(countriesData,c,fetcher);
   countryPolygons[id]=countryComponents(loaded);
  }
 }
 let prevSubjectRings:Point[][]|undefined;
 if(transition.kind==='merge'&&transition.merge){
  const m=transition.merge;
  const sameSideSet=new Set(m.side==='red'?prevFactions.red:m.side==='blue'?prevFactions.blue:[]);
  const newlyJoinedRings:Point[][]=[];
  for(const cid of m.countries){
   if(sameSideSet.has(cid))continue;
   let polys=prevPolys?.[cid];
   if(!polys?.length){
    const c=countriesData.countries.find((x:any)=>x.id===cid);
    if(baseBorders[cid])polys=baseBorders[cid];
    else if(c){
     const loaded=await loadCombatFootprint(countriesData,c,fetcher);
     polys=countryComponents(loaded);
    }
   }
   if(polys?.length)newlyJoinedRings.push(...polys.flat());
  }
  prevSubjectRings=newlyJoinedRings;
 }else if(transition.fromSide!=='neutral'&&transition.kind!=='split'&&transition.kind!=='war_decl'&&transition.kind!=='alliance'){
  prevSubjectRings=prevPolys?.[transition.country]?.flat();
 }
 const style={colors:resolveControlStyleColors(nextFactions,splitEntities),opacity:.82};
 const peacetimeNext=!nextFactions.red.length||!nextFactions.blue.length;
 const hasCustomBounds=Boolean(options.bounds&&(
  options.bounds[0]!==DEFAULT_PEACETIME_BOUNDS[0]||options.bounds[1]!==DEFAULT_PEACETIME_BOUNDS[1]||
  options.bounds[2]!==DEFAULT_PEACETIME_BOUNDS[2]||options.bounds[3]!==DEFAULT_PEACETIME_BOUNDS[3]
 ));
 const situationBounds=peacetimeNext
  ?(hasCustomBounds?options.bounds:(prepared.polygons.size?regionalExtent(prepared.polygons,prepared.relevantBorders).flat:options.bounds))
  :regionalExtent(prepared.polygons,prepared.relevantBorders).flat;
 return{countryPolygons,prevSubjectRings,situationBounds,async buildGrid(requiredBounds?:Bounds|null){
  if(peacetimeNext){
   const built=buildPeacetimeScene({...options,bounds:situationBounds??options.bounds});
   built.scene.factions={red:[...nextFactions.red],blue:[...nextFactions.blue]};
   built.scene.controlStyle=style;
   return built;
  }
  const built=await buildCombatCoalition(countriesData,cities,redEntries,blueEntries,{...options,splitEntities,...(requiredBounds?{requiredBounds}:{})},baseBorders,fetcher,prepared);
  built.scene.controlStyle=style;
  return built;
 }};
}

export function projectEpochFromPolygons(
 prevBounds:Bounds,prevW:number,prevH:number,
 prevPhi:Float32Array,prevUnbA:Float32Array,prevUnbB:Float32Array,
 nextModel:GridModel,countryPolygons:Record<string,Point[][][]>,prevSubjectRings:Point[][]|undefined,
 prevFactions:WarFactions,transition:FactionTransition,prevDomain?:ArrayLike<number>
){
 const {bounds,width,height,countrySides}=nextModel;
 const masks:Record<string,Uint8Array>=Object.create(null);
 for(const id of Object.keys(countrySides??{})){
  const polygons=countryPolygons[id];
  if(polygons)Object.defineProperty(masks,id,{get:()=>{
   const value=rasterRings(polygons.flat(),bounds,width,height);
   // Batch realignment consumes each mask once; release its raster before the next country.
   if(transition.kind!=='alliance')Object.defineProperty(masks,id,{value});
   return value;
  },configurable:true});
 }
 const previous=prevSubjectRings?.length?rasterRings(prevSubjectRings,bounds,width,height):null;
 return projectEpochTransitionFields(prevBounds,prevW,prevH,prevPhi,prevUnbA,prevUnbB,previous,
  nextModel,masks,prevFactions,transition,prevDomain);
}

export async function rebuildCombatGridForBounds(
 countriesData:any,
 cities:any[],
 scene:Scene,
 prevModel:GridModel,
 nextBounds:Bounds,
 opts?:{
  baseBorders?:Record<string,Point[][][]>;
  splitEntities?:Record<string,SplitEntitySpec>;
  annexedCountries?:ReadonlySet<string>;
  fetcher?:typeof apiFetch;
  skipField?:boolean;
 }
):Promise<{scene:Scene;model:GridModel}>{
 const fetcher=opts?.fetcher??apiFetch;
 const factions:WarFactions=scene.factions??{
  red:scene.participants?.[0]?[scene.participants[0]]:[],
  blue:scene.participants?.[1]?[scene.participants[1]]:[]
 };
 const baseBorders:Record<string,Point[][][]>={...(opts?.baseBorders??{})};
 const countryGeoms=scene.political?.countries??{};
 const resolveEntry=async(id:string,sideLabel:string)=>{
  const c=countriesData?.countries?.find((x:any)=>x.id===id);
  if(c)return baseBorders[id]?.length?c:loadCombatFootprint(countriesData,c,fetcher);
  if(baseBorders[id]?.length)return buildSyntheticCountryEntry(id,opts?.splitEntities?.[id]?.name||id,baseBorders[id]);
  const g=countryGeoms[id];
  if(g){
   const polys:Point[][][]=g.type==='Polygon'?[g.coordinates]:(g.coordinates||[]);
   if(polys.length){
    baseBorders[id]=polys;
    return buildSyntheticCountryEntry(id,opts?.splitEntities?.[id]?.name||id,polys);
   }
  }
  throw Error(`未找到${sideLabel}国家: `+id);
 };
 const [redEntries,blueEntries]=await Promise.all([
  Promise.all(factions.red.map(id=>resolveEntry(id,'红方'))),
  Promise.all(factions.blue.map(id=>resolveEntry(id,'蓝方')))
 ]);
 const dyn=prevModel.dynamics;
 const built=await buildCombatCoalition(countriesData,cities,redEntries,blueEntries,{
  seed:dyn?.seed??scene.scenario?.seed??47,
  duration:scene.scenario?.duration??prevModel.campaign?.duration??300,
  fps:scene.scenario?.fps??30,
  resolution:scene.scenario?.resolution??[2560,1440],
  title:scene.title,
  trafficRevision:prevModel.trafficRevision,
  landscapeModel:prevModel.landscapeModel??1,
  historicalYear:prevModel.historicalYear??(typeof countriesData?.year==='number'?countriesData.year:null),
  fieldStrength:dyn?.fieldStrength,
  temperature:dyn?.temperatureStrength??dyn?.temperature,
  temperatureMin:dyn?.temperatureMin,
  surgeKm:dyn?.surgeKm,
  includeDefaultCampaign:false,
  skipField:opts?.skipField,
  splitEntities:opts?.splitEntities,
  annexedCountries:opts?.annexedCountries,
  forcedBounds:nextBounds
 },baseBorders,fetcher);
 built.scene.controlStyle=scene.controlStyle;
 return built;
}
