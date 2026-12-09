import {NomosCities} from '../../../2026-052-NomosCore/b-code-图引擎/src/cities.js';
import {placeMapCanvas} from '../../../2026-052-NomosCore/b-code-图引擎/src/map-compositor.js';
import {historicalControlPolygons,prepareBattlePocketGeography,rescaleDrivesForMetric,unionBounds} from './combat-builder.js';
import {inBattleDomain, resolveBattleOrders, type BattleOrderItem} from './battle-orders.js';
import {apiFetch} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';
import {element, nomosFont} from '../../../2026-052-NomosCore/b-code-图引擎/src/dom.js';
import type {Drive, RenderedMessage, ColorsMessage, Probe, Scene, GridModel, RenderRequest, FractalModel, Bounds, ScenarioSituation, MapState, ControlRegionEntry, ExportWorkerInput, SolverExportCheckpoint, Point} from '../contracts/battle-types.js';
import {NomosMapFractalView} from '../../../2026-052-NomosCore/b-code-图引擎/src/fractal.js';
import {FrontlineGPU} from './frontline-gpu.js';
import {globePoseKey, surfaceExposure, type GlobeFrame} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import {BATTLE_MAP_MARKER_KINDS, EVENT_DISPLAY_SECONDS, collectChronicleEvents, collectUnifiedBattleEvents, hasModelEventText, isEventActiveAt, isSituationActiveAt, resolveTimelineClock, scriptFactions, situationEndTime, type BattleChronicleEvent, type BattleMapMarkerKind, type TimelineClockState, type UnifiedBattleEvent} from '../contracts/battle-script.js';
import type {FactionTransition,SplitEntitySpec,WarFactions} from '../contracts/settlement.js';
import {clearEventPoseCache} from './situation-hud.js';
import type {TransitionVisualPolys} from './battle-compiler-runtime.js';
export interface EpochGrid {
 scene:Scene;
 model:GridModel;
 countryPolygons?:Record<string,Point[][][]>;
 regionEntries?:ControlRegionEntry[];
}
export interface EpochPlan {
 epochIndex:number;
 startVideoTime:number;
 startSimTime:number;
 factions:WarFactions;
 prevFactions?:WarFactions;
 transition?:FactionTransition;
 scene:Scene;
 model:GridModel;
 regionEntries:ControlRegionEntry[]|(string|undefined)[];
 situationBounds?:Bounds;
 countryPolygons?:Record<string,Point[][][]>;
 prevSubjectRings?:Point[][];
 visuals?:{polygons:Point[][][];detail:TransitionVisualPolys};
 deferredGrid?:boolean;
 buildGrid?:(requiredBounds?:Bounds|null)=>Promise<EpochGrid>;
 gridState?:Pick<GridModel,'drives'|'dynamics'>;
 territories?:{cumulativeBorders:Record<string,Point[][][]>;splitEntities:Record<string,SplitEntitySpec>;annexedCountries:Set<string>};
 regridHistory?:{startSimTime:number;scene:Scene;model:GridModel;regionEntries:ControlRegionEntry[]|(string|undefined)[]}[];
}
export interface FrontlineExportCheckpoint {
 solver:SolverExportCheckpoint;
 time:number;
 frontBounds:Bounds|null;
 activeFrontBounds?:Bounds|null;
 colors:ColorsMessage;
 commands:Scene['scenario']['commands'];
 drives:GridModel['drives'];
 surgeKm?:number;
 dynamics:[number,number,number?];
}
/* Fixed-step grid truth; extracted fractal curves are rendering only. */
export const NomosFrontline=class {
 declare acceptedRevision:number; declare acceptedViewKey:string; declare integrated:boolean; declare sharedFractalModel: import("../contracts/battle-types.js").FractalModel; declare fractalDisplay:boolean;
 declare gpu: FrontlineGPU|null|undefined;
 declare frontBounds: Bounds|null;
 declare activeFrontBounds: Bounds|null;
 declare gpuControlKey: string;
 declare acceptedProfileKey: any;
 declare active: any;
 declare fieldStrength: number;
 declare temperature: number;
 surgeKm?:number;
 temperatureMin:number|undefined=0;
 declare colorPending: any;
 declare colorRevision: any;
 declare colors: ColorsMessage;
 declare controlCacheKey: any;
 declare controlCanvas: any;
 declare current: any;
 declare displayPixel: any;
 declare domainPath: any;
 declare domainRings: any;
 declare drawAverage: any;
 declare error: any;
 declare fractalIntensity: any;
 declare fractalModel: FractalModel;
 declare fractalStrength: any;
 declare images: any;
 declare lastDrawMs: any;
 declare lastRasterMs: any;
 declare layer: any;
 declare modelData: GridModel;
 declare neutralRings: any;
 declare perf: {frames:number[];draw:number[];path:number[];geometry:Record<string,number>[];lag:number[]};
 declare perfReportAt: any;
 declare playing: any;
 declare probeId: any;
 declare probes: Map<number,(value:Probe)=>void>;
 declare raf: any;
 declare receivedAt: any;
 declare redraw: any;
 declare renderBusy: any;
 declare renderId: any;
 declare renderLastKey: any;
 declare renderPaths: any;
 declare renderProfileKey: any;
 declare renderQueued: RenderRequest;
 declare renderSerial: any;
 declare renderStats: any;
 declare renderTime: any;
 declare renderViewKey: any;
 declare renderer?: Worker;
 declare scene: Scene;
 declare situations: ScenarioSituation[];
 chronicles:BattleChronicleEvent[]=[];
 declare solverMetrics: any;
 declare sourceStrength: any;
 declare speed: any;
 declare terrain: any;
 declare time: any;
 declare window: any;
 openEnded=false;
 frozen=false;
 initialFactions:WarFactions={red:['Austria'],blue:['Hungary']};
 epochPlans:EpochPlan[]=[];
 activeEpochIndex=0;
 onEpochChanged?:(clock:TimelineClockState)=>void;
 declare worker: Worker;
 declare workerReady: any;
 private chronicleCache: {
  scene:any;
  initialFactions:WarFactions;
  transitions:any;
  transitionsLen:number;
  lastTransition:any;
  settlement:any;
  chronicles:BattleChronicleEvent[];
  chroniclesLen:number;
  lastChronicle:any;
  aliases:Record<string,string>|undefined;
  result:BattleChronicleEvent[];
 }|null=null;

 constructor(redraw,eagerGpu=true){this.redraw=redraw;this.active=false;this.time=0;this.playing=false;this.scene=null;this.speed=1;this.fieldStrength=1;this.temperature=1;this.colorRevision=0;this.error='';this.layer='control';this.fractalStrength=1;this.fractalIntensity=1;this.sourceStrength=.6;this.perf={frames:[],draw:[],path:[],geometry:[],lag:[]};this.frontBounds=null;this.activeFrontBounds=null;this.gpuControlKey='';if(eagerGpu)this.initGpu();}
 private initGpu(){
  if(this.gpu!==undefined)return;
  try{this.gpu=new FrontlineGPU();}catch{this.gpu=null;}
 }
 setFieldStrength(strength:number){
  this.fieldStrength=strength;
  if(this.modelData?.dynamics)this.modelData.dynamics.fieldStrength=strength;
  this.discardFutureWorkerEpochs();
  this.worker?.postMessage({type:'field-strength',strength});
 }
 setTemperature(temperature:number,minimum=this.temperatureMin,surgeKm=this.surgeKm){
  this.surgeKm=surgeKm;
  this.temperature=temperature;
  this.temperatureMin=minimum===undefined?undefined:Math.max(0,Math.min(temperature,minimum));
  if(this.modelData?.dynamics)Object.assign(this.modelData.dynamics,{temperatureStrength:temperature,temperatureMin:this.temperatureMin,surgeKm:this.surgeKm});
  this.discardFutureWorkerEpochs();
  this.worker?.postMessage({type:'temperature',temperature,temperatureMin:this.temperatureMin,surgeKm:this.surgeKm});
 }
 async load(regionCodes?: (string|undefined)[]){
  if(this.scene&&!this.scene.generic)return this.scene;
  const response=await apiFetch('/frontline-scenario');if(!response.ok)throw Error('请先准备战线场景并重启引擎');
  const scene=await response.json();
  const terrain=new Image();terrain.src='/frontline-terrain.png';await terrain.decode();
  this.images={};for(const kind of ['evidence','river','divide','city','mobility']){const image=new Image();image.src='/frontline-'+kind+'.png';await image.decode();this.images[kind]=image;}
  if(scene.schemaVersion!==8)throw Error('请重新准备二维战线场景');
  const r=await apiFetch('/frontline-model');if(!r.ok)throw Error('前沿模型载入失败');this.modelData=await r.json();this.modelData.thermalDamping=2;await prepareBattlePocketGeography(this.modelData,apiFetch,{participants:scene.participants});if(!this.sharedFractalModel){try{this.modelData.guidance=await NomosMapFractalView.loadGuidance();}catch{}}this.terrain=terrain;return this.loadSession(scene,this.modelData,regionCodes);
 }
 remote=false;
 remoteOrders?: (items:BattleOrderItem[])=>Promise<Drive[]>;
 loadSession(scene:Scene,model:GridModel,regionCodes?:ControlRegionEntry[]|(string|undefined)[],restoreWorker=false){
  this.initGpu();
  this.dispose();this.chronicleCache=null;this.openEnded=false;this.frozen=false;this.time=0;this.colorRevision++;this.workerReady=false;this.colorPending=false;this.colors=null;this.renderPaths=null;this.domainPath=null;this.acceptedViewKey='';this.acceptedProfileKey='';this.renderBusy=false;this.renderQueued=null;this.renderLastKey='';this.controlCacheKey='';this.gpuControlKey='';this.frontBounds=null;this.activeFrontBounds=null;this.error='';this.probes=new Map();this.modelData=model;this.scene=scene;this.current={time:0};
   this.uploadedColors=undefined;
  this.initialFactions=scriptFactions({pair:scene.participants,factions:scene.factions,scenario:scene.peacetime?'peacetime':scene.scenario?.generator});
  const countryPolygons=historicalControlPolygons(scene,model);
  this.activeEpochIndex=0;
  this.epochPlans=[{
   epochIndex:0,startVideoTime:0,startSimTime:0,
   factions:{red:[...this.initialFactions.red],blue:[...this.initialFactions.blue]},
   scene:{...scene},model,regionEntries:regionCodes||[],countryPolygons
  }];
  if(typeof model.dynamics.fieldStrength==='number')this.fieldStrength=model.dynamics.fieldStrength;
  if(typeof model.dynamics.temperatureStrength==='number')this.temperature=model.dynamics.temperatureStrength;
  this.surgeKm=model.dynamics.surgeKm;
  this.temperatureMin=model.dynamics.temperatureMin;
  this.situations=Array.isArray(scene.scenario.situations)?scene.scenario.situations.map(s=>({...s})):(scene.scenario.events||[]).map((e,idx)=>({id:e.id||`evt-${idx+1}`,time:e.time,title:scene.title||'战局态势',text:e.text}));
  this.situations.sort((a,b)=>a.time-b.time);
  this.chronicles=Array.isArray(scene.chronicles)?scene.chronicles.map(e=>({...e})):[];
  this.chronicles.sort((a,b)=>a.time!==b.time?a.time-b.time:a.id.localeCompare(b.id));
  const g=scene.political.domain;this.domainRings=(g.type==='Polygon'?[g.coordinates]:g.coordinates).flat();
  this.neutralRings=scene.political.borders.filter(b=>!(b.left==='Austria'&&b.right==='Hungary'||b.left==='Hungary'&&b.right==='Austria')).map(b=>b.points);
  const guidance=this.sharedFractalModel?.guidance||this.modelData.guidance;
  this.fractalModel=this.sharedFractalModel||{bounds:this.modelData.bounds,width:this.modelData.width,height:this.modelData.height,dynamics:{seed:this.modelData.dynamics.seed},guidance};
  this.gpu?.initModel({...model,guidance});
  this.gpu?.initDomain(scene);
  if(this.remote){this.worker=undefined;return scene;}
  const solverUrl=new URL('/frontline-solver.js',location.href);
  const exportParams=new URLSearchParams(location.search);
  if(exportParams.has('render')&&exportParams.get('solver')==='cpu')solverUrl.pathname='/frontline-worker.js';
  if(exportParams.has('render')&&exportParams.has('cuda')){solverUrl.pathname='/frontline-export-worker.js';solverUrl.searchParams.set('cuda',exportParams.get('cuda')!);if(exportParams.get('audit')==='1')solverUrl.searchParams.set('audit','1');}
   this.worker=new Worker(solverUrl);this.worker.onmessage=e=>{const v=e.data;if(v.type==='solver-error'){this.error=v.message;this.colorPending=false;this.pause();this.redraw();return;}if(v.type==='probe'){this.probes.get(v.id)?.(v.value);this.probes.delete(v.id);return;}if(v.type==='ready'){this.workerReady=true;this.updateColors();}else if(v.type==='colors'){this.colorPending=false;if(v.revision===this.colorRevision){this.colors=v;this.receivedAt=performance.now();this.solverMetrics=v.metrics;if(v.frontBounds)this.frontBounds=v.frontBounds;if(v.activeFrontBounds)this.activeFrontBounds=v.activeFrontBounds;if(v.field){if(!this.deferExportUpload)this.uploadExportField();this.renderTime=v.time;}}this.redraw();}};
  this.worker.onerror=e=>{this.colorPending=false;this.error='网格求解未启动：'+e.message;this.redraw();};
  this.workerEpochsSent=new Set([0]);
  this.workerEpochFloor=0;
  this.boundWorkerEpochs=exportParams.has('director')||exportParams.has('batch');
  if(restoreWorker)return scene;
  this.worker.postMessage({type:'init',batchExport:exportParams.has('batch'),model:{...this.modelData,cities:this.modelData.cities??scene.cities,dynamics:{...this.modelData.dynamics,fieldStrength:this.fieldStrength,temperatureStrength:this.temperature,temperatureMin:this.temperatureMin,surgeKm:this.surgeKm}},regionCodes,countryPolygons});return scene;
 }
 private workerEpochsSent=new Set<number>([0]);
 private workerEpochFloor=0;
 private boundWorkerEpochs=false;
 private discardFutureWorkerEpochs(){
  for(const index of this.workerEpochsSent)if(index>this.activeEpochIndex)this.workerEpochsSent.delete(index);
 }
 deferExportUpload=false;
 private uploadedColors?:ColorsMessage;
 uploadExportField(){
  const colors=this.colors;
  if(!colors?.field||colors===this.uploadedColors)return;
  this.gpu?.uploadField(colors.field,colors.controlPaint,colors.highlightAt,colors.paintRevision,colors.time);
  this.uploadedColors=colors;this.gpuControlKey='';
 }
 private exportSolverRequest<T>(message:{type:'save-round'|'restore-round'}|{type:'capture-export';includeRegions?:boolean}|Omit<Extract<ExportWorkerInput,{type:'restore-export'}>,'reply'>){
  const {port1,port2}=new MessageChannel();
  return new Promise<T>((resolve,reject)=>{
   const timer=setTimeout(()=>{port1.close();reject(Error('Timed out waiting for export checkpoint'));},30000);
   port1.onmessage=({data})=>{
    clearTimeout(timer);port1.close();
    if(data.error)reject(Error(data.error));else resolve(data);
   };
   this.worker.postMessage({...message,reply:port2},[port2]);
  });
 }
 async saveDirectorRound(){
  const {scene,time,colors,frontBounds,activeFrontBounds,fieldStrength,temperature,temperatureMin,surgeKm,frozen}=this;
  const scenario=structuredClone(scene.scenario),situations=this.situations.slice(),chronicles=this.chronicles.slice();
  const plans=this.epochPlans.slice(),sent=new Set(this.workerEpochsSent);
  const activePlan=plans[this.activeEpochIndex],activeGrid={model:activePlan.model,scene:activePlan.scene};
  const grids=plans.filter(p=>!p.deferredGrid).map(p=>({model:p.model,drives:p.model.drives.slice(),dynamics:{...p.model.dynamics}}));
  if(!scene.showcase)await this.exportSolverRequest({type:'save-round'});
  return async()=>{
   if(this.scene!==scene)throw Error('轮次所属场景已更换');
   if(!scene.showcase)await this.exportSolverRequest({type:'restore-round'});
   this.time=time;scene.scenario=structuredClone(scenario);
   this.situations=situations.slice();this.chronicles=chronicles.slice();scene.chronicles=this.chronicles;
   this.epochPlans=plans;this.workerEpochsSent=new Set(sent);
   this.workerEpochFloor=Math.min(this.workerEpochFloor,activePlan.epochIndex);
   Object.assign(activePlan,activeGrid,{deferredGrid:false,gridState:undefined});
   for(const {model,drives,dynamics} of grids){model.drives=drives.slice();model.dynamics={...dynamics};}
   Object.assign(this,{frontBounds,activeFrontBounds,fieldStrength,temperature,temperatureMin,surgeKm,frozen});
   if(!scene.showcase){
    this.applyEpochForClock(this.clockAt(time));
    this.colorPending=false;
    this.colors={...colors,revision:++this.colorRevision};this.renderTime=colors.time;
    this.uploadedColors=undefined;this.uploadExportField();
   }
  };
 }
 async captureExportCheckpoint(includeRegions=false):Promise<FrontlineExportCheckpoint>{
  const {saved}=await this.exportSolverRequest<{saved:SolverExportCheckpoint}>({type:'capture-export',includeRegions});
  return {solver:saved,time:this.time,frontBounds:this.frontBounds,activeFrontBounds:this.activeFrontBounds,colors:this.colors,
   commands:this.scene.scenario.commands,drives:this.modelData.drives,
   surgeKm:this.surgeKm,
   dynamics:this.temperatureMin===undefined?[this.fieldStrength,this.temperature]:[this.fieldStrength,this.temperature,this.temperatureMin]};
 }
 async restoreExportCheckpoint(saved:FrontlineExportCheckpoint){
  const clock=this.clockAt(saved.time),plan=this.epochPlans[saved.solver.epochIndex];
  if(!plan||clock.epochIndex!==plan.epochIndex)throw Error('Export checkpoint timeline changed');
  await this.prepareEpochGrid(plan.epochIndex);
  await this.exportSolverRequest<{ok:true}>({
   type:'restore-export',batchExport:new URLSearchParams(location.search).has('batch'),saved:saved.solver,model:plan.model,
   regionCodes:plan.regionEntries,countryPolygons:plan.countryPolygons,
  });
  this.workerReady=true;
  this.workerEpochsSent.clear();
  this.workerEpochFloor=saved.solver.epochIndex;
  this.workerEpochsSent.add(this.workerEpochFloor);
  this.time=saved.time;
  this.applyEpochForClock(clock);
  this.scene.scenario.commands=saved.commands;
  this.modelData.drives=saved.drives;
  this.surgeKm=saved.surgeKm;
  [this.fieldStrength,this.temperature,this.temperatureMin]=saved.dynamics;
  Object.assign(this.modelData.dynamics,{fieldStrength:this.fieldStrength,temperatureStrength:this.temperature,temperatureMin:this.temperatureMin,surgeKm:this.surgeKm});
  this.colors={...saved.colors,revision:++this.colorRevision};
  this.uploadedColors=undefined;
  if(!this.deferExportUpload)this.uploadExportField();
  this.frontBounds=saved.frontBounds;
this.activeFrontBounds=saved.activeFrontBounds??saved.frontBounds;
  this.colorPending=false;
  this.renderTime=this.colors.time;
 }
 prefetchExport(time:number){
  const clock=this.clockAt(time);
   if(clock.epochIndex!==this.activeEpochIndex)return;
   const upperTick=(time:number)=>{
    const exact=time/this.modelData.dt,floor=Math.floor(exact+1e-7);
    return exact-floor>1e-3?floor+1:floor;
   };
   if(upperTick(clock.simTime)>upperTick(this.colors.requestedTime))
    this.worker.postMessage({type:'prefetch-export',time:clock.simTime} satisfies ExportWorkerInput);
 }
 writeSituation(entry:{id?:string;time?:number;title:string;text?:string;point?:[number,number];to?:[number,number];side?:'red'|'blue'|'neutral';marker?:BattleMapMarkerKind;countries?:string[];orderId?:string;scale?:number;angle?:number;curvature?:number}|Array<{id?:string;time?:number;title:string;text?:string;point?:[number,number];to?:[number,number];side?:'red'|'blue'|'neutral';marker?:BattleMapMarkerKind;countries?:string[];orderId?:string;scale?:number;angle?:number;curvature?:number}>){
  if(!this.scene)throw Error('请先开始交战');
  const entries=Array.isArray(entry)?entry:[entry];
  if(!this.situations)this.situations=[];
  let last:ScenarioSituation|null=null;
  for(const one of entries){
   const time=Math.max(0,Number.isFinite(one.time)?one.time!:this.time);
   const id=one.id?.trim()||('sit-'+(this.situations.length+1));
   const marker=one.marker&&BATTLE_MAP_MARKER_KINDS.includes(one.marker)?one.marker as BattleMapMarkerKind:undefined;
   const toPt=Array.isArray(one.to)&&one.to.length===2&&Number.isFinite(one.to[0])&&Number.isFinite(one.to[1])?[one.to[0],one.to[1]] as [number,number]:undefined;
   const item:ScenarioSituation={
    id,time,
    title:(one.title||'').trim()||'战局纪要',
    text:(one.text||'').trim(),
    ...(marker?{marker}:{}),
    ...(Array.isArray(one.point)?{point:[one.point[0],one.point[1]] as [number,number]}:{}),
    ...(toPt?{to:toPt}:{}),
    ...(one.side?{side:one.side}:{}),
    ...(Array.isArray(one.countries)&&one.countries.length?{countries:[...one.countries]}:{}),
    ...(one.orderId?{orderId:one.orderId}:{}),
    ...(typeof one.scale==='number'&&Number.isFinite(one.scale)?{scale:one.scale}:{}),
    ...(typeof one.angle==='number'&&Number.isFinite(one.angle)?{angle:one.angle}:{}),
    ...(typeof one.curvature==='number'&&Number.isFinite(one.curvature)?{curvature:one.curvature}:{})
   };
   const sameIdx=one.id?this.situations.findIndex(s=>s.id===id):-1;
   if(sameIdx>=0)this.situations[sameIdx]=item;else this.situations.push(item);
   last=item;
  }
  this.situations.sort((a,b)=>a.time!==b.time?a.time-b.time:a.id.localeCompare(b.id));
  this.scene.scenario.situations=this.situations.map(s=>({...s}));
  this.redraw();
  return last!;
 }
 syncSituations(list:ScenarioSituation[]){
  if(!this.scene)return;
  this.situations=list.map(s=>({...s})).sort((a,b)=>a.time!==b.time?a.time-b.time:a.id.localeCompare(b.id));
  this.scene.scenario.situations=this.situations.map(s=>({...s}));
  this.redraw();
 }
 activeSituationsAt(t=this.time):ScenarioSituation[]{
  const out:ScenarioSituation[]=[];
  const peaceTimes:number[]=[];
  for(const tr of this.scene?.transitions||[]){
   if(tr.kind!=='annex'&&tr.kind!=='merge'&&!tr.settlement?.annex)continue;
   const checkAt=tr.time+(tr.settlement?.sequence?.ratify??0)+1e-4;
   const f=this.clockAt(checkAt).activeFactions;
   if(f.red.length===0||f.blue.length===0)peaceTimes.push(tr.time);
  }
  for(const s of this.situations||[]){
   if(!hasModelEventText(s)||!isSituationActiveAt(s,t))continue;
   const peaceStart=peaceTimes.find(pt=>pt>=s.time-1e-6);
   if(peaceStart!==undefined&&t>=Math.min(situationEndTime(s),peaceStart+2.0)-1e-6)continue;
   out.push(s);
  }
  return out;
 }
 situationAt(t=this.time):ScenarioSituation|null{
  const active=this.activeSituationsAt(t);
  return active.length?active[active.length-1]:null;
 }
 writeChronicle(entry:Partial<BattleChronicleEvent>|Array<Partial<BattleChronicleEvent>>){
  if(!this.scene)throw Error('请先开始交战');
  this.chronicleCache=null;
  const entries=Array.isArray(entry)?entry:[entry];
  if(!this.chronicles)this.chronicles=[];
  let last:BattleChronicleEvent|null=null;
  for(const one of entries){
   const time=Math.max(0,Number.isFinite(one.time)?one.time!:this.time);
   const marker=one.marker&&BATTLE_MAP_MARKER_KINDS.includes(one.marker)?one.marker as BattleMapMarkerKind:undefined;
   const pt=Array.isArray(one.point)&&one.point.length===2&&Number.isFinite(one.point[0])&&Number.isFinite(one.point[1])?[one.point[0],one.point[1]] as [number,number]:undefined;
   const toPt=Array.isArray(one.to)&&one.to.length===2&&Number.isFinite(one.to[0])&&Number.isFinite(one.to[1])?[one.to[0],one.to[1]] as [number,number]:undefined;
   const points=(list?:Point[])=>list?.filter(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)).map(([x,y]):Point=>[x,y]);
   const origins=points(one.origins),targets=points(one.targets);
   const id=one.id?.trim()||('evt-'+(this.chronicles.length+1));
   const item:BattleChronicleEvent={
    id,time,duration:EVENT_DISPLAY_SECONDS,
    kind:one.kind||'custom',
    title:(one.title||'').trim()||'战局纪要',
    ...(one.text?{text:one.text.trim()}:{}),
    ...(one.badge?{badge:one.badge.trim()}:{}),
    ...(one.side?{side:one.side}:{}),
    ...(Array.isArray(one.countries)?{countries:[...one.countries]}:{}),
    ...(marker?{marker}:{}),
    ...(pt?{point:pt}:{}),
    ...(toPt?{to:toPt}:{}),
    ...(origins?.length?{origins}:{}),
    ...(targets?.length?{targets}:{}),
    ...(typeof one.scale==='number'&&Number.isFinite(one.scale)?{scale:Math.max(0.5,Math.min(2.5,one.scale))}:{}),
    ...(Array.isArray((one as any).fillColor)&&(one as any).fillColor.length===3?{fillColor:[...(one as any).fillColor] as [number,number,number]}:{}),
    ...(one.freeze?{freeze:true}:{})
   };
   const idx=one.id?this.chronicles.findIndex(c=>c.id===id):-1;
   if(idx>=0)this.chronicles[idx]=item;else this.chronicles.push(item);
   last=item;
  }
  this.chronicles.sort((a,b)=>a.time!==b.time?a.time-b.time:a.id.localeCompare(b.id));
  this.scene.chronicles=this.chronicles.map(c=>({...c}));
  this.redraw();
  return last!;
 }
 getChronicleEvents(aliases?:Record<string,string>):BattleChronicleEvent[]{
  if(!this.scene)return [];
  const trs=this.scene.transitions;
  const trsLen=Array.isArray(trs)?trs.length:0;
  const lastTr=trsLen?trs![trsLen-1]:undefined;
  const chrs=this.chronicles;
  const chrsLen=chrs.length;
  const lastChr=chrsLen?chrs[chrsLen-1]:undefined;
  const c=this.chronicleCache;
  if(c&&c.scene===this.scene&&c.initialFactions===this.initialFactions&&c.transitions===trs&&c.transitionsLen===trsLen&&c.lastTransition===lastTr&&c.settlement===this.scene.settlement&&c.chronicles===chrs&&c.chroniclesLen===chrsLen&&c.lastChronicle===lastChr&&c.aliases===aliases){
   return c.result;
  }
  const result=collectChronicleEvents({
   initialFactions:this.initialFactions,
   transitions:trs||[],
   settlement:this.scene.settlement,
   chronicles:chrs,
   aliases
  });
  this.chronicleCache={
   scene:this.scene,
   initialFactions:this.initialFactions,
   transitions:trs,
   transitionsLen:trsLen,
   lastTransition:lastTr,
   settlement:this.scene.settlement,
   chronicles:chrs,
   chroniclesLen:chrsLen,
   lastChronicle:lastChr,
   aliases,
   result
  };
  return result;
 }
 getUnifiedEvents(opts?:{aliases?:Record<string,string>;anchorForCountry?:(id:string)=>Point|undefined;fallbackPoint?:Point;includeFront?:boolean;includeDiplomatic?:boolean}):UnifiedBattleEvent[]{
  if(!this.scene)return [];
  const includeFront=opts?.includeFront!==false;
  const includeDiplomatic=opts?.includeDiplomatic!==false;
  const sb=this.getFrontBounds?.()||this.scene.bounds;
  const fallbackPoint=opts?.fallbackPoint||(sb?.length>=4?[(sb[0]+sb[2])*0.5,(sb[1]+sb[3])*0.5] as Point:undefined);
  return collectUnifiedBattleEvents({
   situations:includeFront?this.situations:[],
   chronicles:includeDiplomatic?this.getChronicleEvents(opts?.aliases):[],
   orders:this.scene.scenario?.scriptOrders,
   anchorForCountry:opts?.anchorForCountry,
   fallbackPoint
  });
 }
 clockAt(t=this.time):TimelineClockState{
  return resolveTimelineClock(t,this.initialFactions,this.scene?.transitions||[],this.scene?.settlement,this.scene?.chronicles||[]);
 }
 getSimTime(t=this.time):number{return this.clockAt(t).simTime;}
 activeFactions(t=this.time):WarFactions{return this.clockAt(t).activeFactions;}
 hasWorkerHistoryAt(time:number){return this.clockAt(time).epochIndex>=this.workerEpochFloor;}
 setEpochPlans(plans:EpochPlan[]){if(plans.length)this.epochPlans=plans;}
 async prepareEpochGrid(index:number){
  const plan=this.epochPlans[index];
  if(!plan?.deferredGrid)return;
  const prev=this.epochPlans[index-1];
  const prevActiveCombat=Boolean(prev&&!prev.scene?.peacetime&&prev.factions.red.length&&prev.factions.blue.length);
  const requiredBounds=prevActiveCombat?unionBounds(this.frontBounds,prev.model?.bounds):undefined;
  const {scene,model,regionEntries}=await plan.buildGrid!(requiredBounds);
  if(plan.gridState)Object.assign(model,plan.gridState);
  Object.assign(plan,{scene,model,deferredGrid:false,gridState:undefined});
  if(regionEntries)plan.regionEntries=regionEntries;
 }
 expandGrid(nextScene:Scene,nextModel:GridModel,regionEntries?:ControlRegionEntry[]|(string|undefined)[]){
  const plan=this.epochPlans[this.activeEpochIndex];
  if(!plan||!this.scene||!this.modelData)return;
  const simTime=this.getSimTime(this.time);
  (plan.regridHistory??=[]).push({
   startSimTime:simTime,
   scene:{...this.scene,bounds:[...this.scene.bounds] as Bounds},
   model:this.modelData,
   regionEntries:plan.regionEntries
  });
  const dyn=this.modelData.dynamics;
  nextModel.drives=rescaleDrivesForMetric(this.modelData.drives,this.modelData.metric,nextModel.metric);
  nextModel.dynamics={
   ...nextModel.dynamics,
   ...(dyn.fieldStrength!==undefined?{fieldStrength:dyn.fieldStrength}:{}),
   ...(dyn.temperatureStrength!==undefined?{temperatureStrength:dyn.temperatureStrength}:{}),
   ...(dyn.temperatureMin!==undefined?{temperatureMin:dyn.temperatureMin}:{}),
   ...(dyn.surgeKm!==undefined?{surgeKm:dyn.surgeKm}:{})
  };
  plan.model=nextModel;
  plan.scene=nextScene;
  if(regionEntries)plan.regionEntries=regionEntries;
  this.modelData=nextModel;
  this.scene.bounds=nextScene.bounds;
  this.scene.cities=nextScene.cities;
  const guidance=this.sharedFractalModel?.guidance||this.modelData.guidance;
  this.gpu?.initModel({...this.modelData,guidance});
  this.gpu?.initDomain(this.scene);
  this.gpuControlKey='';
  this.discardFutureWorkerEpochs();
  this.colorRevision++;
  this.colorPending=true;
  this.renderLastKey='';
  this.worker.postMessage({
   type:'regrid',
   epochIndex:this.activeEpochIndex,
   time:simTime,
   model:nextModel,
   regionCodes:plan.regionEntries,
   countryPolygons:plan.countryPolygons,
   revision:this.colorRevision,
   gpuMode:!!this.gpu
  });
  this.redraw();
 }
 private releaseEpochGrid(plan:EpochPlan){
  if(!plan.buildGrid||plan.deferredGrid)return;
  const {drives,dynamics}=plan.model;
  plan.gridState={drives,dynamics};
  plan.model=this.epochPlans[0].model;
  plan.scene=this.epochPlans[0].scene;
  plan.deferredGrid=true;
 }
 truncateAfter(toTime:number){
  if(!this.scene||!this.modelData)return;
  this.chronicleCache=null;
  const cut=Math.max(0,toTime);
  if(Array.isArray(this.scene.transitions))this.scene.transitions=this.scene.transitions.filter(tr=>tr.time<=cut+1e-6);
  this.epochPlans=this.epochPlans.filter(p=>!p.transition||p.transition.time<=cut+1e-6);
  const clock=this.clockAt(cut);
  const simCut=clock.simTime;
  for(const ep of this.epochPlans){
   const grid=ep.deferredGrid?ep.gridState:ep.model;
   if(grid)grid.drives=grid.drives.filter(d=>d.start<simCut-1e-6);
  }
  this.modelData.drives=this.modelData.drives.filter(d=>d.start<simCut-1e-6);
  this.scene.scenario.commands=this.scene.scenario.commands.filter(c=>c.start<cut-1e-6);
  if(Array.isArray(this.scene.scenario.scriptOrders))this.scene.scenario.scriptOrders=this.scene.scenario.scriptOrders.filter((o:any)=>o.time<cut-1e-6);
  this.situations=(this.situations||[]).filter(s=>s.time<=cut+1e-6);
  this.scene.scenario.situations=this.situations.map(s=>({...s}));
  this.chronicles=(this.chronicles||[]).filter(e=>e.time<=cut+1e-6);
  this.scene.chronicles=this.chronicles.map(e=>({...e}));
  this.time=cut;
  for(const k of [...this.workerEpochsSent])if(k>clock.epochIndex)this.workerEpochsSent.delete(k);
  const curPlan=this.epochPlans[clock.epochIndex];
  let poppedRegrid:NonNullable<EpochPlan['regridHistory']>[number]|undefined;
  while(curPlan?.regridHistory?.length&&curPlan.regridHistory[curPlan.regridHistory.length-1].startSimTime>simCut+1e-6){
   poppedRegrid=curPlan.regridHistory.pop();
   if(poppedRegrid){
    curPlan.model=poppedRegrid.model;
    curPlan.scene=poppedRegrid.scene;
    curPlan.regionEntries=poppedRegrid.regionEntries;
   }
  }
  if(poppedRegrid&&clock.epochIndex===this.activeEpochIndex&&this.scene){
   this.modelData=poppedRegrid.model;
   this.scene.bounds=poppedRegrid.scene.bounds;
   this.scene.cities=poppedRegrid.scene.cities;
   const guidance=this.sharedFractalModel?.guidance||this.modelData.guidance;
   this.gpu?.initModel({...this.modelData,guidance});
   this.gpu?.initDomain(this.scene);
   this.gpuControlKey='';
  }
  this.applyEpochForClock(clock);
  this.colorRevision++;
  this.colorPending=true;
  this.renderLastKey='';
  this.worker.postMessage({type:'rewind',time:simCut,revision:this.colorRevision,gpuMode:!!this.gpu});
  this.redraw();
 }
 private applyEpochForClock(clock:TimelineClockState){
  if(clock.epochIndex===this.activeEpochIndex)return false;
  const plan=this.epochPlans[clock.epochIndex];
  if(!plan||plan.deferredGrid)return false;
  this.activeEpochIndex=clock.epochIndex;
  this.modelData=plan.model;
  this.scene.bounds=plan.scene.bounds;
  this.scene.borderBounds=plan.scene.borderBounds;
  if(plan.scene.cities?.length)this.scene.cities=plan.scene.cities;
  this.scene.controlStyle=plan.scene.controlStyle;
  this.scene.peacetime=plan.scene.peacetime;
  this.scene.factions={red:[...plan.factions.red],blue:[...plan.factions.blue]};
  this.scene.participants=(plan.factions.red.length&&plan.factions.blue.length
   ?[plan.factions.red[0],plan.factions.blue[0]]
   :[]) as any;
  this.scene.political=plan.scene.political;
  this.active=Boolean(!this.scene.showcase&&!this.scene.peacetime&&plan.factions.red.length&&plan.factions.blue.length);
  const g=this.scene.political.domain;
  this.domainRings=(g.type==='Polygon'?[g.coordinates]:g.coordinates).flat();
  const guidance=this.sharedFractalModel?.guidance||this.modelData.guidance;
  this.gpu?.initModel({...this.modelData,guidance});
  this.gpu?.initDomain(this.scene);
  this.gpuControlKey='';
  this.onEpochChanged?.(clock);
  return true;
 }
 gridPhi(index:number){
  const field=this.colors?.field;
  return field&&field.length>=index*5+1?field[index*5]:Number(this.modelData.phi[index]||0);
 }
 async addArrows(items:BattleOrderItem[],opts?:{atTime?:number;ignoreCap?:boolean;staged?:Drive[]}){
  if(this.frozen||this.scene?.settlement&&!opts?.ignoreCap)throw Error('战局已停战');
  if(this.remote&&this.remoteOrders)return this.remoteOrders(items);
  if(!this.scene||!this.workerReady)throw Error('请先开始交战');
  if(!items.length)return [];
  if(!opts?.ignoreCap){
   const used=this.scene.scenario.commands.filter(c=>c.id.startsWith('arrow-')||c.id.startsWith('defense-')||c.id.startsWith('pressure-')||c.id.startsWith('encircle-')).length;
   if(used+items.length>128)throw Error('本场交战最多128条指令');
  }
  const scene=this.scene,refTime=opts?.atTime??this.time;
  const clock=this.clockAt(refTime);
  const orders=await resolveBattleOrders(items,{
   model:this.modelData,factions:clock.epochFactions,simTime:clock.simTime,
   remaining:this.openEnded||scene.settlement?Infinity:scene.scenario.duration-refTime,
   getPhi:index=>this.gridPhi(index),probe:(x,y)=>this.probe(x,y),
   engaged:(x,y)=>this.engaged(x,y),isCurrent:()=>scene===this.scene
  });
  if(scene!==this.scene)throw Error('交战场景已改变');
  if(!orders.length)return [];
  const drives=orders.map(order=>order.drive);
  this.modelData.drives.push(...drives);
  const firstId=scene.scenario.commands.length;
  scene.scenario.commands.push(...orders.map(({command},index)=>({...command,id:command.id+(firstId+index)})));
  if(opts?.staged)opts.staged.push(...drives);
  else this.submitDrives(drives);
  return drives;
 }
 submitDrives(drives:Drive[]){
  if(!drives.length)return;
  this.discardFutureWorkerEpochs();
  this.colorRevision++;this.colorPending=true;
  this.worker.postMessage({type:'drives',drives,time:this.getSimTime(this.time),revision:this.colorRevision,gpuMode:!!this.gpu});
  this.renderLastKey='';this.redraw();
 }
 async addArrow(from:{x:number;y:number},to:{x:number;y:number},kind:'attack'|'defend'='attack'){
  const [drive]=await this.addArrows([{from,to,kind}]);
  return drive;
 }
 updateColors(){
  if(this.remote||!this.workerReady||this.colorPending||!this.scene)return;
  const clock=this.clockAt(this.time);
  if(clock.epochIndex!==this.activeEpochIndex){
   if(clock.epochIndex<this.workerEpochFloor)return;
   const next=this.epochPlans[clock.epochIndex];
   if(!next)return;
   const pending=this.epochPlans.slice(Math.max(1,this.workerEpochFloor),clock.epochIndex+1).filter(plan=>
    plan.deferredGrid&&(plan===next||!this.workerEpochsSent.has(plan.epochIndex)));
   if(pending.length){
    const worker=this.worker;
    this.colorPending=true;
    void (async()=>{
     for(const plan of pending)await this.prepareEpochGrid(plan.epochIndex);
    })().then(()=>{
     if(this.worker!==worker)return;
     this.colorPending=false;
     this.updateColors();
    }).catch(error=>{
     if(this.worker!==worker)return;
     this.colorPending=false;
     this.error=String(error);
     this.pause();
     this.redraw();
    });
    return;
   }
  }
  const switched=this.applyEpochForClock(clock);
  if(switched){
   for(let idx=Math.max(1,this.workerEpochFloor);idx<clock.epochIndex;idx++){
    if(this.workerEpochsSent.has(idx))continue;
    const mid=this.epochPlans[idx];
    if(!mid)continue;
    this.workerEpochsSent.add(idx);
    this.worker.postMessage({
     type:'set-epoch',
     epochIndex:idx,
     startSimTime:mid.startSimTime,
     model:mid.model,
     regionCodes:mid.regionEntries,
     countryPolygons:mid.countryPolygons,
     prevSubjectRings:mid.prevSubjectRings,
     prevFactions:mid.prevFactions,
     transition:mid.transition,
     time:this.epochPlans[idx+1]?.startSimTime??mid.startSimTime,
     revision:this.colorRevision||0,
     gpuMode:!!this.gpu,
     skipOutput:true,
     retainFromEpoch:this.boundWorkerEpochs?Math.max(0,idx-1):undefined
    });
   }
   this.workerEpochsSent.add(clock.epochIndex);
   const plan=this.epochPlans[clock.epochIndex];
   this.colorRevision++;
   this.colorPending=true;
   this.renderLastKey='';
   this.worker.postMessage({
    type:'set-epoch',
    epochIndex:clock.epochIndex,
    startSimTime:plan.startSimTime,
    model:plan.model,
    regionCodes:plan.regionEntries,
    countryPolygons:plan.countryPolygons,
    prevSubjectRings:plan.prevSubjectRings,
    prevFactions:plan.prevFactions,
    transition:plan.transition,
    time:clock.simTime,
    revision:this.colorRevision||0,
    gpuMode:!!this.gpu,
    retainFromEpoch:this.boundWorkerEpochs?Math.max(0,clock.epochIndex-1):undefined
   });
   if(this.boundWorkerEpochs){
    this.workerEpochFloor=Math.max(this.workerEpochFloor,clock.epochIndex-1);
    for(const index of this.workerEpochsSent)if(index<this.workerEpochFloor)this.workerEpochsSent.delete(index);
   }
   for(const old of this.epochPlans)if(old!==plan)this.releaseEpochGrid(old);
   return;
  }
  const time=clock.simTime;
  if(this.colors?.revision===this.colorRevision&&this.colors.requestedTime===time)return;
  this.colorPending=true;
  this.worker.postMessage({type:'time',time,revision:this.colorRevision||0,gpuMode:!!this.gpu});
 }
 requestRender(camera,state,dpr){
  if(!this.colors||this.colors.revision!==this.colorRevision)return;
  const profileKey=[this.fractalDisplay!==false,this.fractalStrength,this.fractalIntensity,this.sourceStrength].join(':');this.renderProfileKey=profileKey;
  const viewKey=[camera.x,camera.y,camera.scale,state.width,state.height,dpr,this.fractalDisplay!==false,this.fractalStrength,this.fractalIntensity,this.sourceStrength].join(',');this.renderViewKey=viewKey;
  const usingGpu=!!(this.gpu&&this.colors.field);
  if(usingGpu&&this.integrated){
   this.acceptedRevision=this.colorRevision;this.acceptedViewKey=viewKey;this.acceptedProfileKey=profileKey;
   this.renderTime=this.colors.time;if(!this.renderPaths)this.renderPaths={};this.renderLastKey=['gpu',viewKey,1].join(':');
   return;
  }
  const versions=this.colors.versions,key=usingGpu?['gpu',viewKey,this.integrated?1:0].join(':'):[this.colorRevision,...Object.values(versions),viewKey].join(':');
  if(key===this.renderLastKey)return;
  const groups:Record<string,any>=usingGpu?{...(!this.integrated?{borders:this.neutralRings}:{}),...(this.acceptedViewKey===viewKey&&this.acceptedProfileKey===profileKey?{}:{domain:this.domainRings})}:{...(!this.integrated?{borders:this.neutralRings}:{}),...(this.acceptedViewKey===viewKey&&this.acceptedProfileKey===profileKey?{}:{domain:this.domainRings}),owner:this.colors.rings,...this.colors.layers};
  if(!Object.keys(groups).length){this.renderLastKey=key;return;}
  const halfW=state.width*camera.scale/2,halfH=state.height*camera.scale/2;
  this.renderQueued={key,type:'render',id:(this.renderSerial=(this.renderSerial||0)+1),viewKey,profileKey,revision:this.colorRevision,time:this.colors.time,
   versions:{...versions,domain:0,borders:0},metrics:this.colors.metrics,groups,enabled:this.fractalDisplay!==false,
   view:{worldPerPixel:camera.scale,devicePixelRatio:dpr,strength:this.fractalStrength,intensity:this.fractalIntensity,sourceStrength:this.sourceStrength,bounds:[camera.x-halfW,camera.y-halfH,camera.x+halfW,camera.y+halfH]}};
  this.flushRender();
 }
 flushRender(){
  if(this.renderBusy||!this.renderQueued)return;
  if(this.renderQueued.revision!==this.colorRevision||this.renderQueued.viewKey!==this.renderViewKey){this.renderQueued=null;return;}
  if(!this.renderer){
   this.renderer=new Worker('/frontline-worker.js');
   this.renderer.onmessage=e=>this.finishRender(e.data);
   this.renderer.onerror=e=>{this.renderBusy=false;this.error='分形渲染失败：'+e.message;this.redraw();};
   this.renderer.postMessage({type:'init-render',model:this.fractalModel});
  }
  const request=this.renderQueued;this.renderQueued=null;this.renderLastKey=request.key;this.renderBusy=true;this.renderer.postMessage(request);
 }
 finishRender(v){
  this.renderBusy=false;
  if(v.revision===this.colorRevision&&v.viewKey===this.renderViewKey)this.acceptGeometry(v);
  this.flushRender();this.redraw();
 }
 acceptGeometry(v:RenderedMessage){
  const start=performance.now(),b=this.scene.bounds;
  const pathFor=(group,closed=true)=>{const path=new Path2D(),p=group.points,o=group.offsets;for(let r=0;r<o.length-1;r++){if(o[r]===o[r+1])continue;path.moveTo(p[o[r]*2]-b[0],p[o[r]*2+1]-b[1]);for(let j=o[r]+1;j<o[r+1];j++)path.lineTo(p[j*2]-b[0],p[j*2+1]-b[1]);if(closed)path.closePath();}return path;};
  const invert=path=>{const p=new Path2D(path);p.rect(0,0,b[2]-b[0],b[3]-b[1]);return p;};
  const paths:Record<string,Path2D>={...(this.renderPaths||{})};for(const [name,group] of Object.entries(v.groups)){paths[name]=pathFor(group,name!=='borders');paths[name+'Inverse']=invert(paths[name]);}
  this.acceptedRevision=v.revision;this.acceptedViewKey=v.viewKey;this.domainPath=paths.domain;this.acceptedProfileKey=v.profileKey;
  this.renderPaths=paths;this.renderTime=v.time;this.renderId=v.id;this.renderStats={precisionLimited:Object.values(v.groups).some(g=>g.stats?.precisionLimited)};
  this.perf.path.push(performance.now()-start);this.perf.geometry.push(v.metrics);
 }
 drawControl(ctx,camera,state,dpr){
  if(this.gpu&&this.colors?.field){
   const w=state.width,h=state.height;
   if(state.liveComposite)dpr*=state.motionScale??1;
   const isGlobe=state.projection==='globe'&&!!state.globe;
   const gFrame:GlobeFrame|null=isGlobe?(state.globeFrame??state.globe.frame(w,h,state.globeLighting,state.sunLon)):null;
   const camKey=gFrame?`${globePoseKey(gFrame!)},${state.globeLighting||'studio'},${state.globeLighting==='solar'?`${state.sunLon},${surfaceExposure(gFrame).toFixed(3)}`:''}`:`${camera.x},${camera.y},${camera.scale}`;
   const key=[this.colors.versions?.owner,camKey,w,h,dpr,state.fractalDpr,state.fractalModel?.guidance?.identity,state.combatVisible,state.regionInteracting?1:0,this.fractalDisplay!==false,this.fractalStrength,this.fractalIntensity,this.sourceStrength,state.glowStyle??state.frontGlowStyle??'3'].join(':');
   if(this.gpuControlKey!==key){
    const start=performance.now();
    this.gpu.render(camera,w,h,dpr,this.scene,this.fractalModel,this.fractalDisplay!==false,this.fractalStrength,this.fractalIntensity,this.sourceStrength,true,gFrame,this.integrated?state:undefined);
    this.gpuControlKey=key;this.lastRasterMs=performance.now()-start;
   }
   if(state.liveComposite&&this.integrated){
     const c=this.gpu.canvas;
     placeMapCanvas(c,'overlay');
    c.style.display='block';
    return;
   }
   ctx.drawImage(this.gpu.canvas,0,0,w,h);
   return;
  }
  if(!this.renderPaths||this.acceptedProfileKey!==this.renderProfileKey)return;
  const b=this.scene.bounds,w=state.width,h=state.height,key=[this.renderId,camera.x,camera.y,camera.scale,w,h,dpr,state.contourDetail,state.bendStrength,state.fractalIntensity,state.sourceStrength,state.sharedMapFractal,!!state.fractalModel].join(':');
  if(this.controlCacheKey!==key){
   const start=performance.now();
   const width=Math.round(w*dpr),height=Math.round(h*dpr);
   if(!this.controlCanvas||this.controlCanvas.width!==width||this.controlCanvas.height!==height)this.controlCanvas=new OffscreenCanvas(width,height);
   const c=this.controlCanvas.getContext('2d');c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,width,height);c.setTransform(dpr,0,0,dpr,0,0);
   c.translate((b[0]-camera.x)/camera.scale+w/2,(camera.y-b[1])/camera.scale+h/2);c.scale(1/camera.scale,-1/camera.scale);
   const paths=this.renderPaths;c.save();c.clip(this.domainPath,'evenodd');
   for(let side=0;side<2;side++){
    c.save();c.clip(paths[side?'ownerInverse':'owner'],'evenodd');
    // Opaque overwrite into one faction layer; opacity is applied ONCE when
    // compositing it over terrain. A new front can only expose temporary color.
    for(const [rank,mask] of [[2,null],[1,paths[side?'matureBInverse':'matureA']],[0,paths[side?'coreBInverse':'coreA']]]){
     c.save();if(mask)c.clip(mask,'evenodd');
     const color=this.scene.controlStyle.colors[(side?4:1)+rank];c.globalAlpha=1;c.fillStyle=`rgb(${color.join(',')})`;c.fillRect(0,0,b[2]-b[0],b[3]-b[1]);c.restore();
    }c.restore();
   }c.restore();this.controlCacheKey=key;this.lastRasterMs=performance.now()-start;
  }
  ctx.save();ctx.globalAlpha=this.scene.controlStyle.opacity;ctx.drawImage(this.controlCanvas,0,0,w,h);ctx.restore();
 }
 drawControlView(ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,camera:any,w:number,h:number,gFrame:GlobeFrame|null=null,state?:MapState){
  if(!this.active||!this.scene||this.scene.peacetime||!this.gpu||!this.colors?.field)return;
  this.gpu.render(camera,w,h,1,this.scene,this.fractalModel,this.fractalDisplay!==false,this.fractalStrength,this.fractalIntensity,this.sourceStrength,true,gFrame,state);
  this.gpuControlKey='';
  ctx.drawImage(this.gpu.canvas,0,0,w,h);
 }
 getFrontBounds():Bounds|null{
  if(!this.scene)return null;
  let fb=this.frontBounds?[...this.frontBounds] as Bounds:null;
  const cmds=this.scene.scenario?.commands||[];
  for(const c of cmds){
   if(this.time<c.start||this.time>c.start+c.duration+3)continue;
   for(const pt of [c.from,c.to]){
    if(!pt)continue;
    if(!fb)fb=[pt[0],pt[1],pt[0],pt[1]];
    else{if(pt[0]<fb[0])fb[0]=pt[0];if(pt[1]<fb[1])fb[1]=pt[1];if(pt[0]>fb[2])fb[2]=pt[0];if(pt[1]>fb[3])fb[3]=pt[1];}
   }
  }
  if(fb)return fb;
  return (this.scene.borderBounds as Bounds)||this.scene.bounds;
 }
 getFrontCameraBounds():Bounds|null{
  if(!this.scene)return null;
  if(this.activeFrontBounds)return [...this.activeFrontBounds] as Bounds;
  return this.getFrontBounds();
 }
 async probe(x,y){const id=(this.probeId||0)+1;this.probeId=id;return new Promise<Probe>(resolve=>{this.probes.set(id,resolve);this.worker.postMessage({type:'probe',id,x,y});});}
 async field(x,y){return (await this.probe(x,y)).level;}

 engaged(x,y){return inBattleDomain(this.scene.political.domain,x,y);}
 event(t=this.time){return this.scene.scenario.events.find(e=>isEventActiveAt(e,t));}
 command(t=this.time){return this.scene.scenario.commands.find(c=>t>=c.start&&t<c.start+c.duration);}
 seek(t){if(this.frozen)return;if(this.openEnded&&Number.isFinite(t))this.scene.scenario.duration=Math.max(this.scene.scenario.duration,t);this.colorRevision=(this.colorRevision||0)+1;this.time=Math.max(0,Math.min(this.scene.scenario.duration,t));this.redraw();}
 pause(){this.playing=false;cancelAnimationFrame(this.raf);this.redraw();}
 onPlaybackTick?:()=>void;
 play(){
  if(this.remote||this.playing||this.frozen)return;if(this.time>=this.scene.scenario.duration&&!this.openEnded)this.time=0;
  this.playing=true;let last=performance.now();
  const tick=now=>{
   if(!this.playing)return;
   const elapsed=Math.max(0,now-last);
   last=now;
   this.perf.frames.push(elapsed);
   const next=this.time+elapsed*this.speed/1000;
   if(this.openEnded)this.scene.scenario.duration=Math.max(this.scene.scenario.duration,Math.ceil(next));
   this.time=Math.min(this.scene.scenario.duration,next);
   if(!this.openEnded&&this.time>=this.scene.scenario.duration)this.playing=false;
   // Let the next map frame sample its own timestamp instead of the previous tick.
   if(this.playing)this.raf=requestAnimationFrame(tick);
   this.onPlaybackTick?.();
   this.redraw();
  };
  this.raf=requestAnimationFrame(tick);
 }
 dispose(){this.pause();this.worker?.terminate();this.renderer?.terminate();this.renderer=undefined;this.probes?.clear();clearEventPoseCache();}
 draw(ctx,camera,state){
  const frameStart=performance.now();
  if(!this.active||!this.scene||this.scene.peacetime)return;
  const s=this.scene,b=s.bounds,w=state.width,h=state.height;
  const isGlobe=state.projection==='globe'&&!!state.globe;
  const px=x=>(x-camera.x)/camera.scale+w/2,py=y=>(camera.y-y)/camera.scale+h/2;
  const left=px(b[0]),right=px(b[2]),top=py(b[3]),bottom=py(b[1]);
  this.window={x0:Math.max(b[0],camera.x-w/2*camera.scale),x1:Math.min(b[2],camera.x+w/2*camera.scale),y0:Math.max(b[1],camera.y-h/2*camera.scale),y1:Math.min(b[3],camera.y+h/2*camera.scale),footprint:Math.max(1,camera.scale*2)};
  this.displayPixel=camera.scale;this.updateColors();
  ctx.save();if(!isGlobe){ctx.beginPath();ctx.rect(left,top,right-left,bottom-top);ctx.clip();}
  const event=this.event(),layer=this.integrated?this.layer:(this.layer==='control'?(event?.layer||'control'):this.layer);
  const legend=document.getElementById('frontLegendText'),bar=document.getElementById('frontLegendBar');
  if(legend)legend.textContent=layer==='mobility'?'机动率约 0.009–1：暗色受阻，亮色更快':layer==='speed'?'速度诊断：底图为综合倾向场；鼠标探针查询网格归属':layer==='control'?'三层控制区：一级推进（3秒转二级） → 二级稳固 → 三级整县淡入（防守方不降级）':'暗色：低倾向 → 金白：高倾向（非概率）';
  if(bar)bar.style.background=layer==='speed'?'linear-gradient(90deg,rgb(60,175,245),rgb(158,138,155),rgb(255,100,65))':layer==='control'?'linear-gradient(90deg,#a70c32 0%,#a70c32 16%,#ee4052 16%,#ee4052 32%,#ff9470 32%,#ff9470 48%,transparent 48%,transparent 52%,#123dcc 52%,#123dcc 68%,#2865ff 68%,#2865ff 84%,#55b8ff 84%)':'linear-gradient(90deg,#0c172b,#12546f,#229991,#f6c54b,#fff5d0)';
  if(!this.integrated||layer!=='control'){const image=layer==='control'?this.terrain:this.images?.[layer==='speed'?'evidence':layer];if(image)ctx.drawImage(image,left,top,right-left,bottom-top);}
  const dpr=Math.max(1,Math.hypot(ctx.getTransform().a,ctx.getTransform().b));
  this.requestRender(camera,state,dpr);
  if(layer==='control')this.drawControl(ctx,camera,state,dpr);
  // Only borders with neutral countries remain; no line separates control tiers or factions.
  ctx.save();ctx.strokeStyle='#273b42';ctx.lineWidth=1.2;ctx.setLineDash([5,3]);
  if(!this.integrated&&this.renderPaths?.borders){ctx.translate((b[0]-camera.x)/camera.scale+w/2,(camera.y-b[1])/camera.scale+h/2);ctx.scale(1/camera.scale,-1/camera.scale);ctx.lineWidth=1.2*camera.scale;ctx.setLineDash([5*camera.scale,3*camera.scale]);ctx.stroke(this.renderPaths.borders);}ctx.restore();
  if(!this.integrated&&element('frontCities')?.checked)NomosCities.drawRows(ctx,camera,{...state,fractalModel:this.fractalModel,fractalDpr:dpr,contourDetail:this.fractalDisplay!==false,bendStrength:this.fractalStrength,fractalIntensity:this.fractalIntensity,sourceStrength:this.sourceStrength},s.cities);
  ctx.restore();
  if((!this.integrated||state.exportMode)&&!state.hideFrontBanner){ctx.save();ctx.fillStyle='#142834ed';ctx.fillRect(15,h-83,Math.min(w-30,720),68);ctx.fillStyle='#f3e6ca';ctx.font=nomosFont(15);
  const cmd=this.command();
  ctx.fillText('架空 · 奥地利（红） VS 匈牙利（蓝）   T + '+Math.floor(this.time/60)+':'+String(Math.floor(this.time%60)).padStart(2,'0'),29,h-55);
  ctx.font=nomosFont(12);ctx.fillStyle='#b7cbd1';ctx.fillText((event?.text||cmd?.caption||'相持拉锯 · 二维局部扰动')+(state.exportMode?'':' · 网格推进 / 分形显示'+(this.renderStats?.precisionLimited?'（已达显示预算）':'')+' · 绘制 '+(this.drawAverage||0).toFixed(1)+' ms'+(this.renderTime!==undefined&&this.time-this.renderTime>.25?' · 画面落后 '+(this.time-this.renderTime).toFixed(2)+' s':'')+(this.error?' · '+this.error:'')),29,h-31);ctx.restore();}
  if(!this.integrated){element('frontTime').value=this.time;element('frontTimeValue').textContent=Math.floor(this.time/60)+':'+String(Math.floor(this.time%60)).padStart(2,'0')+' / 5:00';
  element('frontPlay').textContent=this.playing?'暂停':'播放';}this.perf.draw.push(performance.now()-frameStart);this.perf.lag.push(Math.max(0,this.time-(this.renderTime??this.colors?.time??this.time))*1000);
  if(frameStart-(this.perfReportAt||0)>1000){
   const summary=a=>{if(!a.length)return null;const v=a.slice(-600).sort((a,b)=>a-b);return {median:v[Math.floor(v.length*.5)],p95:v[Math.floor(v.length*.95)]};};
   const report={frame:summary(this.perf.frames),draw:summary(this.perf.draw),path:summary(this.perf.path),lag:summary(this.perf.lag),stages:{...this.perf.geometry.at(-1),rasterMs:this.lastRasterMs},strength:this.fractalStrength??1,scale:camera.scale,time:this.colors?.time};
   ctx.canvas.dataset.frontPerformance=JSON.stringify(report);this.perfReportAt=frameStart;
   for(const samples of Object.values(this.perf) as number[][])if(samples.length>600)samples.splice(0,samples.length-600);
  }
  this.lastDrawMs=performance.now()-frameStart;this.drawAverage=this.drawAverage?this.drawAverage*.95+this.lastDrawMs*.05:this.lastDrawMs;
 }
};
