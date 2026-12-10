import {sampleTick,type TickCache} from './frontline-sample.js';
import {CudaSubsteps} from './frontline-cuda.js';
import type {WorkerInput,ExportWorkerInput,SolverExportCheckpoint,PackedCurves,ControlRegionEntry,GridModel} from '../contracts/battle-types.js';
import {NomosFrontModel,NomosDecorateFront} from './frontline-model.js';
import {ControlZoneTracker,hasControlRegionSources,loadControlRegions,type ControlRegionData} from './control-zones.js';
import type {NativeFramePreparation} from '../contracts/solver-packet.js';
import {projectEpochFromPolygons,projectExpandedGridFields,rescaleDrivesForMetric} from './combat-builder.js';
import {trimExportHistory} from './export-history.js';

const workerPost=(message:unknown,transfer:Transferable[]=[])=>(self as unknown as {postMessage:(message:unknown,transfer:Transferable[])=>void}).postMessage(message,transfer);

/* Grid ownership, 3-tier control zone state, and level-set motion all live off the UI thread. */
const native=(globalThis as typeof globalThis & {nomosCuda?:{dispatch:(data:ArrayBuffer)=>ArrayBuffer;verify:boolean;frames:NativeFramePreparation}}).nomosCuda;
// All epochs in this worker share a device context. Rebind static buffers when its model changes.
const cuda=native?new CudaSubsteps(native.dispatch,native.verify):undefined;
function createModel(grid:GridModel){
 const next=new NomosFrontModel(grid);
 next.cuda=cuda;
 return next;
}
let model:NomosFrontModel;
let tracker:ControlZoneTracker;
let revision=0;
let initSeq=0;
let batchExport=false;
let renderModel:any;
const noRegions:ControlRegionData={counties:[],provinces:[]};
let occupationError='';
let regionsPromise:Promise<ControlRegionData>=Promise.resolve(noRegions);

const yieldChannel=typeof MessageChannel!=='undefined'?new MessageChannel():null;
const yieldMicro=()=>yieldChannel?new Promise<void>(r=>{yieldChannel.port1.onmessage=()=>r();yieldChannel.port2.postMessage(null);}):new Promise<void>(r=>setTimeout(r,0));
const renderCache=new Map();

function pack(rings:any){
 const offsets=new Uint32Array(rings.length+1);
 let n=0;
 for(let i=0;i<rings.length;i++){offsets[i]=n;n+=rings[i].length;}
 offsets[rings.length]=n;
 const points=new Float64Array(n*2);
 let j=0;
 for(const ring of rings)for(const p of ring){points[j++]=p[0];points[j++]=p[1];}
 return {points,offsets,stats:rings.stats};
}

let slotA:TickCache={tick:-1,field:new Float32Array(0),bounds:null,tugs:[]};
let slotB:TickCache={tick:-1,field:new Float32Array(0),bounds:null,tugs:[]};
const clearTickCache=()=>{slotA.tick=-1;slotB.tick=-1;};

function collectTugs(m:NomosFrontModel,atTime:number){
 const out:TickCache['tugs']=[];
 for(const cd of m.counterDrives){
  if(atTime>=cd.drive.start&&atTime<cd.drive.start+cd.drive.duration){
   out.push({actor:cd.actor,x:cd.drive.x,y:cd.drive.y,tx:cd.drive.x+cd.cos*cd.visualLen*m.data.metric,ty:cd.drive.y+cd.sin*cd.visualLen*m.data.metric,start:cd.drive.start,duration:cd.drive.duration,isCounter:true});
  }
 }
 for(const pd of m.pocketDrives){
  if(atTime>=pd.drive.start&&atTime<pd.drive.start+pd.drive.duration){
   out.push({actor:pd.actor,x:pd.drive.x,y:pd.drive.y,tx:pd.drive.x+pd.cos*pd.visualLen*m.data.metric,ty:pd.drive.y+pd.sin*pd.visualLen*m.data.metric,start:pd.drive.start,duration:pd.drive.duration,isPocket:true});
  }
 }
 return out;
}

interface EpochWorkerState {
 epochIndex:number;
 startTick:number;
 model:NomosFrontModel;
 tracker:ControlZoneTracker;
 regions:ControlRegionData;
 regionEntries:ControlRegionEntry[]|(string|undefined)[];
 countryPolygons?:Record<string,[number,number][][][]>;
}
const epochs=new Map<number,EpochWorkerState>();
const epochRegrids=new Map<number,{startTick:number;state:EpochWorkerState}[]>();
let activeEpochIndex=0;

// Keep one round locally, including sub-tick interpolation and rolling control history.
// Static weights and polygon data are immutable and can stay in their current epoch.
function saveRound(){
 const ep=epochs.get(activeEpochIndex);
 if(!ep||occupationError)throw Error(occupationError||'Round grid is not ready');
 const tick=model.tick,grid=model.captureSnapshot(),zones=tracker.captureExportCheckpoint();
 const derived={counterDrives:model.counterDrives.slice(),pocketDrives:model.pocketDrives.slice()};
 const drives=model.data.drives.slice(),spatial=model.spatial.slice(),citySpatial=model.citySpatial.slice();
 const snapshots=new Map(model.snapshots),zoneSnapshots=new Map(tracker.checkpoints);
 const a={...slotA},b={...slotB};
 return ()=>{
  model=ep.model;tracker=ep.tracker;activeEpochIndex=ep.epochIndex;
  for(const k of epochs.keys())if(k>activeEpochIndex)epochs.delete(k);
  epochs.set(activeEpochIndex,ep);
  regionsPromise=Promise.resolve(ep.regions);
  model.data.drives=drives.slice();model.spatial=spatial.slice();model.citySpatial=citySpatial.slice();model.syncDriveMeta();
  model.restoreSnapshot(tick,grid,derived);model.snapshots=new Map(snapshots);
  tracker.restoreExportCheckpoint(zones);
  for(const [t,s] of zoneSnapshots)tracker.checkpoints.set(t,s);
  slotA={...a};slotB={...b};revision++;
 };
}
let undoRound:(()=>void)|undefined;

async function advanceEpochTick(ep:EpochWorkerState,targetTick:number,checkToken:()=>boolean){
 const m=ep.model,tr=ep.tracker,dt=m.data.dt;
 if(targetTick<m.tick)tr.restore(targetTick*dt);
 let sliceStart=performance.now();
 while(m.tick<targetTick){
  m.step();
  tr.onStep();
  if(batchExport&&m.tick%100===0){
   trimExportHistory(m.snapshots,m.epochStartTick,m.tick);
   trimExportHistory(tr.checkpoints,m.epochStartTick,m.tick);
  }
  if(performance.now()-sliceStart>16){
   await yieldMicro();
   if(!checkToken())return false;
   sliceStart=performance.now();
  }
 }
 m.extend();
 return true;
}

async function ensureEpochTick(ep:EpochWorkerState,targetTick:number,checkToken:()=>boolean):Promise<TickCache|null>{
 if(slotA.tick===targetTick)return slotA;
 if(slotB.tick===targetTick)return slotB;
 if(!await advanceEpochTick(ep,targetTick,checkToken))return null;
 const {model:m,tracker:tr}=ep,dt=m.data.dt;
 const outputs=tr.packOutputs();
 const entry:TickCache={
  tick:targetTick,
  field:tr.packField(),
  bounds:m.frontBounds(),
  activeBounds:m.activeFrontBounds(),
  tugs:collectTugs(m,targetTick*dt),
  cityAttackArrows:m.cityAttackArrows(),
  occupation:outputs.occupation,
  controlPaint:outputs.controlPaint,
  paintRevision:outputs.paintRevision,
  highlightAt:outputs.highlightAt,
 };
 slotA=slotB;slotB=entry;
 return entry;
}

async function handleMessage(msg:WorkerInput|ExportWorkerInput){
 if(msg.type==='read-field'){
  if(model){
   const field=Float32Array.from(model.phi);
   msg.reply.postMessage({field},[field.buffer]);
  }else msg.reply.postMessage({error:'战线尚未就绪'});
  msg.reply.close();
  return;
 }
 if(msg.type==='save-round'||msg.type==='restore-round'){
  try{
   await regionsPromise;
   if(msg.type==='save-round')undoRound=saveRound();
   else if(undoRound)undoRound();
   else throw Error('没有可用的轮次快照');
   msg.reply.postMessage({ok:true});
  }catch(error){msg.reply.postMessage({error:String(error)});}
  finally{msg.reply.close();}
  return;
 }
 if(msg.type==='capture-export'||msg.type==='restore-export'){
  const {reply}=msg;
  try{
   await regionsPromise;
   if(msg.type==='capture-export'){
    const ep=epochs.get(activeEpochIndex);
    if(!ep||occupationError)throw Error(occupationError||'Export solver is not ready');
    const saved:SolverExportCheckpoint={
     epochIndex:activeEpochIndex,startTick:ep.startTick,tick:model.tick,
     initial:model.initial,initialChanged:model.initialChanged,initialAffected:model.initialAffected,
     drives:model.data.drives,model:model.captureSnapshot(),zones:tracker.captureExportCheckpoint(),
     cache:[slotA,slotB],regions:msg.includeRegions?ep.regions:undefined,
    };
    reply.postMessage({saved});
   }else{
    batchExport=msg.batchExport===true;
    const {saved}=msg,grid={...msg.model,drives:saved.drives};
    if(saved.model.phi.length!==grid.width*grid.height)throw Error('Export checkpoint grid changed');
    const nextModel=createModel(grid);
    nextModel.setEpochInitialState(saved.startTick,saved.initial,saved.initialChanged,saved.initialAffected);
    nextModel.restoreSnapshot(saved.tick,saved.model);
    nextModel.snapshots.set(saved.tick,saved.model);
    const regions=saved.regions??(msg.regionCodes.length?await loadControlRegions(grid,msg.regionCodes,msg.countryPolygons):noRegions);
    const nextTracker=new ControlZoneTracker(nextModel,regions,native?.frames);
    nextTracker.restoreExportCheckpoint(saved.zones);
    model=nextModel;tracker=nextTracker;activeEpochIndex=saved.epochIndex;
    regionsPromise=Promise.resolve(regions);
    epochs.clear();
    epochRegrids.clear();
    epochs.set(activeEpochIndex,{epochIndex:activeEpochIndex,startTick:saved.startTick,model,tracker,
     regions,regionEntries:msg.regionCodes,countryPolygons:msg.countryPolygons});
    [slotA,slotB]=saved.cache;
    occupationError='';
    reply.postMessage({ok:true});
   }
  }catch(error){reply.postMessage({error:String(error)});}
  finally{reply.close();}
  return;
 }
 if(msg.type==='prefetch-export'){
  const ep=epochs.get(activeEpochIndex);
  if(!ep)return;
  const exact=msg.time/model.data.dt,t0=Math.floor(exact+1e-7),frac=exact-t0;
  if(t0<model.tick&&!([slotA.tick,slotB.tick].includes(t0)))return;
  const token=revision;
  await ensureEpochTick(ep,t0,()=>token===revision);
  if(frac>1e-3&&token===revision)await ensureEpochTick(ep,t0+1,()=>token===revision);
  return;
 }
 if(msg.type==='init-render'){renderModel=msg.model;return;}
 if(msg.type==='render'){
  const begin=performance.now();
  const groups:Record<string,PackedCurves>={};
  const buffers:Transferable[]=[];
  for(const name of Object.keys(msg.groups)){
   const version=msg.versions[name],key=name+':'+version+':'+msg.viewKey;
   let rings=renderCache.get(key);
   if(!rings){
    rings=NomosDecorateFront(msg.groups[name],renderModel,msg.enabled,{...msg.view,closed:name!=='borders'});
    renderCache.set(key,rings);
   }
   groups[name]=pack(rings);
   buffers.push(groups[name].points.buffer,groups[name].offsets.buffer);
  }
  while(renderCache.size>18)renderCache.delete(renderCache.keys().next().value);
  workerPost({type:'rendered',id:msg.id,viewKey:msg.viewKey,profileKey:msg.profileKey,revision:msg.revision,time:msg.time,metrics:{...msg.metrics,fractalMs:performance.now()-begin},groups},buffers);
  return;
 }
 if(msg.type==='init'){
  batchExport=msg.batchExport===true;
  const seq=++initSeq;
  const gm=msg.model;
  occupationError='';
  epochs.clear();
  epochRegrids.clear();
  activeEpochIndex=0;
  model=createModel(gm);

  tracker=new ControlZoneTracker(model,undefined,native?.frames);
  clearTickCache();
  const ep0:EpochWorkerState={epochIndex:0,startTick:0,model,tracker,regions:noRegions,regionEntries:msg.regionCodes||[],countryPolygons:msg.countryPolygons};
  epochs.set(0,ep0);
  const hasCodes=hasControlRegionSources(gm,msg.regionCodes);
  regionsPromise=hasCodes
   ? loadControlRegions(gm,msg.regionCodes!,msg.countryPolygons).then(regions=>{
      if(seq!==initSeq)return noRegions;
      ep0.regions=regions;
      tracker.setRegions(regions);
      return regions;
     }).catch(error=>{
      occupationError=String(error);
      console.warn(error);
      return noRegions;
     })
   : Promise.resolve(noRegions);
  if(native)await regionsPromise;
  workerPost({type:'ready'});
  return;
 }
  if(msg.type==='regrid'&&model){
  const seq=initSeq;
  const token=++revision;
  const targetIdx=msg.epochIndex;
  clearTickCache();
  await regionsPromise;
  if(seq!==initSeq||token!==revision)return;
  const prevEp=epochs.get(targetIdx)||epochs.get(activeEpochIndex);
  if(!prevEp)return;
  const startTick=Math.max(0,Math.round(msg.time/msg.model.dt));
  await advanceEpochTick(prevEp,startTick,()=>token===revision);
  if(token!==revision)return;
  let stack=epochRegrids.get(targetIdx);
  if(!stack)epochRegrids.set(targetIdx,stack=[]);
  stack.push({startTick,state:prevEp});
  const nextGm:GridModel=msg.model;
  nextGm.drives=rescaleDrivesForMetric(prevEp.model.data.drives,prevEp.model.data.metric,nextGm.metric);
  const {fieldStrength,temperatureStrength,temperatureMin,surgeKm}=prevEp.model.data.dynamics;
  nextGm.dynamics={...nextGm.dynamics,fieldStrength,temperatureStrength,temperatureMin,surgeKm};
  const proj=projectExpandedGridFields(
   prevEp.model.data.bounds,prevEp.model.w,prevEp.model.h,
   prevEp.model.phi.slice(),prevEp.tracker.unbreachedA.slice(),prevEp.tracker.unbreachedB.slice(),
   nextGm,prevEp.model.domain,prevEp.model.changed.slice(),prevEp.model.affected.slice()
  );
  const nextModel=createModel(nextGm);
  nextModel.setEpochInitialState(startTick,proj.phi,proj.changed,proj.affected);
  nextModel.carryCityAttackProgress(prevEp.model);
  const nextTracker=new ControlZoneTracker(nextModel,undefined,native?.frames);
  let nextRegions=noRegions;
  const hasCodes=hasControlRegionSources(nextGm,msg.regionCodes);
  if(hasCodes){
   nextRegions=await loadControlRegions(nextGm,msg.regionCodes!,msg.countryPolygons).catch(()=>noRegions);
   if(token!==revision)return;
   nextTracker.setRegions(nextRegions);
  }
  if(proj.unbA.length===nextGm.width*nextGm.height)nextTracker.seedFromFields(proj.unbA,proj.unbB,{counties:true});
  const nextEp:EpochWorkerState={
   epochIndex:targetIdx,startTick:prevEp.startTick,model:nextModel,tracker:nextTracker,
   regions:nextRegions,regionEntries:msg.regionCodes||[],countryPolygons:msg.countryPolygons
  };
  for(const [k] of epochs)if(k>targetIdx){epochs.delete(k);epochRegrids.delete(k);}
  epochs.set(targetIdx,nextEp);
  activeEpochIndex=targetIdx;
  model=nextModel;tracker=nextTracker;regionsPromise=Promise.resolve(nextRegions);
  const dt=model.data.dt,exact=msg.time/dt,t0=Math.floor(exact+1e-7),frac=Math.max(0,Math.min(1,exact-t0)),started=performance.now();
  const s0=await ensureEpochTick(nextEp,t0,()=>token===revision);if(!s0||token!==revision)return;
  if(msg.gpuMode){
   const s1=frac>1e-3?await ensureEpochTick(nextEp,t0+1,()=>token===revision):undefined;if(token!==revision||s1===null)return;
   const version=(model.outputVersion=(model.outputVersion||0)+1);
   const output=sampleTick(s0,s1,frac,msg.time,msg.revision,version,performance.now()-started);
   const transfers=Object.values(output).filter(ArrayBuffer.isView).map(view=>(view as ArrayBufferView).buffer as ArrayBuffer);
   workerPost({...output,occupationError},transfers);
   return;
  }
  const solveEnd=performance.now();
  const version=(model.outputVersion=(model.outputVersion||0)+1);
  const rings=model.contours();
  const layers=tracker.contours();
  const versions:Record<string,number>={owner:version};
  for(const name of Object.keys(layers))versions[name]=version;
  workerPost({
   type:'colors',time:model.time,requestedTime:msg.time,controlPaint:s0.controlPaint,highlightAt:s0.highlightAt,
   occupationError,revision:msg.revision,rings,layers,versions,frontBounds:s0.bounds,activeFrontBounds:s0.activeBounds,
   tugDrives:s0.tugs,cityAttackArrows:s0.cityAttackArrows,metrics:{solveMs:solveEnd-started,contourMs:performance.now()-solveEnd},
  });
  return;
 }
 if(msg.type==='set-epoch'&&model){
  const seq=initSeq;
  const token=++revision;
  const targetIdx=msg.epochIndex;
  clearTickCache();
  await regionsPromise;
  if(seq!==initSeq||token!==revision)return;

  let targetEp=epochs.get(targetIdx);
  if(!targetEp){
   const prevEp=epochs.get(targetIdx-1)||epochs.get(activeEpochIndex)||epochs.get(0);
   const startSimTime=msg.startSimTime??msg.time;
   const startTick=Math.max(0,Math.round(startSimTime/msg.model.dt));
   let prevPhi=new Float32Array(0),prevUnbA=new Float32Array(0),prevUnbB=new Float32Array(0),prevBounds=msg.model.bounds,prevW=msg.model.width,prevH=msg.model.height;
   if(prevEp){
    await advanceEpochTick(prevEp,startTick,()=>token===revision);
    if(token!==revision)return;
    prevPhi=prevEp.model.phi.slice();
    prevUnbA=prevEp.tracker.unbreachedA.slice();
    prevUnbB=prevEp.tracker.unbreachedB.slice();
    prevBounds=prevEp.model.data.bounds;prevW=prevEp.model.w;prevH=prevEp.model.h;
   }
   const nextGm:GridModel=msg.model;
   if(prevEp){
    const {temperatureStrength,temperatureMin,surgeKm}=prevEp.model.data.dynamics;
    nextGm.dynamics={...nextGm.dynamics,temperatureStrength,temperatureMin,surgeKm};
   }
   const nextModel=createModel(nextGm);
   const hadPrevSides=Boolean(msg.prevFactions&&(msg.prevFactions.red.length||msg.prevFactions.blue.length));
   if(prevPhi.length&&msg.transition&&hadPrevSides){
    const proj=projectEpochFromPolygons(
     prevBounds,prevW,prevH,prevPhi,prevUnbA,prevUnbB,
     nextGm,
     msg.countryPolygons??{},
     msg.prevSubjectRings,
     msg.prevFactions,
     msg.transition,
     prevEp?.model.domain
    );
    nextModel.setEpochInitialState(startTick,proj.phi);
    const nextTracker=new ControlZoneTracker(nextModel,undefined,native?.frames);
    let nextRegions=noRegions;
    const hasCodes=hasControlRegionSources(nextGm,msg.regionCodes);
    if(hasCodes){
     nextRegions=await loadControlRegions(nextGm,msg.regionCodes!,msg.countryPolygons).catch(()=>noRegions);
     if(token!==revision)return;
     nextTracker.setRegions(nextRegions);
    }
    const pRatioW=nextGm.width,pRatioH=nextGm.height;
    if(proj.unbA.length===pRatioW*pRatioH)nextTracker.seedFromFields(proj.unbA,proj.unbB,{counties:true});
    targetEp={epochIndex:targetIdx,startTick,model:nextModel,tracker:nextTracker,regions:nextRegions,regionEntries:msg.regionCodes||[],countryPolygons:msg.countryPolygons};
   }else{
    nextModel.setEpochInitialState(startTick,Float32Array.from(nextGm.phi));
    const nextTracker=new ControlZoneTracker(nextModel,undefined,native?.frames);
    const nextRegions=Array.isArray(msg.regionCodes)?await loadControlRegions(nextGm,msg.regionCodes,msg.countryPolygons).catch(()=>noRegions):noRegions;
    if(token!==revision)return;
    nextTracker.setRegions(nextRegions);
    targetEp={epochIndex:targetIdx,startTick,model:nextModel,tracker:nextTracker,regions:nextRegions,regionEntries:msg.regionCodes||[],countryPolygons:msg.countryPolygons};
   }
   epochs.set(targetIdx,targetEp);
  }
  activeEpochIndex=targetIdx;
  model=targetEp.model;
  tracker=targetEp.tracker;
  regionsPromise=Promise.resolve(targetEp.regions);
  if(msg.retainFromEpoch!==undefined){
   for(const index of epochs.keys())if(index<msg.retainFromEpoch)epochs.delete(index);
  }
  if(msg.skipOutput)return;
  const dt=model.data.dt,exact=msg.time/dt,t0=Math.floor(exact+1e-7),frac=Math.max(0,Math.min(1,exact-t0)),started=performance.now();
  if(msg.gpuMode){
   const s0=await ensureEpochTick(targetEp,t0,()=>token===revision);if(!s0||token!==revision)return;
   const s1=frac>1e-3?await ensureEpochTick(targetEp,t0+1,()=>token===revision):undefined;if(token!==revision||s1===null)return;
   const version=(model.outputVersion=(model.outputVersion||0)+1);
   const output=sampleTick(s0,s1,frac,msg.time,msg.revision,version,performance.now()-started);
   const transfers=Object.values(output).filter(ArrayBuffer.isView).map(view=>(view as ArrayBufferView).buffer as ArrayBuffer);
   workerPost({...output,occupationError},transfers);
   return;
  }
  const s0=await ensureEpochTick(targetEp,t0,()=>token===revision);if(!s0||token!==revision)return;
  const solveEnd=performance.now(),version=(model.outputVersion=(model.outputVersion||0)+1);
  const rings=model.contours(),layers=tracker.contours(),versions:Record<string,number>={owner:version};
  for(const name of Object.keys(layers))versions[name]=version;
  workerPost({type:'colors',time:model.time,requestedTime:msg.time,controlPaint:s0.controlPaint,highlightAt:s0.highlightAt,occupationError,revision:msg.revision,rings,layers,versions,frontBounds:s0.bounds,activeFrontBounds:s0.activeBounds,tugDrives:s0.tugs,cityAttackArrows:s0.cityAttackArrows,metrics:{solveMs:solveEnd-started,contourMs:performance.now()-solveEnd}});
  return;
 }
 if(msg.type==='field-strength'&&model){
  if(!model.setFieldStrength(msg.strength))return;
  model.invalidateSnapshotsFromCurrent();
  tracker.invalidateCheckpointsAfter(model.tick);
  for(const [k] of epochs)if(k>activeEpochIndex)epochs.delete(k);
  clearTickCache();
  return;
 }
 if(msg.type==='temperature'&&model){
  model.data.dynamics.surgeKm=msg.surgeKm;
  model.data.dynamics.temperatureMin=msg.temperatureMin;
  model.setTemperature(msg.temperature);
  model.invalidateSnapshotsFromCurrent();
  tracker.invalidateCheckpointsAfter(model.tick);
  for(const [k] of epochs)if(k>activeEpochIndex)epochs.delete(k);
  clearTickCache();
  return;
 }
  if(msg.type==='rewind'&&model){
  clearTickCache();
  for(const [k] of epochs)if(k>activeEpochIndex){epochs.delete(k);epochRegrids.delete(k);}
  const stack=epochRegrids.get(activeEpochIndex);
  const targetTick=Math.max(0,Math.round(msg.time/model.data.dt));
  let restoredRegrid:EpochWorkerState|undefined;
  while(stack?.length&&stack[stack.length-1].startTick>targetTick){
   restoredRegrid=stack.pop()!.state;
  }
  if(restoredRegrid){
   epochs.set(activeEpochIndex,restoredRegrid);
   model=restoredRegrid.model;
   tracker=restoredRegrid.tracker;
   regionsPromise=Promise.resolve(restoredRegrid.regions);
  }
  model.truncateDrivesAfter(msg.time);
  tracker.invalidateCheckpointsFromTime(msg.time);
  tracker.restore(msg.time);
 }
 if(msg.type==='probe'){
  workerPost({type:'probe',id:msg.id,value:model.probe(msg.x,msg.y)});
  return;
 }
 if((msg.type==='drive'||msg.type==='drives')&&model){
  const list=msg.type==='drive'?[msg.drive]:msg.drives;
  if(list.length){
   clearTickCache();
   for(const [k] of epochs)if(k>activeEpochIndex)epochs.delete(k);
   const minStart=Math.min(...list.map(d=>d.start));
   if(minStart<model.time-model.data.dt*2.5){
    for(const d of list)model.addDrive(d);
    tracker.invalidateCheckpointsFromTime(minStart);
    tracker.restore(minStart);
   }else{
    for(const d of list){if(d.start<model.time)d.start=model.time;model.addDrive(d);}
   }
  }
 }
 if((msg.type!=='time'&&msg.type!=='drive'&&msg.type!=='drives'&&msg.type!=='rewind')||!model)return;

 const token=++revision;
 const dt=model.data.dt;
 const exact=msg.time/dt;
 const t0=Math.floor(exact+1e-7);
 const frac=Math.max(0,Math.min(1,exact-t0));
 const started=performance.now();
 await regionsPromise;
 if(token!==revision)return;
 const activeEp=epochs.get(activeEpochIndex);
 if(!activeEp)return;

 if(msg.gpuMode){
  const s0=await ensureEpochTick(activeEp,t0,()=>token===revision);if(!s0||token!==revision)return;
  const s1=frac>1e-3?await ensureEpochTick(activeEp,t0+1,()=>token===revision):undefined;if(token!==revision||s1===null)return;
  if(native){
   const resident:number[]=(msg as any).resident??[];
   workerPost({type:'export-ticks',occupationError,steps:[s0,s1].filter(step=>step&&!resident.includes(step.tick))});
   return;
  }
  const version=(model.outputVersion=(model.outputVersion||0)+1);
  const output=sampleTick(s0,s1,frac,msg.time,msg.revision,version,performance.now()-started);
  const transfers=Object.values(output).filter(ArrayBuffer.isView).map(view=>(view as ArrayBufferView).buffer as ArrayBuffer);
  workerPost({...output,occupationError},transfers);
  return;
 }

 const s0=await ensureEpochTick(activeEp,t0,()=>token===revision);if(!s0||token!==revision)return;
 const solveEnd=performance.now();
 const version=(model.outputVersion=(model.outputVersion||0)+1);
 const rings=model.contours();
 const layers=tracker.contours();
 const versions:Record<string,number>={owner:version};
 for(const name of Object.keys(layers))versions[name]=version;
 workerPost({
  type:'colors',
  time:model.time,
  requestedTime:msg.time,
  controlPaint:s0.controlPaint,
  highlightAt:s0.highlightAt,
  occupationError,
  revision:msg.revision,
  rings,
  layers,
  versions,
  frontBounds:s0.bounds,
  activeFrontBounds:s0.activeBounds,
  tugDrives:s0.tugs,
  cityAttackArrows:s0.cityAttackArrows,
  metrics:{solveMs:solveEnd-started,contourMs:performance.now()-solveEnd},
 });
}

// Serialize all solver/epoch messages so sequential intermediate set-epoch calls
// finish populating `epochs` before the next epoch reads `prevEp`. Keep `render`
// unqueued since it only reads `renderModel` synchronously.
let workerQueue:Promise<void>|undefined;
self.onmessage=e=>{
 const msg=e.data as WorkerInput|ExportWorkerInput;
 if(msg.type==='render'){
  void handleMessage(msg);
  return;
 }
 const next=(workerQueue??Promise.resolve()).then(()=>handleMessage(msg)).catch(error=>{
  workerPost({type:'solver-error',message:String(error)});
 });
 workerQueue=next;
 return next.finally(()=>{if(workerQueue===next)workerQueue=undefined;});
};
