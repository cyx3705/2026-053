/* Battle script compiler runtime, deterministic camera/timeline driver, AI coordinate overlay & battlefield telemetry. */
import {buildCombatCoalition,buildPeacetimeScene,prepareTransitionEpoch,fetchHistoricalCountries,historicalControlPolygons,loadCombatFootprint,resolveCountryEntry,prepareBattlePocketGeography} from './combat-builder.js';
import {COMBAT_SIDE_TIERS,resolveControlStyleColors} from './combat-colors.js';
import type {EpochGrid,EpochPlan} from './frontline.js';
import {buildCoalitionPalette,type CountryBorder} from './settlement-map.js';
export {buildCoalitionPalette};
import {fitBoundsCamera,followCamera,sceneDomainBounds} from './record-intro.js';
import {apiFetch,loadHistoricalCities} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';
import type {CityNameOverride} from '../../../2026-052-NomosCore/b-code-图引擎/src/cities.js';
import {protectedPocketComponents} from './pocket-geography.js';
import {indexFrontDistance} from './front-distance.js';
import {analyzeFrontlineComponents,findNearestFrontlineComponent} from './front-components.js';
import {lookupCountryCode,replayTerritories} from '../contracts/territory-replay.js';
export {lookupCountryCode};
import {loadTerritoryAtlas} from './territory-atlas.js';
import {nomosFont} from '../../../2026-052-NomosCore/b-code-图引擎/src/dom.js';
import {GlobeCamera,MERCATOR_WORLD_WIDTH,type GlobeFrame} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import {projectEventPoint} from './situation-hud.js';
import type {Bounds,Camera,ControlRegionEntry,GridModel,Point,Scene,ScenarioSituation} from '../contracts/battle-types.js';
import {CITY_ATTACK_FULL_FRONT_METRES,cityAttackDistanceScale,type BattleOrderItem} from './battle-orders.js';
import {MIN_CITY_FRONT_DISTANCE_RATIO} from '../contracts/director.js';
import {changesBattlefield,type FactionTransition,type SplitEntitySpec,type WarFactions} from '../contracts/settlement.js';
import {
 CITY_ZH_NAMES,
 applyFactionTransition,
 computeEncirclementJudgmentMetres,
 computeFrontlineOrderModifiers,
 computeGeographicDistanceMetres,
 computeGeographicGridCellMetres,
 computeMaxCityAdvanceDistanceMetres,
 computePointPressurePhysics,
 isCityAttackOrder,
 isUnaffiliatedArrowOrder,
 SITUATION_DISPLAY_SECONDS,
 situationEndTime,
 resolveEventDisplayText,
 resolveTimelineClock,
 scriptFactions,
 summarizeEventConcurrency,
 type BattleAnchorInfo,
 type BattleCameraKeyframe,
 type BattleChronicleEvent,
 type BattleCityTelemetry,
 type BattleEventTelemetry,
 type BattleOrderEntry,
 type BattleMeta,
 type BattleScript,
 type BattleSituationEntry,
 type BattleTelemetry
} from '../contracts/battle-script.js';

export function buildCodeMap(countriesData:any,ids:string[]):Record<string,string|undefined>{
 const out:Record<string,string|undefined>={};
 for(const id of ids)out[id]=lookupCountryCode(countriesData,id);
 return out;
}

export function buildControlRegionEntries(countriesData:any,factions:WarFactions,splitEntities?:Record<string,SplitEntitySpec>,absorbedCodes?:Map<string,Set<string>>):ControlRegionEntry[]{
 const out:ControlRegionEntry[]=[];
 const resolveCode=(id:string)=>{
  const sp=splitEntities?.[id];
  if(sp)return sp.parentCode||lookupCountryCode(countriesData,sp.parentCountry);
  return lookupCountryCode(countriesData,id);
 };
 const pushOwner=(id:string,side:0|1)=>{
  const primary=resolveCode(id);
  const seen=new Set<string>();
  if(primary){seen.add(primary);out.push({id,code:primary,side});}
  else out.push({id,code:primary,side});
  const extra=absorbedCodes?.get(id);
  if(extra){
   for(const code of extra){
    if(code&&!seen.has(code)){seen.add(code);out.push({id,code,side});}
   }
  }
 };
 for(const id of factions.red)pushOwner(id,0);
 for(const id of factions.blue)pushOwner(id,1);
 return out;
}

export function controlRegionsInGrid(countriesData:any,entries:ControlRegionEntry[],model:GridModel){
 const [west,south,east,north]=model.bounds,centre=(west+east)*.5;
 const padding=Math.max(30000,(east-west)/(model.width-1),(north-south)/(model.height-1));
 const byCode=new Map<string,boolean>();
 return entries.filter(entry=>{
  if(!entry.code)return true;
  let intersects=byCode.get(entry.code);
  if(intersects===undefined){
   const country=resolveCountryEntry(countriesData,countriesData.countryCodes?.[entry.code]??entry.id);
   intersects=!country?.components?.length||country.components.some(({bounds:[x0,y0,x1,y1]}:{bounds:Bounds})=>{
    if(y1<south-padding||y0>north+padding)return false;
    const shift=Math.round((centre-(x0+x1)*.5)/MERCATOR_WORLD_WIDTH)*MERCATOR_WORLD_WIDTH;
    return x1+shift>=west-padding&&x0+shift<=east+padding;
   });
   byCode.set(entry.code,intersects!);
  }
  return intersects;
 });
}

function rawCountryPolygons(countriesData:any,id:string):Point[][][]|undefined{
 const entry=resolveCountryEntry(countriesData,id);
 if(!entry)return undefined;
 if(entry.components?.length){
  return entry.components.map(({first,count}:any)=>entry.rings.slice(first,first+count) as Point[][]);
 }
 return entry.rings?.length?[entry.rings as Point[][]]:undefined;
}

export function battleCityNameOverrides(chronicles:readonly BattleChronicleEvent[]|undefined,time:number):CityNameOverride[]{
 const active=new Map<string,CityNameOverride>();
 for(const event of chronicles??[]){
  if(event.time>time+1e-6||!event.cityRename||!event.point)continue;
  const [originalName,name]=event.cityRename;
  active.set(JSON.stringify([originalName,event.point]),{originalName,name,point:event.point});
 }
 return [...active.values()];
}

export function syncDynamicCapitals(
 cities:{setCapitalOverrides?:(overrides:{polys?:Point[][][];capitalName?:string;capitalPoint?:Point}[]|null,key?:string)=>boolean;setNameOverrides?:(overrides:readonly CityNameOverride[],key:string)=>void}|undefined,
 frontline:{clockAt?:(t:number)=>ReturnType<typeof resolveTimelineClock>;time?:number;scene?:unknown;chronicles?:BattleChronicleEvent[]}|undefined,
 countriesData:any,
 t?:number
){
 if(cities?.setNameOverrides){
  const names=battleCityNameOverrides(frontline?.scene?frontline.chronicles:undefined,t??frontline?.time??0);
  cities.setNameOverrides(names,names.length?JSON.stringify(names):'none');
 }
 if(!cities?.setCapitalOverrides||!frontline?.clockAt||!frontline?.scene){
  cities?.setCapitalOverrides?.(null,'none');
  return;
 }
 const clock=frontline.clockAt(t??frontline.time??0);
 const participants=[...clock.activeFactions.red,...clock.activeFactions.blue];
 const overrides:{polys?:Point[][][];capitalName?:string;capitalPoint?:Point}[]=[];
 const keyParts:string[]=[];
 for(const id of participants){
  const sp=clock.splitEntities[id];
  if(!sp?.capital)continue;
  const polys=clock.cumulativeBorders[id]??rawCountryPolygons(countriesData,id);
  overrides.push({
   ...(polys?.length?{polys}:{}),
   ...(sp.capital.name?{capitalName:sp.capital.name}:{}),
   ...(sp.capital.point?{capitalPoint:sp.capital.point}:{})
  });
  keyParts.push(`${id}:${sp.capital.name??''}:${sp.capital.point?.join(',')??''}:${polys?.length??0}`);
 }
 cities.setCapitalOverrides(overrides.length?overrides:null,keyParts.join('|')||'none');
}

export interface TransitionVisualPolys {
 perCountry:Record<string,Point[][][]>;
 joinedRed:string[];
 joinedBlue:string[];
 attackers:string[];
 defenders:string[];
}

function pointInRing2D(x:number,y:number,ring:Point[]):boolean{
 let inside=false;
 for(let i=0,j=ring.length-1;i<ring.length;j=i++){
  const xi=ring[i][0],yi=ring[i][1],xj=ring[j][0],yj=ring[j][1];
  if(((yi>y)!==(yj>y))&&(x<(xj-xi)*(y-yi)/((yj-yi)||1e-12)+xi))inside=!inside;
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

export function resolveCountryAnchorInAssets(countriesData:any,citiesList:any[],countryId:string,fallbackBorders?:Record<string,Point[][][]>):Point|undefined{
 const entry=resolveCountryEntry(countriesData,countryId,true);
 const nationalPolys=entry?(entry.components?.length?entry.components.map(({first,count}:any)=>entry.rings.slice(first,first+count) as Point[][]):(entry.rings?.length?[entry.rings as Point[][]]:undefined)):undefined;
 const bounds=entry?.bounds;
 if(nationalPolys?.length&&bounds){
  // Capital identity comes from the country asset, even after its capital has changed hands.
  const capital=citiesList.find(c=>c?.capital&&c.x>=bounds[0]&&c.x<=bounds[2]&&c.y>=bounds[1]&&c.y<=bounds[3]&&pointInPolys2D(c.x,c.y,nationalPolys));
  if(capital)return[Math.round(capital.x),Math.round(capital.y)];
 }
 const polys=fallbackBorders?.[countryId]??nationalPolys;
 if(polys?.length){
  let bx0=Infinity,by0=Infinity,bx1=-Infinity,by1=-Infinity;
  let mainB:[number,number,number,number]|null=null,mainArea=-1;
  for(const poly of polys){
   let px0=Infinity,py0=Infinity,px1=-Infinity,py1=-Infinity;
   for(const ring of poly)for(const [x,y] of ring){
    if(x<px0)px0=x;if(x>px1)px1=x;if(y<py0)py0=y;if(y>py1)py1=y;
   }
   if(Number.isFinite(px0)){
    bx0=Math.min(bx0,px0);by0=Math.min(by0,py0);bx1=Math.max(bx1,px1);by1=Math.max(by1,py1);
    const area=(px1-px0)*(py1-py0);
    if(area>mainArea){mainArea=area;mainB=[px0,py0,px1,py1];}
   }
  }
  if(citiesList?.length&&Number.isFinite(bx0)){
   const capitals=citiesList.filter(c=>c&&c.capital&&c.x>=bx0&&c.x<=bx1&&c.y>=by0&&c.y<=by1);
   for(const c of capitals)if(pointInPolys2D(c.x,c.y,polys))return[Math.round(c.x),Math.round(c.y)];
   const ranked=citiesList.filter(c=>c&&!c.minor&&c.x>=bx0&&c.x<=bx1&&c.y>=by0&&c.y<=by1)
    .sort((a,b)=>(Number(b.pop||b.population||0)-Number(a.pop||a.population||0)));
   for(const c of ranked)if(pointInPolys2D(c.x,c.y,polys))return[Math.round(c.x),Math.round(c.y)];
  }
  if(mainB)return[Math.round((mainB[0]+mainB[2])*0.5),Math.round((mainB[1]+mainB[3])*0.5)];
 }
 if(entry?.bounds){
  const b=entry.bounds as [number,number,number,number];
  return[Math.round((b[0]+b[2])*0.5),Math.round((b[1]+b[3])*0.5)];
 }
 return undefined;
}

interface EpochTerritories {
 cumulativeBorders:Record<string,Point[][][]>;
 prevPolys:Record<string,Point[][][]>;
 annexedSet:Set<string>;
 splitEntities:Record<string,SplitEntitySpec>;
 absorbedCodes:Map<string,Set<string>>;
}
const epochTerritories=new WeakMap<EpochPlan,EpochTerritories>();
const epochFreezes=new WeakMap<EpochPlan[],{time:number;key:string}[]>();

export async function prepareSceneEpochPlans(countriesData:any,cities:any[],scene:Scene,model:GridModel,fetcher=apiFetch,opts?:{
 previous?:EpochPlan[];
 startEpochIndex?:number;
 savedGrid?:EpochGrid;
}):Promise<{
 plans:EpochPlan[];
 transitionPolys:Record<string,Point[][][]>;
 transitionDetails:Record<string,TransitionVisualPolys>;
}>{
 const initialFactions=scriptFactions({pair:scene.participants as [string,string],factions:scene.factions,scenario:scene.scenario?.generator});
 const allTransitions=[...(scene.transitions??[])].sort((a,b)=>a.time-b.time||a.id.localeCompare(b.id));
 const transitions=allTransitions.filter(changesBattlefield);
 const declarations=allTransitions.filter(t=>!changesBattlefield(t));
 const startEpochIndex=opts?.startEpochIndex??0;
 const previous=opts?.previous??[];
 const freezes=(scene.chronicles??[]).filter(event=>event.freeze).map(event=>({time:event.time,
  key:[event.id,event.time,event.duration,event.marker,event.point,event.to].join('/')}));
 for(const tr of declarations)freezes.push({time:tr.time,key:[tr.id,tr.time,tr.duration].join('/')});
 freezes.sort((a,b)=>a.time-b.time);
 const previousFreezes=epochFreezes.get(previous)??[];
 let f=0;
 while(f<freezes.length&&f<previousFreezes.length&&freezes[f].key===previousFreezes[f].key)f++;
 const firstFreezeChange=Math.min(freezes[f]?.time??Infinity,previousFreezes[f]?.time??Infinity);
 const plans:EpochPlan[]=[{
  epochIndex:0,
  startVideoTime:0,
  startSimTime:0,
  factions:{red:[...initialFactions.red],blue:[...initialFactions.blue]},
  scene,
  model,
  situationBounds:scene.bounds,
  countryPolygons:historicalControlPolygons(scene,model),
  regionEntries:buildControlRegionEntries(countriesData,initialFactions),
  territories:{cumulativeBorders:{},splitEntities:{},annexedCountries:new Set()}
 }];
 const transitionPolys:Record<string,Point[][][]>={};
 const transitionDetails:Record<string,TransitionVisualPolys>={};
 epochFreezes.set(plans,freezes);
 if(!allTransitions.length)return{plans,transitionPolys,transitionDetails};

 let territories:EpochTerritories={cumulativeBorders:{},prevPolys:{},annexedSet:new Set(),splitEntities:{},absorbedCodes:new Map()};
 for(const id of [...initialFactions.red,...initialFactions.blue]){
  const raw=rawCountryPolygons(countriesData,id);
  if(raw)territories.prevPolys[id]=raw;
 }
 const collectDetail=(tr:FactionTransition,cumulativeBorders:EpochTerritories['cumulativeBorders'],prevPolys:EpochTerritories['prevPolys'],builtPolys:Record<string,Point[][][]>):TransitionVisualPolys=>{
  const attackers=tr.attackers?.length?[...tr.attackers]:[tr.country];
  const defenders=tr.defenders?.length?[...tr.defenders]:(tr.targetCountry?[tr.targetCountry]:[]);
  const changed=(side:'red'|'blue')=>tr.kind==='alliance'?tr.changes?.filter(c=>c.toSide===side).map(c=>c.country):
   (side==='red'?tr.joinedRed:tr.joinedBlue)??(tr.fromSide==='neutral'&&tr.toSide===side?(tr.kind==='war_decl'?attackers:[tr.country]):[]);
  const joinedRed=changed('red')??[],joinedBlue=changed('blue')??[];
  const mergeIds=tr.merge?[tr.merge.id,...tr.merge.countries]:[];
  const perCountry:Record<string,Point[][][]>={};
  for(const id of new Set([tr.country,...(tr.targetCountry?[tr.targetCountry]:[]),...attackers,...defenders,...joinedRed,...joinedBlue,...mergeIds])){
   const polys=builtPolys[id]??cumulativeBorders[id]??prevPolys[id]??rawCountryPolygons(countriesData,id);
   if(polys?.length)perCountry[id]=polys;
  }
  return{perCountry,joinedRed,joinedBlue,attackers,defenders};
 };
 let i=0;
 if(previous[0]?.model===model&&!opts?.savedGrid){
  for(;i<transitions.length;i++){
   const plan=previous[i+1];
   if(plan?.transition!==transitions[i]||!plan.visuals)break;
   if(transitions[i].time>firstFreezeChange&&plan.startSimTime!==resolveTimelineClock(transitions[i].time,initialFactions,allTransitions,undefined,scene.chronicles||[]).simTime)break;
   territories=epochTerritories.get(plan)!;
   plans.push(plan);
   transitionDetails[plan.transition.id]=plan.visuals.detail;
   transitionPolys[plan.transition.id]=plan.visuals.polygons;
  }
 }
 for(;i<transitions.length;i++){
  const tr=transitions[i];
  const prevFactions=plans[i].factions;
  let cumulativeBorders=territories.cumulativeBorders;
  const prevPolys={...territories.prevPolys};
  const annexedSet=new Set(territories.annexedSet);
  const splitEntities={...territories.splitEntities};
  const absorbedCodes=new Map(territories.absorbedCodes);
  const addAbsorbedCode=(ownerId:string,sourceId:string)=>{
   if(!ownerId||!sourceId||ownerId===sourceId)return;
   const code=splitEntities[sourceId]?.parentCode||lookupCountryCode(countriesData,splitEntities[sourceId]?.parentCountry||sourceId);
   const set=new Set(absorbedCodes.get(ownerId));
   if(code)set.add(code);
   for(const c of absorbedCodes.get(sourceId)??[])set.add(c);
   absorbedCodes.set(ownerId,set);
  };
  const clockAtFreeze=resolveTimelineClock(tr.time,initialFactions,allTransitions,undefined,scene.chronicles||[]);
  const simAtFreeze=clockAtFreeze.simTime;
  const kind=tr.kind??(tr.fromSide==='neutral'?'join':'switch');
  const annexedFrom=kind==='annex'?(tr.settlement?.annex?.from||tr.country):tr.settlement?.annex?.from;
  const annexTo=tr.targetCountry||tr.settlement?.annex?.to;
  if(annexedFrom&&annexTo)addAbsorbedCode(annexTo,annexedFrom);
  if(kind==='merge'&&tr.merge){
   for(const cid of tr.merge.countries)addAbsorbedCode(tr.merge.id,cid);
  }
  for(const cl of tr.settlement?.claims??[]){
   const rec=cl.to||tr.settlement?.pair?.find(p=>p!==cl.from);
   if(rec&&cl.from)addAbsorbedCode(rec,cl.from);
  }
  const nextFactions:WarFactions={red:[...prevFactions.red],blue:[...prevFactions.blue]};
  const gridTransition=tr.merge?{...tr,merge:{...tr.merge,countries:tr.merge.countries.filter(id=>!annexedSet.has(id))}}:tr;
  applyFactionTransition(nextFactions,annexedSet,splitEntities,tr);
  if(tr.settlement?.countryBorders){
   cumulativeBorders={...cumulativeBorders,...tr.settlement.countryBorders};
  }
  if(kind==='merge'&&tr.merge&&!cumulativeBorders[tr.merge.id]?.length){
   const mergedPolys:Point[][][]=[];
   for(const cid of tr.merge.countries){
    let p=prevPolys[cid]??cumulativeBorders[cid]??rawCountryPolygons(countriesData,cid);
    if(!p?.length){
     const c=resolveCountryEntry(countriesData,cid);
     if(c){
      const loaded=await loadCombatFootprint(countriesData,c,fetcher);
      p=loaded?.components?.length
       ?loaded.components.map(({first,count}:any)=>loaded.rings.slice(first,first+count) as Point[][])
       :(loaded?.rings?.length?[loaded.rings as Point[][]]:undefined);
     }
    }
    if(p?.length)mergedPolys.push(...p);
   }
   if(mergedPolys.length)cumulativeBorders={...cumulativeBorders,[tr.merge.id]:mergedPolys};
  }
  const subjId=kind==='merge'&&tr.merge?tr.merge.id:(kind==='split'&&tr.split?tr.split.id:tr.country);
  if(!prevPolys[tr.country]){
   const raw=rawCountryPolygons(countriesData,tr.country);
   if(raw)prevPolys[tr.country]=raw;
  }
  const prepared=await prepareTransitionEpoch(
   countriesData,cities,prevFactions,gridTransition,nextFactions,cumulativeBorders,prevPolys,
   {
    seed:model.dynamics?.seed??47,
    duration:scene.scenario?.duration??180,
    fps:scene.scenario?.fps??60,
    resolution:scene.scenario?.resolution??[2560,1440],
    title:scene.title,
    trafficRevision:model.trafficRevision,
    landscapeModel:model.landscapeModel??0,
    historicalYear:typeof countriesData?.year==='number'?countriesData.year:null,
    fieldStrength:model.dynamics?.fieldStrength??1,
    temperatureMin:model.dynamics?.temperatureMin,surgeKm:model.dynamics?.surgeKm,
    temperature:model.dynamics?.temperatureStrength??1,
    annexedCountries:annexedSet,
    ...(scene.peacetime?{bounds:scene.bounds}:{})
   },
   splitEntities,
   fetcher
  );
  const saved=i+1===startEpochIndex?opts?.savedGrid:undefined;
  const countryPolygons=saved?.countryPolygons??prepared.countryPolygons;
  const detail=collectDetail(tr,cumulativeBorders,prevPolys,countryPolygons);
  transitionDetails[tr.id]=detail;
  transitionPolys[tr.id]=kind==='war_decl'||kind==='alliance'
   ?[...detail.joinedRed,...detail.joinedBlue].flatMap(id=>detail.perCountry[id]??[])
   :(countryPolygons[subjId]??cumulativeBorders[subjId]??prevPolys[subjId]??rawCountryPolygons(countriesData,subjId)??[]);
  Object.assign(prevPolys,countryPolygons);
  if(tr.split&&cumulativeBorders[tr.split.id])prevPolys[tr.split.id]=cumulativeBorders[tr.split.id];
  const regionEntries=buildControlRegionEntries(countriesData,nextFactions,splitEntities,absorbedCodes);
  const plan:EpochPlan={
   epochIndex:i+1,
   startVideoTime:tr.time+tr.duration,
   startSimTime:simAtFreeze,
   factions:nextFactions,
   prevFactions:{red:[...prevFactions.red],blue:[...prevFactions.blue]},
   transition:tr,
   scene:saved?.scene??scene,
   model:saved?.model??model,
   situationBounds:prepared.situationBounds,
   deferredGrid:!saved,
   territories:{cumulativeBorders,splitEntities,annexedCountries:annexedSet},
   async buildGrid(requiredBounds?:Bounds|null){
    const built=await prepared.buildGrid(requiredBounds);
    if(model.pocketGeography&&!built.model.pocketGeography)await prepareBattlePocketGeography(built.model,fetcher,{
     countriesData,borders:cumulativeBorders,countryPolygons,splitEntities,annexedCountries:annexedSet,
     historicalYear:typeof countriesData?.year==='number'?countriesData.year:null
    });
    return {...built,regionEntries:controlRegionsInGrid(countriesData,regionEntries,built.model)};
   },
   regionEntries:saved?controlRegionsInGrid(countriesData,regionEntries,saved.model):regionEntries,
   countryPolygons,
   prevSubjectRings:prepared.prevSubjectRings,
   visuals:{polygons:transitionPolys[tr.id],detail}
  };
  territories={cumulativeBorders,prevPolys,annexedSet,splitEntities,absorbedCodes};
  epochTerritories.set(plan,territories);
  plans.push(plan);
 }
 let epoch=0;
 for(const tr of declarations){
  while(epoch+1<plans.length&&plans[epoch+1].startVideoTime<=tr.time)epoch++;
  const active=epochTerritories.get(plans[epoch]);
  const detail=collectDetail(tr,active?.cumulativeBorders??{},active?.prevPolys??{},{});
  transitionDetails[tr.id]=detail;
  transitionPolys[tr.id]=detail.attackers.flatMap(id=>detail.perCountry[id]??[]);
 }
 return{plans,transitionPolys,transitionDetails};
}

export interface StaticAssets {
 countries:any;
 cities:any[];
}

export function battleCityCatalogYear(regionYear?:number|null,cityYear?:number|null):number{
 if(typeof cityYear==='number'&&Number.isFinite(cityYear)&&Math.round(cityYear)<2000)return Math.round(cityYear);
 return regionYear==null?2000:Math.round(regionYear);
}

export function resolveScriptHistoricalYears(m:Pick<BattleMeta,'historicalYear'>&Partial<Pick<BattleMeta,'view'>>):{regionYear:number;cityYear:number}{
 const v=m.view;
 const regionYear=typeof m.historicalYear==='number'&&Number.isFinite(m.historicalYear)
  ?Math.round(m.historicalYear)
  :(v?.regionTimeline&&typeof v.regionYear==='number'&&Math.round(v.regionYear)<2000?Math.round(v.regionYear):2000);
 const cityYear=battleCityCatalogYear(regionYear,v?.cityTimeline?v.cityYear:null);
 return {regionYear,cityYear};
}

export async function loadStaticBattleAssets(fetcher=apiFetch,historical?:number|null|{regionYear?:number|null;cityYear?:number|null}):Promise<StaticAssets>{
 const regionYear=typeof historical==='number'?Math.round(historical):(historical&&typeof historical==='object'?historical.regionYear??2000:2000);
 const cityYear=battleCityCatalogYear(regionYear,historical&&typeof historical==='object'?historical.cityYear:null);
 const [countries,cities]=await Promise.all([
  fetchHistoricalCountries(regionYear,fetcher),
  loadHistoricalCities(cityYear,fetcher)
 ]);
 return {countries:countries.data,cities:cities.cities};
}

export {listCountryDirectory} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/country-directory.js';

export async function buildSceneFromBattleScript(script:BattleScript,fetcher=apiFetch,staticAssets?:StaticAssets,opts?:{skipInitialField?:boolean;confirmedTerritories?:boolean}):Promise<{scene:Scene;model:GridModel}>{
 const m=script.meta;
 const histYears=resolveScriptHistoricalYears(m);
 if(!opts?.confirmedTerritories&&(script.settlement?.topology||script.transitions?.some(t=>t.settlement?.topology))){
  staticAssets??=await loadStaticBattleAssets(fetcher,histYears);
  await replayTerritories(script.transitions??[],script.settlement,id=>lookupCountryCode(staticAssets!.countries,id),spec=>loadTerritoryAtlas(spec,fetcher));
 }
 if(m.scenario==='showcase'){
  const countriesData=staticAssets?.countries??(await fetchHistoricalCountries(histYears.regionYear,fetcher)).data;
  const targetId=m.pair?.[0]||m.view?.highlightCountry||'China';
  const entry=resolveCountryEntry(countriesData,targetId);
  if(!entry)throw Error(`未找到展示国家: ${targetId}`);
  const parts=(entry.components??[{bounds:entry.bounds,first:0,count:entry.rings.length}])
   .map(({first,count}:{first:number;count:number})=>entry.rings.slice(first,first+count) as number[][][]);
  const b=entry.bounds as [number,number,number,number];
  const pad=Math.max(b[2]-b[0],b[3]-b[1])*0.04;
  const bounds:[number,number,number,number]=[b[0]-pad,b[1]-pad,b[2]+pad,b[3]+pad];
  const w=32,h=32,n=w*h;
  const model:GridModel={
   participants:[entry.id,entry.id],bounds,width:w,height:h,dt:.1,metric:1,
   domain:new Array(n).fill(1),phi:new Array(n).fill(-750),evidence:new Array(n).fill(0),
   nearest:Array.from({length:n},(_,i)=>i),drives:[],
   dynamics:{
    seed:m.seed,stableSeconds:3,temperature:0,correlationGroundMetres:10000,
    correlationSeconds:1.3,thermalSpeedGroundMetresPerSecond:0,
    fieldStrength:script.initialDynamics.fieldStrength,temperatureStrength:0
   },
   campaign:{enabled:false,winner:entry.id,start:0,duration:m.duration},cities:[]
  };
  const scene:Scene={
   schemaVersion:8,bounds,borderBounds:bounds,generic:true,showcase:true,participants:[entry.id,entry.id],
   title:m.title||entry.name||entry.id,
   scenario:{
    participants:[entry.id,entry.id],generator:'country-showcase-v1',seed:m.seed,duration:m.duration,
    fps:m.fps,resolution:m.resolution,commands:[],events:[],situations:script.situations.map(s=>({...s})),scriptOrders:(script.orders||[]).map(o=>({...o}))
   },
   political:{
    domain:{type:'MultiPolygon',coordinates:parts},borders:[],administrativeDomain:true,
    countries:{[entry.id]:{type:'MultiPolygon',coordinates:parts}}
   },
   controlStyle:{colors:[[0,0,0],...COMBAT_SIDE_TIERS[0],...COMBAT_SIDE_TIERS[1]],opacity:.82},
   cities:[]
  } as Scene;
  return{scene,model};
 }
 if(m.scenario==='peacetime'){
  const initCam=(script.cameras||[]).find(k=>k.time<=1e-6&&k.mode==='focus'&&Array.isArray(k.center)&&k.center.length>=2);
  let initBounds:Bounds|undefined;
  if(initCam?.center){
   const rw=m.resolution?.[0]||2560,rh=m.resolution?.[1]||1440;
   const sc=initCam.scale??5600;
   const halfW=Math.max(50000,sc*rw*0.5),halfH=Math.max(50000,sc*rh*0.5);
   initBounds=[initCam.center[0]-halfW,initCam.center[1]-halfH,initCam.center[0]+halfW,initCam.center[1]+halfH];
  }
  const built=buildPeacetimeScene({
   seed:m.seed,
   duration:m.duration,
   fps:m.fps,
   resolution:m.resolution,
   title:m.title,
   trafficRevision:m.trafficRevision,
   landscapeModel:m.landscapeModel??1,
   fieldStrength:script.initialDynamics.fieldStrength,
   temperature:script.initialDynamics.temperature,
   temperatureMin:script.initialDynamics.temperatureMin,
   surgeKm:script.initialDynamics.surgeKm,
   ...(initBounds?{bounds:initBounds}:{})
  });
  built.scene.transitions=(script.transitions??[]).map(tr=>({...tr}));
  built.scene.chronicles=(script.chronicles??[]).map(e=>({...e}));
  built.scene.settlement=script.settlement;
  built.scene.scenario.situations=script.situations.map(s=>({...s}));
  built.scene.scenario.scriptOrders=(script.orders||[]).map(o=>({...o}));
  return built;
 }
 const factions=scriptFactions(m);
 if(m.factions||m.pair?.length===2){
  const assets=staticAssets??await loadStaticBattleAssets(fetcher,histYears);
  const resolveList=async (ids:string[])=>Promise.all(ids.map(async id=>{
   const entry=resolveCountryEntry(assets.countries,id);
   if(!entry)throw Error(`未找到参战国家: ${id}`);
   return loadCombatFootprint(assets.countries,entry,fetcher);
  }));
  const [redFootprints,blueFootprints]=await Promise.all([resolveList(factions.red),resolveList(factions.blue)]);
  const built=await buildCombatCoalition(assets.countries,assets.cities,redFootprints,blueFootprints,{
   seed:m.seed,
   duration:m.duration,
   fps:m.fps,
   resolution:m.resolution,
   title:m.title,
   trafficRevision:m.trafficRevision,
   landscapeModel:m.landscapeModel??0,
   historicalYear:histYears.cityYear,
   fieldStrength:script.initialDynamics.fieldStrength,
   temperature:script.initialDynamics.temperature,temperatureMin:script.initialDynamics.temperatureMin,surgeKm:script.initialDynamics.surgeKm,
   skipField:opts?.skipInitialField
  },undefined,fetcher);
  built.scene.factions={red:redFootprints.map((c:any)=>c.id),blue:blueFootprints.map((c:any)=>c.id)};
  built.scene.transitions=(script.transitions??[]).map(tr=>({...tr}));
  built.scene.chronicles=(script.chronicles??[]).map(e=>({...e}));
  built.scene.settlement=script.settlement;
  built.scene.scenario.situations=script.situations.map(s=>({...s}));
  built.scene.scenario.scriptOrders=(script.orders||[]).map(o=>({...o}));
  return built;
 }
 throw Error('剧本须指定参战双方或现行场景');
}

type XY={x:number;y:number};

function samplePolylineXY(pts:Point[],count:number):XY[]{
 if(!pts.length)return [];
 if(pts.length===1||count<=1)return [{x:pts[0][0],y:pts[0][1]}];
 const cum=[0];
 for(let i=1;i<pts.length;i++)cum.push(cum[i-1]+Math.hypot(pts[i][0]-pts[i-1][0],pts[i][1]-pts[i-1][1]));
 const total=cum[cum.length-1];
 if(total<=1e-6)return [{x:pts[0][0],y:pts[0][1]}];
 const out:XY[]=[];
 for(let k=0;k<count;k++){
  const d=total*(k/(count-1));
  let j=1;while(j<cum.length-1&&cum[j]<d)j++;
  const span=cum[j]-cum[j-1],f=span>1e-9?(d-cum[j-1])/span:0;
  out.push({x:pts[j-1][0]+(pts[j][0]-pts[j-1][0])*f,y:pts[j-1][1]+(pts[j][1]-pts[j-1][1])*f});
 }
 return out;
}

export function expandOrderItems(
 order:BattleOrderEntry,
 arrows:any,
 frontline:any
):BattleOrderItem[]{
 if(isUnaffiliatedArrowOrder(order))return [];
 const base={
  ...(order.actor?{actor:order.actor}:{}),
  ...(order.side?{side:order.side}:{}),
  ...(order.duration!==undefined?{duration:order.duration}:order.untilTarget?{duration:300}:{}),
  ...(order.untilTarget?{untilTarget:true}:{}),
  ...(order.guaranteed?{guaranteed:true}:{}),
  ...(order.sectorMetres!==undefined?{sectorMetres:order.sectorMetres}:{}),
  ...(order.pressureGroundMetresPerSecond!==undefined?{pressureGroundMetresPerSecond:order.pressureGroundMetresPerSecond}:{}),
  ...(order.caption?{caption:order.caption}:{}),
  ...(order.id?{orderId:order.id}:{}),
  ...(order.kind?{orderKind:order.kind}:{})
 };
 if(order.kind==='pressure'||order.kind==='encircle'){
  if(!order.point&&!order.target)return [];
  const m=frontline?.modelData;
  const metric=m?.metric||1;
  const b=m?.bounds;
  const solverCellMetres=m&&b&&m.width>1&&m.height>1
   ?Math.min((b[2]-b[0])/(m.width-1),(b[3]-b[1])/(m.height-1))/metric
   :3800;
  const geoCellMetres=m&&b&&m.width>1&&m.height>1
   ?computeGeographicGridCellMetres(b,m.width,m.height)
   :solverCellMetres;
  const isEnc=order.kind==='encircle';
  const isCity=Boolean(!isEnc&&order.target);
  const pointXY=order.point?{x:order.point[0],y:order.point[1]}:{x:order.target![0],y:order.target![1]};
  const target=order.target?{x:order.target[0],y:order.target[1]}:undefined;
  if(isCityAttackOrder(order)){
   const distance=computeGeographicDistanceMetres(order.point,order.target);
   const size=cityAttackDistanceScale(distance);
   const length=Math.hypot(order.target[0]-order.point[0],order.target[1]-order.point[1]);
   const cell=m&&b&&m.width>1&&m.height>1?Math.max((b[2]-b[0])/(m.width-1),(b[3]-b[1])/(m.height-1)):solverCellMetres*metric;
   const spread=Math.max(cell*1.25,Math.min(70000,cell*(1.7+6*size),length*.34));
   return [{...base,kind:'pressure',pointPush:false,encirclePush:false,cityPush:true,untilTarget:true,
    point:pointXY,target,pressure:order.pressure??80,pressureGroundMetresPerSecond:undefined,
    sectorMetres:Math.max(1,Math.round(cell*(2+1.1*size)/metric)),
    cityAttack:{layout:[Math.round(spread*5),Math.round(spread*2)],arrowWidth:2+2.4*size,
     lateralScale:1+.5*Math.min(1,distance/CITY_ATTACK_FULL_FRONT_METRES),fullFront:distance>=CITY_ATTACK_FULL_FRONT_METRES}}];
  }
  let speedScale=1,sectorScale=1;
  const hasGrid=Boolean(m?.domain&&b&&m.width>1&&m.height>1&&(typeof frontline?.gridPhi==='function'||m?.phi));
  if(hasGrid&&order.sectorMetres===undefined&&order.pressureGroundMetresPerSecond===undefined){
   const phiAt=(idx:number)=>typeof frontline?.gridPhi==='function'?frontline.gridPhi(idx):Number(m.phi[idx]||0);
   const analysis=analyzeFrontlineComponents({width:m.width,height:m.height,bounds:b,domain:m.domain,phiAt});
   const local=findNearestFrontlineComponent(analysis,m.width,m.height,b,pointXY.x,pointXY.y,order.side,phiAt);
   if(local){
    const mods=computeFrontlineOrderModifiers(local.comp.spanKm);
    speedScale=mods.speedScale;
    sectorScale=mods.sectorScale;
   }
  }
  const phys=computePointPressurePhysics(order.pressure??(isCity?80:isEnc?75:50),geoCellMetres,solverCellMetres);
  const gapSolverM=target?Math.hypot(target.x-pointXY.x,target.y-pointXY.y)/metric:0;
  const sectorMetres=order.sectorMetres??(isCity
   ?(order.guaranteed
    ?Math.round(Math.min(115000,Math.max(phys.sectorMetres*sectorScale,solverCellMetres*5.0,42000)))
    :Math.round(Math.max(phys.sectorMetres*sectorScale,solverCellMetres*4.5,26000,gapSolverM*1.28+solverCellMetres*3.0)))
   :(isEnc
    ?Math.max(Math.round(phys.sectorMetres*sectorScale),Math.round(Math.min(Math.max(18000,solverCellMetres*9)*sectorScale,Math.max(solverCellMetres*2.2,gapSolverM*0.45))))
    :undefined));
  const scaledPressureMps=order.pressureGroundMetresPerSecond??(hasGrid&&!isCity&&!isEnc?undefined:Math.round(phys.pressureGroundMetresPerSecond*speedScale));
  const item:BattleOrderItem={
   ...base,
   kind:isEnc?'encircle':'pressure',
   pointPush:!isEnc&&!isCity,
   encirclePush:isEnc,
   cityPush:isCity,
   point:pointXY,
   ...(target?{target}:{}),
   pressure:phys.pressure,
   ...(sectorMetres!==undefined?{sectorMetres}:{}),
   pressureGroundMetresPerSecond:scaledPressureMps
  };
  return [item];
 }
 if(order.kind==='attack'||order.kind==='defend'){
  if(!order.from||!order.to)return [];
  return[{...base,kind:order.kind,from:{x:order.from[0],y:order.from[1]},to:{x:order.to[0],y:order.to[1]}}];
 }
 if(order.kind==='multi_attack'){
  const items:any[]=[];
  if(order.vectors?.length){
   for(const v of order.vectors)items.push({...base,kind:'attack' as const,from:{x:v.from[0],y:v.from[1]},to:{x:v.to[0],y:v.to[1]}});
  }else if(order.origins?.length&&order.target){
   for(const o of order.origins)items.push({...base,kind:'attack' as const,from:{x:o[0],y:o[1]},to:{x:order.target[0],y:order.target[1]}});
  }
  return items;
 }
 if(order.kind==='pincer'){
  const items:any[]=[];
  if(order.vectors?.length){
   for(const v of order.vectors)items.push({...base,kind:'attack' as const,from:{x:v.from[0],y:v.from[1]},to:{x:v.to[0],y:v.to[1]}});
   return items;
  }
  if(order.origins?.length&&order.target){
   for(const o of order.origins)items.push({...base,kind:'attack' as const,from:{x:o[0],y:o[1]},to:{x:order.target[0],y:order.target[1]}});
   return items;
  }
  if(order.from&&order.to){
   const dx=order.to[0]-order.from[0],dy=order.to[1]-order.from[1],dist=Math.hypot(dx,dy);
   if(dist<100)return [];
   const nx=-dy/dist,ny=dx/dist;
   const wingOffset=Math.min(120000,Math.max(24000,dist*0.48));
   const baseWing={
    ...base,
    sectorMetres:order.sectorMetres??Math.min(60000,Math.max(14000,dist*0.26)),
    pressureGroundMetresPerSecond:order.pressureGroundMetresPerSecond??9500
   };
   return[
    {...baseWing,kind:'attack' as const,from:{x:order.from[0]+nx*wingOffset,y:order.from[1]+ny*wingOffset},to:{x:order.to[0],y:order.to[1]}},
    {...baseWing,kind:'attack' as const,from:{x:order.from[0]-nx*wingOffset,y:order.from[1]-ny*wingOffset},to:{x:order.to[0],y:order.to[1]}}
   ];
  }
  return [];
 }
 if(order.kind==='spearhead'){
  const rawPath=order.path?.length&&order.path.length>=2?order.path:(order.from&&order.to?[order.from,order.to]:[]);
  if(rawPath.length<2)return [];
  const totalLen=rawPath.slice(1).reduce((s,p,i)=>s+Math.hypot(p[0]-rawPath[i][0],p[1]-rawPath[i][1]),0);
  const segCount=Math.max(2,Math.min(5,Math.round(totalLen/45000)+1));
  const pts=samplePolylineXY(rawPath,segCount+1);
  const items:any[]=[];
  const waveDur=Math.max(4,Math.min(order.duration??14,12));
  const sector=order.sectorMetres??14000;
  const press=order.pressureGroundMetresPerSecond?Math.round(order.pressureGroundMetresPerSecond*1.25):11500;
  for(let k=0;k<segCount;k++){
   items.push({
    ...base,
    kind:'attack' as const,
    from:pts[k],
    to:pts[k+1],
    startOffset:k*1.8,
    duration:waveDur,
    sectorMetres:sector,
    pressureGroundMetresPerSecond:press
   });
  }
  return items;
 }
 if(order.kind==='fortify'){
  const rawPath=order.path?.length&&order.path.length>=2?order.path:(order.from&&order.to?[order.from,order.to]:[]);
  if(rawPath.length<2)return [];
  const totalLen=rawPath.slice(1).reduce((s,p,i)=>s+Math.hypot(p[0]-rawPath[i][0],p[1]-rawPath[i][1]),0);
  const segCount=Math.max(1,Math.min(6,Math.round(totalLen/55000)+1));
  const pts=samplePolylineXY(rawPath,segCount+1);
  const items:any[]=[];
  for(let k=0;k<segCount;k++){
   items.push({...base,kind:'defend' as const,from:pts[k],to:pts[k+1]});
  }
  return items;
 }
 if(order.kind==='front_advance'&&order.targetPolyline?.length>=2){
  const m=frontline.modelData;
  const cellW=m?(m.bounds[2]-m.bounds[0])/(m.width-1):3500;
  let polyLen=0;
  for(let i=1;i<order.targetPolyline.length;i++){
   polyLen+=Math.hypot(order.targetPolyline[i][0]-order.targetPolyline[i-1][0],order.targetPolyline[i][1]-order.targetPolyline[i-1][1]);
  }
  const spacing=Math.max(cellW*4.5,32000);
  const count=Math.max(3,Math.min(8,Math.round(polyLen/spacing)+1));
  const targets=samplePolylineXY(order.targetPolyline,count);
  let origins:XY[];
  if(order.launchPolyline&&order.launchPolyline.length>=2){
   const lSrc=samplePolylineXY(order.launchPolyline,count);
   let fwd=0,rev=0;
   for(let k=0;k<count;k++){
    const a=lSrc[k],ar=lSrc[count-1-k],q=targets[k];
    fwd+=(a.x-q.x)*(a.x-q.x)+(a.y-q.y)*(a.y-q.y);
    rev+=(ar.x-q.x)*(ar.x-q.x)+(ar.y-q.y)*(ar.y-q.y);
   }
   origins=rev<fwd?lSrc.reverse():lSrc;
  }else{
   origins=arrows.resolveFrontlineOrigins(targets,order.side);
  }
  return targets.map((q,k)=>origins[k]?{...base,kind:'attack' as const,from:origins[k],to:q}:null).filter(Boolean) as any[];
 }
 return [];
}

export class DeterministicCameraTracker {
 current:Camera;
 target:Camera;
 vel={x:0,y:0,lnScale:0};
 lastTime=0;
 initialized=false;

 constructor(private keyframes:BattleCameraKeyframe[]=[]){}

 reset(initial:Camera){
  this.current={...initial};
  this.target={...initial};
  this.vel={x:0,y:0,lnScale:0};
  this.lastTime=0;
  this.initialized=true;
 }

 upsertKeyframe(kf:BattleCameraKeyframe){
  const idx=this.keyframes.findIndex(k=>(kf.id&&k.id===kf.id)||Math.abs(k.time-kf.time)<=1e-6);
  if(idx>=0)this.keyframes[idx]={...kf};
  else{this.keyframes.push({...kf});this.keyframes.sort((a,b)=>a.time-b.time);}
 }
 private activeKeyframe(simTime:number){
  let activeKf:BattleCameraKeyframe|null=null;
  for(const k of this.keyframes){
   if(k.time<=simTime+1e-6)activeKf=k;
  }
  return activeKf;
 }
 activeKeyframeAt(simTime:number):BattleCameraKeyframe|null{
  return this.activeKeyframe(simTime);
 }
 desiredAt(simTime:number,sceneBounds:Bounds,frontBounds:Bounds|null,rw:number,rh:number,settlementBounds?:Bounds|'overview'|null,coverage?:Camera):Camera{
  if(settlementBounds==='overview')return fitBoundsCamera(sceneBounds,rw,rh,1.14,160000);
  if(settlementBounds)return fitBoundsCamera(settlementBounds,rw,rh,1.55,18000);
  if(coverage)return coverage;
  const activeKf=this.activeKeyframe(simTime);
  if(activeKf?.mode==='overview')return fitBoundsCamera(sceneBounds,rw,rh,1.08,160000);
  if(activeKf?.mode==='theater'){
   return followCamera(sceneBounds,frontBounds,rw,rh);
  }
  if(activeKf?.mode==='focus'&&activeKf.center){
   const fallback=fitBoundsCamera(sceneBounds,rw,rh,1.08,160000).scale;
   return{x:activeKf.center[0],y:activeKf.center[1],scale:activeKf.scale??fallback*0.65};
  }
  // Same framing the intro lands on, so the handoff from intro to battle is seamless.
  return followCamera(sceneBounds,frontBounds,rw,rh);
 }

 stepTo(simTime:number,sceneBounds:Bounds,frontBounds:Bounds|null,rw:number,rh:number,settlementBounds?:Bounds|'overview'|null,coverage?:Camera):Camera{
  const desired=this.desiredAt(simTime,sceneBounds,frontBounds,rw,rh,settlementBounds,coverage);
  if(!this.initialized){
   this.reset(desired);
   this.lastTime=simTime;
   return{...this.current};
  }
  const dtTotal=Math.max(0,simTime-this.lastTime);
  this.lastTime=simTime;
  if(dtTotal<=1e-6)return{...this.current};
  const steps=Math.max(1,Math.ceil(dtTotal/(1/30))),dt=dtTotal/steps;
  for(let s=0;s<steps;s++){
   const tAlpha=1-Math.exp(-dt*3.2);
   this.target.x+=(desired.x-this.target.x)*tAlpha;
   this.target.y+=(desired.y-this.target.y)*tAlpha;
   this.target.scale=Math.exp(Math.log(this.target.scale)+(Math.log(desired.scale)-Math.log(this.target.scale))*tAlpha);
   const omega=2.6,exp=Math.exp(-omega*dt),c=this.current,t=this.target,v=this.vel;
   const dx=c.x-t.x,dy=c.y-t.y,ds=Math.log(c.scale)-Math.log(t.scale);
   const ndx=(dx+(v.x+omega*dx)*dt)*exp,ndy=(dy+(v.y+omega*dy)*dt)*exp,nds=(ds+(v.lnScale+omega*ds)*dt)*exp;
   v.x=(v.x-omega*(v.x+omega*dx)*dt)*exp;
   v.y=(v.y-omega*(v.y+omega*dy)*dt)*exp;
   v.lnScale=(v.lnScale-omega*(v.lnScale+omega*ds)*dt)*exp;
   c.x=t.x+ndx;c.y=t.y+ndy;c.scale=t.scale*Math.exp(nds);
  }
  const c=this.current,t=this.target,posEps=0.05*desired.scale;
  if(Math.abs(c.x-desired.x)<=posEps&&Math.abs(c.y-desired.y)<=posEps&&Math.abs(Math.log(c.scale/desired.scale))<=1e-4&&Math.abs(t.x-desired.x)<=posEps&&Math.abs(t.y-desired.y)<=posEps&&Math.abs(Math.log(t.scale/desired.scale))<=1e-4){
   this.target={...desired};this.current={...desired};this.vel={x:0,y:0,lnScale:0};
  }
  return{...this.current};
 }
}

interface ConcaveCandidate{
 side:'red'|'blue';
 wx:number;
 wy:number;
 sx:number;
 sy:number;
 concavity:number;
 domShare:number;
 compId:number;
 inView:boolean;
}

/** Sample side-specific concave frontline anchor points: R0..Rn in Red concave pockets, B0..Bn in Blue concave pockets (salients excluded). */
export function computeFrontlineConcavityAnchorsFromGrid(params:{
 width:number;
 height:number;
 bounds:Bounds;
 metric?:number;
 domain:ArrayLike<number>;
 phiAt:(idx:number)=>number;
 toScreen:(wx:number,wy:number)=>{x:number;y:number;ok:boolean};
 viewWidth:number;
 viewHeight:number;
 maxPerSide?:number;
}):BattleAnchorInfo[]{
 const {width:gw,height:gh,bounds:b,domain,phiAt,toScreen,viewWidth:w,viewHeight:h}=params;
 const maxPerSide=Math.max(1,params.maxPerSide??8);
 const dx=(b[2]-b[0])/(gw-1),dy=(b[3]-b[1])/(gh-1);
 const cell=Math.min(dx,dy)/(params.metric||1);
 const analysis=analyzeFrontlineComponents({width:gw,height:gh,bounds:b,domain,phiAt});

 // Half-disk of positive antipodal vectors v; pairing +v and -v cancels linear gradient & boundary-clipping slope bias.
 const R=Math.max(4,Math.min(8,Math.round(Math.min(gw,gh)*0.03)));
 const R2=R*R;
 const halfOffsets:[number,number][]=[];
 for(let oy=0;oy<=R;oy++){
  for(let ox=-R;ox<=R;ox++){
   if(oy===0&&ox<=0)continue;
   const d2=ox*ox+oy*oy;
   if(d2>=4&&d2<=R2)halfOffsets.push([ox,oy]);
  }
 }
 if(!halfOffsets.length)return [];

 const redCands:ConcaveCandidate[]=[];
 const blueCands:ConcaveCandidate[]=[];

 const resolveCompId=(gx:number,gy:number)=>{
  const cid=analysis.frontCompId[gy*gw+gx];
  if(cid>=0)return cid;
  for(const [nx,ny] of [[gx-1,gy],[gx+1,gy],[gx,gy-1],[gx,gy+1]]){
   if(nx>=0&&nx<gw&&ny>=0&&ny<gh){
    const nc=analysis.frontCompId[ny*gw+nx];
    if(nc>=0)return nc;
   }
  }
  return -1;
 };

 const recordCandidate=(side:'red'|'blue',gx:number,gy:number,concavity:number,domShare:number)=>{
  const wx=b[0]+gx*dx,wy=b[3]-gy*dy;
  const sc=toScreen(wx,wy);
  const inView=Boolean(sc.ok&&sc.x>=20&&sc.x<=w-20&&sc.y>=20&&sc.y<=h-20);
  const compId=resolveCompId(gx,gy);
  (side==='red'?redCands:blueCands).push({side,wx,wy,sx:sc.x,sy:sc.y,concavity,domShare,compId,inView});
 };

 for(let gy=0;gy<gh;gy++){
  const row=gy*gw;
  for(let gx=0;gx<gw;gx++){
   const i=row+gx;
   if(!domain[i])continue;
   const p0=phiAt(i),s0=p0<0;
   const rightEdge=gx+1<gw&&domain[i+1]&&(phiAt(i+1)<0)!==s0;
   const downEdge=gy+1<gh&&domain[i+gw]&&(phiAt(i+gw)<0)!==s0;
   if(!rightEdge&&!downEdge)continue;

   let sumPhi=0,pairN=0,redN=0,blueN=0;
   for(let k=0;k<halfOffsets.length;k++){
    const ox=halfOffsets[k][0],oy=halfOffsets[k][1];
    const px=gx+ox,py=gy+oy,mx=gx-ox,my=gy-oy;
    if(px<0||px>=gw||py<0||py>=gh||mx<0||mx>=gw||my<0||my>=gh)continue;
    const pi=py*gw+px,mi=my*gw+mx;
    if(!domain[pi]||!domain[mi])continue;
    const pv=phiAt(pi),mv=phiAt(mi);
    sumPhi+=(pv+mv)*0.5-p0;
    pairN++;
    if(pv<0)redN++;else blueN++;
    if(mv<0)redN++;else blueN++;
   }
   if(pairN<Math.max(4,halfOffsets.length*0.3))continue;
   const meanPhiNorm=(sumPhi/pairN)/Math.max(1e-6,cell);
   const totalSamples=pairN*2;
   const redDom=redN/totalSamples,blueDom=blueN/totalSamples;

   if(rightEdge){
    const rx=s0?gx:gx+1,bx=s0?gx+1:gx;
    recordCandidate('red',rx,gy,-meanPhiNorm,redDom);
    recordCandidate('blue',bx,gy,meanPhiNorm,blueDom);
   }
   if(downEdge){
    const ry=s0?gy:gy+1,by=s0?gy+1:gy;
    recordCandidate('red',gx,ry,-meanPhiNorm,redDom);
    recordCandidate('blue',gx,by,meanPhiNorm,blueDom);
   }
  }
 }

 const pickSide=(cands:ConcaveCandidate[],prefix:'R'|'B',side:'red'|'blue'):BattleAnchorInfo[]=>{
  if(!cands.length)return [];
  const onScreen=cands.filter(c=>c.inView);
  const byComp=new Map<number,ConcaveCandidate[]>();
  for(const c of cands){
   if(c.compId<0)continue;
   let list=byComp.get(c.compId);
   if(!list)byComp.set(c.compId,list=[]);
   list.push(c);
  }

  const pickBest=(list:ConcaveCandidate[])=>{
   let best=list[0];
   for(const c of list)if(c.concavity>best.concavity)best=c;
   return best;
  };

  const compReps:ConcaveCandidate[]=[];
  for(const compCands of byComp.values()){
   const compOn=compCands.filter(c=>c.inView);
   const strictOn=compOn.filter(c=>c.concavity>0.06&&c.domShare>0.52);
   const mildOn=compOn.filter(c=>c.concavity>-0.04);
   if(strictOn.length)compReps.push(pickBest(strictOn));
   else if(mildOn.length)compReps.push(pickBest(mildOn));
   else if(compOn.length)compReps.push(pickBest(compOn));
   else compReps.push(pickBest(compCands));
  }

  const strict=onScreen.filter(c=>c.concavity>0.06&&c.domShare>0.52);
  let pool=strict;
  if(pool.length<2){
   const mild=onScreen.filter(c=>c.concavity>-0.04);
   pool=mild.length>=2?mild:onScreen.slice().sort((a,b)=>b.concavity-a.concavity).slice(0,Math.max(1,Math.ceil(onScreen.length*0.45)));
  }else if(pool.length>maxPerSide*3){
   const sorted=[...pool].sort((a,b)=>b.concavity-a.concavity);
   pool=sorted.slice(0,Math.max(maxPerSide*2,Math.ceil(sorted.length*0.55)));
  }

  const picked:ConcaveCandidate[]=[];
  const minSepPx=Math.max(36,Math.min(w,h)*0.048);
  if(compReps.length){
   compReps.sort((a,b)=>b.concavity-a.concavity);
   picked.push(...compReps);
  }else if(pool.length){
   picked.push(pickBest(pool));
  }

  const limit=Math.max(maxPerSide,picked.length);
  while(picked.length<limit&&pool.length){
   let next:ConcaveCandidate|null=null,nextScore=-Infinity;
   for(const c of pool){
    let minD=Infinity;
    for(const p of picked){
     const d=Math.hypot(c.sx-p.sx,c.sy-p.sy);
     if(d<minD)minD=d;
    }
    if(picked.length>=2&&minD<minSepPx)continue;
    const score=minD+Math.max(0,c.concavity)*28;
    if(score>nextScore){nextScore=score;next=c;}
   }
   if(!next)break;
   picked.push(next);
  }

  picked.sort((a,b)=>Math.round(a.sy/48)-Math.round(b.sy/48)||a.sx-b.sx);
  return picked.map((p,idx)=>({
   id:`${prefix}${idx}`,
   side,
   role:'concave' as const,
   norm:[Math.round(p.sx/w*1000),Math.round(p.sy/h*1000)],
   world:[Math.round(p.wx),Math.round(p.wy)],
   concavity:Number(p.concavity.toFixed(3))
  }));
 };

 return[
  ...pickSide(redCands,'R','red'),
  ...pickSide(blueCands,'B','blue')
 ];
}

interface EncircleCandidate{
 side:'red'|'blue';
 pocketKind:'closed_pocket'|'jaw_pinch'|'edge_pinch';
 wx:number;
 wy:number;
 tx:number;
 ty:number;
 sx:number;
 sy:number;
 pinchDistanceKm:number;
 urgency:number;
}

/**
 * Detect dedicated encirclement decision points (ER* for Red trapping Blue, EB* for Blue trapping Red):
 * - closed_pocket: disconnected enemy enclave surrounded by attacker / outer domain walls
 * - jaw_pinch: two opposing attacker jaws separated by a narrow enemy corridor within scale-dependent judgment distance
 * - edge_pinch: enemy corridor pinched between attacker front and outer domain boundary (other country border or coastline)
 */
export function computePocketEncirclementPointsFromGrid(params:{
 width:number;
 height:number;
 bounds:Bounds;
 metric?:number;
 domain:ArrayLike<number>;
 sea?:ArrayLike<number>;
 cities?:GridModel['cities'];
 pocketGeography?:GridModel['pocketGeography'];
 phiAt:(idx:number)=>number;
 toScreen:(wx:number,wy:number)=>{x:number;y:number;ok:boolean};
 viewWidth:number;
 viewHeight:number;
 maxPerSide?:number;
 judgmentMetresOverride?:number;
}):BattleAnchorInfo[]{
 const {width:gw,height:gh,bounds:b,domain,sea,phiAt,toScreen,viewWidth:w,viewHeight:h}=params;
 const metric=params.metric||1;
 const maxPerSide=Math.max(1,params.maxPerSide??4);
 const dx=(b[2]-b[0])/Math.max(1,gw-1),dy=(b[3]-b[1])/Math.max(1,gh-1);
 const worldCell=Math.max(1e-6,Math.min(dx,dy));
 const geoCell=computeGeographicGridCellMetres(b,gw,gh);
 const geoPerWorld=geoCell/worldCell;
 const judgmentMetres=params.judgmentMetresOverride??computeEncirclementJudgmentMetres(geoCell);
 const judgmentWorld=(judgmentMetres/Math.max(1,geoCell))*worldCell;
 const maxSteps=Math.max(3,Math.ceil(judgmentMetres/Math.max(1,geoCell)));
 const cell=worldCell/metric;
 const n=gw*gh;

 // 1. Connected components to identify detached closed pockets and component labels
 const cidArr=new Int32Array(n).fill(-1);
 const compNeg:boolean[]=[];
 const compSize:number[]=[];
 const compLandCount:number[]=[];
 const compCx:number[]=[];
 const compCy:number[]=[];
 const compTouchesEnemy:boolean[]=[];
 const compTouchesEnemyLand:boolean[]=[];
 const compPerimBestRed:number[]=[];
 const compPerimBestBlue:number[]=[];
 const queue=new Int32Array(n);
 let mainRedId=-1,mainRedLand=0,mainRedSz=0,mainBlueId=-1,mainBlueLand=0,mainBlueSz=0;

 for(let root=0;root<n;root++){
  if(!domain[root]||cidArr[root]>=0)continue;
  const cid=compNeg.length,isNeg=phiAt(root)<0;
  cidArr[root]=cid;
  let qh=0,qt=0;
  queue[qt++]=root;
  let sumX=0,sumY=0,touches=false,touchesLand=false,landCount=0;
  while(qh<qt){
   const cur=queue[qh++],gx=cur%gw,gy=(cur-gx)/gw,curIsSea=Boolean(sea?.[cur]);
   if(!curIsSea)landCount++;
   sumX+=b[0]+gx*dx;
   sumY+=b[3]-gy*dy;
   for(const [nx,ny] of [[gx-1,gy],[gx+1,gy],[gx,gy-1],[gx,gy+1]]){
    if(nx<0||nx>=gw||ny<0||ny>=gh)continue;
    const ni=ny*gw+nx;
    if(!domain[ni])continue;
    if((phiAt(ni)<0)!==isNeg){
     touches=true;
     if(!curIsSea&&!sea?.[ni])touchesLand=true;
     continue;
    }
    if(cidArr[ni]<0){cidArr[ni]=cid;queue[qt++]=ni;}
   }
  }
  const cx=sumX/qt,cy=sumY/qt;
  compNeg.push(isNeg);
  compSize.push(qt);
  compLandCount.push(landCount);
  compCx.push(cx);
  compCy.push(cy);
  compTouchesEnemy.push(touches);
  compTouchesEnemyLand.push(touchesLand);
  compPerimBestRed.push(-1);
  compPerimBestBlue.push(-1);
  if(isNeg){if(landCount>mainRedLand||(landCount===mainRedLand&&qt>mainRedSz)){mainRedLand=landCount;mainRedSz=qt;mainRedId=cid;}}
  else{if(landCount>mainBlueLand||(landCount===mainBlueLand&&qt>mainBlueSz)){mainBlueLand=landCount;mainBlueSz=qt;mainBlueId=cid;}}
 }

 const protectedIds=protectedPocketComponents(params,cidArr,compLandCount,mainRedId,mainBlueId);
 // Pick nearest attacker frontline pixel facing each closed pocket centroid
 const compPerimDistSq=new Float64Array(compNeg.length).fill(Infinity);
 for(let gy=0;gy<gh;gy++){
  for(let gx=0;gx<gw;gx++){
   const i=gy*gw+gx;
   if(!domain[i]||sea?.[i])continue;
   const s0=phiAt(i)<0;
   const wx=b[0]+gx*dx,wy=b[3]-gy*dy;
   for(const [nx,ny] of [[gx-1,gy],[gx+1,gy],[gx,gy-1],[gx,gy+1]]){
    if(nx<0||nx>=gw||ny<0||ny>=gh)continue;
    const ni=ny*gw+nx;
    if(!domain[ni])continue;
    if((phiAt(ni)<0)===s0)continue;
    const oppCid=cidArr[ni];
    if(oppCid<0||protectedIds[oppCid])continue;
    const isPocket=(compNeg[oppCid]?oppCid!==mainRedId:oppCid!==mainBlueId)&&compLandCount[oppCid]>=3&&compTouchesEnemy[oppCid]&&compTouchesEnemyLand[oppCid];
    if(!isPocket)continue;
    const d2=(wx-compCx[oppCid])**2+(wy-compCy[oppCid])**2;
    if(d2<compPerimDistSq[oppCid]){
     compPerimDistSq[oppCid]=d2;
     if(s0)compPerimBestRed[oppCid]=i;
     else compPerimBestBlue[oppCid]=i;
    }
   }
  }
 }

 const redCands:EncircleCandidate[]=[];
 const blueCands:EncircleCandidate[]=[];

 for(let cid=0;cid<compNeg.length;cid++){
  const isRedTarget=compNeg[cid];
  const atkIdx=isRedTarget?compPerimBestBlue[cid]:compPerimBestRed[cid];
  if(atkIdx<0)continue;
  const gx=atkIdx%gw,gy=(atkIdx-gx)/gw;
  const wx=b[0]+gx*dx,wy=b[3]-gy*dy;
  const sc=toScreen(wx,wy);
  if(!sc.ok||sc.x<20||sc.x>w-20||sc.y<20||sc.y>h-20)continue;
  const tx=compCx[cid],ty=compCy[cid];
  const gapM=Math.hypot(tx-wx,ty-wy)*geoPerWorld;
  const list=isRedTarget?blueCands:redCands;
  list.push({
   side:isRedTarget?'blue':'red',
   pocketKind:'closed_pocket',
   wx,wy,tx,ty,sx:sc.x,sy:sc.y,
   pinchDistanceKm:Number((gapM/1000).toFixed(1)),
   urgency:1000+compSize[cid]*0.2-gapM*0.001
  });
 }

 // Pre-index outward normal for each frontline cell so jaw_pinch checks opposing pincer orientation cleanly.
 const gradAt=(gx:number,gy:number,isRedSide:boolean):[number,number]|null=>{
  let gxSum=0,gySum=0,wN=0;
  for(let oy=-2;oy<=2;oy++){
   const ny=gy+oy;if(ny<1||ny>=gh-1)continue;
   for(let ox=-2;ox<=2;ox++){
    const nx=gx+ox;if(nx<1||nx>=gw-1)continue;
    const k=ny*gw+nx;
    if(!domain[k]||!domain[k-1]||!domain[k+1]||!domain[k-gw]||!domain[k+gw])continue;
    gxSum+=(phiAt(k+1)-phiAt(k-1))/(2*dx);
    gySum+=(phiAt(k-gw)-phiAt(k+gw))/(2*dy);
    wN++;
   }
  }
  let vx=gxSum,vy=gySum;
  if(!wN||Math.hypot(vx,vy)<1e-12){
   const k=gy*gw+gx;
   let ex=0,ey=0;
   const s0=phiAt(k)<0;
   if(gx+1<gw&&domain[k+1]&&(phiAt(k+1)<0)!==s0)ex+=1;
   if(gx>0&&domain[k-1]&&(phiAt(k-1)<0)!==s0)ex-=1;
   if(gy>0&&domain[k-gw]&&(phiAt(k-gw)<0)!==s0)ey+=1;
   if(gy+1<gh&&domain[k+gw]&&(phiAt(k+gw)<0)!==s0)ey-=1;
   vx=s0?ex:-ex;vy=s0?ey:-ey;
  }else if(!isRedSide){
   vx=-vx;vy=-vy;
  }
  const mag=Math.hypot(vx,vy);
  return mag>1e-12?[vx/mag,vy/mag]:null;
 };

 const nearDomainCells=(gx:number,gy:number)=>{
  const hits:[number,number][]=[];
  for(let oy=-1;oy<=1;oy++){
   for(let ox=-1;ox<=1;ox++){
    const nx=gx+ox,ny=gy+oy;
    if(nx<0||nx>=gw||ny<0||ny>=gh||!domain[ny*gw+nx]||sea?.[ny*gw+nx])hits.push([nx,ny]);
   }
  }
  return hits;
 };

 const wallOutwardNormal=(rx:number,ry:number):[number,number]|null=>{
  let wxN=0,wyN=0;
  for(let oy=-2;oy<=2;oy++){
   for(let ox=-2;ox<=2;ox++){
    if(!ox&&!oy)continue;
    const nx=rx+ox,ny=ry+oy;
    if(nx>=0&&nx<gw&&ny>=0&&ny<gh&&domain[ny*gw+nx]&&!sea?.[ny*gw+nx]){
     wxN-=ox;
     wyN+=oy;
    }
   }
  }
  if(!wxN&&!wyN){
   if(rx<0)wxN-=1;else if(rx>=gw)wxN+=1;
   if(ry<0)wyN+=1;else if(ry>=gh)wyN-=1;
  }
  const mag=Math.hypot(wxN,wyN);
  return mag>1e-9?[wxN/mag,wyN/mag]:null;
 };

 // 2. Ray scan from frontline across defender up to scale-dependent judgment distance to detect jaw_pinch & border/coast edge_pinch.
 const fanAngles=[0,-0.22,0.22];
 for(let gy=0;gy<gh;gy++){
  for(let gx=0;gx<gw;gx++){
   const i=gy*gw+gx;
   if(!domain[i]||sea?.[i])continue;
   const isRedSide=phiAt(i)<0;
   const touchesOpp=
    (gx>0&&domain[i-1]&&(phiAt(i-1)<0)!==isRedSide)||
    (gx+1<gw&&domain[i+1]&&(phiAt(i+1)<0)!==isRedSide)||
    (gy>0&&domain[i-gw]&&(phiAt(i-gw)<0)!==isRedSide)||
    (gy+1<gh&&domain[i+gw]&&(phiAt(i+gw)<0)!==isRedSide);
   if(!touchesOpp)continue;

   const u0=gradAt(gx,gy,isRedSide);
   if(!u0)continue;
   const wx=b[0]+gx*dx,wy=b[3]-gy*dy;
   const sc=toScreen(wx,wy);
   if(!sc.ok||sc.x<20||sc.x>w-20||sc.y<20||sc.y>h-20)continue;
   const localOuter=nearDomainCells(gx,gy);

   let bestForCell:EncircleCandidate|null=null;
   for(const ang of fanAngles){
    const ca=Math.cos(ang),sa=Math.sin(ang);
    const ux=u0[0]*ca-u0[1]*sa,uy=u0[0]*sa+u0[1]*ca;
    let crossedOpp=0,lastOppX=wx,lastOppY=wy,prevIdx=-1;
    for(let s=1;s<=maxSteps;s++){
     // Convert world ray step (+uy is North -> negative grid gy) back into integer grid indices.
     const px=wx+ux*s*dx,py=wy+uy*s*dy;
     const distW=Math.hypot(px-wx,py-wy);
     if(distW>judgmentWorld)break;
     const rx=Math.round((px-b[0])/dx),ry=Math.round((b[3]-py)/dy);
     const inGrid=rx>=0&&rx<gw&&ry>=0&&ry<gh;
     const ri=inGrid?ry*gw+rx:-1;
     const hitEnemySea=ri>=0&&Boolean(sea?.[ri])&&((phiAt(ri)<0)!==isRedSide);
     if(!inGrid||!domain[ri]||hitEnemySea){
      // Reached outer domain wall (3rd-country border or enemy/uncontrolled coast).
      if(crossedOpp>=2&&distW>=cell*metric*1.9){
       // Guard against T-junction corners & grazing wall skims: require the ray to actually push into the border/coast rather than running parallel along a wall edge.
       const sameCorner=localOuter.some(([ox,oy])=>Math.hypot(rx-ox,ry-oy)<2.6);
       const wNorm=wallOutwardNormal(rx,ry);
       const facingWall=!wNorm||(ux*wNorm[0]+uy*wNorm[1])>=0.5;
       if(!sameCorner&&facingWall){
        const gapKm=Number(((distW*geoPerWorld)/1000).toFixed(1));
        const cand:EncircleCandidate={
         side:isRedSide?'red':'blue',
         pocketKind:'edge_pinch',
         wx,wy,tx:px,ty:py,sx:sc.x,sy:sc.y,
         pinchDistanceKm:gapKm,
         urgency:700-gapKm
        };
        if(!bestForCell||cand.urgency>bestForCell.urgency)bestForCell=cand;
       }
      }
      break;
     }
     const ri2=ri>=0?ri:ry*gw+rx;
     const cellIsRed=phiAt(ri2)<0;
     if(cellIsRed!==isRedSide){
      // A detached protected region cannot reappear under a pinch label.
      // The distant capital of a connected mainland is outside a local pinch.
      const targetId=cidArr[ri2];
      if(protectedIds[targetId]&&targetId!==mainRedId&&targetId!==mainBlueId)break;
      if(ri2!==prevIdx){crossedOpp++;prevIdx=ri2;}
      lastOppX=px;lastOppY=py;
      continue;
     }
     // Returned to attacker's own side across a narrow defender corridor => jaw_pinch
     if(crossedOpp>=2&&distW>=cell*metric*1.9){
      const oppU=gradAt(rx,ry,isRedSide);
      if(!oppU||(u0[0]*oppU[0]+u0[1]*oppU[1])<-0.2){
       const gapKm=Number(((distW*geoPerWorld)/1000).toFixed(1));
       const cand:EncircleCandidate={
        side:isRedSide?'red':'blue',
        pocketKind:'jaw_pinch',
        wx,wy,tx:(wx+px)*0.5,ty:(wy+py)*0.5,sx:sc.x,sy:sc.y,
        pinchDistanceKm:gapKm,
        urgency:820-gapKm
       };
       if(!bestForCell||cand.urgency>bestForCell.urgency)bestForCell=cand;
      }
     }
     if(s>1)break;
     void lastOppX;void lastOppY;
    }
   }
   if(bestForCell)(isRedSide?redCands:blueCands).push(bestForCell);
  }
 }

 const pickEncircle=(cands:EncircleCandidate[],prefix:'ER'|'EB',side:'red'|'blue'):BattleAnchorInfo[]=>{
  if(!cands.length)return [];
  const sorted=[...cands].sort((a,b)=>b.urgency-a.urgency);
  const picked:EncircleCandidate[]=[];
  const minSepPx=Math.max(48,Math.min(w,h)*0.07);
  for(const c of sorted){
   if(picked.some(p=>Math.hypot(c.sx-p.sx,c.sy-p.sy)<minSepPx))continue;
   picked.push(c);
   if(picked.length>=maxPerSide)break;
  }
  picked.sort((a,b)=>Math.round(a.sy/48)-Math.round(b.sy/48)||a.sx-b.sx);
  return picked.map((p,idx)=>({
   id:`${prefix}${idx}`,
   side,
   role:'encircle' as const,
   pocketKind:p.pocketKind,
   norm:[Math.round(p.sx/w*1000),Math.round(p.sy/h*1000)],
   world:[Math.round(p.wx),Math.round(p.wy)],
   targetWorld:[Math.round(p.tx),Math.round(p.ty)],
   pinchDistanceKm:p.pinchDistanceKm
  }));
 };

 return[
  ...pickEncircle(redCands,'ER','red'),
  ...pickEncircle(blueCands,'EB','blue')
 ];
}

export function extractFrontlineAnchors(frontline:any,camera:Camera,w:number,h:number,maxPerSide=8,globe?:GlobeCamera|null):BattleAnchorInfo[]{
 const m=frontline?.modelData;
 if(!m?.domain)return [];
 const field:Float32Array|undefined=frontline.colors?.field;
 const phiAt=(idx:number)=>field&&field.length>=idx*5+1?field[idx*5]:Number(m.phi[idx]||0);
 const gf:GlobeFrame|null=globe?globe.frame(w,h,'studio',22):null;
 const toScreen=(wx:number,wy:number)=>{
  if(globe&&gf){
   const pr=globe.projectMercator(wx,wy,gf);
   return pr.visible?{x:pr.x,y:pr.y,ok:true}:{x:-1e6,y:-1e6,ok:false};
  }
  return{x:(wx-camera.x)/camera.scale+w/2,y:(camera.y-wy)/camera.scale+h/2,ok:true};
 };
 const common={
  width:m.width,
  height:m.height,
  bounds:m.bounds,
  metric:m.metric,
  domain:m.domain,
  sea:m.sea,
  phiAt,
  toScreen,
  viewWidth:w,
  viewHeight:h
 };
 return[
  ...computeFrontlineConcavityAnchorsFromGrid({...common,maxPerSide}),
  ...computePocketEncirclementPointsFromGrid({...common,cities:m.cities,pocketGeography:m.pocketGeography,maxPerSide:4})
 ];
}

export function battleTelemetryCamera(camera:Camera,w:number,h:number,globe:boolean):BattleTelemetry['camera']{
 return {x:camera.x,y:camera.y,scale:camera.scale,width:w,height:h,projection:globe?'globe':'flat'};
}

export function collectBattleTelemetry(frontline:any,camera:Camera,w:number,h:number,citiesList:any[],aliases:Record<string,string>={},globe?:GlobeCamera|null,opts?:{skipAnchors?:boolean}):BattleTelemetry{
 const m=frontline.modelData;
 const gw=m.width,gh=m.height,b=m.bounds,dx=(b[2]-b[0])/(gw-1),dy=(b[3]-b[1])/(gh-1);
 const field:Float32Array|undefined=frontline.colors?.field;
 const phiAt=(idx:number)=>field&&field.length>=idx*5+1?field[idx*5]:Number(m.phi[idx]||0);

 let redCount=0,blueCount=0;
 const n=gw*gh,cid=new Int32Array(n).fill(-1),q=new Int32Array(n);
 const sea=m.sea;
 const compNeg:boolean[]=[],compSize:number[]=[],compLand:number[]=[],compEnemyLand:boolean[]=[];
 const frontPts:[number,number][]=[];
 const landFrontPts:[number,number][]=[];
 let landWest=Infinity,landSouth=Infinity,landEast=-Infinity,landNorth=-Infinity;
 const addLandContact=(lx:number,ly:number)=>{
  landFrontPts.push([lx,ly]);
  if(lx<landWest)landWest=lx;if(lx>landEast)landEast=lx;
  if(ly<landSouth)landSouth=ly;if(ly>landNorth)landNorth=ly;
 };
 for(let i=0;i<n;i++){
  if(!m.domain[i])continue;
  const neg=phiAt(i)<0;
  if(!sea?.[i]){if(neg)redCount++;else blueCount++;}
  const ix=i%gw,iy=(i-ix)/gw;
  const px=b[0]+ix*dx,py=b[3]-iy*dy;
  const rightEdge=ix+1<gw&&m.domain[i+1]&&(phiAt(i+1)<0)!==neg;
  const downEdge=iy+1<gh&&m.domain[i+gw]&&(phiAt(i+gw)<0)!==neg;
  if(rightEdge||downEdge)frontPts.push([px,py]);
  if(!sea?.[i]){
   if(rightEdge&&!sea?.[i+1])addLandContact(px+dx*0.5,py);
   if(downEdge&&!sea?.[i+gw])addLandContact(px,py-dy*0.5);
  }
  if(cid[i]>=0)continue;
  const id=compNeg.length;
  let qh=0,qt=0,landCount=0,touchesEnemyLand=false;cid[i]=id;q[qt++]=i;
  while(qh<qt){
   const cur=q[qh++],cx=cur%gw,cy=(cur-cx)/gw,curIsSea=Boolean(sea?.[cur]);
   if(!curIsSea)landCount++;
   if(cx>0){const ni=cur-1;if(m.domain[ni]){if((phiAt(ni)<0)===neg){if(cid[ni]<0){cid[ni]=id;q[qt++]=ni;}}else if(!curIsSea&&!sea?.[ni])touchesEnemyLand=true;}}
   if(cx+1<gw){const ni=cur+1;if(m.domain[ni]){if((phiAt(ni)<0)===neg){if(cid[ni]<0){cid[ni]=id;q[qt++]=ni;}}else if(!curIsSea&&!sea?.[ni])touchesEnemyLand=true;}}
   if(cy>0){const ni=cur-gw;if(m.domain[ni]){if((phiAt(ni)<0)===neg){if(cid[ni]<0){cid[ni]=id;q[qt++]=ni;}}else if(!curIsSea&&!sea?.[ni])touchesEnemyLand=true;}}
   if(cy+1<gh){const ni=cur+gw;if(m.domain[ni]){if((phiAt(ni)<0)===neg){if(cid[ni]<0){cid[ni]=id;q[qt++]=ni;}}else if(!curIsSea&&!sea?.[ni])touchesEnemyLand=true;}}
  }
  compNeg.push(neg);compSize.push(qt);compLand.push(landCount);compEnemyLand.push(touchesEnemyLand);
 }

 const maxCityDistM=computeMaxCityAdvanceDistanceMetres(b,gw,gh);
 const nearMinorDistM=Math.max(60000,Math.min(180000,computeGeographicDistanceMetres([b[0],b[1]],[b[2],b[3]])*0.16));
 const minLandFrontM=landFrontPts.length?computeGeographicDistanceMetres([landWest,landSouth],[landEast,landNorth])*MIN_CITY_FRONT_DISTANCE_RATIO:0;
 const total=Math.max(1,redCount+blueCount);
 const isPeacetime=Boolean(frontline.scene?.peacetime);
 const activeFactions=frontline.activeFactions?.()??m.factions??(isPeacetime?{red:[],blue:[]}:{
  red:[m.participants?.[0]||'Austria'],
  blue:[m.participants?.[1]||'Hungary']
 });
 const inPeacetime=isPeacetime||(!activeFactions.red.length&&!activeFactions.blue.length);
 const participants:(string[])=inPeacetime?[]:[activeFactions.red[0]||m.participants?.[0]||'Austria',activeFactions.blue[0]||m.participants?.[1]||'Hungary'];
 const fmtSide=(ids:string[])=>ids.length<=1?(aliases[ids[0]]||ids[0]||'—'):`${aliases[ids[0]]||ids[0]} 等${ids.length}国`;
 const names:[string,string]=[fmtSide(activeFactions.red),fmtSide(activeFactions.blue)];

 let maxRedId=-1,maxRedLand=0,maxRed=0,maxBlueId=-1,maxBlueLand=0,maxBlue=0;
 compSize.forEach((sz,id)=>{
  const land=compLand[id];
  if(compNeg[id]){if(land>maxRedLand||(land===maxRedLand&&sz>maxRed)){maxRedLand=land;maxRed=sz;maxRedId=id;}}
  else{if(land>maxBlueLand||(land===maxBlueLand&&sz>maxBlue)){maxBlueLand=land;maxBlue=sz;maxBlueId=id;}}
 });
 let pRed=0,pBlue=0,cRed=0,cBlue=0;
 const protectedIds=protectedPocketComponents(m,cid,compLand,maxRedId,maxBlueId);
 compLand.forEach((land,id)=>{
  if(protectedIds[id]||land<=0||!compEnemyLand[id])return;
  if(compNeg[id]&&id!==maxRedId){pRed++;cRed+=land;}
  if(!compNeg[id]&&id!==maxBlueId){pBlue++;cBlue+=land;}
 });

 const gf:GlobeFrame|null=globe?globe.frame(w,h,'studio',22):null;
 const cities:BattleCityTelemetry[]=[];
 const inViewCities:BattleCityTelemetry[]=[];
 const extraCities:BattleCityTelemetry[]=[];
 const seenNames=new Set<string>();
 let nearestFront:ReturnType<typeof indexFrontDistance>|undefined;
 let nearestLandFront:ReturnType<typeof indexFrontDistance>|undefined;
 const orderedCities=[...(citiesList||[]).filter(c=>!c?.minor),...(citiesList||[]).filter(c=>!!c?.minor)];
 for(const c of orderedCities){
  const normKey=String(c?.name||'').trim().toLowerCase();
  if(!normKey||seenNames.has(normKey))continue;
  seenNames.add(normKey);
  let sx:number,sy:number,inView:boolean;
  if(globe&&gf){
   const pr=globe.projectMercator(c.x,c.y,gf);
   sx=pr.x;sy=pr.y;
   inView=pr.visible&&sx>=0&&sx<=w&&sy>=0&&sy<=h;
  }else{
   sx=(c.x-camera.x)/camera.scale+w/2;sy=(camera.y-c.y)/camera.scale+h/2;
   inView=sx>=0&&sx<=w&&sy>=0&&sy<=h;
  }
  const inBounds=c.x>=b[0]&&c.x<=b[2]&&c.y>=b[1]&&c.y<=b[3];
  if(!inView&&!inBounds)continue;
  let owner='Neutral';
  let homeSide:'red'|'blue'|'neutral'='neutral';
  if(inBounds){
   const gx=Math.max(0,Math.min(gw-1,Math.round((c.x-b[0])/dx)));
   const gy=Math.max(0,Math.min(gh-1,Math.round((b[3]-c.y)/dy)));
   const idx=gy*gw+gx;
   if(m.domain[idx]){
    owner=phiAt(idx)<0?participants[0]:participants[1];
    homeSide=(m.phi?.[idx]??phiAt(idx))<0?'red':'blue';
   }
   else if(!inView)continue;
  }
  let frontDistanceKm:number|undefined;
  let reachable:boolean|undefined;
  let tooCloseToFront:boolean|undefined;
  if(inBounds&&owner!=='Neutral'&&frontPts.length){
   nearestFront??=indexFrontDistance(frontPts);
   const minDistM=nearestFront([c.x,c.y]);
   if(Number.isFinite(minDistM)){
    frontDistanceKm=Math.round(minDistM/1000);
    reachable=minDistM<=maxCityDistM;
   }
   if(minLandFrontM>0&&landFrontPts.length){
    nearestLandFront??=indexFrontDistance(landFrontPts);
    const landDistM=nearestLandFront([c.x,c.y]);
    if(Number.isFinite(landDistM)&&landDistM<minLandFrontM)tooCloseToFront=true;
   }
  }
  const nx=Math.round(sx/w*1000),ny=Math.round(sy/h*1000);
  const zhName=CITY_ZH_NAMES[c.id]||CITY_ZH_NAMES[c.name]||c.zhName;
  const popVal=Number(c.pop??c.population);
  const item:BattleCityTelemetry={
   name:c.name,id:c.id,...(zhName?{zhName}:{}),capital:!!c.capital,
   ...(c.provincial?{provincial:true}:{}),...(c.minor?{minor:true}:{}),
   ...(Number.isFinite(popVal)&&popVal>0?{pop:popVal}:{}),
   owner,homeSide,inView,norm:[nx,ny],world:[Math.round(c.x),Math.round(c.y)],
   ...(frontDistanceKm!==undefined?{frontDistanceKm,reachable}:{}),
   ...(tooCloseToFront?{tooCloseToFront:true}:{})
  };
  const nearMinor=Boolean(c.minor&&frontDistanceKm!==undefined&&frontDistanceKm*1000<=nearMinorDistM);
  if(inView)inViewCities.push(item);
  else if(owner!=='Neutral'&&(c.capital||c.provincial||!c.minor||reachable||nearMinor||extraCities.length<60))extraCities.push(item);
 }
 cities.push(...inViewCities,...extraCities);

 const tNow=frontline.time;
 const duration=frontline.scene?.scenario?.duration??300;
 const activeList:(ScenarioSituation[])=frontline.activeSituationsAt?frontline.activeSituationsAt(tNow):(frontline.situationAt?.(tNow)?[frontline.situationAt(tNow)]:[]);
 const activeEvents:BattleEventTelemetry[]=activeList.map(ev=>{
  const endTime=situationEndTime(ev);
  const display=resolveEventDisplayText(ev);
  let norm:[number,number]|null=null,inView=false;
  if(ev.point){
   const sc=projectEventPoint(ev.point[0],ev.point[1],camera,w,h,globe,gf);
   norm=[Math.round(sc.x/w*1000),Math.round(sc.y/h*1000)];
   inView=sc.visible&&sc.x>=0&&sc.x<=w&&sc.y>=0&&sc.y<=h;
  }
  return{
   id:ev.id,
   time:ev.time,
   duration:SITUATION_DISPLAY_SECONDS,
   endTime,
   remainingSeconds:Number(Math.max(0,endTime-tNow).toFixed(2)),
   title:display.title,
   text:display.subtext??'',
   side:ev.side||'neutral',
   point:ev.point??null,
   norm,
   inView,
   ...(ev.orderId?{orderId:ev.orderId}:{})
  };
 });
 const concurrency=summarizeEventConcurrency(activeList,duration);
 const sit=activeList.length?activeList[activeList.length-1]:null;
 const sitDisplay=sit?resolveEventDisplayText(sit):null;
 const isSettled=Boolean(frontline.scene?.settlement&&!frontline.scene?.preview);
 return{
  time:Number(tNow.toFixed(2)),
  duration,
  participants:(participants.length>=2?[participants[0],participants[1]]:[]) as [string,string],
  factions:activeFactions,
  transitionsCount:(frontline.epochPlans?.length?frontline.epochPlans.length-1:(frontline.scene?.transitions?.length??0)),
  names,
  shares:{
   red:inPeacetime?0:Number((redCount/total*100).toFixed(2)),
   blue:inPeacetime?0:Number((blueCount/total*100).toFixed(2)),
   redLabel:names[0],
   blueLabel:names[1]
  },
  frontBounds:inPeacetime?null:frontline.getFrontBounds?.()||null,
  activeFrontBounds:inPeacetime?null:frontline.getFrontCameraBounds?.()||frontline.getFrontBounds?.()||null,
  sceneBounds:sceneDomainBounds(frontline.scene,frontline.scene.bounds,Boolean(globe))!,
  gridCellMetres:computeGeographicGridCellMetres(b,gw,gh),
  camera:battleTelemetryCamera(camera,w,h,Boolean(globe)),
  anchors:(isSettled||inPeacetime||opts?.skipAnchors)?[]:extractFrontlineAnchors(frontline,camera,w,h,8,globe),
  cities,
  pockets:{red:pRed,blue:pBlue,cellsRed:cRed,cellsBlue:cBlue},
  situation:sit&&sitDisplay?{title:sitDisplay.title,text:sitDisplay.subtext??'',time:sit.time}:null,
  activeEvents,
  concurrency
 };
}

export function drawDiagnosticOverlay(
 ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,
 telemetry:BattleTelemetry
){
 const {width:w,height:h}=telemetry.camera;
 ctx.save();

 // 1. Normalized 0..1000 coordinate grid + marginal rulers
 ctx.font=nomosFont(11,600);
 ctx.textBaseline='middle';
 for(let v=100;v<1000;v+=100){
  const px=w*v/1000,py=h*v/1000;
  ctx.strokeStyle='rgba(20,40,53,0.42)';
  ctx.lineWidth=1.5;
  ctx.setLineDash([4,4]);
  ctx.beginPath();ctx.moveTo(px,0);ctx.lineTo(px,h);ctx.moveTo(0,py);ctx.lineTo(w,py);ctx.stroke();
  ctx.strokeStyle='rgba(255,255,255,0.45)';
  ctx.lineWidth=1;
  ctx.beginPath();ctx.moveTo(px,0);ctx.lineTo(px,h);ctx.moveTo(0,py);ctx.lineTo(w,py);ctx.stroke();
  ctx.setLineDash([]);

  // Top X ruler pill
  const label=String(v);
  ctx.fillStyle='rgba(20,40,53,0.82)';
  ctx.fillRect(px-14,4,28,16);
  ctx.fillStyle='#fff6df';
  ctx.textAlign='center';
  ctx.fillText(label,px,12);

  // Left Y ruler pill
  ctx.fillStyle='rgba(20,40,53,0.82)';
  ctx.fillRect(4,py-8,28,16);
  ctx.fillStyle='#fff6df';
  ctx.fillText(label,18,py);
 }

 // 2. Arbitration province/county labels OR frontline anchors
 const arbMarks=telemetry.arbitrationMarks;
 const cam=telemetry.camera;
 let overlayGlobe:GlobeCamera|null=null;
 let overlayGlobeFrame:GlobeFrame|null=null;
 if(!arbMarks?.length&&cam.projection==='globe'&&telemetry.anchors.some(a=>a.targetWorld)){
  overlayGlobe=new GlobeCamera();
  overlayGlobe.syncFromMercator(cam);
  overlayGlobe.pitch=0;
  overlayGlobe.bearing=0;
  overlayGlobeFrame=overlayGlobe.frame(w,h,'studio',22);
 }
 if(arbMarks?.length){
  for(const m of arbMarks){
   const npt=m.norm;
   if(!npt)continue;
   const sx=npt[0]/1000*w,sy=npt[1]/1000*h;
   if(sx<16||sx>w-16||sy<16||sy>h-16)continue;
   const isRed=m.ownerSide==='red';
   ctx.save();
   ctx.font=nomosFont(m.kind==='county'?10:11,700);
   const bw=30,bh=m.kind==='county'?16:18;
   const rx=sx-bw/2,ry=sy-bh/2,r=4;
   ctx.beginPath();
   ctx.roundRect(rx,ry,bw,bh,r);
   ctx.fillStyle=isRed?'rgba(196,46,38,0.92)':'rgba(32,96,198,0.92)';
   ctx.fill();
   if(m.selected){
    ctx.lineWidth=2.6;ctx.strokeStyle='#ffd24c';ctx.stroke();
   }else if(m.occupied||m.bordersEnemy){
    ctx.lineWidth=1.8;ctx.strokeStyle='#fff8ee';ctx.stroke();
   }else{
    ctx.lineWidth=1.5;ctx.strokeStyle='#142835';ctx.stroke();
   }
   ctx.fillStyle='#fffaf0';
   ctx.textAlign='center';ctx.textBaseline='middle';
   ctx.fillText(m.label,sx,sy+0.5);
   ctx.restore();
  }
 }else for(const a of telemetry.anchors){
  const sx=a.norm[0]/1000*w,sy=a.norm[1]/1000*h;
  if(sx<8||sx>w-8||sy<8||sy>h-8)continue;
  const isRed=a.side==='red'||a.id.startsWith('R')||a.id.startsWith('ER');
  const isBlue=a.side==='blue'||a.id.startsWith('B')||a.id.startsWith('EB');
  const isEnc=a.role==='encircle'||a.id.startsWith('E');
  if(isEnc&&a.targetWorld){
   let tsx:number,tsy:number,targetVisible=true;
   if(overlayGlobe&&overlayGlobeFrame){
    const gp=overlayGlobe.projectMercator(a.targetWorld[0],a.targetWorld[1],overlayGlobeFrame);
    tsx=gp.x;tsy=gp.y;targetVisible=gp.visible;
   }else{
    tsx=(a.targetWorld[0]-cam.x)/cam.scale+w/2;
    tsy=(cam.y-a.targetWorld[1])/cam.scale+h/2;
   }
   if(targetVisible){
    ctx.save();
    ctx.beginPath();ctx.moveTo(sx,sy);ctx.lineTo(tsx,tsy);
    ctx.setLineDash([4,3]);
    ctx.strokeStyle=isRed?'rgba(220,68,55,0.88)':'rgba(43,120,228,0.88)';
    ctx.lineWidth=2;ctx.stroke();ctx.setLineDash([]);
    ctx.beginPath();ctx.arc(tsx,tsy,4,0,Math.PI*2);
    ctx.fillStyle='#ffd24c';ctx.fill();ctx.strokeStyle='#142835';ctx.lineWidth=1.5;ctx.stroke();
    ctx.restore();
   }
  }
  if(isEnc){
   ctx.beginPath();ctx.arc(sx,sy,11.5,0,Math.PI*2);
   ctx.strokeStyle='#ffd24c';ctx.lineWidth=2.5;ctx.stroke();
  }
  ctx.beginPath();ctx.arc(sx,sy,isEnc?9.5:8.5,0,Math.PI*2);
  ctx.fillStyle=isRed?'#dc4437':isBlue?'#2b78e4':'#ffe288';ctx.fill();
  ctx.lineWidth=2.2;ctx.strokeStyle='#142835';ctx.stroke();
  ctx.fillStyle=isRed||isBlue?'#fff8ee':'#142835';
  ctx.font=nomosFont(isEnc?9:10,700);
  ctx.textAlign='center';ctx.textBaseline='middle';
  ctx.fillText(a.id,sx,sy+0.5);
 }

 // 3. Top-right battle telemetry pill
 const summary=telemetry.participants.length>=2
  ?`${telemetry.shares.redLabel}(红) ${telemetry.shares.red}% | ${telemetry.shares.blueLabel}(蓝) ${telemetry.shares.blue}% | T+${telemetry.time.toFixed(1)}s`
  :`战前态势（未开战） | T+${telemetry.time.toFixed(1)}s`;
 ctx.font=nomosFont(12,600);
 const sw=ctx.measureText(summary).width+24;
 ctx.fillStyle='rgba(20,40,53,0.86)';
 ctx.fillRect(w-sw-16,24,sw,26);
 ctx.fillStyle='#f8f7f0';
 ctx.textAlign='right';ctx.textBaseline='middle';
 ctx.fillText(summary,w-28,37);

 ctx.restore();
}
