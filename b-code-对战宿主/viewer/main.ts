import {connectLiveMap} from './live.js';
import {CombatLayer} from '../../b-code-对战视频/viewer/combat-layer.js';
import { apiFetch } from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';
import type { Bounds, Camera, MapState } from '../../b-code-对战视频/contracts/battle-types.js';
import { element, params } from '../../../2026-052-NomosCore/b-code-图引擎/src/dom.js';
import { createPanelShell } from './panel-shell.js';
import {createViewerPreferenceWriter,PERSISTED_VIEWER_KEYS,readViewerPreferences} from './viewer-preferences.js';
import { MAP_OVERLAY_KEYS, TERRAIN_DETAIL_KEYS, VIEWER_ACTIONS, economyOverlaySetting, viewerHistoricalSettings, waterOverlaySetting } from '../contracts/panel.js';
import {currentTrafficRevision} from '../../b-code-对战视频/viewer/front-field.js';
import type { PanelCommand, ViewerSettings, ViewerSnapshot } from '../contracts/panel.js';
import {settlementFrame} from '../../b-code-对战视频/viewer/settlement-map.js';
import {viewerSettingsToBattleDynamics} from '../../b-code-对战视频/contracts/viewer-settings.js';
import {buildCoalitionPalette} from '../../b-code-对战视频/viewer/settlement-map.js';
import { LineRenderClient } from '../../../2026-052-NomosCore/b-code-图引擎/src/line-render-client.js';
import { NomosCanvasLineFields, NomosLineFields, showRegions } from '../../../2026-052-NomosCore/b-code-图引擎/src/line-fields.js';
import {regionTime,regionWindowMatches} from '../../../2026-052-NomosCore/b-code-图引擎/src/region-window.js';
import {hasHistoricalProvinces,HISTORICAL_ADMIN_FIRST_YEAR} from '../../../2026-052-NomosCore/b-code-图引擎/src/historical-administration.js';
import { NomosCities } from '../../../2026-052-NomosCore/b-code-图引擎/src/cities.js';
import {INTRO_DURATION, sceneDomainBounds, followCamera} from '../../b-code-对战视频/viewer/record-intro.js';
import {createCornerHud} from '../../../2026-052-NomosCore/b-code-图引擎/src/map-hud.js';
import { NomosGPU } from '../../../2026-052-NomosCore/b-code-图引擎/src/gpu.js';
import {MAX_STILL_RENDER_DIMENSION} from '../../../2026-052-NomosCore/b-code-图引擎/src/render-surface.js';
import {composeMapLayers,placeMapCanvas} from '../../../2026-052-NomosCore/b-code-图引擎/src/map-compositor.js';
import { computeTerrainScale } from '../../../2026-052-NomosCore/b-code-图引擎/src/terrain-upscaler.js';
import { NomosMapFractalView } from '../../../2026-052-NomosCore/b-code-图引擎/src/fractal.js';
import { GlobeCamera, GlobeEyeAdaptation, SolarGaze, MERCATOR_WORLD_WIDTH, DEG, RAD, clamp, wrapLon, mercatorToLonLat, lonLatToMercator, type GlobeFrame } from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import { installInputController } from '../../../2026-052-NomosCore/b-code-图引擎/src/input-controller.js';

import {createViewerModeRegistry} from './video-modes.js';
import {createHostMap} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/host-map.js';
import type {VideoHost} from '../contracts/video-mode.js';
import type {RenderAPI} from '../contracts/index.js';
type BattleCode = typeof import('../../b-code-对战视频/viewer/entry.js');

const calendarYearStart=(year:number)=>String(year).padStart(4,'0')+'-01-01';
function historicalSnapshotDate(date:string,changes:readonly string[]){
 const start=date.slice(0,4)+'-01-01';
 for(let i=changes.length-1;i>=0;i--){
  if(changes[i]<=start)break;
  if(changes[i]<=date)return changes[i];
 }
 return start;
}

'use strict';
let panelShell: ReturnType<typeof createPanelShell> | undefined;
const text = new Proxy<Record<string,string>>({}, {
 set(target,key:string,value:string){
  if(target[key]!==value){target[key]=value;panelShell?.notify();}
  return true;
 }
});
let phaseProbe: ViewerSnapshot['phaseProbe'] = null;
let partition: ViewerSnapshot['partition'] = [];
const searchParams = new URLSearchParams(location.search);
const renderMode = searchParams.has('render');
const stillRender = renderMode && searchParams.get('still') === '1';
const requestedMode = searchParams.get('mode') ?? 'battle';
const loadBattleModule = () => import('../../b-code-对战视频/viewer/entry.js');
const FRONT_DYNAMICS_KEYS=['frontFieldStrength','frontTemperature','frontTemperatureMin','frontSurgeKm'] as const;
const savedViewerSettings=renderMode?{}:await readViewerPreferences();
const saveViewerPreferences=createViewerPreferenceWriter(savedViewerSettings,renderMode,()=>panelShell?.settingsChanged());
let startup=document.querySelector<HTMLDialogElement>('#mapStartup');
let startupDatasetReady=false;
let startupPresenting=false;
function showStartupError(message:string){
 if(!startup)return;
 const status=startup.querySelector('p')!;
 if(status.textContent!==message)status.textContent=message;
 startup.querySelector('button')!.hidden=false;
}
function presentStartupFrame(){
 if(startupPresenting)return;
 startupPresenting=true;
 // The browser composites the submitted canvas behind the modal backdrop.
 startup?.classList.add('map-ready');
 requestAnimationFrame(()=>requestAnimationFrame(()=>{
  if(gpu?.gl.isContextLost()||(!gpu&&!state.frame?.image)){
   startupPresenting=false;
   startup?.classList.remove('map-ready');
   draw();
   return;
  }
  startup?.close();startup?.remove();startup=null;
 }));
}
const batchRender = renderMode && new URLSearchParams(location.search).has('batch');
const $ = element, canvas = $('map'), ctx = canvas.getContext('2d'), viewport = $('viewport');
placeMapCanvas($('gpuMap'),'terrain');
placeMapCanvas($('reliefMap'),'relief');
placeMapCanvas($('lineMap'),'lines');
placeMapCanvas(canvas,'events');
// Canvas 2D geography and territorial effects need to sit below relief and linework.
let mapUnderlay:CanvasRenderingContext2D|undefined;
function mapUnderlayForFrame(width:number,height:number){
 if(!mapUnderlay){
  mapUnderlay=document.createElement('canvas').getContext('2d')!;
  mapUnderlay.canvas.setAttribute('aria-hidden','true');
  placeMapCanvas(mapUnderlay.canvas,'territoryEffects');
 }
 const layer=mapUnderlay.canvas;
 if(layer.width!==canvas.width)layer.width=canvas.width;
 if(layer.height!==canvas.height)layer.height=canvas.height;
 layer.style.display='block';
 mapUnderlay.setTransform(layer.width/width,0,0,layer.height/height,0,0);
 mapUnderlay.clearRect(0,0,width,height);
 return mapUnderlay;
}
const globe = new GlobeCamera();
const eventGlobe = new GlobeCamera();
const eyeAdaptation = new GlobeEyeAdaptation();
const solarGaze = new SolarGaze();
const camera = { x: 0, y: 0, scale: 2 }, state: MapState = { width: 1, height: 1, seed: 47, landscapeSeed: 47, dataset: 'europe', region: 'europe', projection: 'globe', globeLighting: 'studio', globeAtmosphere: true, globePitch: 16, sunLon: 22, globe, displayQuality: 1, borders: true, regionTimeline: false, regionYear: 2000, regionFill: true, waterOverlay: true, contourDetail: true, terrainFractal: true, crossSamples: true, bendScale: 7, bendStrength: 1, fractalIntensity: 1, sourceStrength: .6, frontGlowStyle: '3', situationBoxStyle: '1', experimentActive: false, combatActive: false, combatVisible: false, arrows: false, cities: true, heightOverlay: false, landscapeOverlay: false, economyOverlay: false, frontfieldOverlay: false, trafficOverlay: false, boundaryYear: 1900, boundaryScale: 1400, layer: 'background', phaseShift: 0, grid: false, roi: false, detail: 0, drag: null, frame: null, revision: 0, pending: false, error: null, renderMs: 0 };
let historicalRegionsCatalog:{available:boolean;minYear:number;maxYear:number;changeDates:string[]}={available:false,minYear:0,maxYear:2000,changeDates:[]};
let historicalCitiesAvailable=false;
let historicalReady=Promise.resolve(),historicalSeek=Promise.resolve();
function isHistoricalActive(s:MapState=state){
 return Boolean(s.regionTimeline)&&s.regionYear<historicalRegionsCatalog.maxYear;
}
function historicalMapYear(s:MapState=state):number|null{
 return isHistoricalActive(s)?s.regionYear:null;
}
function mapCityYear(s:MapState=state){
 return historicalMapYear(s);
}
async function loadMapCities(force=false){
 const year=mapCityYear();
 if(year!==null&&!historicalCitiesAvailable){
  text.cityStatus='历史城市场未准备，请运行 prepareHistoricalCities';
  return;
 }
 if(force||year!==null||cities.historicalYear!==null||state.cities){
  await cities.setHistoricalYear(year).catch(()=>{});
 }
}
async function preloadMapCities(year:number|null,signal?:AbortSignal){
 if(year!==null&&!historicalCitiesAvailable)return;
 if(state.cities)await cities.preloadHistoricalYear(year,signal).catch(()=>{});
}
function mapCameraInteracting(now=performance.now()){
 return !!(state.drag||inputController?.isPinching()||globeLastTick!==null||now<wheelUntil);
}
async function waitForMapMotion(signal?:AbortSignal){
 while(mapCameraInteracting()){
  signal?.throwIfAborted();
  await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
 }
 signal?.throwIfAborted();
}
function prepareMapRegionFrame(){
 const frame=isGlobeActive()?globe.frame(state.width,state.height,state.globeLighting,state.sunLon):null;
 void lineFields?.prepareBorderFrame(camera,state,frame).catch(e=>{if(e.name!=='AbortError')lineStatus(e.message);});
}
function seekMapYear(key:'regionYear'|'regionTimeline',value:number|boolean,playback=false,calendarDate?:string){
 const seek=historicalSeek.catch(()=>{}).then(async()=>{
  await historicalReady;
  if(state.dataset!=='europe'||!gpu)throw Error('地图时间轴需要真实地图和 WebGL2');
  if(state.combatActive||frontline?.frozen||frontStarting||combatLayer.busy)throw Error('交战进行中不能切换地图时间轴');
  const {available,minYear,maxYear}=historicalRegionsCatalog;
  const previous=historicalMapYear();
  const next=key==='regionYear'?value as number:value?(previous??minYear):maxYear;
  if(next<maxYear&&!available)throw Error('尚未生成历史区域数据，请先运行 prepareHistoricalRegions');
  if(next<minYear||next>maxYear)throw Error('年份超出地图时间轴范围');
  const year=next<maxYear?next:null;
  const previousRegionTime=regionTime(state);
  const nextState={...state,regionYear:next,regionTimeline:year!==null};
  const terrainVariantChanged=NomosGPU.variantKey(NomosGPU.variantFor(nextState))!==NomosGPU.variantKey(NomosGPU.variantFor(state));
  const cityReady=preloadMapCities(year);
  const prepareFrame=terrainVariantChanged?gpu.ensureProgram(nextState,false):Promise.resolve();
  const prepared=Promise.all([cityReady,prepareFrame]);
  const beforePublish=async(signal?:AbortSignal)=>{
   await prepared;
   if(playback)await waitForMapMotion(signal);
  };
  if(year!==null||state.combatVisible){
   const snapshot=calendarDate?historicalSnapshotDate(calendarDate,historicalRegionsCatalog.changeDates):undefined;
   const dataset=combatLayer.loadDataset(year,beforePublish,snapshot&&snapshot!==calendarYearStart(next)?snapshot:null,!state.combatVisible);
   if(!renderMode&&previous===null)prepareFirstCountryFrame();
   await Promise.all([dataset,prepared]);
  }else await beforePublish();
  state.regionYear=next;
  state.regionTimeline=year!==null;
  state.calendarDate=calendarDate?historicalSnapshotDate(calendarDate,historicalRegionsCatalog.changeDates):undefined;
  const keys:(keyof ViewerSettings)[]=['regionTimeline','regionYear'];
  if(year!==null&&previous===null){
   state.borders=true;
   keys.push('borders');
   discardModernLineWait?.();
  }
  const cityFrame=loadMapCities();
  draw();
  if(!regionWindowMatches(previousRegionTime,state))prepareMapRegionFrame();
  await cityFrame;
  if(!calendarDate||previous!==year)await saveSettings(...keys);
  else panelShell?.settingsChanged();
 });
 historicalSeek=seek;
 return seek;
}
let liveEventCamera:InstanceType<BattleCode['LiveEventCamera']>|undefined;
let eventCameraScene:unknown;
let eventCameraMoving=false;
let resizeTimer, renderTimer, renderAbort, massRevision = 0;
let mapFrame = 0, lastBorderRefresh = -Infinity, globeLastTick: number | null = null, disposed = false;
let gisBounds=null,gpuFailure=null;
const initSettings = savedViewerSettings as Partial<ViewerSettings>;
const initFlat = !renderMode && initSettings.projection === 'flat';
const previewCountryAssets=!renderMode?import('../../../2026-052-NomosCore/b-code-图引擎/src/country-assets.js'):undefined;
const initialCountryGPU=initSettings.borders!==false||initSettings.combatVisible?
 previewCountryAssets?.then(({CountryFillGPU})=>CountryFillGPU.create(undefined,true)).catch(()=>null):undefined;
void previewCountryAssets?.then(({prewarmHistoricalPacking})=>prewarmHistoricalPacking()).catch(()=>{});
// Recording already selected its mode. Overlap the code fetch with terrain GPU setup.
const [initialGPU,recordingBattle]=await Promise.all([
 NomosGPU.create($('gpuMap'),!renderMode,{flat:initFlat}).catch(e=>{gpuFailure=e.message;console.error("GPU地形初始化失败",e.message);return null;}),
 renderMode&&requestedMode==='battle'?loadBattleModule():undefined,
]);
let gpu=initialGPU;
if(gpu&&!renderMode)void gpu.prepareUpscaler().catch(error=>console.warn('地形后处理初始化失败，继续直接绘制',error));
let lineWorker:LineRenderClient|undefined;
const lineStatus=message=>{text.borderStatus=message;};
let rendererReady=false;
if(gpu&&!renderMode&&typeof OffscreenCanvas!=='undefined'&&typeof OffscreenCanvas.prototype.transferToImageBitmap==='function'){
 try{lineWorker=await LineRenderClient.create($('lineMap'),$('regionReferenceMask'),()=>{if(rendererReady)draw();},lineStatus);}
 catch(error){
  console.warn('线图 Worker 初始化失败，启用本地渲染',error);
  const old=$('lineMap');old.replaceWith(old.cloneNode(false));
 }
}
if(gpu){gpu.onready=()=>draw();gpu.attachReliefCanvas($('reliefMap'));}
if(!gpu)state.projection='flat';
function isGlobeActive(){return state.dataset==='europe'&&state.projection==='globe'&&!!gpu;}
viewport.addEventListener('pointerdown',()=>liveEventCamera?.cancel(),{capture:true,passive:true});
viewport.addEventListener('wheel',()=>liveEventCamera?.cancel(),{capture:true,passive:true});
function syncGlobeToCamera(){globe.syncToMercator(camera);state.globePitch=Math.round(globe.pitch*RAD);}
function syncCameraToGlobe(){globe.syncFromMercator(camera);}
function world(px,py){
 if(isGlobeActive()){
  const gf=globe.frame(state.width,state.height,state.globeLighting,state.sunLon);
  const hit=globe.unproject(px,py,gf);
  return {x:hit.x,y:hit.y,lon:hit.lon,lat:hit.lat,hit:hit.hit};
 }
 return{x:camera.x+(px-state.width/2)*camera.scale,y:camera.y-(py-state.height/2)*camera.scale,hit:true};
}
function ensureGlobeLoop(){
 if(globe.fly)state.detailFocus=undefined;
 globeLastTick??=performance.now();
 draw();
}
function stepGlobeMotion(now:number){
 if(globeLastTick===null)return;
 if(!isGlobeActive()){globe.stopMotion();globeLastTick=null;return;}
 if(!globe.step((now-globeLastTick)/1000)){globeLastTick=null;clearTimeout(renderTimer);renderTimer=setTimeout(render,90);return;}
 syncGlobeToCamera();
 clearTimeout(renderTimer);
 if(globe.fly||Math.hypot(globe.velLon,globe.velLat)>1e-4){
  globeLastTick=now;
  draw();
 }else{
  globeLastTick=null;
  renderTimer=setTimeout(render,90);
 }
}
function drawSphericalGraticule(w:number,h:number,gf:GlobeFrame){
 const degStep=gf.scale>14000?30:gf.scale>5500?15:gf.scale>1800?5:gf.scale>450?2:1;
 const sampleStep=Math.max(1,Math.min(4,degStep*0.25));
 ctx.save();ctx.lineCap='round';ctx.lineJoin='round';
 const strokeCurve=(pts:Array<[number,number]>,style:string,width:number,dash:number[]=[])=>{
  ctx.beginPath();let pen=false;
  for(const [lonD,latD] of pts){
   const pr=globe.projectLonLat(lonD*DEG,latD*DEG,gf);
   if(!pr.visible||pr.limb<0.025){pen=false;continue;}
   if(!pen){ctx.moveTo(pr.x,pr.y);pen=true;}else ctx.lineTo(pr.x,pr.y);
  }
  ctx.strokeStyle=style;ctx.lineWidth=width;ctx.setLineDash(dash);ctx.stroke();
 };
 // Meridians
 for(let lon=-180;lon<180;lon+=degStep){
  const pts:Array<[number,number]>=[];
  for(let lat=-84;lat<=84;lat+=sampleStep)pts.push([lon,lat]);
  const prime=lon===0||Math.abs(lon)===180;
  strokeCurve(pts,prime?'rgba(246,228,168,0.34)':'rgba(218,236,242,0.20)',prime?1.35:0.9);
 }
 // Parallels
 for(let lat=-75;lat<=75;lat+=degStep){
  const pts:Array<[number,number]>=[];
  for(let lon=-180;lon<=180;lon+=sampleStep)pts.push([lon,lat]);
  const eq=lat===0;
  strokeCurve(pts,eq?'rgba(246,228,168,0.42)':'rgba(218,236,242,0.20)',eq?1.5:0.9);
 }
 // Tropics & Polar circles subtly highlighted at orbital scale
 if(gf.scale>3500){
  for(const lat of [-66.56,-23.44,23.44,66.56]){
   const pts:Array<[number,number]>=[];
   for(let lon=-180;lon<=180;lon+=3)pts.push([lon,lat]);
   strokeCurve(pts,'rgba(244,206,114,0.28)',1.0,[5,5]);
  }
 }
 ctx.restore();
}
const renderbufferLimit=(()=>{
 const gl=gpu?.gl;
 if(!gl)return 4096;
 const bufferLimit=gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
 if(!stillRender)return Math.min(bufferLimit,4096);
 const [maxWidth,maxHeight]=gl.getParameter(gl.MAX_VIEWPORT_DIMS);
 return Math.min(bufferLimit,gl.getParameter(gl.MAX_TEXTURE_SIZE),maxWidth,maxHeight,MAX_STILL_RENDER_DIMENSION);
})();
const motionScales = [1, 1, 1, .78];
let motionTier = 0, thinMotionDetails = false, motionMisses = 0;
let lastMotionFrame = 0, lastMotionChange = 0, wheelUntil = 0;
let wheelStarted = 0, lastWheelBorder = -Infinity, wasInteracting = false;
let wheelSettleTimer: ReturnType<typeof setTimeout> | undefined;
function updateMotionBudget(now:number, moving:boolean){
 if(!moving || state.exportMode || renderMode){
  motionTier=0;thinMotionDetails=false;motionMisses=0;lastMotionFrame=0;
 }else{
  const elapsed=now-lastMotionFrame;
  if(!lastMotionFrame){lastMotionChange=now;motionMisses=0;}
  else if(elapsed<500){
   motionMisses=Math.max(0,Math.min(8,motionMisses+(elapsed>18?2:-1)));
  }else{motionMisses=0;}
  if(motionMisses>=4 && now-lastMotionChange>=200){
   if(motionTier<motionScales.length-1)motionTier++;
   else thinMotionDetails=true;
   lastMotionChange=now;motionMisses=0;
  }
  lastMotionFrame=now;
 }
}
function resizeBuffers(present=false){
 const isExport=renderMode||state.exportMode;
 const dpr=Math.min(devicePixelRatio||1,1.5),factor=state.displayQuality;
 const limit=renderbufferLimit;
 // Keep export offscreen surfaces at most 1:1 with output pixels so multi-worker 2K exports stay within GPU VRAM.
 const scale=isExport
  ?Math.min(Math.min(1,factor),limit/state.width,limit/state.height)
  :Math.min(dpr*factor,limit/state.width,limit/state.height,Math.sqrt(Math.min(8500000,2000000*factor*factor)/(state.width*state.height)));
 const width=Math.max(1,Math.round(state.width*scale)),height=Math.max(1,Math.round(state.height*scale));
 const cssWidth=Math.round(state.width*dpr),cssHeight=Math.round(state.height*dpr);
 const resizeVisible=!lineWorker||present;
 if(resizeVisible&&canvas.width!==cssWidth)canvas.width=cssWidth;
 if(resizeVisible&&canvas.height!==cssHeight)canvas.height=cssHeight;
 for(const id of ['gpuMap','lineMap']){
  const surface=$(id);
  if(id==='lineMap'&&lineWorker){lineWorker.resize(width,height);continue;}
  if(!resizeVisible)continue;
  if(surface.width!==width)surface.width=width;if(surface.height!==height)surface.height=height;
 }
}
state.sharedMapFractal=!!gpu;
const sharedMapReady=apiFetch('/frontline-fractal').then(r=>{if(!r.ok)throw Error('共享分形参数载入失败');return r.json();}).then(async meta=>{let guidance=null;try{guidance=await NomosMapFractalView.loadGuidance();}catch(e){text.borderStatus=e.message+'；继续使用共享基础分形';}state.fractalModel={bounds:meta.bounds,width:meta.gridResolution[0],height:meta.gridResolution[1],dynamics:{seed:meta.seed},guidance};if(frontline)frontline.sharedFractalModel=state.fractalModel;changed();}).catch(e=>{text.borderStatus=e.message;});
let frontLandscapeReady:Promise<void>|undefined;
async function ensureFrontLandscape(){
 if(!gpu)return;
 return frontLandscapeReady??=apiFetch('/frontline-landscape').then(async r=>{
  if(!r.ok)throw Error('战线场景观数据读取失败');
  const bytes=new Uint8Array(await r.arrayBuffer());
  gpu.setResistanceAtlas(bytes);
 }).catch(e=>{frontLandscapeReady=undefined;throw e;});
}
let battleCode: BattleCode;
const videoHost={map:createHostMap(apiFetch)};
const viewerModes=createViewerModeRegistry({battle:mountBattle},videoHost);
let frontline: InstanceType<BattleCode['NomosFrontline']>;
// Keep the recording contexts in their original order (terrain, frontline, lines).
if(recordingBattle)frontline=new recordingBattle.NomosFrontline(draw,true);
let arrows: InstanceType<BattleCode['CombatArrows']>;
let arbitration: InstanceType<BattleCode['Arbitration']>;
let playback: ReturnType<BattleCode['createBattlePlayback']>;
let recordBridge: ReturnType<BattleCode['createRecordBridge']>;


const cities=new NomosCities(()=>draw(),message=>{text.cityStatus=message;});
if(gpu&&!renderMode&&state.cities)void cities.prewarmSurface();
function localLines(){
 try{if(!gpu)throw Error(gpuFailure);return new NomosLineFields($('lineMap'),draw,lineStatus);}
 catch(error){
  console.warn('线图启用 Canvas 2D 渲染',error);
  const old=$('lineMap'),replacement=old.cloneNode(false) as HTMLCanvasElement;
  old.replaceWith(replacement);
  return new NomosCanvasLineFields(replacement,draw,lineStatus,$('regionReferenceMask'));
 }
}
let lineFields:any=lineWorker??localLines();
rendererReady=true;
let hasWebglLines=!!lineWorker||lineFields instanceof NomosLineFields;
if(lineWorker)lineWorker.onfailure=error=>{
 console.warn('线图 Worker 已停止，恢复本地渲染',error);
 lineWorker=undefined;
 const old=$('lineMap');old.replaceWith(old.cloneNode(false));
 lineFields=localLines();
 hasWebglLines=lineFields instanceof NomosLineFields;
 if(gisBounds)lineFields.europeBounds=gisBounds;
 resizeBuffers();changed();
};
if(!gpu)state.contourDetail=false;
let drawingFrame=false, redrawPending=false;
let waitingForLinesSince=0;
let discardModernLineWait:(()=>void)|undefined;
let repaintPresentedFront:(()=>void)|undefined;
function draw(){

 if(batchRender&&state.exportMode&&gpu&&frontline?.gpu)return;
 if(drawingFrame){
  redrawPending=true;
  if(waitingForLinesSince&&performance.now()-waitingForLinesSince>=32)repaintPresentedFront?.();
  return;
 }
 if(mapFrame||disposed)return;
 mapFrame=requestAnimationFrame(async now=>{
  mapFrame=0;
  if(batchRender&&state.exportMode&&gpu&&frontline?.gpu)return;
  drawingFrame=true;
  try{
   stepGlobeMotion(now);
   await drawMapFrame(now);
  }finally{
   drawingFrame=false;waitingForLinesSince=0;
   if(redrawPending){redrawPending=false;draw();}
  }
 });
}

const yearTrigger=document.querySelector<HTMLButtonElement>('#jumpMapYear')!;
const cornerHud=renderMode?undefined:createCornerHud($('cornerHud'),$('openControl'),yearTrigger);
function mountMapYearJump(){
 const form=document.querySelector<HTMLFormElement>('#mapYearJump')!;
 const input=form.querySelector('input')!,submit=form.querySelector('button')!;
 const error=$('mapYearError');
 yearTrigger.onclick=()=>{
  const {minYear,maxYear}=historicalRegionsCatalog;
  input.min=String(minYear);input.max=String(maxYear);input.value=String(state.regionYear);
  $('mapYearRange').textContent=`公元 ${minYear}–${maxYear} 年`;
  error.textContent='';
  const rect=yearTrigger.getBoundingClientRect();
  form.style.left=`${Math.max(8,Math.min(rect.left,innerWidth-216))}px`;
  form.style.top=`${rect.bottom+6}px`;
  form.showPopover();
  input.focus();input.select();
 };
 form.addEventListener('toggle',()=>yearTrigger.setAttribute('aria-expanded',String(form.matches(':popover-open'))));
 form.onsubmit=async event=>{
  event.preventDefault();
  if(submit.disabled||!form.reportValidity())return;
  const year=input.valueAsNumber;
  error.textContent='';
  submit.disabled=true;
  try{
   panelShell?.pauseMapTimeline();
   await execute({kind:'setting',key:'regionYear',value:year});
   form.hidePopover();
  }catch(cause){error.textContent=(cause as Error).message;}
  finally{submit.disabled=false;}
 };
}
let lastLabelKey='';
function updateLabels(){
 const globeOn=isGlobeActive();
 const groundScale=globeOn?camera.scale*Math.max(0.28,Math.cos(globe.lat)):camera.scale;
 const labelKey=[groundScale,camera.scale,state.dataset,state.layer,state.displayQuality,state.pending,globeOn,state.globeLighting].join('|');
 if(lastLabelKey===labelKey)return;
 lastLabelKey=labelKey;
 text.zoom=((state.dataset==='europe'?20000:2)/camera.scale).toLocaleString('en',{maximumFractionDigits:2})+' ×';
 text.precision=groundScale.toPrecision(4)+(state.dataset==='europe'?(globeOn?' 地表米 / 像素':' 投影米 / 像素'):' 单位 / 像素');
 const layerLabel=({background:'背景合成',height:'高度场',landscape:'自然景观',economy:'经济水平',boundary:'边界分布',frontfield:'战线场'})[state.layer];
 const modeTag=globeOn?(state.globeLighting==='solar'?'晨昏地球':'三维地球'):'平面投影';
 $('badge').textContent=state.pending?'正在重新采样':`${modeTag} · ${layerLabel} · ${state.displayQuality.toFixed(2)}×`;
 text.frontCaption='';
}
function clearHighlightState(){(state as any).highlightCountry=undefined;(state as any).highlightColor=undefined;(state as any).soloHighlight=false;}
function applyCameraPose(cx:number,cy:number,sc:number){
 Object.assign(camera,{x:cx,y:cy,scale:sc});
 if(isGlobeActive()){
  const ll=mercatorToLonLat(cx,cy);
  globe.flyTo({lon:ll.lon,lat:ll.lat,scale:sc,pitch:20*DEG,bearing:0,durationMs:700});
  ensureGlobeLoop();
 }
 changed();
}

function combatRegionCodes(participants:string[]){
 const codeMap=battleCode.buildCodeMap(combatLayer.data,participants);
 return participants.map(id=>codeMap[id]);
}
function regionControl(){
 return state.combatVisible&&state.combatActive&&frontline.colors?.field&&frontline.colors.revision===frontline.colorRevision
  ? {field:frontline.colors.field,occupation:frontline.colors.occupation,model:frontline.modelData} : undefined;
}
function regionPalette(){
 const factions=state.combatActive&&frontline?.scene?frontline.activeFactions():undefined;
 const historicalOwners=state.combatVisible&&hasHistoricalProvinces(historicalMapYear())?frontline?.scene?.political.countries:undefined;
 return buildCoalitionPalette(combatLayer.data,factions,state.combatActive?frontline.scene?.controlStyle.colors:undefined,historicalOwners);
}
async function drawMapFrame(now:number){
 if(startup&&gpu?.gl.isContextLost()){
  gpu.onready=undefined;
  gpuFailure=gpu.error||'GPU 上下文丢失';
  gpu=null;
  state.projection='flat';
  state.sharedMapFractal=false;
  state.contourDetail=false;
  if(lineWorker){
   lineWorker.dispose();
   lineWorker=undefined;
   const old=$('lineMap');old.replaceWith(old.cloneNode(false));
   lineFields=localLines();
   if(gisBounds)lineFields.europeBounds=gisBounds;
   hasWebglLines=false;
  }
  resizeBuffers();changed();
  return;
 }
 if(startup&&gpu&&state.dataset==='europe'&&(!startupDatasetReady||!gpu.globalReady&&!(gpu.height&&gpu.landscape))){
  if(gpu.error)showStartupError(gpu.error);
  return;
 }
 if(!renderMode&&markerDemo.active&&markerDemo.ready){
  if(markerDemo.playing){
   const dt=markerDemo.lastTick!==null?Math.min(.1,Math.max(0,(now-markerDemo.lastTick)/1000)):0;
   markerDemo.lastTick=now;
   markerDemo.time=(markerDemo.time+dt*markerDemo.speed)%markerDemo.duration;
   markerDemo.syncUi?.();
  }else markerDemo.lastTick=null;
 }
 const battleTime=frontline?.time??0,demoTime=markerDemo.time;
 const showBattleEvents=state.dataset==='europe'&&state.combatVisible&&frontline?.scene&&(state.combatActive||!!frontline.scene.settlement||!!frontline.scene.showcase||!!frontline.scene.peacetime);
 const anchorForCountry=(id:string)=>battleCode.resolveCountryAnchorInAssets(combatLayer.data,cities.data?.cities||[],id);
 const chronicleEvents=showBattleEvents?frontline.getChronicleEvents(combatLayer.data?.aliases):[];
 const viewport={width:state.width,height:state.height,globe:isGlobeActive(),pitch:globe.pitch,bearing:globe.bearing};
 let markerPlayback:import('../../b-code-对战视频/viewer/event-camera.js').MarkerPlayback|undefined;
 let eventPose:Camera|undefined,moving=false,animatingMarkers=false;
 if(!renderMode&&!state.exportMode){
  if(markerDemo.ready&&markerDemo.follow){
   const {timeline,base}=markerDemo.follow;
   eventPose=timeline.poseAt(markerDemo.events,demoTime,base,viewport);
   moving=markerDemo.playing&&eventPose!==base;
  }else if(showBattleEvents&&liveEventCamera){
   if(!frontline.remote&&eventCameraScene!==frontline.scene)liveEventCamera.reset();
   eventCameraScene=frontline.scene;
   const shot=liveEventCamera.sample(chronicleEvents,battleTime,now,camera,viewport);
   eventPose=shot?.pose;markerPlayback=shot?.markerPlayback;moving=!!shot?.moving;animatingMarkers=!!shot?.animatingMarkers;
  }else if(eventCameraScene){
   liveEventCamera?.reset();
   eventCameraScene=undefined;
  }
 }
 if(eventCameraMoving&&!moving){
  clearTimeout(renderTimer);renderTimer=setTimeout(render,90);
 }
 eventCameraMoving=moving;
 const frameCamera=eventPose??{...camera};
 const frameGlobe=eventPose&&viewport.globe?eventGlobe:globe;
 if(frameGlobe===eventGlobe){
  eventGlobe.syncFromMercator(frameCamera);
  eventGlobe.pitch=globe.pitch;eventGlobe.bearing=globe.bearing;
 }
 const globeFrame=viewport.globe?frameGlobe.frame(state.width,state.height,state.globeLighting,state.sunLon):null;
 const eye=globeFrame&&!renderMode?eyeAdaptation.update(globeFrame,now):null;
 const gazeChanging=globeFrame&&!renderMode&&!document.hidden?solarGaze.update(globeFrame,now/1000):false;
 if(!globeFrame)solarGaze.reset();
 const regionInteracting=eventCameraMoving||mapCameraInteracting(now);
 const settledFromMotion=wasInteracting&&!regionInteracting;
 wasInteracting=regionInteracting;
 if(regionInteracting&&!state.drag&&!inputController?.isPinching()&&globeLastTick===null&&now<wheelUntil){
  clearTimeout(wheelSettleTimer);
  wheelSettleTimer=setTimeout(draw,Math.max(16,Math.ceil(wheelUntil-now)+8));
 }else if(!regionInteracting){
  clearTimeout(wheelSettleTimer);
 }
 updateMotionBudget(now,regionInteracting);
 const terrainRenderScale=computeTerrainScale(regionInteracting,motionTier,renderMode||!!state.exportMode);
 const hasScene=state.dataset==='europe'&&state.combatVisible&&!!frontline?.scene;
 const clock=hasScene&&(state.combatActive||!!frontline.scene?.transitions?.length)?frontline.clockAt(frontline.time):null;
 const peace=hasScene&&state.combatActive?battleCode.settlementAt(frontline,frontline.time):undefined;
 const warBorderMap=clock&&Object.keys(clock.cumulativeBorders).length?battleCode.buildWarBorderMap(clock.cumulativeBorders,combatLayer.data?.borders):undefined;
 const activeTr=!peace&&!frontline?.scene?.preview?clock?.activeTransition??null:null;
 const combatCountries=clock&&(clock.activeFactions.red.length||clock.activeFactions.blue.length)?[...clock.activeFactions.red,...clock.activeFactions.blue]:state.combatCountries;
 const chronicleOverrides=chronicleEvents.length?battleCode.computeChronicleCountryOverrides(frontline.time,chronicleEvents):{};
 const countryColors=battleCode?.computeCountryColorPalette(chronicleOverrides);
 const oneSideEmpty=Boolean(clock&&!clock.activeTransition&&(!clock.activeFactions.red.length||!clock.activeFactions.blue.length));
 const basePalette=regionPalette();
 const paletteWithColors=countryColors?{...basePalette,countryColors}:basePalette;
 const fractalDpr=Math.round(state.width*Math.min(devicePixelRatio||1,1.5))/state.width;
 const frameState=settlementFrame({...state,globe:frameGlobe,globeFrame,cities:state.cities||combatLayer.pickingCity,fractalDpr,regionInteracting,terrainRenderScale,liveComposite:!renderMode&&!state.exportMode&&!!gpu,motionScale:motionScales[motionTier],thinMotionDetails,warBorderMap,combatCountries,regionPalette:oneSideEmpty&&!peace&&warBorderMap?{...paletteWithColors,participants:undefined,colors:undefined,sides:undefined,sameFactionBorders:undefined}:paletteWithColors,regionControl:oneSideEmpty&&!peace&&warBorderMap?undefined:regionControl(),...(oneSideEmpty&&!peace&&warBorderMap?{settled:true,settlementMap:warBorderMap,combatActive:false}:{}),...(Object.keys(chronicleOverrides).length?{countryOverrides:chronicleOverrides}:{})},peace,combatLayer.data?.borders,frontline?.scene?.preview?undefined:frontline?.time);
 const parcelOwners=!renderMode&&peace&&combatLayer.claimEditor?.active?combatLayer.claimEditor.owners:undefined;
 if(parcelOwners)frameState.regionPalette={...frameState.regionPalette,parcelOwners};
 const {width:w,height:h,frame:f}=frameState;
 const year=historicalMapYear(frameState);
 const showCountryFill=frameState.dataset==='europe'&&!frameState.frontfieldOverlay&&!!combatLayer.data&&
  combatLayer.historicalYear===year&&(frameState.combatVisible||(year!==null&&!!frameState.borders));
 frameState.regionBorderOverlay=frameState.liveComposite&&hasWebglLines&&regionTime(frameState).year>=HISTORICAL_ADMIN_FIRST_YEAR&&
  (showCountryFill&&frameState.combatVisible&&!!combatLayer.countryGPU);
 if(!renderMode)gpu?.loadTerrainViewport(frameCamera,frameState);
 // A worker bitmap and the main-thread layers become visible together.
 // While it renders, input is coalesced into the next camera snapshot.
 const worker=lineWorker;
 let firstHistoricalLines:Promise<boolean>|undefined;
 if(worker&&state.dataset==='europe'){
  const scene=frontline?.scene;
  waitingForLinesSince=performance.now();
  const lineFrame=worker.draw(frameCamera,frameState,()=>!disposed&&lineWorker===worker&&
   w===state.width&&h===state.height&&frameState.projection===state.projection&&
   frameState.dataset===state.dataset&&scene===frontline?.scene&&frameState.combatVisible===state.combatVisible&&
   regionWindowMatches(regionTime(frameState),state)&&
   frameState.calendarDate===state.calendarDate&&
   year===historicalMapYear());
  const countryCanvas=combatLayer.countryGPU?.canvas;
  if(frameState.liveComposite&&!frameState.regionBorderOverlay&&year!==null&&showCountryFill&&!frameState.combatVisible&&countryCanvas&&!countryCanvas.isConnected){
   // Publish the first historical country frame immediately. The previous
   // line bitmap may contain modern borders, so wait to reveal its replacement.
   firstHistoricalLines=lineFrame;
  }else{
   const obsolete=frameState.liveComposite&&year===null&&!frameState.combatVisible?
    new Promise<boolean>(resolve=>{discardModernLineWait=()=>resolve(false);}):undefined;
   const presented=await (obsolete?Promise.race([lineFrame,obsolete]):lineFrame);
   discardModernLineWait=undefined;
   waitingForLinesSince=0;
   if(!presented)return;
  }
 }
 if(worker)resizeBuffers(true);
 const lineCanvas=$('lineMap'),reliefEl=$('reliefMap');
 lineCanvas.style.display=state.dataset==='europe'&&!renderMode&&!firstHistoricalLines?'block':'none';
 state.fractalDpr=frameState.fractalDpr;
 ctx.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);ctx.clearRect(0,0,w,h);
 $('gpuMap').style.display=state.dataset==='europe'&&gpu?'block':'none';
 const showCities=frameState.dataset==='europe'&&frameState.cities&&
  !!cities.data&&cities.historicalYear===mapCityYear(frameState);
 if(showCountryFill&&!combatLayer.countryGPU)frameState.liveComposite=false;
 if(renderMode||!showCountryFill)combatLayer.countryGPU?.hide();
 if(frontline?.gpu?.canvas&&(!frameState.liveComposite||!frameState.combatVisible||!state.combatActive||!!peace||oneSideEmpty||state.frontfieldOverlay||frontline.layer!=='control')){frontline.gpu.canvas.style.display='none';}
 if(cities.surface?.canvas&&(!frameState.liveComposite||!showCities)){cities.surface.canvas.style.display='none';}
 let underlay:CanvasRenderingContext2D|undefined;
 const base=()=>underlay??=mapUnderlayForFrame(w,h);
 const fallback=state.dataset!=='europe'||!gpu;
 composeMapLayers({
  terrain(){
   if(!fallback){
     if(!renderMode)gpu.draw(frameCamera,frameState);
     return;
    }
    const background=base();
    background.fillStyle='#203d4b';background.fillRect(0,0,w,h);
    if(f&&f.dataset===state.dataset&&f.seed===state.seed&&f.landscapeSeed===state.landscapeSeed&&f.layer===state.layer&&(state.layer!=='background'||f.phaseShift===state.phaseShift)){
     const ratio=f.scale/frameCamera.scale;
     background.drawImage(f.image,w/2+(f.x-frameCamera.x)/frameCamera.scale-f.width*ratio/2,h/2-(f.y-frameCamera.y)/frameCamera.scale-f.height*ratio/2,f.width*ratio,f.height*ratio);
   }
  },
  territories(){
   if(frameState.regionBorderOverlay){
    if(!worker)lineFields.draw(frameCamera,frameState);
    frameState.regionReferenceFrame=lineFields.referenceFrame;
   }
   if(!renderMode&&showCountryFill)combatLayer.draw(frameState.liveComposite?ctx:base(),frameCamera,frameState);
  },
  overlay(){
   if(frontline){frontline.fractalDisplay=NomosMapFractalView.enabled(state);frontline.fractalStrength=state.bendStrength;frontline.fractalIntensity=state.fractalIntensity;frontline.sourceStrength=state.sourceStrength;}
   if(frontline){
    frontline.active=state.dataset==='europe'&&state.combatVisible&&state.combatActive;
    if(!peace&&(!renderMode||!frontline.gpu)&&!state.frontfieldOverlay){
     if(frontline.active&&!frontline.scene?.peacetime){
      const native=frameState.liveComposite&&frontline.gpu&&frontline.layer==='control';
      frontline.draw(native?ctx:base(),frameCamera,frameState);
     }
    }else if(frontline.active||hasScene&&!!frontline.scene?.transitions?.length)frontline.updateColors();
   }
   // New solver fields may arrive while the next line bitmap is still in flight.
   // Paint only the independent GPU overlay, using the last presented camera.
   repaintPresentedFront=undefined;
   if(worker&&frameState.liveComposite&&frontline?.active&&frontline?.gpu&&frontline.layer==='control'&&!peace&&!activeTr&&!oneSideEmpty&&!state.frontfieldOverlay){
    const scene=frontline.scene,epoch=frontline.activeEpochIndex,preview=scene.preview;
    const dpr=canvas.width/w;
    let field=frontline.colors,lastPaint=performance.now();
    repaintPresentedFront=()=>{
     const now=performance.now();
     if(field===frontline.colors||!frontline.colors?.field||now-lastPaint<32||scene!==frontline.scene||
        epoch!==frontline.activeEpochIndex||preview!==scene.preview||!state.combatVisible||!state.combatActive||
        w!==state.width||h!==state.height||frameState.projection!==state.projection||state.frontfieldOverlay||
        battleCode.settlementAt(frontline,frontline.time)||frontline.clockAt().activeTransition)return;
     field=frontline.colors;lastPaint=now;
     frontline.drawControl(ctx,frameCamera,frameState,dpr);
    };
   }
  },
  territoryEffects(){
   if(peace&&!frontline?.scene?.preview)battleCode.drawSettlementSequence(base(),frameCamera,frameState,peace,frontline.time);
   else if(activeTr)battleCode.drawTransitionSequence(base(),frameCamera,frameState,activeTr,frontline.time,playback.transitionPolys[activeTr.id],playback.transitionDetails[activeTr.id]);
  },
  relief(){
   reliefEl.style.display=state.dataset==='europe'&&!renderMode&&!!gpu?.hasReliefOverlay?'block':'none';
  },
  lines(){
   if(!worker&&!renderMode&&frameState.dataset==='europe'&&!frameState.regionBorderOverlay&&(!gpu||frameState.combatVisible||gpu.globalReady||gpu.height)){
    lineFields?.draw(frameCamera,frameState);
   }
   if(!renderMode&&state.dataset==='europe'&&gpu&&regionInteracting&&hasWebglLines&&now-lastBorderRefresh>=180){
    lastBorderRefresh=now;
    if(now>=wheelUntil||!lineFields.windows.border||now-Math.max(lastWheelBorder,wheelStarted)>=420){
     if(now<wheelUntil)lastWheelBorder=now;
     void lineFields.prepareBorderFrame(frameCamera,frameState,globeFrame).catch(e=>lineStatus(e.message));
    }
    void lineFields.prepareLineTiles(frameCamera,frameState,globeFrame).catch(e=>{if(e.name!=='AbortError')lineStatus(e.message);});
   }
  },
  cities(){
   if(!renderMode&&showCities){
    battleCode?.syncDynamicCapitals?.(cities,frontline,combatLayer.data,frontline?.time);
    cities.draw(ctx,frameCamera,frameState);
   }
  },
  annotations(){
   if(peace&&frontline?.scene?.preview&&!renderMode)combatLayer.claimEditor?.draw(ctx,frameCamera,frameState);
   if(!peace&&!renderMode)arrows?.draw(ctx,frameCamera,frameState,clock?.simTime,combatLayer.toolMode==='single');
   if(!renderMode&&showCities){
    cities.drawMinorPicks(ctx,frameCamera,frameState,combatLayer.pickingCity);
   }
   if(state.grid){
    if(globeFrame){
     drawSphericalGraticule(w,h,globeFrame);
    }else{
     const {x:cx,y:cy,scale}=frameCamera;
     const raw=120*scale,b=10**Math.floor(Math.log10(raw)),step=b*(raw/b<2?2:raw/b<5?5:10);
     const hw=w*scale/2,hh=h*scale/2;ctx.strokeStyle='#e7eed84d';ctx.lineWidth=1;ctx.beginPath();
     for(let x=Math.ceil((cx-hw)/step)*step;x<cx+hw;x+=step){const px=(x-cx)/scale+w/2;ctx.moveTo(px,0);ctx.lineTo(px,h);}
     for(let y=Math.ceil((cy-hh)/step)*step;y<cy+hh;y+=step){const py=(cy-y)/scale+h/2;ctx.moveTo(0,py);ctx.lineTo(w,py);}ctx.stroke();
    }
   }
   if(state.roi){
    if(globeFrame){
     const gf=globeFrame;
     const ring:Array<[number,number]>=[];const n=16;
     for(let i=0;i<=n;i++)ring.push([0+1000000*i/n,4500000]);
     for(let i=1;i<=n;i++)ring.push([1000000,4500000+1000000*i/n]);
     for(let i=1;i<=n;i++)ring.push([1000000-1000000*i/n,5500000]);
     for(let i=1;i<=n;i++)ring.push([0,5500000-1000000*i/n]);
     ctx.save();ctx.strokeStyle='#f4ce72';ctx.lineWidth=1.6;ctx.setLineDash([6,5]);ctx.beginPath();let pen=false;
     for(const [rx,ry] of ring){const pr=frameGlobe.projectMercator(rx,ry,gf);if(!pr.visible){pen=false;continue;}if(!pen){ctx.moveTo(pr.x,pr.y);pen=true;}else ctx.lineTo(pr.x,pr.y);}
     ctx.stroke();ctx.restore();
    }else{
     const real=state.dataset==='europe',a=real?0:-256,b=real?5500000:256,span=real?1000000:512;
     const x=(a-frameCamera.x)/frameCamera.scale+w/2,y=(frameCamera.y-b)/frameCamera.scale+h/2;
     ctx.save();ctx.strokeStyle='#f4ce72';ctx.lineWidth=1.5;ctx.setLineDash([6,5]);ctx.strokeRect(x,y,span/frameCamera.scale,span/frameCamera.scale);ctx.restore();
    }
   }
  },
  events(){
   if(!renderMode&&!state.exportMode&&showBattleEvents){
     battleCode.drawBattleMapEvents(ctx,frameCamera,frameState,battleTime,frontline,{
      aliases:combatLayer.data?.aliases,
      anchorForCountry,
      includeFront:!peace&&(state.combatActive||!!frontline.scene.showcase||!!frontline.scene.peacetime),
      includeDiplomatic:true,
      markerPlayback,
      layout:()=>({
       fallbackBounds:frontline.getFrontBounds()||frontline.scene.bounds,
       frontline:battleCode.buildFrontlineSurfaceContext(frontline,!!state.combatActive),
       orders:playback?.plan?.script.orders||frontline.scene.scenario?.scriptOrders,
       commands:frontline.scene.scenario?.commands,
       sceneBounds:frontline.scene.bounds,
       worldCities:state.cities?battleCode.collectWorldCities(cities,frontline.scene):undefined,
      }),
     });
   }
   if(!renderMode&&markerDemo.ready){
    const playback=markerDemo.follow?.timeline.markerPlaybackAt(markerDemo.events,demoTime);
    battleCode.drawUnifiedEvents(ctx,frameCamera,frameState,demoTime,markerDemo.events,{
     markerPlayback:playback,
     layout:{...(markerDemo.follow?{}:{sceneBounds:[-300000,4900000,2500000,7050000]}),worldCities:state.cities?battleCode.collectWorldCities(cities):undefined},
     introTime:INTRO_DURATION,
     introDuration:INTRO_DURATION,
     rw:w,
     rh:h
    });
   }
  },
 });
 if(mapUnderlay&&!underlay)mapUnderlay.canvas.style.display='none';
 if(!state.exportMode&&cornerHud){
  cornerHud(w,h,canvas.width,frameCamera,globeFrame?.lat,frameState.regionYear,hasScene?(clock?.simTime??frontline.time):0);
  const yearLocked=!gpu||state.dataset!=='europe'||!historicalRegionsCatalog.available||
   state.combatActive||!!frontline?.frozen||frontStarting||combatLayer.busy;
  if(yearTrigger.disabled!==yearLocked)yearTrigger.disabled=yearLocked;
 }
 updateLabels();
 if(startup){
  if(startupDatasetReady&&state.width>1&&(gpu?.draws>0||state.frame?.image)){
   presentStartupFrame();
  }else if(gpu?.error||$('error').textContent){
   showStartupError(gpu?.error||$('error').textContent);
  }
 }
 if(firstHistoricalLines){
  const presented=await firstHistoricalLines;
  waitingForLinesSince=0;
  if(presented&&year===historicalMapYear()&&!disposed&&lineWorker===worker){
   lineCanvas.style.display='block';
  }
 }
 if(state.dataset==='europe'&&gpu?.paletteError)$('error').textContent=gpu.paletteError+'，正在使用默认配色';
 if((eye?.adapting||gazeChanging||settledFromMotion||animatingMarkers||(markerDemo.ready&&markerDemo.playing))&&!renderMode&&!state.exportMode)draw();
}
async function render(){
 if(gpu){
  const revision=++state.revision;
  try{
   state.pending=true;
   if(state.frontfieldOverlay||state.layer==='frontfield')await ensureFrontLandscape();
   const lineState=state.combatVisible?{...state,regionPalette:regionPalette()}:state;
   lineFields?.refresh(camera,lineState).catch(e=>{if(e.name!=='AbortError')lineStatus(e.message);});
   await gpu.refresh(camera,state);
   if(revision!==state.revision)return;
   state.pending=false;$('error').textContent='';draw();$('status').textContent='WebGL2 · 连续场渐进细化';text.quality=$('gpuMap').width+' × '+$('gpuMap').height;text.levels='实测';
  }catch(e){if(revision===state.revision){state.pending=false;$('error').textContent=e.message;showStartupError(e.message);}}
  return;
 }
 state.pending=false;
 state.error=gpuFailure||'需要 WebGL2 地图引擎';
 $('status').textContent='WebGL2 不可用';
 $('error').textContent=state.error;
 draw();
}
function changed(){
 if(renderMode)return;
 text.gpuCheckResult='';text.lineCheckResult='';text.coastCheckResult='';
 camera.x=Math.max(-1e8,Math.min(1e8,camera.x));camera.y=Math.max(-1e8,Math.min(1e8,camera.y));
 ++state.revision;renderAbort?.abort();state.pending=true;draw();clearTimeout(renderTimer);if(!state.drag)renderTimer=setTimeout(render,130);
}
function zoom(factor,px=state.width/2,py=state.height/2){
 const now=performance.now();
 if(now>=wheelUntil)wheelStarted=now;
 wheelUntil=now+120;
 if(isGlobeActive()){
  globe.stopMotion();
  const f0=globe.frame(state.width,state.height,state.globeLighting,state.sunLon);
  const before=globe.unproject(px,py,f0);
  state.detailFocus=before.hit?{x:before.x,y:before.y}:undefined;
  globe.scale=clamp(globe.scale*factor,0.05,34000);
  if(before.hit){
   const f1=globe.frame(state.width,state.height,state.globeLighting,state.sunLon);
   const after=globe.unproject(px,py,f1);
   if(after.hit){
    globe.lon=wrapLon(globe.lon+wrapLon(before.lon-after.lon));
    globe.lat=clamp(globe.lat+(before.lat-after.lat),-84.5*DEG,84.5*DEG);
   }
  }
  syncGlobeToCamera();
  changed();
  return;
 }
 const p=world(px,py);state.detailFocus=p;camera.scale=Math.max(.0001,Math.min(state.dataset==='europe'?100000:10000,camera.scale*factor));const q=world(px,py);camera.x+=p.x-q.x;camera.y+=p.y-q.y;changed();
}
function reset(){
 state.detailFocus=undefined;
 if(state.width===1){const r=viewport.getBoundingClientRect();if(r.width>=1&&r.height>=1){state.width=r.width;state.height=r.height;resizeBuffers();}}
 state.experimentActive=false;state.region='europe';
 if(state.dataset==='europe'&&gisBounds){
  if(isGlobeActive()){
   globe.stopMotion();
   globe.lon=13.5*DEG;globe.lat=46.5*DEG;globe.scale=11800;globe.pitch=18*DEG;globe.bearing=0;
   syncGlobeToCamera();
  }else{
   const [x0,y0,x1,y1]=gisBounds;
   Object.assign(camera,{x:(x0+x1)/2,y:(y0+y1)/2,scale:Math.max((x1-x0)/state.width,(y1-y0)/state.height)*1.03});
   syncCameraToGlobe();
  }
 }else Object.assign(camera,{x:0,y:0,scale:2});
 changed();
}
function setSeed(value:number){if(!Number.isInteger(value)||value<0||value>4294967295)throw Error('种子应为0—4294967295的整数');state.seed=value;changed();}

function selectLayer(name:ViewerSettings['layer']){state.layer=name;}
function updateDataset(){
 $('battleMode').hidden=state.dataset!=='europe';
 text.datasetInfo='真球面解析地球引擎：全球 10 场连续驱动与 WebGL2 战线绘制。';
 text.massTitle='连续场视图';
 text.massDescription='通过 2026-052-NomosCore 提供空间场与政区驱动';
}
async function loadDatasets(attempt=0){
 const defaultBounds:Bounds=[-3757032.814272983,2504688.542848654,6261721.357121639,12523442.714243278];
 try{
  if(!gpu)throw Error(gpuFailure||'需要 WebGL2 地图引擎');
  await gpu.loadGlobal();
  gisBounds=defaultBounds;
  gpu.europeBounds=defaultBounds;
  if(lineFields&&'europeBounds' in lineFields)lineFields.europeBounds=defaultBounds;
  startupDatasetReady=true;
  updateDataset();
  reset();
 }catch(e){
  if(renderMode)throw e;
  if(startupDatasetReady)return;
  showStartupError((e as Error).message+' · 正在重试');
  text.datasetInfo=(e as Error).message+' · 正在重试';
  setTimeout(()=>loadDatasets(attempt+1),Math.min(10000,1000*2**Math.min(attempt,4)));
 }
}
const combatLayer=new CombatLayer(()=>draw(),snapshot,execute,async({scene,model})=>{
 await sharedMapReady;if(!state.combatVisible)throw Error('交战图层已关闭');frontline.pause();frontline.images={};
try{
  playback?.clear();
  const factions=battleCode.scriptFactions({pair:scene.participants,factions:scene.factions,scenario:scene.scenario?.generator});
  const {fieldStrength,temperature,temperatureMin,surgeKm}=preferredFrontDynamics();
  Object.assign(model.dynamics,{fieldStrength,temperatureStrength:temperature,temperatureMin,surgeKm});
  frontline.loadSession(scene,model,battleCode.buildControlRegionEntries(combatLayer.data,factions));
  arbitration.announceOpening(factions);
  frontline.openEnded=true;playback.resetLiveDynamics();restoreFrontLayer(!!scene.generic);selectLayer('background');
  state.combatBounds=scene.bounds;state.combatPair=scene.participants;state.combatCountries=[...factions.red,...factions.blue];
  state.combatActive=true;state.experimentActive=false;frontline.active=true;
  await playback.syncLiveEpochPlans();focusFrontline();
  await recordBridge.waitUntil(()=>frontline.workerReady&&!!frontline.colors,'交战初始化');
  if(!frontline.gpu)await recordBridge.waitUntil(()=>!!frontline.renderPaths&&!frontline.renderBusy,'交战画面');
  if(!state.combatVisible)throw Error('交战图层已关闭');frontline.play();
 }catch(error){frontline.pause();state.combatActive=false;state.combatPair=null;state.combatCountries=undefined;draw();throw error;}
},{
 renderFrame:(rctx,rcam,rw,rh,introTime=INTRO_DURATION)=>{
  recordBridge.composeRecordFrame(rctx,rcam,rw,rh,introTime,frontline.time,true);
  canvas.dataset.recordCamera=JSON.stringify({...rcam,w:rw,h:rh});
 },
 getFrontBounds:()=>frontline.getFrontCameraBounds?.()||frontline.getFrontBounds(),
 getSceneBounds:()=>sceneDomainBounds(frontline.scene,frontline.scene?.bounds||null,isGlobeActive()),
 getEuropeBounds:()=>gisBounds||[-3757032.814272983,2504688.542848654,6261721.357121639,12523442.714243278],
 isFrameReady:()=>!frontline.colorPending,
 onIntroProgress:(inIntro:boolean)=>{if(inIntro){frontline.pause();frontline.seek(0);combatLayer.syncPlayback(false);}else{frontline.play();combatLayer.syncPlayback(true);}draw();},
 beginPeacetime:async()=>{
  await sharedMapReady;
  if(!state.combatVisible)throw Error('交战图层已关闭');
  frontline.pause();frontline.images={};
  playback?.clear();
  const {fieldStrength,temperature,temperatureMin,surgeKm}=preferredFrontDynamics();
  const {scene,model}=battleCode.buildPeacetimeScene({fieldStrength,temperature,temperatureMin,surgeKm,duration:120});
  const halfW=Math.max(50000,camera.scale*state.width*0.5),halfH=Math.max(50000,camera.scale*state.height*0.5);
  scene.bounds=[camera.x-halfW,camera.y-halfH,camera.x+halfW,camera.y+halfH];
  scene.borderBounds=scene.bounds;model.bounds=scene.bounds;
  frontline.loadSession(scene,model,[]);
  frontline.openEnded=true;
  playback.resetLiveDynamics();
  playback.recordLiveCamera({time:0,mode:'focus',center:[camera.x,camera.y],scale:camera.scale});
  restoreFrontLayer(true);selectLayer('background');
  state.combatBounds=scene.bounds;state.combatPair=[];state.combatCountries=undefined;
  state.combatActive=false;state.experimentActive=false;frontline.active=false;
  await playback.syncLiveEpochPlans();
  frontline.play();
  draw();
 },
 finalizeRecording:()=>{
  frontline.pause();
  const dur=Math.max(2,Math.ceil(Math.max(2,frontline.time)));
  if(frontline.scene){frontline.scene.scenario.duration=dur;frontline.openEnded=false;}
  if(playback.plan)playback.plan.script.meta.duration=dur;
  combatLayer.syncPlayback(false);
  draw();
  return dur;
 },
 exportBattleScript:()=>playback.buildLiveBattleScript(Math.max(2,Math.ceil(Math.max(2,frontline.time)))),
 arbitrationFrozen:()=>frontline?.frozen??false,
 onDemoComplete:()=>{
  if(frontline.scene?.settlement){frontline.pause();return;}
  frontline.pause();frontline.active=false;
  state.combatActive=false;state.combatPair=null;state.combatCountries=undefined;state.combatBounds=null;state.warBorderMap=undefined;
  combatLayer.active=false;combatLayer.arrowMode=false;combatLayer.redSelection=[];combatLayer.blueSelection=[];combatLayer.cacheKey='';
  // TODO: 后续在此接入"省份划分"功能；当前直接恢复按原国界绘制
  changed();combatLayer.update();
 }
});
combatLayer.frameUploads=!renderMode;
function prepareFirstCountryFrame(){
 void combatLayer.prewarmCountryGPU().then(renderer=>{
  if(!renderer||renderer.fboW>2)return;
  requestAnimationFrame(()=>{
   if(disposed||state.dataset!=='europe')return;
   try{renderer.prepareFirstFrame(camera,state.width,state.height,Math.min(devicePixelRatio||1,1.5),state);}
   catch(error){console.warn('国界帧缓冲预热失败',error);}
  });
 });
}
combatLayer.onModeReset=()=>arrows?.cancel();
if(gpu&&!renderMode&&(state.borders||state.combatVisible))void combatLayer.prewarmCountryGPU(initialCountryGPU);
combatLayer.ensureCities=()=>void loadMapCities();
combatLayer.onCityAdvance=async target=>{
 if(shared?.active){
  const receipt=await shared.edit('city_advance',{city:target.zhName||target.name,pickedWorld:[target.x,target.y]});
  void shared.edit('play').catch(e=>{combatLayer.error=e.message;combatLayer.update();});
  return receipt.detail||receipt.description;
 }
 if(!frontline.scene||!frontline.modelData||!state.combatActive)throw Error('请先开启一场交战');
 const allCities=[...(cities.data?.cities||[]),...(cities.minorData||[]),...(frontline.scene?.cities||[])];

 const plan=battleCode.planCityAdvancePressure(frontline.modelData,index=>frontline.gridPhi(index),target,{factions:frontline.activeFactions(),candidates:allCities});
 await frontline.addArrows(plan.items);
 frontline.play();
 draw();
 const cityLabel=plan.city.zhName||plan.city.name;
 return `已向「${cityLabel}」施加周围向心压力（距战线 ${plan.frontDistanceKm} km）`;
};
const datasetsReady=loadDatasets();
window.nomos={cities,get gpu(){return gpu;},get borders(){return lineFields;},get lineFields(){return lineFields;},get frontline(){return frontline??idleFrontSettings();},get arrows(){return arrows;},combatLayer,camera,globe,state,world,zoom,reset,render,execute};
let frontStarting=false;
function focusFrontline(overview=false){
 if(!frontline.scene)return;
 const sb=sceneDomainBounds(frontline.scene,frontline.scene.bounds,isGlobeActive())||frontline.scene.bounds;
 let cx:number,cy:number,sc:number;
 if(overview){
  const fb=frontline.getFrontBounds?.();
  const x0=fb?Math.min(sb[0],fb[0]):sb[0],y0=fb?Math.min(sb[1],fb[1]):sb[1];
  const x1=fb?Math.max(sb[2],fb[2]):sb[2],y1=fb?Math.max(sb[3],fb[3]):sb[3];
  cx=(x0+x1)/2;cy=(y0+y1)/2;sc=Math.max((x1-x0)/Math.max(1,state.width),(y1-y0)/Math.max(1,state.height))*1.08;
 }else{
  const fb=frontline.getFrontBounds?.()||frontline.getFrontCameraBounds?.()||frontline.scene.borderBounds||sb;
  const cam=followCamera(sb,fb,Math.max(1,state.width),Math.max(1,state.height));
  cx=cam.x;cy=cam.y;sc=cam.scale;
 }
 Object.assign(camera,{x:cx,y:cy,scale:sc});
 if(isGlobeActive()){
  const ll=mercatorToLonLat(cx,cy);
  globe.flyTo({lon:ll.lon,lat:ll.lat,scale:sc,pitch:24*DEG,bearing:0,durationMs:750});
  ensureGlobeLoop();
 }
 changed();
}
async function enterFrontline(){
 await ensureBattle();
 if(frontStarting)return;combatLayer.end();frontStarting=true;
 try{await sharedMapReady;await combatLayer.loadDataset(historicalMapYear());const meta=await frontline.load(combatRegionCodes(['Austria','Hungary']));state.dataset='europe';state.region='europe';state.experimentActive=false;selectLayer('background');updateDataset();
  frontline.pause();restoreFrontDynamics();frontline.seek(0);playback.resetLiveDynamics();restoreFrontLayer();state.combatActive=true;state.combatVisible=true;frontline.active=true;
  combatLayer.generic=false;combatLayer.selected='Austria';combatLayer.opponent='Hungary';combatLayer.active=true;combatLayer.show(true);clearHighlightState();playback?.clear();state.combatBounds=meta.bounds;state.combatPair=['Austria','Hungary'];
  text.frontStatus=meta.scenario.commands.length+' 条推进 · '+Math.round(meta.scenario.duration/60)+' 分钟 · 省县行政区外缘';focusFrontline();frontline.play();
 }catch(e){text.frontStatus=e.message;throw e;}finally{frontStarting=false;}
}
async function enterExperiment(){throw Error('历史边界实验已从对战仓移除');}
async function enterEuropeLibrary(){
 state.boundaryOverlay=true;selectLayer('background');await saveSettings('boundaryOverlay');
}
async function repartition(){throw Error('历史边界实验已从对战仓移除');}
function locate(region:string,x:number,y:number,scale:number){
 state.dataset='europe';state.region=region;state.experimentActive=false;selectLayer('background');updateDataset();
 Object.assign(camera,{x,y,scale});
 if(isGlobeActive()){
  const ll=mercatorToLonLat(x,y);
  globe.flyTo({lon:ll.lon,lat:ll.lat,scale,pitch:scale<30?0:18*DEG,bearing:0,durationMs:800});
  ensureGlobeLoop();
 }
 changed();
}
function exportView(){return {camera:{...camera},...viewSettings()};}
function viewSettings(){return {projection:state.projection,globeLighting:state.globeLighting,globeAtmosphere:state.globeAtmosphere,sunLon:state.sunLon,layers:{borders:state.borders,waterOverlay:state.waterOverlay,cities:state.cities,heightOverlay:state.heightOverlay,landscapeOverlay:state.landscapeOverlay,economyOverlay:state.economyOverlay,boundaryOverlay:!!state.boundaryOverlay,frontfieldOverlay:!!state.frontfieldOverlay,trafficOverlay:!!state.trafficOverlay,eventOverlay:!!state.eventOverlay},contourDetail:state.contourDetail,terrainFractal:state.terrainFractal,terrainSuperResolution:state.terrainSuperResolution,phaseShift:state.phaseShift,bendScale:state.bendScale,crossSamples:state.crossSamples,layer:state.layer,frontLayer:frontline?.layer??'control',glowStyle:Number(state.frontGlowStyle??3),situationStyle:Number(state.situationBoxStyle??1),range:state.bendStrength,intensity:state.fractalIntensity,sourceStrength:state.sourceStrength,displayQuality:state.displayQuality,regionTimeline:state.regionTimeline,regionYear:state.regionYear,regionFill:state.regionFill,boundaryYear:state.boundaryYear,boundaryScale:state.boundaryScale};}
const actions:Record<import('../contracts/panel.js').ViewerAction,()=>void|Promise<void>>={
 proceduralExperiment:async()=>{await execute({kind:'setting',key:'dataset',value:'procedural'});},
 reset,
 viewGlobe:()=>{if(!gpu)throw Error('三维球体无法启动：'+gpuFailure);state.dataset='europe';state.projection='globe';globe.flyTo({lon:18*DEG,lat:28*DEG,scale:23500,pitch:10*DEG,bearing:0,durationMs:850});ensureGlobeLoop();changed();},
 viewEurope:()=>{if(!gpu)throw Error('三维球体无法启动：'+gpuFailure);state.dataset='europe';state.projection='globe';globe.flyTo({lon:12.5*DEG,lat:47.5*DEG,scale:8200,pitch:22*DEG,bearing:0,durationMs:850});ensureGlobeLoop();changed();},
 alignNorth:()=>{if(!isGlobeActive())return;globe.flyTo({lon:globe.lon,lat:globe.lat,scale:globe.scale,pitch:0,bearing:0,durationMs:480});ensureGlobeLoop();},
 view1:()=>zoom((state.dataset==='europe'?20000:2)/camera.scale),view100:()=>zoom((state.dataset==='europe'?200:0.02)/camera.scale),view10000:()=>zoom((state.dataset==='europe'?2:0.0002)/camera.scale),
 alpineDetail:()=>locate('alps',1168854.6533,5860839.8299,12),corsicaDetail:()=>locate('corsica',1024139.315,5071529.877,15),fractalCoastDetail:()=>locate('corsica',1026314.315,5073509.877,.8647),rhineView:()=>locate('europe',859000,6175000,35),
 deLuExperiment:enterExperiment,europeBoundaryOverview:async()=>{await enterEuropeLibrary();reset();},resegment:repartition,
 clearResegment:()=>{},
 gpuCheck:async()=>{text.gpuCheckResult='请通过 Verify.ps1 运行核心核验';return;},
 lineCheck:async()=>{try{text.lineCheckResult='正在验证…';text.lineCheckResult=await lineFields.verify(camera,state);}catch(e){text.lineCheckResult=e.message;throw e;}},
 frontEnter:enterFrontline,
 frontDeclareWar:async()=>{
  if(!combatLayer.coalitionReady)throw Error('请先在地图右键选择红方与蓝方国家，再在外交系统点击开战');
  if(shared?.active)shared.leave();
  if(frontline.scene?.peacetime){
   frontline.pause();
   const red=[...combatLayer.redSelection],blue=[...combatLayer.blueSelection];
   await arbitration.setAlliance({red,blue,declaration:'red',mapMarker:true});
   playback.recordLiveCamera({mode:'auto',time:Number((frontline.time+0.05).toFixed(2))});
   if(playback.plan)playback.plan.script.transitions=(frontline.scene?.transitions??[]).map(t=>({...t}));
   if(!frontline.scene?.settlement&&frontline.time>=frontline.scene.scenario.duration)frontline.openEnded=true;
   frontline.play();
   combatLayer.syncPlayback(true);
   combatLayer.update();
   draw();
   return;
  }
  await combatLayer.startCoalition();
  combatLayer.update();
  draw();
 },
 frontRecord:()=>combatLayer.toggleRecording(),
 frontPlay:async()=>{
  if(!frontline.scene)throw Error('请先点击「开始录制」进入战前时间轴，或在「外交系统」开战');
  if(frontline.playing)frontline.pause();
  else{
   if(!frontline.scene?.settlement&&frontline.time>=frontline.scene.scenario.duration)frontline.openEnded=true;
   frontline.play();
  }
  combatLayer.syncPlayback(frontline.playing);
  combatLayer.update();
  draw();
 },
 frontReset:async()=>{frontline.pause();combatLayer.syncPlayback(false);if(playback.plan){await playback.loadBattleScriptLive(playback.plan.script,false);}else{frontline.seek(0);}combatLayer.update();draw();},frontFocus:focusFrontline,
 frontOverview:()=>{
  if(frontline?.active&&frontline.scene)return focusFrontline(true);
  if(isGlobeActive())actions.viewGlobe();
  else{
   Object.assign(camera,{x:0,y:0,scale:Math.max(MERCATOR_WORLD_WIDTH/state.width,MERCATOR_WORLD_WIDTH/state.height)*1.03});
   state.detailFocus=undefined;syncCameraToGlobe();changed();
  }
 },
 frontLeave:async()=>{cancelBattleOpening();playback?.clear();clearHighlightState();combatLayer.end();combatLayer.show(false);state.combatPair=null;if(frontline){frontline.pause();frontline.active=false;}state.combatActive=false;state.combatVisible=false;restoreFrontDynamics();restoreFrontLayer();changed();await saveSettings('combatVisible');},
 frontSave:()=>{if(!frontline.scene)throw Error('请先载入交战场景');const blob=new Blob([JSON.stringify(frontline.scene.settlement?playback.buildLiveBattleScript():frontline.scene.scenario,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='nomos-combat-instructions.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);},
 frontSaveScript:()=>{const bs=playback.buildLiveBattleScript();if(!bs)throw Error('请先载入交战场景');const blob=new Blob([battleCode.formatBattleScript(bs)],{type:'text/plain;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='nomos-battle.nomos';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);},
 newSeed:()=>setSeed((state.seed+1)>>>0)
};
const numericSettings:Partial<Record<keyof ViewerSettings,[number,number]>>={displayQuality:[.5,2.5],bendStrength:[0,4],fractalIntensity:[0,2],sourceStrength:[0,1],phaseShift:[-.5,.5],globePitch:[0,62],sunLon:[-180,180],seed:[0,4294967295],landscapeSeed:[0,4294967295],detail:[-2,2],regionYear:[0,2000],boundaryYear:[1500,2100],boundaryScale:[300,10000],frontSpeed:[.5,2],frontFieldStrength:[0,2.5],frontTemperature:[0,5],frontTemperatureMin:[0,5],frontSurgeKm:[0,101]};
const enumSettings={dataset:['europe','procedural'],projection:['globe','flat'],globeLighting:['studio','solar'],layer:['background','height','landscape','economy','boundary','frontfield'],frontLayer:['control','evidence','river','divide','city','mobility','speed'],frontGlowStyle:['1','2','3','4','5'],situationBoxStyle:['1','2','3','4']};
const booleanSettings=['borders','regionTimeline','waterOverlay','cities','heightOverlay','landscapeOverlay','economyOverlay','boundaryOverlay','frontfieldOverlay','trafficOverlay','eventOverlay','combatVisible','arrows','contourDetail','grid','roi','globeAtmosphere',...TERRAIN_DETAIL_KEYS];
function saveSettings(...keys:(keyof ViewerSettings)[]){
 const values=snapshot().settings;
 return saveViewerPreferences(Object.fromEntries(keys.filter(key=>(PERSISTED_VIEWER_KEYS as readonly string[]).includes(key)).map(key=>[key,values[key]])));
}
function preferredFrontDynamics(){
 const {fieldStrength=1,temperature=1,temperatureMin=0,surgeKm=101}=viewerSettingsToBattleDynamics(savedViewerSettings);
 return {fieldStrength,temperature,temperatureMin:Math.min(temperature,temperatureMin),surgeKm};
}
function restoreFrontDynamics(){
 if(!frontline)return;
 const {fieldStrength,temperature,temperatureMin,surgeKm}=preferredFrontDynamics();
 frontline.setFieldStrength(fieldStrength);
 frontline.setTemperature(temperature,temperatureMin,surgeKm);
}
function restoreFrontLayer(generic=false){
 if(!frontline)return;
 const layer=savedViewerSettings.frontLayer;
 frontline.layer=typeof layer==='string'&&enumSettings.frontLayer.includes(layer)&&
  !(generic&&['river','divide','city'].includes(layer))?layer:'control';
}
function loadSettings(){
 if(renderMode)return;
 const saved=savedViewerSettings,target=state as Record<string,any>;
 for(const k of PERSISTED_VIEWER_KEYS){
  const v=saved[k];
  if(k==='regionTimeline'||k==='regionYear'||k==='frontSpeed'||k==='frontLayer'||(FRONT_DYNAMICS_KEYS as readonly string[]).includes(k))continue;
  if(k in numericSettings&&typeof v==='number'&&Number.isFinite(v)){const [mn,mx]=numericSettings[k]!;if(v>=mn&&v<=mx)target[k]=v;}
  else if(k in enumSettings&&(enumSettings[k] as string[]).includes(String(v))){target[k]=v;}
  else if(booleanSettings.includes(k)&&typeof v==='boolean'){target[k]=v;}
 }
 Object.assign(state,viewerHistoricalSettings(saved));
 if(!gpu)state.projection='flat';
 state.waterOverlay=waterOverlaySetting(saved.layer,saved)??state.waterOverlay;
 state.economyOverlay=economyOverlaySetting(saved.layer,saved)??state.economyOverlay;
 state.boundaryOverlay=typeof saved.boundaryOverlay==='boolean'?saved.boundaryOverlay:saved.layer==='boundary';
 state.frontfieldOverlay=typeof saved.frontfieldOverlay==='boolean'?saved.frontfieldOverlay:saved.layer==='frontfield';
 if(state.layer==='height'||state.layer==='landscape'){
  state[state.layer==='height'?'heightOverlay':'landscapeOverlay']=true;
 }
 state.layer='background';
 if(!frontline)return;
 if(typeof saved.frontSpeed==='number'&&saved.frontSpeed>=.5&&saved.frontSpeed<=2)frontline.speed=saved.frontSpeed;
 restoreFrontDynamics();
 restoreFrontLayer();
}
function idleFrontSettings(){
 const {fieldStrength,temperature,temperatureMin,surgeKm}=preferredFrontDynamics();
 return {speed:Number(savedViewerSettings.frontSpeed??1),layer:String(savedViewerSettings.frontLayer??'control'),fieldStrength,temperature,temperatureMin,surgeKm,time:0};
}
let shared:ReturnType<typeof connectLiveMap>|undefined;
loadSettings();
let battleOpening:Promise<void>|undefined;
let battleModeRevision=0;
function cancelBattleOpening(){
 if(!battleOpening)return;
 ++battleModeRevision;
 battleOpening=undefined;
 combatLayer.setModePreparing(false);
}

function openBattleMode(){
 if(state.combatVisible)return Promise.resolve();
 if(battleOpening)return battleOpening;
 const revision=++battleModeRevision;
 combatLayer.setModePreparing(true);
 combatLayer.show(true);
 const loadCurrentCountries=async()=>{
  await historicalReady;
  while(revision===battleModeRevision){
   const seek=historicalSeek;
   await seek.catch(()=>{});
   if(revision!==battleModeRevision)return;
   if(seek!==historicalSeek)continue;
   const year=historicalMapYear();
   try{await combatLayer.loadDataset(year);}
   catch(error){if(seek===historicalSeek)throw error;}
   if(seek===historicalSeek&&combatLayer.data&&combatLayer.historicalYear===year)return;
  }
 };
 battleOpening=(async()=>{
  try{
   await Promise.all([ensureBattle(),loadCurrentCountries()]);
   if(revision!==battleModeRevision)return;
   state.combatVisible=true;
   changed();
  }catch(error){
   if(revision!==battleModeRevision)return;
   combatLayer.show(false);
   throw error;
  }finally{
   if(revision===battleModeRevision){
    battleOpening=undefined;
    combatLayer.setModePreparing(false);
   }
  }
  if(revision===battleModeRevision)await saveSettings('combatVisible');
 })();
 return battleOpening;
}

async function execute(command:PanelCommand){
 const terrainDetail=command?.kind==='setting'&&TERRAIN_DETAIL_KEYS.some(key=>key===command.key);
 const commitOverlaySettings=saveSettings;
 if(command.kind==='setting'&&command.key==='projection'||command.kind==='action'&&['frontFocus','viewGlobe','viewEurope','alignNorth'].includes(command.name))liveEventCamera?.cancel();
 if(command?.kind==='import'||command?.kind==='seek'||command?.kind==='situation'||
    command?.kind==='action'&&command.name.startsWith('front')||
    command?.kind==='setting'&&command.key.startsWith('front')&&command.key!=='frontfieldOverlay'){
  await ensureBattle();
 }
 if(shared?.active){
  if(command.kind==='action'&&command.name==='frontLeave'){shared.leave();return;}
  if(command.kind==='action'&&command.name==='frontReset'){await shared.edit('rewind',{time:0});return;}
  if(command.kind==='action'&&command.name==='frontPlay'){await shared.edit(shared.advancing?'pause':'play');return;}
  if(command.kind==='seek'){await shared.seek(command.time);return;}
  if(command.kind==='situation'){await shared.edit('situation',command);return;}
  if(command.kind==='setting'&&(FRONT_DYNAMICS_KEYS as readonly string[]).includes(command.key)){
   const {key,value}=command;
   const [min,max]=numericSettings[key]!;
   if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)throw Error('参数超出有效范围');
   if(key==='frontSurgeKm'){
    await shared.edit('dynamics',{surgeKm:value});
    await saveViewerPreferences({frontSurgeKm:value});
   }else if(key==='frontFieldStrength'){
    await shared.edit('dynamics',{fieldStrength:value});
    await saveViewerPreferences({frontFieldStrength:value});
   }else{
    const temperature=key==='frontTemperature'?value:frontline.temperature;
    const temperatureMin=Math.min(temperature,key==='frontTemperatureMin'?value:frontline.temperatureMin??frontline.temperature);
    await shared.edit('dynamics',{temperature,temperatureMin});
    await saveViewerPreferences({frontTemperature:temperature,frontTemperatureMin:temperatureMin});
   }
   return;
  }
  if(command.kind==='import'||command.kind==='action'&&['frontEnter','deLuExperiment','europeBoundaryOverview'].includes(command.name)||command.kind==='setting'&&['dataset','combatVisible'].includes(command.key))shared.leave();
 }

 if(!command||typeof command!=='object')throw Error('无效命令');
 if(frontline?.scene?.settlement&&command.kind==='situation')throw Error('已确认停战');
 if(frontline?.frozen&&(command.kind==='setting'&&['dataset','combatVisible','frontFieldStrength','frontTemperature','frontTemperatureMin','frontSurgeKm'].includes(command.key)||command.kind==='seek'||command.kind==='import'||command.kind==='situation'||command.kind==='action'&&['frontReset','frontPlay','frontLeave'].includes(command.name)))throw Error('请先确认或取消仲裁');
 if(command.kind==='exportView'){if(frontline?.scene?.generic)throw Error('此交战请使用右下角结束录制保存视频。');return exportView();}
 if(command.kind==='action'){if(!VIEWER_ACTIONS.includes(command.name))throw Error('未知地图操作');await actions[command.name]();return;}
 if(command.kind==='seek'||command.kind==='import'||command.kind==='situation'){
  return playback.execute(command);
 }
 if(command.kind!=='setting')throw Error('未知命令');const {key,value}=command;
 if(key in numericSettings){const [min,max]=numericSettings[key]!;if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max||(['seed','landscapeSeed','boundaryYear','regionYear'].includes(key)&&!Number.isInteger(value)))throw Error('参数超出有效范围');}
 else if(key in enumSettings){if(!(enumSettings[key] as string[]).includes(String(value)))throw Error('未知参数值');}
 else if(!booleanSettings.includes(key)||typeof value!=='boolean')throw Error('未知地图参数');
 if(terrainDetail){
  if(state.dataset!=='europe'||!gpu)throw Error('地形细节需要真实地图和 WebGL2');
  Object.assign(state,{[key]:value});
  draw();
  await saveSettings(key);
  return;
 }
 if(command.key==='regionTimeline'||command.key==='regionYear'){
  return seekMapYear(command.key,command.value,command.key==='regionYear'&&command.playback);
 }
 if(key==='economyOverlay'||key==='layer'&&value==='economy'){
  if(state.dataset!=='europe'||!gpu)throw Error('经济场需要真实地图和 WebGL2');
  if(key==='layer')state.layer='background';
  state.economyOverlay=key==='layer'||value===true;
  changed();await commitOverlaySettings('economyOverlay');return;
 }
 if(key==='boundaryOverlay'){
  if(state.dataset!=='europe'||!gpu)throw Error('边界可能场需要真实地图和 WebGL2');
  state.boundaryOverlay=value;
  changed();await commitOverlaySettings(key);return;
 }
 if(key==='heightOverlay'||key==='landscapeOverlay'){
  if(state.dataset!=='europe'||!gpu)throw Error('此图层需要真实地图和 WebGL2');
  state[key]=value as boolean;
  if(key==='heightOverlay')changed();else draw();
  await commitOverlaySettings(key);
  return;
 }
 if(state.dataset!=='europe'&&['borders','regionTimeline','regionYear','waterOverlay','cities','combatVisible','contourDetail','bendStrength','fractalIntensity','sourceStrength','frontGlowStyle','situationBoxStyle','displayQuality','boundaryYear','boundaryScale','projection','globeLighting','globeAtmosphere','globePitch','sunLon'].includes(key))throw Error('此参数需要欧洲地图');
 if(key==='waterOverlay'){
  if(!hasWebglLines)throw Error('水系场需要 WebGL2');
  if(value)await lineFields.loadWater();
  state.waterOverlay=value;
  draw();
  await commitOverlaySettings(key);
  void lineFields.refresh(camera,state).catch(e=>{if(e.name!=='AbortError')lineStatus(e.message);});
  return;
 }
 if(!gpu&&['contourDetail','bendStrength','fractalIntensity','sourceStrength','frontGlowStyle','situationBoxStyle','projection','globeLighting','globeAtmosphere','globePitch','sunLon'].includes(key))throw Error('此参数需要WebGL2');
 if(key==='dataset'){cancelBattleOpening();playback?.clear();clearHighlightState();combatLayer.end();combatLayer.show(false);state.combatPair=null;if(frontline){frontline.pause();frontline.active=false;}state.combatVisible=false;state.combatActive=false;state.dataset=value;if(state.layer==='boundary')selectLayer('background');updateDataset();phaseProbe=null;reset();return;}
 if(key==='projection'){globe.stopMotion();if(value==='globe')syncCameraToGlobe();else syncGlobeToCamera();state.projection=value;changed();await saveSettings(key);return;}
 if(key==='globePitch'){globe.stopMotion();globe.pitch=clamp(Number(value),0,62)*DEG;state.globePitch=Math.round(globe.pitch*RAD);draw();return;}
 if(key==='globeLighting'||key==='globeAtmosphere'||key==='sunLon'){Object.assign(state,{[key]:value});draw();await saveSettings(key);return;}
 if(key==='frontfieldOverlay'){if(value&&!gpu)throw Error('战线场需要WebGL2');state.frontfieldOverlay=!!value;changed();await commitOverlaySettings(key);return;}
 if(key==='trafficOverlay'){
  if(value&&(state.dataset!=='europe'||!hasWebglLines))throw Error('交通场需要地图数据和 WebGL2');
  if(value&&!await currentTrafficRevision())throw Error('交通场数据正在准备或尚未生成');
  state.trafficOverlay=value;changed();await commitOverlaySettings(key);return;
 }
 if(key==='layer'){if(value==='frontfield'){if(!gpu)throw Error('战线场需要WebGL2');state.frontfieldOverlay=true;selectLayer('background');changed();await saveSettings('frontfieldOverlay');return;}if(value==='boundary')await enterEuropeLibrary();else{selectLayer('background');changed();await saveSettings(key);}return;}
 if(key==='frontSpeed'){
  if(frontline.remote&&shared?.active)await shared.setRate(Number(value));
  frontline.speed=Number(value);await saveViewerPreferences({frontSpeed:frontline.speed});return;
 }
 if(key==='frontSurgeKm'){frontline.setTemperature(frontline.temperature,frontline.temperatureMin,value);playback.recordLiveDynamicChange({surgeKm:value});draw();await saveSettings(key);return;}
 if(key==='frontFieldStrength'){frontline.setFieldStrength(value);playback.recordLiveDynamicChange({fieldStrength:value});draw();await saveSettings(key);return;}
 if(key==='frontTemperatureMin'){
  frontline.setTemperature(frontline.temperature,value);
  playback.recordLiveDynamicChange({temperatureMin:frontline.temperatureMin});
  draw();await saveSettings('frontTemperature','frontTemperatureMin');return;
 }
 if(key==='frontTemperature'){
  frontline.setTemperature(value,frontline.temperatureMin??frontline.temperature);
  playback.recordLiveDynamicChange({temperature:value,temperatureMin:frontline.temperatureMin});draw();await saveSettings('frontTemperature','frontTemperatureMin');return;
 }
 if(key==='frontLayer'){if(frontline.scene?.generic&&['river','divide','city'].includes(value as string))throw Error('通用交战尚未接入此证据图层');frontline.layer=value;draw();await saveSettings(key);return;}
 if(key==='frontGlowStyle'){state.frontGlowStyle=String(value) as ViewerSettings['frontGlowStyle'];draw();await saveSettings(key);return;}
 if(key==='situationBoxStyle'){state.situationBoxStyle=String(value) as ViewerSettings['situationBoxStyle'];draw();await saveSettings(key);return;}
 if(key==='combatVisible'){
  if(value)return openBattleMode();
  cancelBattleOpening();playback?.clear();clearHighlightState();combatLayer.end();
  if(frontline){frontline.pause();frontline.active=false;}
  state.combatActive=false;state.combatPair=null;state.combatVisible=false;
  restoreFrontDynamics();restoreFrontLayer();combatLayer.show(false);changed();await saveSettings(key);return;
 }
 if(key==='seed'){setSeed(value as number);return;}
 if(['landscapeSeed','detail'].includes(key)&&state.dataset==='europe')throw Error('此参数仅用于程序化试验地图');
 Object.assign(state,{[key]:value});
 if(key==='borders'&&!value)void lineFields.prepareBorderFrame(camera,state,null);
 if(key==='displayQuality')resizeBuffers();
 if(key==='cities'&&value)void historicalReady.then(()=>historicalSeek.catch(()=>{})).then(()=>loadMapCities());
 if(['bendStrength','fractalIntensity','sourceStrength','boundaryYear','boundaryScale'].includes(key))inputController.bumpProbeRevision();
 changed();
 await commitOverlaySettings(key);
}
function snapshot():ViewerSnapshot{
 const front=frontline??idleFrontSettings();
 const settings={dataset:state.dataset,layer:state.layer,projection:state.projection,globeLighting:state.globeLighting,...Object.fromEntries([...booleanSettings,...Object.keys(numericSettings).filter(k=>k!=='frontSpeed'&&k!=='frontFieldStrength'&&k!=='frontTemperature'&&k!=='frontTemperatureMin'&&k!=='frontSurgeKm')].map(k=>[k,state[k]])),frontSpeed:frontline?.remote&&shared?.active?shared.rate:front.speed,frontFieldStrength:front.fieldStrength,frontTemperature:front.temperature,frontTemperatureMin:front.temperatureMin??front.temperature,frontSurgeKm:front.surgeKm??101,frontLayer:front.layer,frontGlowStyle:String(state.frontGlowStyle??'3'),situationBoxStyle:String(state.situationBoxStyle??'1')} as ViewerSettings;
 settings.regionFill=state.combatVisible;
 return {experiment:state.combatActive||state.combatVisible?'combat':'none',settings,camera:{...camera},text:{...text,status:$('status').textContent,error:$('error').textContent,frontError:frontline?.error||''},gpu:!!gpu,waterOverlayAvailable:hasWebglLines,historicalRegions:historicalRegionsCatalog,cameraInteracting:mapCameraInteracting(),experimentActive:false,busy:frontStarting,
  combat:{active:!!state.combatActive,loaded:!!frontline?.scene,showcase:!!frontline?.scene?.showcase&&state.combatVisible,playing:frontline?.remote&&shared?.active?shared.advancing:!!frontline?.playing,time:front.time,duration:frontline?.scene?.scenario.duration??300,title:frontline?.scene?.title,participants:state.combatPair||frontline?.scene?.participants},phaseProbe,partition};
}
const cityAtScreen=(px:number,py:number)=>{
 const wPt=world(px,py);
 return cities.historicalYear===historicalMapYear()?cities.cityAt(wPt.x,wPt.y):undefined;
};
canvas.addEventListener('pointerdown',e=>{
 const mode=combatLayer.toolMode;
 if(!state.combatActive||e.altKey)return;
 if(mode==='single'&&e.button===2){e.stopImmediatePropagation();return;}
 if((mode==='spearhead'&&e.button===0)||(mode==='fortify'&&(e.button===0||e.button===2))){
  const r=canvas.getBoundingClientRect(),p=world(e.clientX-r.left,e.clientY-r.top);
  if(p.hit!==false){
   arrows?.start(p,mode);
   e.stopImmediatePropagation();
   canvas.setPointerCapture(e.pointerId);
  }
 }
},{capture:true});
canvas.addEventListener('contextmenu',e=>{
 if(combatLayer.toolMode!=='single'||!state.combatActive||e.altKey)return;
 e.preventDefault();
 arrows?.selectColor(e.clientX,e.clientY);
});
canvas.addEventListener('pointermove',e=>{
 if(arrows?.stroke){
  const r=canvas.getBoundingClientRect(),p=world(e.clientX-r.left,e.clientY-r.top);
  if(p.hit!==false)arrows.move(p);
  e.stopImmediatePropagation();
  return;
 }
 if(combatLayer.pickingCity){
  const r=canvas.getBoundingClientRect(),city=cityAtScreen(e.clientX-r.left,e.clientY-r.top);
  canvas.title=city?.name??'';
 }else if(canvas.title)canvas.removeAttribute('title');
},{capture:true});
canvas.addEventListener('pointerup',e=>{
 if(arrows?.stroke){
  e.stopImmediatePropagation();
  void arrows.finish(camera,state);
 }
},{capture:true});
canvas.addEventListener('pointercancel',()=>{if(arrows?.stroke)arrows.cancel();});
window.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&combatLayer.pickingCity){combatLayer.pickingCity=false;combatLayer.update();draw();}
 if(e.key==='Escape'&&combatLayer.arrowMode){combatLayer.arrowMode=false;arrows?.cancel();combatLayer.update();}
});
const inputController = installInputController({
  canvas, viewport, camera, state, globe,
  getGpu: () => gpu,
  isGlobeActive,
  syncGlobeToCamera,
  ensureGlobeLoop,
  clearGlobeLastTick: () => { globeLastTick = null; },
  world,
  zoom,
  reset,
  changed,
  draw,
  scheduleRenderAfterDrag: () => {
    draw();
    if (globeLastTick === null) {
      clearTimeout(renderTimer);
      renderTimer = setTimeout(render, 40);
    }
  },
  toggleProjection: () => { void execute({ kind: 'setting', key: 'projection', value: state.projection === 'globe' ? 'flat' : 'globe' }); },
  alignNorth: () => actions.alignNorth(),
  onProbe: p => {
    if (p.space) { text.probeX = '太空'; text.probeY = '—'; return; }
    if (p.lon !== undefined && p.lat !== undefined) {
      const latD = p.lat * RAD, lonD = p.lon * RAD;
      text.probeX = `${Math.abs(lonD).toFixed(4)}°${lonD >= 0 ? 'E' : 'W'} (${p.x.toFixed(0)})`;
      text.probeY = `${Math.abs(latD).toFixed(4)}°${latD >= 0 ? 'N' : 'S'} (${p.y.toFixed(0)})`;
    } else {
      text.probeX = p.x.toFixed(2);
      text.probeY = p.y.toFixed(2);
    }
    text.probeH = p.heightMetres == null ? '—' : p.heightMetres.toFixed(2) + ' m';
    text.probeM = p.landscape == null ? '—' : p.landscape.toFixed(6);
    text.probeE = p.economy == null ? '—' : p.economy.toFixed(6);
    phaseProbe = null;
  },
  onClick: ({ x, y, button }) => {
    if (button === 0 && state.combatActive && combatLayer.toolMode === 'single') {
      void arrows?.drawTo({ x, y }, state);
    } else if (button === 0 && state.combatActive && (combatLayer.toolMode === 'pincer' || combatLayer.toolMode === 'front')) {
      void arrows?.pickPoint(combatLayer.toolMode, { x, y }, state);
    } else if (button === 0 && combatLayer.pickingCity) {
      void combatLayer.pickCity(cities.historicalYear === historicalMapYear() ? cities.cityAt(x, y) : undefined);
    }
  },
  onContextMenu: ({ x, y, clientX, clientY }) => {
    if (combatLayer.claimEditor?.active) {
      void combatLayer.claimEditor.open([x, y], clientX, clientY);
    } else if (combatLayer.diplomacy?.acceptsRightClick) {
      const id = combatLayer.countryAt({ x, y }, camera, state);
      if (id) combatLayer.diplomacy.open(id, clientX, clientY);
    }
  },
});
new ResizeObserver(()=>{const r=viewport.getBoundingClientRect();if(r.width<1||r.height<1)return;const firstSize=state.width===1;state.width=r.width;state.height=r.height;if(firstSize&&gisBounds&&state.dataset==='europe')reset();resizeBuffers();clearTimeout(resizeTimer);draw();resizeTimer=setTimeout(render,100);}).observe(viewport);
document.addEventListener('visibilitychange', () => {
 if (document.hidden) solarGaze.reset();
 else draw();
});
if(!renderMode&&state.cities&&!isHistoricalActive())void cities.load();
if(new URLSearchParams(location.search).get('demo')==='frontline')void datasetsReady.then(enterFrontline).catch(e=>{$('error').textContent=e.message;});
const markerDemo:{
 active:boolean;
 ready:boolean;
 duration:number;
 playing:boolean;
 time:number;
 speed:number;
 lastTick:number|null;
 events:ReturnType<BattleCode['createMarkerShowcaseEvents']>;
 follow?:{timeline:InstanceType<BattleCode['EventCameraTimeline']>;base:Camera};
 syncUi?:()=>void;
}={
 active:false,
 ready:false,
 duration:0,
 playing:true,
 time:0,
 speed:1,
 lastTick:null,
 events:[]
};
const eventCameraDemo=searchParams.get('demo')==='event-camera';
if(!renderMode&&(searchParams.get('demo')==='markers'||eventCameraDemo)){
 await ensureBattle();
 const route=eventCameraDemo?battleCode.createEventCameraDemo():undefined;
 markerDemo.duration=route?.duration??battleCode.MARKER_SHOWCASE_DURATION;
 const initT=Number(searchParams.get('t'));
 const initPaused=searchParams.get('paused')==='1';
 markerDemo.active=true;
 markerDemo.time=Number.isFinite(initT)?((initT%markerDemo.duration)+markerDemo.duration)%markerDemo.duration:0;
 markerDemo.playing=!initPaused;
 markerDemo.events=route?.events??battleCode.createMarkerShowcaseEvents();

 const bar=document.createElement('div');
 bar.id='markerDemoBar';
 bar.style.cssText='position:fixed;bottom:18px;left:50%;transform:translateX(-50%);z-index:40;display:flex;align-items:center;gap:10px;padding:8px 14px;background:rgba(244,239,228,0.95);border:1.5px solid rgba(30,36,33,0.9);box-shadow:0 6px 20px rgba(14,18,16,0.28);border-radius:3px;font-family:Georgia,"Noto Serif SC","Source Han Serif SC",serif;color:#1e2421;font-size:13px;';
 const btnStyle='padding:4px 10px;border:1px solid #8c6b32;background:#f8f4ea;color:#1e2421;font:inherit;font-weight:700;cursor:pointer;border-radius:2px;';
 const playBtn=document.createElement('button');
 playBtn.type='button';
 playBtn.style.cssText=btnStyle;
 const slider=document.createElement('input');
 slider.type='range';
 slider.min='0';
 slider.max=String(markerDemo.duration);
 slider.step='0.05';
 slider.setAttribute('aria-label','演示时间（秒）');
 slider.style.cssText='width:220px;accent-color:#8c6b32;cursor:pointer;';
 const timeEl=document.createElement('span');
 timeEl.style.cssText='min-width:62px;text-align:right;font-variant-numeric:tabular-nums;font-weight:700;color:#5e4315;';
 const speedBtn=document.createElement('button');
 speedBtn.type='button';
 speedBtn.style.cssText=btnStyle;
 const replayBtn=document.createElement('button');
 replayBtn.type='button';
 replayBtn.textContent='重播';
 replayBtn.style.cssText=btnStyle;

 const syncUi=()=>{
  playBtn.textContent=markerDemo.playing?'暂停':'播放';
  slider.value=markerDemo.time.toFixed(2);
  timeEl.textContent=`T+${markerDemo.time.toFixed(1)}s`;
  speedBtn.textContent=`${markerDemo.speed}×`;
 };
 markerDemo.syncUi=syncUi;
 playBtn.onclick=()=>{
  markerDemo.playing=!markerDemo.playing;
  markerDemo.lastTick=null;
  syncUi();
  draw();
 };
 slider.oninput=()=>{
  markerDemo.time=Number(slider.value)||0;
  markerDemo.lastTick=null;
  syncUi();
  draw();
 };
 speedBtn.onclick=()=>{
  const speeds=[0.5,1,2];
  markerDemo.speed=speeds[(speeds.indexOf(markerDemo.speed)+1)%speeds.length];
  syncUi();
 };
 replayBtn.onclick=()=>{
  markerDemo.playing=true;
  markerDemo.time=0;
  markerDemo.lastTick=null;
  syncUi();
  draw();
 };
 bar.append(playBtn,slider,timeEl,speedBtn,replayBtn);
 document.body.append(bar);
 syncUi();

 void datasetsReady.then(()=>{
  globe.stopMotion();
  const demoScale=Math.max(3200000/Math.max(640,state.width),2450000/Math.max(480,state.height));
  Object.assign(state,{dataset:'europe',cities:true});
  if(route){
   Object.assign(globe,{pitch:0,bearing:0});
   const base={x:route.start[0],y:route.start[1],scale:900000/Math.max(360,Math.min(state.width,state.height))};
   markerDemo.follow={timeline:new battleCode.EventCameraTimeline(),base};
   Object.assign(camera,base);
   syncCameraToGlobe();
  }else{
   Object.assign(globe,{lon:10.5*DEG,lat:48.2*DEG,pitch:0,bearing:0,scale:clamp(demoScale,800,6000)});
   if(isGlobeActive())syncGlobeToCamera();
   else{camera.x=1162000;camera.y=6020000;camera.scale=clamp(demoScale,800,6000);syncCameraToGlobe();}
  }
  markerDemo.ready=true;
  changed();
  draw();
 }).catch(e=>{$('error').textContent=e.message;});
}
if (!renderMode && new URLSearchParams(location.search).get('demo') === 'solar') {
 void datasetsReady.then(() => {
  if (!gpu) throw Error('太阳光学预览需要 WebGL2');
  globe.stopMotion();
  Object.assign(state, {dataset:'europe', projection:'globe', globeLighting:'solar', globeAtmosphere:true, sunLon:-149});
  Object.assign(globe, {lon:37*DEG, lat:-5.9*DEG, pitch:0, bearing:0, scale:28000*1080/Math.max(1,state.height)});
  syncGlobeToCamera();
  solarGaze.reset();
  changed();
 }).catch(e => { $('error').textContent = e.message; });
}


function wireSharedBattle(){
 if(!shared||!frontline)return;
 frontline.remoteOrders=async items=>{
  const orders=items.map(item=>{
   const {from,to,point,target,...rest}=item;
   const xy=(p:{x:number;y:number}|undefined)=>p&&[p.x,p.y];
   return {...rest,kind:item.kind??'attack',from:xy(from),to:xy(to),point:xy(point),target:xy(target)};
  });
  await shared!.edit('orders',{items:orders});return [];
 };
 arbitration.remote=(action,args)=>shared!.edit(action,args).then(r=>r.value);
}
async function ensureBattle(){
 const api=await viewerModes.open('battle');
 window.nomosRender=api;
 return api;
}
async function mountBattle(host:VideoHost){
 const module=recordingBattle??await loadBattleModule();
 module.bindBattleMap(host.map);
 battleCode=module;
 if(!renderMode)liveEventCamera=new module.LiveEventCamera((id,time)=>{
  const clock=frontline?.scene?frontline.clockAt(time):undefined;
  const scene=frontline?.epochPlans?.[clock?.epochIndex??0]?.scene??frontline?.scene;
  return module.declarationOutline(combatLayer.data,id,clock?.cumulativeBorders,scene?.political.countries);
 });
 frontline??=new module.NomosFrontline(draw,renderMode);
 frontline.integrated=true;
 frontline.sharedFractalModel=state.fractalModel;
 arrows=new module.CombatArrows(frontline,draw,message=>{combatLayer.error=message;combatLayer.update();});
 frontline.speed=Number(savedViewerSettings.frontSpeed??1);
 if(!renderMode){restoreFrontDynamics();restoreFrontLayer();}
 playback=module.createBattlePlayback({preferredSurgeKm:()=>viewerSettingsToBattleDynamics(savedViewerSettings).surgeKm,frontline,arrows,cities,combatLayer,state,sharedMapReady,draw,text,applyCameraPose,clearHighlightState,focusFrontline,restoreFrontLayer,selectLayer,updateDataset,updateLabels,viewSettings,combatRegionCodes,bridge:()=>recordBridge});
 frontline.onEpochChanged=clock=>{
  const hasSides=clock.activeFactions.red.length>0&&clock.activeFactions.blue.length>0;
  state.combatBounds=frontline.scene.bounds;
  state.combatCountries=hasSides?[...clock.activeFactions.red,...clock.activeFactions.blue]:undefined;
  state.combatPair=hasSides?[clock.activeFactions.red[0]||clock.activeFactions.blue[0]||'Austria',clock.activeFactions.blue[0]||clock.activeFactions.red[0]||'Austria']:[];
  state.combatActive=hasSides&&!frontline.scene?.showcase;
  frontline.active=state.combatActive;
  combatLayer.active=state.combatActive;
  combatLayer.selected=clock.activeFactions.red[0]||'';
  combatLayer.opponent=clock.activeFactions.blue[0]||'';
 };
 if(!renderMode)frontline.onPlaybackTick=()=>{
  if(playback.plan&&!frontline.clockAt().activeTransition)void playback.advanceLiveScriptTo(frontline.time);
  if(frontline.active||frontline.scene?.transitions?.length)frontline.updateColors();
 };
 arbitration=new battleCode.Arbitration(
  frontline,
  ids=>battleCode.buildCodeMap(combatLayer.data,ids),
  ()=>playback.buildLiveBattleScript(),
  s=>{if(playback.plan){playback.plan.script.settlement=s;playback.plan.script.meta.duration=battleCode.settlementEnd(s);}},
  ()=>{
   return playback.syncLiveEpochPlans().then(()=>{
    if(playback.plan){
     if(!frontline.scene?.settlement)delete playback.plan.script.settlement;
     playback.plan.script.transitions=(frontline.scene?.transitions??[]).map(t=>({...t}));
    }
    draw();
   });
  },
  t=>frontline.clockAt(t).cumulativeBorders,
  id=>battleCode.resolveCountryAnchorInAssets(combatLayer.data,cities.data?.cities||[],id,frontline.clockAt(frontline.time).cumulativeBorders),
  (id,code)=>combatLayer.data?.countries?.find((country:{id:string})=>country.id===(combatLayer.data?.countryCodes?.[code]??id))?.components?.map((component:{bounds:Bounds})=>component.bounds),
  id=>{
   const data=combatLayer.data;
   if(!data)return;
   const alias=data.aliases&&Object.hasOwn(data.aliases,id)?data.aliases[id]:undefined;
   const iso=data.countryCodes&&Object.hasOwn(data.countryCodes,id)?data.countryCodes[id]:undefined;
   return combatLayer.get(alias??iso??id)?.id;
  },
  ()=>[...(cities.data?.cities||[]),...(cities.minorData||[])]
 );
 combatLayer.diplomacy=new battleCode.MapDiplomacy(combatLayer,arbitration,()=>frontline.clockAt(frontline.time),()=>draw(),()=>{
  if(shared?.active){void shared.edit('play').catch(e=>{combatLayer.error=e.message;combatLayer.update();});}
  else frontline.play();
 });
 if(!renderMode)combatLayer.claimEditor=battleCode.arbitrationPanel(combatLayer.diplomacyPage,arbitration,callback=>{
  const hit=(event:PointerEvent)=>{if(event.button!==0)return;event.preventDefault();event.stopImmediatePropagation();const r=viewport.getBoundingClientRect();const p=world(event.clientX-r.left,event.clientY-r.top);if(p.hit)callback([p.x,p.y]);};
  viewport.addEventListener('pointerdown',hit,{capture:true,once:true});
 },()=>combatLayer.activateTab(3),()=>{
  if(shared?.active)void shared.edit('play').catch(e=>{combatLayer.error=e.message;combatLayer.update();});
  else frontline.play();
 },draw);
 recordBridge = battleCode.createRecordBridge({
   arbitration,
   renderMode, camera, state, globe, frontline, cities, combatLayer, arrows, getRecordLines,
   datasetsReady, sharedMapReady,
   getGpu: () => gpu,
   getGpuFailure: () => gpuFailure,
   getGisBounds: () => gisBounds,
   isDisposed: () => disposed,
   isGlobeActive,
   getElement: $,
   resizeBuffers,
   draw,
   clearRenderTimer: () => { clearTimeout(renderTimer); },
   disposeLoop: () => { disposed = true; cancelAnimationFrame(mapFrame); lineWorker?.dispose();
    (recordLines??lineFields)?.gl?.getExtension('WEBGL_lose_context')?.loseContext(); },
   regionControl,
   regionPalette,
   combatRegionCodes,
 });
 const sharedSession=new URLSearchParams(location.search).get('arbitration');
 if(sharedSession&&!renderMode)void arbitration.attach(sharedSession,async(script,time)=>{
  await playback.loadBattleScriptLive(script,false);await playback.advanceLiveScriptTo(time);frontline.seek(time);
 }).catch(e=>{text.frontStatus=e.message;$('error').textContent=e.message;});
 wireSharedBattle();
 return recordBridge.renderAPI;
}

// Recording may also be requested from a live tab. Its synchronous compositor needs its own surface.
let recordLines:InstanceType<typeof NomosLineFields>|undefined;
function getRecordLines(){
 if(!lineWorker)return lineFields;
 recordLines??=new NomosLineFields(document.createElement('canvas'),()=>{},lineStatus);
 if(gisBounds)recordLines.europeBounds=gisBounds;
 if(recordLines.canvas.width!==lineWorker.width)recordLines.canvas.width=lineWorker.width;
 if(recordLines.canvas.height!==lineWorker.height)recordLines.canvas.height=lineWorker.height;
 return recordLines;
}
if(renderMode){
 window.nomosRender=await viewerModes.open(requestedMode);
}
else if(state.combatVisible||searchParams.has('arbitration'))window.nomosRender=await ensureBattle();
if(!window.nomosRender){
 // Legacy recording calls from an ordinary map tab select the module on first use.
 window.nomosRender={
  async loadVideoProject(project,config){
   const api=await viewerModes.open(project.modeId);
   window.nomosRender=api;
   await api.loadVideoProject(project,config);
  },
  async loadProject(config){await ensureBattle();return recordBridge.renderAPI.loadProject(config);},
  async loadBattleScript(script,config,opts){await ensureBattle();return recordBridge.renderAPI.loadBattleScript(script,config,opts);},
  async renderAt(time,config,next,reuse){await ensureBattle();return recordBridge.renderAPI.renderAt(time,config,next,reuse);},
  dispose(){recordBridge?.renderAPI.dispose();}
 } satisfies RenderAPI;
}
if(renderMode){const style=document.createElement('style');style.textContent='.surface,#cornerHud,#openControl,#jumpMapYear,#operatorDock{display:none!important}';document.head.append(style);}
else {
 mountMapYearJump();
 panelShell=createPanelShell(snapshot,execute,()=>combatLayer.availableTools());
 combatLayer.onToolsChanged=panelShell.toolsChanged;
 const initialPanel=searchParams.get('panel');
 if(initialPanel==='battleTools'||initialPanel==='aiTools')panelShell.open('battleTools');
 combatLayer.show(state.combatVisible);
 historicalReady=Promise.all([
  apiFetch('/historical-regions/catalog').then(r=>r.ok?r.json():null).catch(()=>null),
  apiFetch('/historical-cities/catalog').then(r=>r.ok?r.json():null).catch(()=>null),
 ]).then(async ([regCat,cityCat])=>{
  if(regCat&&typeof regCat.available==='boolean'){
   historicalRegionsCatalog={available:regCat.available,minYear:Number(regCat.minYear??0),maxYear:Number(regCat.maxYear??2000),changeDates:regCat.changeDates??[]};
  }
  historicalCitiesAvailable=cityCat?.available===true;
  const {available,minYear,maxYear}=historicalRegionsCatalog;
  if(!available||!gpu||state.regionYear<minYear||state.regionYear>=maxYear){
   state.regionTimeline=false;
   state.regionYear=maxYear;
  }
  const year=historicalMapYear();
  if(year!==null||state.combatVisible){
   prepareFirstCountryFrame();
   await combatLayer.loadDataset(year,undefined,undefined,!state.combatVisible).catch(error=>{
    combatLayer.error=error.message;
    combatLayer.update();
   });
  }
  await loadMapCities();
  changed();
  panelShell?.settingsChanged();
 });
}

if(!renderMode&&!new URLSearchParams(location.search).has('demo')&&!new URLSearchParams(location.search).has('arbitration')){
 let previous:{view:ReturnType<typeof exportView>;globe:{lon:number;lat:number;scale:number;pitch:number;bearing:number}}|undefined;
 shared=connectLiveMap({
  preferredRate:()=>frontline?.speed??Number(savedViewerSettings.frontSpeed??1),
  ready:async()=>{await ensureBattle();await historicalReady;await Promise.all([datasetsReady,sharedMapReady,combatLayer.loadDataset(historicalMapYear())]);},
  paint:(map,geometry,v,first)=>{
   if(first&&!gpu)throw Error('共享地球需要 WebGL2');
   if(geometry){
    if(first){
     liveEventCamera?.reset();
     const {lon,lat,scale,pitch,bearing}=globe;
     previous??={view:exportView(),globe:{lon,lat,scale,pitch,bearing}};frontline.pause();playback?.clear();arrows.cancel();
     Object.assign(state,{dataset:'europe',region:'europe',projection:'globe',experimentActive:false});
     selectLayer('background');updateDataset();
    }
    frontline.remote=true;
    if(first){
     const year=geometry.model.historicalYear??null;
     state.regionTimeline=year!==null;
     state.regionYear=year??2000;
     void combatLayer.loadDataset(year).catch(error=>lineStatus(error.message));
     void loadMapCities();
    }
    frontline.loadSession(geometry.scene,geometry.model);
    restoreFrontLayer(!!geometry.scene.generic);frontline.active=!geometry.scene.showcase;
    frontline.initialFactions=geometry.initialFactions||frontline.initialFactions;
    combatLayer.active=frontline.active;combatLayer.generic=true;combatLayer.show(true);
    Object.assign(state,{combatActive:frontline.active,combatVisible:true,combatBounds:geometry.scene.bounds});
    frontline.frontBounds=v.colors?.frontBounds??null;
    frontline.activeFrontBounds=v.colors?.activeFrontBounds??v.colors?.frontBounds??null;
    if(first)focusFrontline();
   }
   const f=frontline;
   Object.assign(f.scene,{scenario:v.scenario,transitions:v.transitions,settlement:v.settlement,preview:v.preview});
   Object.assign(f,{time:map.time,colors:v.colors,fieldStrength:v.fieldStrength,temperature:v.temperature,temperatureMin:v.temperatureMin,surgeKm:v.surgeKm,
    frozen:v.frozen,situations:v.situations,chronicles:v.chronicles,chronicleCache:null,
    colorRevision:v.colors?.revision??0,renderTime:v.colors?.time,frontBounds:v.colors?.frontBounds,activeFrontBounds:v.colors?.activeFrontBounds??v.colors?.frontBounds,solverMetrics:v.colors?.metrics});
   f.gpuControlKey='';f.uploadExportField();
   const factions=f.activeFactions();
   state.combatCountries=[...factions.red,...factions.blue];state.combatPair=[factions.red[0],factions.blue[0]];
   [combatLayer.selected,combatLayer.opponent]=state.combatPair;
   arbitration.mirror(v.arbitration);
   combatLayer.update();draw();
  },
  leave:()=>{
   frontline.dispose();frontline.remote=false;frontline.active=false;frontline.scene=null;frontline.colors=null;frontline.frozen=false;
   restoreFrontDynamics();restoreFrontLayer();
   const combatVisible=savedViewerSettings.combatVisible===true;
   combatLayer.end();combatLayer.show(combatVisible);
   Object.assign(state,{combatActive:false,combatVisible,combatBounds:null,combatCountries:undefined,combatPair:null});
   if(previous){
    globe.stopMotion();Object.assign(camera,previous.view.camera);state.projection=previous.view.projection;Object.assign(globe,previous.globe);
    state.regionYear=previous.view.regionYear;state.regionTimeline=previous.view.regionTimeline;
    const year=historicalMapYear();
    if(year!==null||combatVisible)void combatLayer.loadDataset(year,undefined,undefined,!combatVisible).catch(error=>lineStatus(error.message));
    void loadMapCities();
    previous=undefined;
   }
   changed();
  }
 });

 wireSharedBattle();
}
