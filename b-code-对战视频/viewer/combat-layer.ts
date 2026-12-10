import type {arbitrationPanel} from './arbitration.js';
import type {MapDiplomacy} from './map-diplomacy.js';
/* Interactive neighbor-combat layer: manages country selection, GPU country fills, 2560x1440 2K workflow MP4 export trigger, and post-demo border restoration. */
import {INTRO_DURATION,computeIntroCamera} from './record-intro.js';
import {COMBAT_SIDE_TIERS,countryRGB} from './combat-colors.js';
import type {SettlementMap} from './settlement-map.js';
import type {PackedCountries} from '../../../2026-052-NomosCore/b-code-图引擎/src/country-geometry.js';
import type {CountryFillGPU} from '../../../2026-052-NomosCore/b-code-图引擎/src/country-fill-gpu.js';
import type {HistoricalPreviewSnapshot,HistoricalViewportDetail} from '../../../2026-052-NomosCore/b-code-图引擎/src/country-assets.js';
import {regionReference} from '../../../2026-052-NomosCore/b-code-图引擎/src/region-window.js';
import {WorkerPool} from '../../../2026-052-NomosCore/b-code-图引擎/src/worker-pool.js';
import {deferBackgroundUploads} from '../../../2026-052-NomosCore/b-code-图引擎/src/frame-upload.js';
import {apiFetch} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';
import {EARTH_R,MERCATOR_WORLD_WIDTH as worldWidth,wrapLon,type GlobeFrame} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import type {CombatToolMode} from './combat-arrows.js';
import {controlWidget,temperatureRange} from '../../b-code-对战宿主/ui/control-widget.js';
import {controls} from '../../b-code-对战宿主/contracts/viewer-controls.js';
import type {PanelCommand,ViewerSnapshot} from '../../b-code-对战宿主/contracts/panel.js';
import {battleToolGroups} from '../contracts/tool-groups.js';
import type {BattleScript} from '../contracts/battle-script.js';

const countryCacheBudget = 512 * 1024 * 1024;
type CountryDataset = {data:any;binBuffer:ArrayBuffer|null;packed?:PackedCountries};

export interface RecordHost{
 renderFrame:(ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,camera:{x:number;y:number;scale:number},w:number,h:number,introTime?:number)=>void;
 getFrontBounds:()=>[number,number,number,number]|null;
 getSceneBounds:()=>[number,number,number,number]|null;
 getEuropeBounds?:()=>[number,number,number,number]|null;
 isFrameReady?:()=>boolean;
 arbitrationFrozen?:()=>boolean;
 onIntroProgress?:(inIntro:boolean)=>void;
 beginPeacetime?:()=>Promise<void>;
 finalizeRecording?:()=>number;
 exportBattleScript?:()=>BattleScript|null;
 onDemoComplete:()=>void;
}

 export class CombatLayer{
  toolMode:'none'|CombatToolMode='none';modeButtons:Record<CombatToolMode,HTMLButtonElement>;
  get arrowMode(){return this.toolMode!=='none';}
  set arrowMode(v:boolean){this.setToolMode(v?(this.toolMode==='none'?'single':this.toolMode):'none');}
  setToolMode(mode:'none'|CombatToolMode){this.pickingCity=false;if(this.toolMode===mode)return;this.toolMode=mode;this.onModeReset?.();this.update();}
  onModeReset?:()=>void;
  onCityAdvance?:(city:{name:string;x:number;y:number;id?:string;zhName?:string})=>Promise<string|void>;
  ensureCities?:()=>void;
  pickingCity=false;
  data:any;worker:Worker;loading:Promise<void>;selected='';opponent='';active=false;generic=false;busy=false;cityAdvancing=false;error='';
  redSelection:string[]=[];blueSelection:string[]=[];diplomacy?:MapDiplomacy;claimEditor?:ReturnType<typeof arbitrationPanel>;
  countryGPU:CountryFillGPU|null=null;lastState:any=null;
  frameUploads=true;
  private countryGPUWarmup?:Promise<CountryFillGPU|null>;
  historicalYear:number|null=null;datasetKey='';binBuffer:ArrayBuffer|null=null;workerDatasetKey='';
  private loadSeq=0;private loadAbort:AbortController|null=null;private activeDatasetPromise:Promise<void>|null=null;
  private datasetCache=new Map<string,CountryDataset>();
 private historicalPreview?:HistoricalPreviewSnapshot;
 private historicalDetail?:HistoricalViewportDetail;
  detailAbort:AbortController|null=null;detailPromise:Promise<void>|null=null;detailReqKey='';
  geometryBuilds=0;fillBuilds=0;fillHits=0;
  token=0;saving=false;rows:{id:string;path:Path2D}[]=[];renderKey='';requestedKey='';renderBusy=false;queued:any;cache:HTMLCanvasElement;cacheKey='';serial=0;
 pending=new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void}>();
 layerVisible=false;
 panel:HTMLElement;message:HTMLElement;recordButton:HTMLButtonElement;exportButton:HTMLButtonElement;exportResults:HTMLElement;diplomacyPage:HTMLElement;timer?:ReturnType<typeof setInterval>;
 recorder:MediaRecorder;stream:MediaStream;recordCanvas:HTMLCanvasElement|OffscreenCanvas;chunks:Blob[]=[];recordFrame=0;recordBytes=0;recordedAt=0;recordedElapsed=0;recording=false;recordPaused=false;recordStatus='';exportFolder='';exportTimer:ReturnType<typeof setInterval>|null=null;
 recordWorker:Worker|null=null;recordFrameIndex=0;recordPendingBitmap=false;recordIntroTime=0;
 recordCamera:{x:number;y:number;scale:number}={x:0,y:0,scale:1000};
 targetCamera:{x:number;y:number;scale:number}={x:0,y:0,scale:1000};
 camVel:{x:number;y:number;lnScale:number}={x:0,y:0,lnScale:0};
 lastRecordTick=0;
 temperatureRange:ReturnType<typeof temperatureRange>;
 private scrubbing=false;
 private seeking=false;
 private queuedTime?:number;
 private seekTimer?:ReturnType<typeof setTimeout>;
 timeline:ReturnType<typeof controlWidget>;widgets:{key:any;widget:ReturnType<typeof controlWidget>}[]=[];
 fractalWidgets:{key:any;widget:ReturnType<typeof controlWidget>}[]=[];
 tabButtons:HTMLButtonElement[]=[];tabPages:HTMLElement[]=[];
 scenarioLoadBtn:HTMLButtonElement;loadingScenario=false;
 cityAdvanceBtn:HTMLButtonElement;
 onToolsChanged?:()=>void;
 availableTools(){
  if(!this.layerVisible)return [];
  const enabled=new Set<string>();
  for(const tool of this.panel.querySelectorAll<HTMLElement>('[data-battle-tool]')){
   if(tool.closest('[hidden]:not(.combat-page)'))continue;
   if(tool.matches('button:enabled,input:enabled')||tool.querySelector('button:enabled,input:enabled'))enabled.add(tool.dataset.battleTool!);
  }
  if(this.diplomacy?.acceptsRightClick){
   if(this.active)enabled.add('peace');
  }
  if(enabled.has('province'))enabled.add('parcel');
  return [...enabled];
 }
 private modeButton=document.querySelector<HTMLButtonElement>('#battleMode')!;
 modePreparing=false;
 constructor(private redraw:()=>void,private snapshot:()=>ViewerSnapshot,private execute:(c:PanelCommand)=>Promise<unknown>,private begin:(value:any)=>Promise<void>,private recordHost?:RecordHost){
  this.panel=document.createElement('section');this.panel.className='combat-controls surface';this.panel.setAttribute('aria-label','战线控制');
  this.panel.id='battleControls';this.panel.hidden=true;
  this.modeButton.onclick=async()=>{
   const enable=!this.layerVisible;
   this.error='';
   try{await this.execute({kind:'setting',key:'combatVisible',value:enable});}
   catch(error){this.error=(error as Error).message;this.update();}
  };
  const heading=document.createElement('strong');heading.textContent='战线控制';this.message=document.getElementById('combatMessage')!;
  const tabs=document.createElement('nav');tabs.className='combat-tabs';tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','战线控制分页');
  const tabTitles=['战线控制','播放与场景','战线样式','外交系统'];
  tabTitles.forEach((title,idx)=>{
   const page=document.createElement('section');page.className='combat-page';page.id='combat-page-'+idx;page.setAttribute('role','tabpanel');page.setAttribute('aria-labelledby','combat-tab-'+idx);
   const btn=document.createElement('button');btn.type='button';btn.id='combat-tab-'+idx;btn.textContent=title;btn.setAttribute('role','tab');btn.setAttribute('aria-controls',page.id);
   btn.onclick=()=>this.activateTab(idx);
   btn.onkeydown=e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const next=e.key==='Home'?0:e.key==='End'?tabTitles.length-1:(idx+(e.key==='ArrowRight'?1:tabTitles.length-1))%tabTitles.length;this.activateTab(next);this.tabButtons[next].focus();};
   this.tabButtons.push(btn);this.tabPages.push(page);tabs.append(btn);
  });

  const [controlPage,playbackPage,fractalPage,diplomacyPage]=this.tabPages;
  this.diplomacyPage=diplomacyPage;
  function toolGroup(parent:HTMLElement,key:keyof typeof battleToolGroups,title:string=battleToolGroups[key]){
   const group=document.createElement('section'),label=document.createElement('h3');
   group.className='battle-tool-group';label.textContent=title;
   group.append(label);parent.append(group);return group;
  }
  const orders=toolGroup(controlPage,'orders'),parameters=toolGroup(controlPage,'field');
  const scenes=toolGroup(playbackPage,'scene','场景与导出'),transport=toolGroup(playbackPage,'playback');
  const contours=toolGroup(fractalPage,'fractal');
  const actionButton=(name:'frontReset'|'frontFocus'|'frontLeave',label:string)=>{
   const button=document.createElement('button');button.type='button';button.textContent=label;button.dataset.action=name;button.dataset.battleTool=name;
   button.onclick=()=>void this.execute({kind:'action',name}).catch(e=>{this.error=e.message;this.update();});
   return button;
  };
  const modeRow=document.createElement('div');modeRow.className='choice-row';
  const mkMode=(mode:CombatToolMode,title:string)=>{const b=document.createElement('button');b.className='choice';b.textContent=title;b.dataset.combatMode=mode;b.dataset.battleTool=mode;b.setAttribute('aria-pressed','false');b.onclick=()=>this.setToolMode(this.toolMode===mode?'none':mode);modeRow.append(b);return b;};
  this.modeButtons={
   single:mkMode('single','战线控制'),
   front:mkMode('front','全线推进'),
   pincer:mkMode('pincer','钳形合围'),
   spearhead:mkMode('spearhead','纵深闪击'),
   fortify:mkMode('fortify','筑垒防线')
  };
  this.cityAdvanceBtn=document.createElement('button');
  this.cityAdvanceBtn.type='button';this.cityAdvanceBtn.className='choice';this.cityAdvanceBtn.textContent='城市施压';
  this.cityAdvanceBtn.onclick=()=>{
   const enable=!this.pickingCity;
   this.setToolMode('none');this.pickingCity=enable;if(enable)this.ensureCities?.();this.error='';this.update();this.redraw();
  };
  this.cityAdvanceBtn.dataset.battleTool='city';modeRow.append(this.cityAdvanceBtn);orders.append(modeRow);
  parameters.append(actionButton('frontFocus','定位交战区'));

  // Page 2: 播放速度、控制条与 .nomos 场景加载
  const playbackActions=document.createElement('div');playbackActions.className='choice-row';
  this.recordButton=this.createRecordButton();
  this.exportButton=document.createElement('button');this.exportButton.type='button';this.exportButton.textContent='导出视频';
  this.exportButton.onclick=()=>void this.exportVideo();
  playbackActions.append(this.recordButton,this.createPlaybackButton(),actionButton('frontReset','重置交战'),actionButton('frontLeave','结束交战'));
  this.exportResults=document.createElement('div');this.exportResults.className='choice-row';
  const liveButton=document.createElement('button');liveButton.type='button';liveButton.id='liveLink';liveButton.className='choice';
  liveButton.textContent='共享推演';liveButton.hidden=true;liveButton.setAttribute('aria-controls','viewport');liveButton.setAttribute('aria-pressed','false');
  this.exportButton.dataset.battleTool='export';liveButton.dataset.battleTool='live';
  transport.append(playbackActions);
  for(const key of ['frontSpeed'] as const){const widget=controlWidget(controls.find(c=>c.key===key)!,value=>void this.execute({kind:'setting',key,value} as PanelCommand).catch(e=>{this.error=e.message;this.update();}));this.widgets.push({key,widget});widget.element.dataset.battleTool=key;transport.append(widget.element);}
  this.timeline=controlWidget({key:'boundaryYear',label:'交战时间（秒）',kind:'range',min:0,max:0,step:.1},value=>{
   this.queuedTime=Number(value);
   if(!this.seeking&&!this.seekTimer)this.seekTimer=setTimeout(()=>void this.applyTimelineSeek(),80);
  });
  const slider=this.timeline.element.querySelector('input')!;
  slider.addEventListener('pointerdown',()=>{this.scrubbing=true;});
  const release=()=>{this.scrubbing=false;void this.applyTimelineSeek();};
  slider.addEventListener('lostpointercapture',release);
  slider.addEventListener('pointerup',release);
  slider.addEventListener('pointercancel',release);
  slider.addEventListener('change',release);
  this.timeline.element.dataset.battleTool='seek';transport.append(this.timeline.element);
  const fieldKey='frontFieldStrength';
  const field=controlWidget(controls.find(c=>c.key===fieldKey)!,value=>void this.execute({kind:'setting',key:fieldKey,value} as PanelCommand).catch(e=>{this.error=e.message;this.update();}));
  this.widgets.push({key:fieldKey,widget:field});
  this.temperatureRange=temperatureRange((key,value)=>this.execute({kind:'setting',key,value}).catch(e=>{this.error=e.message;this.update();}));
  field.element.dataset.battleTool=fieldKey;this.temperatureRange.element.dataset.battleTool='temperature';
  const surgeKey='frontSurgeKm';
  const surge=controlWidget(controls.find(c=>c.key===surgeKey)!,value=>void this.execute({kind:'setting',key:surgeKey,value:Number(value)}).catch(e=>{this.error=e.message;this.update();}));
  this.widgets.push({key:surgeKey,widget:surge});surge.element.dataset.battleTool=surgeKey;
  parameters.append(field.element,this.temperatureRange.element,surge.element);
  const file=document.createElement('input');file.type='file';file.accept='.nomos,.json,.txt';file.multiple=true;file.hidden=true;
  this.scenarioLoadBtn=document.createElement('button');this.scenarioLoadBtn.type='button';this.scenarioLoadBtn.textContent='载入场景';
  this.scenarioLoadBtn.title='选择剧本文件；有同名 .assets.json 时请一并选择';
  this.scenarioLoadBtn.onclick=()=>file.click();
  file.onchange=async()=>{
   const files=Array.from(file.files??[]);file.value='';
   if(!files.length)return;
   this.loadingScenario=true;this.error='';this.update();
   try{
    const scripts=files.filter(f=>!f.name.endsWith('.assets.json'));
    if(scripts.length!==1)throw Error('请选择一个剧本及其可选的 .assets.json 附件');
    const script=scripts[0],raw=await script.text();
    const assetsFile=files.find(f=>f.name===script.name+'.assets.json');
    if(files.length!==(assetsFile?2:1))throw Error('附件文件名应为 '+script.name+'.assets.json');
    const assets=assetsFile?JSON.parse(await assetsFile.text()):undefined;
    const scene=!assets&&raw.trimStart().startsWith('{')?JSON.parse(raw):(await import('../contracts/battle-script.js')).parseBattleScript(raw,{assets:assets?.blobs??assets});
    await this.execute({kind:'import',scene});
   }catch(e){this.error=(e as Error).message;}
   finally{this.loadingScenario=false;this.update();}
  };
  this.scenarioLoadBtn.dataset.battleTool='load';const sceneActions=document.createElement('div');sceneActions.className='scene-actions';
  sceneActions.append(this.scenarioLoadBtn,liveButton,this.exportButton);
  scenes.append(sceneActions,file,this.exportResults);

  // Page 3: 战线样式
  const arrowsWidget=controlWidget(controls.find(c=>c.key==='arrows')!,value=>void this.execute({kind:'setting',key:'arrows',value} as PanelCommand).catch(e=>{this.error=e.message;this.update();}));
  this.widgets.push({key:'arrows',widget:arrowsWidget});arrowsWidget.element.dataset.battleTool='arrows';contours.append(arrowsWidget.element);
  for(const key of ['frontGlowStyle','situationBoxStyle','bendStrength','fractalIntensity','sourceStrength'] as const){
   const descriptor=controls.find(c=>c.key===key)!;
   const widget=controlWidget({...descriptor,label:({bendStrength:'波动范围'} as Record<string,string>)[key]||descriptor.label},value=>void this.execute({kind:'setting',key,value} as PanelCommand));
   this.fractalWidgets.push({key,widget});widget.element.dataset.battleTool=key;contours.append(widget.element);
  }

  const head=document.createElement('div');head.className='battle-tools-heading';
  const catalog=document.createElement('button');catalog.type='button';catalog.id='openBattleTools';catalog.textContent='工具目录';
  head.append(heading,catalog);this.panel.append(head,tabs,...this.tabPages);
  document.getElementById('operatorDock')!.append(this.panel);
  this.activateTab(1);

  window.addEventListener('pagehide',()=>{clearInterval(this.timer);if(this.exportTimer)clearInterval(this.exportTimer);cancelAnimationFrame(this.recordFrame);this.stream?.getTracks().forEach(t=>t.stop());this.worker?.terminate();this.recordWorker?.terminate();},{once:true});
 }
 private async applyTimelineSeek(){
  clearTimeout(this.seekTimer);this.seekTimer=undefined;
  if(this.seeking||this.queuedTime===undefined)return;
  this.seeking=true;
  try{
   while(this.queuedTime!==undefined){
    const time=this.queuedTime;this.queuedTime=undefined;
    await this.execute({kind:'seek',time});
   }
  }catch(e){this.error=(e as Error).message;this.queuedTime=undefined;}
  finally{this.seeking=false;this.update();}
 }
 get coalitionReady(){return this.layerVisible&&!this.active&&!!this.redSelection.length&&!!this.blueSelection.length;}
 activateTab(index:number){
  const editing=this.claimEditor?.active;
  this.diplomacy?.dismiss();
  if(index===3)this.setToolMode('none');
  if(this.pickingCity){this.pickingCity=false;this.update();this.redraw();}
  this.tabPages.forEach((p,i)=>p.hidden=i!==index);
  this.tabButtons.forEach((b,i)=>{b.setAttribute('aria-selected',String(i===index));b.tabIndex=i===index?0:-1;});
  if(editing!==this.claimEditor?.active)this.redraw();
 }
 async pickCity(city?:{name:string;x:number;y:number;id?:string;zhName?:string}){
  if(!this.pickingCity||this.cityAdvancing)return;
  if(!city){this.error='请点击地图上的城市标记或名称';this.update();return;}
  this.pickingCity=false;this.cityAdvancing=true;this.error='';this.update();this.redraw();
  try{
   const message=await this.onCityAdvance?.(city);
   if(message)this.recordStatus=message;
  }catch(e){this.error=(e as Error).message;}
  finally{this.cityAdvancing=false;this.update();}
 }
 async load(){
  return this.loadDataset(this.historicalYear);
 }
 prewarmCountryGPU(started?:Promise<CountryFillGPU|null>){
  return this.countryGPUWarmup??=started??import('../../../2026-052-NomosCore/b-code-图引擎/src/country-fill-gpu.js')
   .then(({CountryFillGPU})=>CountryFillGPU.create(undefined,this.frameUploads)).catch(()=>null);
 }
 private historicalDate?:string;
 async loadDataset(year:number|null,beforePublish?:(signal:AbortSignal)=>Promise<void>,date?:string|null,overview=false){
  const normYear=year===null?null:Math.round(year);
  const day=normYear===null?undefined:date===undefined&&normYear===this.historicalYear?this.historicalDate:date??undefined;
  const targetReq=normYear===null?'modern':day?`date:${day}`:`year:${normYear}`;
  if(this.data&&this.datasetKey&&this.historicalYear===normYear&&this.historicalDate===day&&this.activeDatasetPromise===null&&
     (overview||this.historicalPreview?.data!==this.data)){
   return;
  }
  const seq=++this.loadSeq;
  this.loadAbort?.abort();
  const ctrl=new AbortController();
  this.loadAbort=ctrl;
  const task=(async()=>{
   const gpuReady=this.prewarmCountryGPU();
   const {fetchCombatCountries,fetchHistoricalPreview,fetchPackedHistoricalCountries,fetchPackedModernCountries,mergePackedCountries,copyCountryMeshSlice,packCountryBatches,HistoricalViewportDetail}=await import('../../../2026-052-NomosCore/b-code-图引擎/src/country-assets.js');
   let data:any;
   let binBuffer:ArrayBuffer|null=null;
   let key=targetReq;
   let packed:PackedCountries|undefined;
   const cached=this.datasetCache.get(targetReq);
   const preview=overview&&this.frameUploads&&normYear!==null
    ?await fetchHistoricalPreview(normYear,apiFetch,ctrl.signal,day,this.historicalPreview):undefined;
   if(preview){
    ({data,key}=preview);
   }else if(cached){
    this.datasetCache.delete(targetReq);
    this.datasetCache.set(targetReq,cached);
    data=cached.data;binBuffer=cached.binBuffer;packed=cached.packed;
   }else if(normYear===null){
    if(this.frameUploads){({data,binBuffer,packed}=await fetchPackedModernCountries());}
    else{({data,binBuffer}=await fetchCombatCountries());}
    key='modern';
   }else{
    const res=await fetchPackedHistoricalCountries(normYear,apiFetch,ctrl.signal,day,this.datasetCache.size?key=>{
     const cached=this.datasetCache.get(key);
     return cached?.packed?{...cached,packed:cached.packed}:undefined;
    }:undefined);
    ({data,binBuffer,key,packed}=res);
   }
   if(seq!==this.loadSeq||ctrl.signal.aborted)return;
   if(data.schemaVersion!==2)throw Error('请重新生成全球国家数据：prepareCombatCountries');
   const gpu=await gpuReady;
   if(seq!==this.loadSeq||ctrl.signal.aborted)return;
   await beforePublish?.(ctrl.signal);
   if(seq!==this.loadSeq||ctrl.signal.aborted)return;
   let commit:(()=>void)|undefined;
   let usableGPU=gpu;
   try{
    if(seq!==this.loadSeq||ctrl.signal.aborted)return;
    if(!gpu||gpu.gl.isContextLost())throw Error('WebGL2 unavailable');
    if(!packed&&!preview){
     const list=data.countries||[];
     if(binBuffer&&typeof Worker!=='undefined'&&list.length>=8&&normYear===null){
      const packPool=new WorkerPool('/country-pack-worker.js',4,{type:'module'});
      try{
       const parts=Math.min(packPool.concurrency,list.length);
       const step=Math.ceil(list.length/parts);
       const jobs:Promise<{packed:PackedCountries}>[]=[];
       for(let p=0;p<parts;p++){
        const start=p*step,end=Math.min(list.length,start+step);
        if(start>=end)break;
        const {meshes,buffer}=copyCountryMeshSlice(list,start,end);
        jobs.push(packPool.run<{packed:PackedCountries}>({meshes},[buffer]));
       }
       const results=await Promise.all(jobs);
       packed=mergePackedCountries(results.map(r=>r.packed));
      }finally{packPool.dispose();}
     }else{
      packed=packCountryBatches(list);
     }
    }
    if(seq!==this.loadSeq||ctrl.signal.aborted)return;
    if(this.countryGPU!==gpu||this.datasetKey!==key){
     const resume=this.frameUploads&&normYear!==null?deferBackgroundUploads():undefined;
     try{
      commit=preview?await gpu.stageHistorical(preview.meshes,ctrl.signal):
       this.frameUploads?await gpu.stagePacked(packed!,ctrl.signal):()=>gpu.initPacked(packed!);
     }finally{resume?.();}
    }
   }catch{
    usableGPU=null;
   }
   if(seq!==this.loadSeq||ctrl.signal.aborted)return;
   if(commit&&this.frameUploads)await beforePublish?.(ctrl.signal);
   if(seq!==this.loadSeq||ctrl.signal.aborted)return;
   if(usableGPU){
    try{commit?.();}
    catch{usableGPU=null;}
   }
   this.countryGPU=usableGPU;
   if(!usableGPU){
    this.rows=this.countryPaths(data.countries);
    this.geometryBuilds=1;
   }
   if(seq!==this.loadSeq||ctrl.signal.aborted)return;
   if(preview){
    this.historicalPreview=preview;
    (this.historicalDetail??=new HistoricalViewportDetail()).setSnapshot(usableGPU??undefined,key);
   }
   else{
    this.historicalDetail?.setSnapshot(usableGPU??undefined);
    const previous=this.datasetCache.get(key)??cached;
    const cacheEntry=previous?.data===data&&previous?.packed===packed?previous:{data,binBuffer,packed};
    this.datasetCache.delete(targetReq);this.datasetCache.set(targetReq,cacheEntry);
    if(key!==targetReq){this.datasetCache.delete(key);this.datasetCache.set(key,cacheEntry);}
    const retained = new Set(this.datasetCache.values());
    const bytes = (entry: CountryDataset) =>
     (entry.binBuffer?.byteLength ?? 0) + (entry.packed?.vertices.byteLength ?? 0);
    let totalBytes = 0;
    for(const entry of retained)totalBytes += bytes(entry);
    for(const [oldKey,entry] of this.datasetCache){
     if(totalBytes<=countryCacheBudget&&this.datasetCache.size<=24)break;
     if(entry===cacheEntry){
      if(this.datasetCache.size>24&&oldKey!==targetReq&&oldKey!==key)this.datasetCache.delete(oldKey);
      continue;
     }
     // Date and snapshot keys can share one atlas. Evict all of its aliases together.
     for(const [alias,cached] of this.datasetCache)if(cached===entry)this.datasetCache.delete(alias);
     totalBytes-=bytes(entry);
    }
   }
   this.data=data;
   this.binBuffer=binBuffer;
   this.historicalYear=normYear;
   this.historicalDate=day;
   this.datasetKey=key;
   this.detailAbort?.abort();this.detailPromise=null;this.detailReqKey='';
   this.fallbackMap=undefined;this.cacheKey='';
   this.hitBands=new WeakMap();
   const validIds=new Set((data.countries||[]).map((c:any)=>c.id));
   this.redSelection=this.redSelection.filter(id=>validIds.has(id));
   this.blueSelection=this.blueSelection.filter(id=>validIds.has(id));
   if(!validIds.has(this.selected))this.selected=this.redSelection[0]||'';
   if(!validIds.has(this.opponent))this.opponent=this.blueSelection[0]||'';
   this.update();
   this.redraw();
  })().finally(()=>{
   if(seq===this.loadSeq){
    this.activeDatasetPromise=null;
    if(this.loadAbort===ctrl)this.loadAbort=null;
   }
  });
  this.activeDatasetPromise=task;
  return task;
 }
 private workerInitialized=false;
 private workerHistoricalYear:number|null=null;
 private ensureCountryWorker(){
  if(this.worker)return;
  this.worker=new Worker('/combat-countries-worker.js');
  this.worker.onerror=e=>{
   this.error='国家图层失败：'+e.message;
   for(const p of this.pending.values())p.reject(Error(this.error));
   this.pending.clear();this.worker.terminate();this.worker=undefined;this.workerInitialized=false;this.workerDatasetKey='';this.update();
  };
  this.worker.onmessage=e=>{
   const v=e.data;
   if(v.type==='built'||v.type==='detail'||v.type==='error'&&v.id){
    const pending=this.pending.get(v.id);
    if(pending){this.pending.delete(v.id);v.type==='error'?pending.reject(Error(v.error)):pending.resolve(v);}
   }else if(v.type==='error'){this.error=v.error;this.update();}
  };
 }
 private async ensureBuildWorker(){
  let binBuffer=this.binBuffer;
  if(!this.data||(!binBuffer&&this.historicalYear===null)){
   const {fetchCombatCountries}=await import('../../../2026-052-NomosCore/b-code-图引擎/src/country-assets.js');
   binBuffer=(await fetchCombatCountries()).binBuffer;
  }
  this.ensureCountryWorker();
  const key=this.datasetKey||(this.historicalYear===null?'modern':`year:${this.historicalYear}`);
  if(this.workerInitialized&&this.workerDatasetKey===key){
   if(this.workerHistoricalYear!==this.historicalYear){
    this.workerHistoricalYear=this.historicalYear;
    this.worker.postMessage({type:'year',historicalYear:this.historicalYear});
   }
   return;
  }
  this.workerInitialized=true;
  this.workerDatasetKey=key;
  this.workerHistoricalYear=this.historicalYear;
  if(binBuffer){
   const copy=binBuffer.slice(0);
   this.worker.postMessage({type:'initBin',buffer:copy,historicalYear:this.historicalYear},[copy]);
  }else if(this.historicalPreview?.data===this.data){
   const {countries,...directory}=this.historicalPreview.data;
   const compact=countries.map(({id,name,bounds,neighbors,components,_binPts,_binRingStarts,_binRingCounts})=>
    ({id,name,bounds,neighbors,components,_binPts,_binRingStarts,_binRingCounts}));
   this.worker.postMessage({type:'initCompact',data:{...directory,countries:compact},historicalYear:this.historicalYear});
  }else{
   this.worker.postMessage({type:'init',data:this.data,historicalYear:this.historicalYear});
  }
 }
 get(id:string){return this.data?.countries.find(c=>c.id===id);}
 color(id:string){return `rgb(${countryRGB(id).join(',')})`;}
 createPlaybackButton(){
  const button=document.createElement('button');button.type='button';button.dataset.action='frontPlay';button.dataset.battleTool='frontPlay';button.textContent='播放';
  button.onclick=()=>void this.execute({kind:'action',name:'frontPlay'}).catch(e=>{this.error=e.message;this.update();});
  return button;
 }
 createDeclareWarButton(){
  const button=document.createElement('button');button.type='button';button.dataset.action='frontDeclareWar';button.dataset.battleTool='warStart';button.textContent='开战';
  button.onclick=()=>void this.execute({kind:'action',name:'frontDeclareWar'}).catch(e=>{this.error=e.message;this.update();});
  return button;
 }
 createRecordButton(){
  const button=document.createElement('button');button.type='button';button.className='choice';button.dataset.action='frontRecord';button.dataset.battleTool='record';button.textContent='开始录制';button.setAttribute('aria-pressed','false');
  button.onclick=()=>void this.execute({kind:'action',name:'frontRecord'}).catch(e=>{this.error=e.message;this.update();});
  return button;
 }
 async toggleRecording(){
  if(this.busy||this.saving)return;
  if(this.recordHost?.arbitrationFrozen?.())throw Error('请先确认或取消仲裁');
  if(this.recording){
   this.stopRecording();
   const sec=this.recordHost?.finalizeRecording?.()??Math.max(2,Math.round(this.snapshot().combat.time));
   this.recordStatus=`✅ 录制已结束（${Math.round(sec)} 秒 · 可点击「导出视频」编译 2K MP4）`;
   this.update();this.redraw();
   return;
  }
  this.error='';
  const snap=this.snapshot();
  if(!snap.combat.loaded){
   await this.recordHost?.beginPeacetime?.();
  }
  await this.prepareRecording();
  this.startRecording();
  this.recordStatus=this.active?'🔴 正在录制当前战局':'🔴 已开启战前录制（固定当前视角，可随时在「外交系统」开战）';
  this.update();this.redraw();
 }
 async startCoalition(redIds=this.redSelection,blueIds=this.blueSelection){
  if(this.busy||this.active||this.saving)return;
  if(!redIds.length||!blueIds.length)throw Error('红方与蓝方各至少需要选择 1 个国家');
  const overlap=redIds.find(id=>blueIds.includes(id));
  if(overlap)throw Error(`同一国家不能同时在红蓝双方: ${overlap}`);
  const token=++this.token;this.busy=true;this.selected=redIds[0];this.opponent=blueIds[0];this.error='';this.update();
  try{
   await this.ensureBuildWorker();
   const built=await new Promise<any>((resolve,reject)=>{
    const request=++this.serial;this.pending.set(request,{resolve,reject});
    this.worker.postMessage({type:'buildCoalition',id:request,red:redIds,blue:blueIds});
   });
   if(token!==this.token)return;
   await this.begin(built);
   if(token!==this.token)return;
   this.active=true;this.generic=true;
  }catch(e){
   this.error=(e as Error).message;this.opponent='';
  }finally{
   this.busy=false;this.update();this.redraw();
  }
 }
 countryAt(p:{x:number;y:number;hit?:boolean},camera:any,state:any):string|undefined{
  if(!state.combatVisible||!this.data||p.hit===false)return;
  const anchorX=state.projection==='globe'&&state.globe?state.globe.lon*EARTH_R:camera.x;
  const viewPoint={x:p.x+Math.round((anchorX-p.x)/worldWidth)*worldWidth,y:p.y};
  const source=viewPoint;
  const x=wrapLon(source.x/EARTH_R)*EARTH_R,y=source.y;
  const borders=this.lastState?.settlementMap??this.lastState?.warBorderMap;
  const original=this.baseCountryAt(x,y);
  return borders?borders.ownerAt(x,y,original??'')||undefined:original;
 }
 // Country boxes cheaply reject distant components. Cache contiguous edge runs in
 // latitude bands for the few components actually visited by the pointer.
 private hitBands=new WeakMap<object,Map<number,Map<number,number[]>>>();
 baseCountryAt(x:number,y:number):string|undefined{
  const list=this.data.countries||[];
  const start=this.historicalYear!==null?list.length-1:0;
  const end=this.historicalYear!==null?-1:list.length;
  const step=this.historicalYear!==null?-1:1;
  for(let idx=start;idx!==end;idx+=step){
   const c=list[idx];
   const box=c.bounds;if(x<box[0]||x>box[2]||y<box[1]||y>box[3])continue;
   const pts=c._binPts as Float32Array|undefined;
   const parts=c.components??[{bounds:box,first:0,count:pts?c._binRingCounts.length:c.rings.length}];
   for(const {bounds,first,count} of parts){
    if(x<bounds[0]||x>bounds[2]||y<bounds[1]||y>bounds[3])continue;
    let components=this.hitBands.get(c);
    if(!components){components=new Map();this.hitBands.set(c,components);}
    let bands=components.get(first);
    if(!bands){
     bands=new Map();components.set(first,bands);
     for(let r=first;r<first+count;r++){
      const n=pts?c._binRingCounts[r]:c.rings[r].length;
      const offset=pts?c._binRingStarts[r]:0;
      for(let start=0;start<n;start+=32){
       const end=Math.min(n,start+32);
       let lo=Infinity,hi=-Infinity;
       for(let i=start;i<=end;i++){
        const j=i===n?0:i;
        const v=pts?pts[2*(offset+j)+1]:c.rings[r][j][1];
        lo=Math.min(lo,v);hi=Math.max(hi,v);
       }
       for(let k=Math.floor(lo/32000);k<=Math.floor(hi/32000);k++){
        let runs=bands.get(k);if(!runs){runs=[];bands.set(k,runs);}
        runs.push(r,start,end);
       }
      }
     }
    }
    const runs=bands.get(Math.floor(y/32000));if(!runs)continue;
    let inside=false;
    for(let k=0;k<runs.length;k+=3){
     const r=runs[k],ring=pts?undefined:c.rings[r],n=pts?c._binRingCounts[r]:ring.length,off=pts?c._binRingStarts[r]:0;
     for(let i=runs[k+1];i<runs[k+2];i++){
      const j=i+1===n?0:i+1;
      const ay=pts?pts[2*(off+i)+1]:ring[i][1],by=pts?pts[2*(off+j)+1]:ring[j][1];
      if((ay>y)===(by>y))continue;
      const ax=pts?pts[2*(off+i)]:ring[i][0],bx=pts?pts[2*(off+j)]:ring[j][0];
      if(x<ax+(y-ay)*(bx-ax)/(by-ay))inside=!inside;
     }
    }
    if(inside)return c.id;
   }
  }
 }
 setModePreparing(preparing:boolean){
  this.modePreparing=preparing;
  if(preparing)this.modeButton.setAttribute('aria-busy','true');
  else this.modeButton.removeAttribute('aria-busy');
  this.update();
 }
 show(visible:boolean){
  this.layerVisible=visible;
  this.panel.hidden=!visible;
  this.modeButton.setAttribute('aria-pressed',String(visible));
  this.modeButton.title=visible?'退出对战模式':'进入对战模式';
  if(visible){
   this.timer??=setInterval(()=>{if(!document.hidden)this.update();},200);

  }else{
   this.scrubbing=false;this.queuedTime=undefined;clearTimeout(this.seekTimer);this.seekTimer=undefined;
   this.diplomacy?.dismiss();this.pickingCity=false;clearInterval(this.timer);this.timer=undefined;
   this.stopRecording();
  }
  this.update();
 }
 update(){
  const s=this.snapshot();
  if(this.recording)this.syncPlayback(s.combat.playing);
  if(this.recording&&this.active&&!this.recordHost?.arbitrationFrozen?.()&&!s.combat.playing&&s.combat.duration>0&&s.combat.time>=s.combat.duration&&!this.saving)void this.exportVideo(true);
  const a=this.get(this.selected),b=this.get(this.opponent);
  const frozen=!!this.recordHost?.arbitrationFrozen?.();
  this.exportButton.disabled=this.busy||this.saving||!s.combat.loaded||frozen;
  this.exportButton.textContent=this.saving?'正在处理…':'导出视频';
  if((!s.combat.active||frozen)&&this.toolMode!=='none'){this.toolMode='none';this.onModeReset?.();}
  const ordersDisabled=!s.combat.active||this.busy||this.saving||frozen;
  for(const [mKey,btn] of Object.entries(this.modeButtons) as [CombatToolMode,HTMLButtonElement][]){btn.disabled=ordersDisabled;btn.setAttribute('aria-pressed',String(this.toolMode===mKey));}
  const cityDisabled=ordersDisabled||this.cityAdvancing;
  if(cityDisabled)this.pickingCity=false;
  this.cityAdvanceBtn.disabled=cityDisabled;
  this.cityAdvanceBtn.setAttribute('aria-pressed',String(this.pickingCity));
  this.cityAdvanceBtn.textContent=this.cityAdvancing?'处理中…':'城市施压';
  document.getElementById('map')!.classList.toggle('arrow-tool',this.arrowMode||this.pickingCity);
  const pairText=(a?.name||s.combat.participants?.[0]||'红方')+(b||s.combat.participants?.[1]?' VS '+(b?.name||s.combat.participants?.[1]||''):'');
  const info=this.modePreparing?'正在载入国家区域…':this.busy?'正在准备交战…':this.active?(s.combat.title?`${pairText} · ${s.combat.title}`:pairText):this.recording?'战前录制模式（未开战，可到「外交系统」随时开战）':s.combat.loaded&&s.combat.title?s.combat.title:'点「开始录制」从当前视角录起，或右键国家加入联盟后在「外交系统」开战';
  const recSec=Math.floor((this.recordedElapsed+(this.recording&&!this.recordPaused?performance.now()-this.recordedAt:0))/1000);
  const modeHint=this.pickingCity?'\n点击城市名称或小城圆点施压，放大可见更多小城。Esc 取消。':this.toolMode==='single'
   ?'\n【战线控制】右键选择红方或蓝方，左键点击一次目标即可画箭头。Esc 退出。'
   :this.toolMode==='front'
     ?'\n【全线推进】点击要推进的一方，自动沿当前战线选点；Esc退出。'
     :this.toolMode==='pincer'
      ?'\n【钳形合围】点击被合围一方的地图位置，落点即触发两翼钳形合围；Esc取消。'
      :this.toolMode==='spearhead'
       ?'\n【纵深闪击】左键拖出突击走廊，分波次窄锋高压穿插突破；Esc退出。'
       :this.toolMode==='fortify'
        ?'\n【筑垒防线】沿己方侧翼拖动折线一次性构筑多段防线；Esc退出。'
        :'';
  const recordingInfo=this.recording?(this.recordPaused?'录制已暂停':this.active?'战局指令录制中':'战前时间轴录制中')+' '+recSec+'秒':'';
  this.message.hidden=!this.layerVisible&&!this.error&&!this.busy&&!this.saving&&!this.recordStatus;
  this.message.textContent=[info,recordingInfo,this.recordStatus].filter(Boolean).join('\n')+modeHint+(this.error?'\n'+this.error:'');
  this.diplomacy?.update();
  const folderName=this.saving?'':this.exportFolder;
  if(this.exportResults.dataset.folder!==folderName){
   this.exportResults.dataset.folder=folderName;this.exportResults.replaceChildren();this.exportResults.hidden=!folderName;
   if(folderName){
    const bili=document.createElement('button');bili.className='choice';bili.dataset.battleTool='bili';bili.textContent='📤 存B站草稿';
    bili.onclick=()=>void this.publishToBilibili(folderName);this.exportResults.append(bili);
   }
  }
  this.panel.querySelectorAll<HTMLButtonElement>('[data-action]').forEach(b=>{
   const act=b.dataset.action;
   if(act==='frontDeclareWar')return;
   if(act==='frontRecord'){
    b.textContent=this.recording?'结束录制':'开始录制';
    b.setAttribute('aria-pressed',String(this.recording));
    b.disabled=this.busy||this.saving||frozen;
    return;
   }
   b.disabled=this.busy||this.saving||(!s.combat.loaded&&!s.combat.active&&!(act==='frontLeave'&&this.layerVisible));
   if(act==='frontPlay'){
    b.textContent=s.combat.playing?'暂停':'播放';
    b.disabled=this.busy||this.saving||this.seeking||frozen||(!s.combat.loaded&&!s.combat.active);
   }
  });
  this.temperatureRange.sync(s.settings.frontTemperatureMin,s.settings.frontTemperature,this.busy||this.saving||frozen);
  for(const {key,widget} of this.widgets)widget.sync(s.settings[key],(key==='frontSpeed'?!s.combat.loaded&&!s.combat.active:key==='arrows'?false:frozen)||this.busy||this.saving);
  if(!this.scrubbing&&!this.seeking&&this.queuedTime===undefined){
   const available=s.combat.loaded&&(s.combat.active||!!s.combat.showcase);
   const time=available?Math.floor(s.combat.time*10)/10:0;
   const end=s.combat.showcase?s.combat.duration:time;
   this.timeline.sync(time,!available||this.busy||this.saving||!!this.recordHost?.arbitrationFrozen?.(),end);
  }
  this.scenarioLoadBtn.disabled=this.modePreparing||this.busy||this.saving||this.loadingScenario||frozen;
  const fractalDisabled=this.busy||this.saving||!s.gpu||s.settings.dataset!=='europe';
  for(const {key,widget} of this.fractalWidgets)widget.sync(s.settings[key],fractalDisabled);
  this.recordButton.disabled=this.modePreparing||this.busy||this.saving||frozen;
  this.onToolsChanged?.();
 }
 async prepareDetail(camera:any,state:any,gFrame?:GlobeFrame|null,blocking=false){
  const inHist=Boolean(state?.regionTimeline)&&(state?.regionYear??2000)<2000;
  if(!state?.combatVisible||(this.historicalYear!==null&&this.historicalYear<2000)||inHist||!this.countryGPU||!this.data)return;
  const win=this.countryGPU.computeFboWindow(camera,state.width,state.height,gFrame?{...state,globeFrame:gFrame}:state);
  const exact=blocking&&!!state.exportMode;
  const halfX=win.fboSpanX*0.5,halfY=win.fboSpanY*0.5;
  if(win.refCam.scale>750||halfX*2>3.2e6||halfY*2>3.2e6){
   if(exact)this.countryGPU.setDetail(undefined);
   return;
  }
  const db=this.countryGPU.detailBounds;
  if(!exact&&db&&win.vx0>=db[0]&&win.vx1<=db[2]&&win.vy0>=db[1]&&win.vy1<=db[3])return;
  const padMul=blocking?1.25:1.5;
  const halfWorld=worldWidth*0.5;
  // Use a repeatable window in export, regardless of which earlier camera
  // happened to load the current detail geometry.
  const step=2**Math.floor(Math.log2(Math.max(1,Math.max(halfX,halfY)/8)));
  const lower=(value:number)=>exact?Math.floor(value/step)*step:value;
  const upper=(value:number)=>exact?Math.ceil(value/step)*step:value;
  const x0=lower(win.fboCx-halfX*padMul),x1=upper(win.fboCx+halfX*padMul);
  const y0=Math.max(-halfWorld,lower(win.fboCy-halfY*padMul)),y1=Math.min(halfWorld,upper(win.fboCy+halfY*padMul));
  if(x1-x0>4.2e6||y1-y0>4.2e6){
   if(exact)this.countryGPU.setDetail(undefined);
   return;
  }
  if(exact&&db&&db[0]===x0&&db[1]===y0&&db[2]===x1&&db[3]===y1)return;
  const key=`${Math.round(x0)}:${Math.round(y0)}:${Math.round(x1)}:${Math.round(y1)}`;
  if(this.detailReqKey===key&&this.detailPromise)return blocking?this.detailPromise:undefined;
  if(!blocking){this.detailAbort?.abort();}
  const ctrl=new AbortController();
  if(!blocking)this.detailAbort=ctrl;
  this.detailReqKey=key;
  const task=(async()=>{
   const r=await apiFetch(`/combat-countries-detail?x0=${x0.toFixed(1)}&y0=${y0.toFixed(1)}&x1=${x1.toFixed(1)}&y1=${y1.toFixed(1)}${state.exportMode?'&export=1':''}`,{signal:ctrl.signal});
   if(!r.ok)return;
   let packed:PackedCountries;
   if(typeof Worker==='undefined')packed=(await import('../../../2026-052-NomosCore/b-code-图引擎/src/country-assets.js')).packCountryBatches((await r.json()).countries||[]);
   else{
    const buffer=await r.arrayBuffer();
    if(ctrl.signal.aborted)return;
    this.ensureCountryWorker();
    const result=await new Promise<{packed:PackedCountries}>((resolve,reject)=>{
     const id=++this.serial;
     this.pending.set(id,{resolve,reject});
     this.worker.postMessage({type:'detail',id,buffer,json:true},[buffer]);
    });
    packed=result.packed;
   }
   if(ctrl.signal.aborted||!this.countryGPU)return;
   this.countryGPU.setDetail(packed,[x0,y0,x1,y1],780);
   if(!blocking)this.redraw();
  })().catch(()=>{}).finally(()=>{if(this.detailPromise===task)this.detailPromise=null;});
  this.detailPromise=task;
  if(blocking)await task;
 }
 private fallbackMap?:SettlementMap;
 private fallbackRows:{id:string;path:Path2D}[]=[];
 private countryPaths(countries:{id:string;rings:number[][][]}[]){
  return countries.map(({id,rings})=>{
   const path=new Path2D();
   for(const ring of rings){
    if(!ring.length)continue;
    path.moveTo(ring[0][0],ring[0][1]);
    for(let i=1;i<ring.length;i++)path.lineTo(ring[i][0],ring[i][1]);
    path.closePath();
   }
   return {id,path};
  });
 }
 private fillPaths(ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,state:any,selected:string,opponent:string,active:boolean){
  const map:SettlementMap|undefined=state.settled?state.settlementMap:(state.settlementMap||state.warBorderMap);
  const activeSet=new Set<string>(state.combatCountries??[]);
  if(this.fallbackMap!==map){
   this.fallbackMap=map;
   this.fallbackRows=map?[...this.rows.filter(row=>!map.affectedIds.has(row.id)),...this.countryPaths(map.countries)]:[];
  }
  for(const row of map?this.fallbackRows:this.rows){
   if(active&&(row.id===selected||row.id===opponent||activeSet.has(row.id)))continue;
   if(state.soloHighlight&&state.highlightCountry&&row.id!==state.highlightCountry)continue;
   const hi=row.id===state.highlightCountry&&Array.isArray(state.highlightColor);
   const allianceColor=state.preselectRed?.includes(row.id)?'rgb(220,92,92)':state.preselectBlue?.includes(row.id)?'rgb(98,138,224)':undefined;
   ctx.fillStyle=hi?`rgb(${state.highlightColor.join(',')})`:allianceColor??this.color(row.id);
   ctx.globalAlpha=(hi||allianceColor)?.68:!state.settled&&row.id===selected?.72:.55;
   ctx.fill(row.path,'evenodd');
  }
 }
 draw(ctx:CanvasRenderingContext2D,camera:any,state:any){
  const inHist=Boolean(state.regionTimeline)&&(state.regionYear??2000)<2000;
  const showCountries=Boolean(state.combatVisible)||(inHist&&Boolean(state.borders));
  if(!showCountries||!this.data)return;
  const borderOnly=!state.combatVisible&&inHist&&(!state.exportMode||state.regionFill===false);
  const baseState=borderOnly?{...state,regionBorderOnly:true}:state;
  const drawState=!state.combatActive&&state.combatVisible&&(this.redSelection.length||this.blueSelection.length)
   ?{...baseState,preselectRed:this.redSelection,preselectBlue:this.blueSelection}
   :baseState;
  this.lastState=drawState;
  if(this.countryGPU){
   if(this.historicalPreview&&this.historicalPreview.data===this.data){
    this.historicalDetail?.update(this.countryGPU,camera,drawState,this.historicalPreview,this.redraw);
   }
   if(drawState.combatVisible&&!drawState.exportMode&&!drawState.regionInteracting&&(this.historicalYear===null||this.historicalYear>=2000)&&!inHist)void this.prepareDetail(camera,drawState);
   const dpr=Math.min(devicePixelRatio||1,1.5)*(drawState.motionScale??1);
   this.countryGPU.render(camera,drawState.width,drawState.height,dpr,drawState,this.selected,this.opponent,!!drawState.combatActive);
   ctx.canvas.dataset.countryCache=JSON.stringify({geometryBuilds:1,fillBuilds:this.countryGPU.builds,fillHits:this.countryGPU.hits,gpu:true});
   if(drawState.liveComposite){
    this.countryGPU.present(borderOnly&&regionReference(drawState));
    return;
   }
   ctx.drawImage(this.countryGPU.canvas,0,0,drawState.width,drawState.height);
   return;
  }
  const cacheKey=[drawState.combatBounds?.join(),camera.x,camera.y,camera.scale,drawState.width,drawState.height,this.selected,this.opponent,drawState.combatActive,drawState.settled,drawState.preselectRed?.join(','),drawState.preselectBlue?.join(','),(drawState.combatCountries||[]).join(',')].join(':');
  if(this.cacheKey!==cacheKey||this.fallbackMap!==(drawState.settlementMap||drawState.warBorderMap)){this.fillBuilds++;const dpr=Math.min(devicePixelRatio||1,1.5),w=Math.round(drawState.width*dpr),h=Math.round(drawState.height*dpr);if(!this.cache||this.cache.width!==w||this.cache.height!==h){this.cache=document.createElement('canvas');this.cache.width=w;this.cache.height=h;}const c=this.cache.getContext('2d')!;c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,w,h);c.setTransform(dpr/camera.scale,0,0,-dpr/camera.scale,(drawState.width/2-camera.x/camera.scale)*dpr,(drawState.height/2+camera.y/camera.scale)*dpr);this.fillPaths(c,drawState,this.selected,this.opponent,drawState.combatActive);this.cacheKey=cacheKey;}
  else this.fillHits++;
  ctx.canvas.dataset.countryCache=JSON.stringify({geometryBuilds:this.geometryBuilds,fillBuilds:this.fillBuilds,fillHits:this.fillHits});
  ctx.drawImage(this.cache,0,0,drawState.width,drawState.height);
 }
 drawView(ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,camera:{x:number;y:number;scale:number},w:number,h:number,_combatBounds?:[number,number,number,number]|null,stateOverride?:any){
  if(!this.data)return;
  const state=stateOverride||this.lastState||{contourDetail:false};
  const active=state.combatActive??this.active;
  const [selected,opponent]=active&&state.combatPair?.length===2?state.combatPair:[this.selected,this.opponent];
  if(this.countryGPU){
   this.countryGPU.render(camera,w,h,1,state,selected,opponent,active);
   ctx.drawImage(this.countryGPU.canvas,0,0,w,h);
   return;
  }
  if(!this.rows.length)return;
  ctx.save();
  ctx.setTransform(1/camera.scale,0,0,-1/camera.scale,w/2-camera.x/camera.scale,h/2+camera.y/camera.scale);
  this.fillPaths(ctx,state,selected,opponent,active);
  ctx.restore();
 }
 async prepareRecording(){
  this.recordWorker=null;this.recordFrameIndex=0;this.recordPendingBitmap=false;this.exportFolder='';
 }
 initRecordCamera(){
  const w=1920,h=1080;
  const fb=this.recordHost?.getFrontBounds()||this.recordHost?.getSceneBounds()||[0,0,100000,100000];
  const sb=this.recordHost?.getSceneBounds()||fb;
  const eb=this.recordHost?.getEuropeBounds?.()||[-3757032,2504688,6261721,12523442];
  this.recordIntroTime=0;
  const cam=computeIntroCamera(0,eb,sb,fb,w,h);
  const frontCam=computeIntroCamera(INTRO_DURATION,eb,sb,fb,w,h);
  this.recordCamera={...cam};this.targetCamera={...frontCam};this.camVel={x:0,y:0,lnScale:0};this.lastRecordTick=performance.now();
 }
 startRecording(){
  this.initRecordCamera();
  this.recording=true;this.recordPaused=false;this.recordedElapsed=0;this.recordedAt=performance.now();this.recordStatus='';this.exportFolder='';
 }
 syncPlayback(playing:boolean){
  if(!this.recording)return;
  if(playing&&this.recordPaused){
   this.recordPaused=false;this.recordedAt=performance.now();this.lastRecordTick=this.recordedAt;
  }else if(!playing&&!this.recordPaused){
   this.recordPaused=true;this.recordedElapsed+=performance.now()-this.recordedAt;
  }
 }
 stopRecording(){
  this.recording=false;this.recordPaused=false;cancelAnimationFrame(this.recordFrame);
  this.update();
 }
 async exportVideo(endDemo=false){
  if(this.recordHost?.arbitrationFrozen?.()){this.error='请先确认或取消仲裁';this.update();return;}
  if(this.busy||this.saving)return;
  const script=this.recordHost?.exportBattleScript?.()||null;
  if(endDemo){
   this.recording=false;this.recordPaused=false;cancelAnimationFrame(this.recordFrame);
   this.recordHost?.onDemoComplete();
  }
  if(!script){this.error='请先载入战局再导出';this.update();return;}
  this.saving=true;this.error='';this.exportFolder='';
  this.recordStatus='⏳ 正在提交工作流 2K MP4 编译任务到 z-剧本与视频导出…';
  this.update();
  try{
   const res=await apiFetch('/tasks/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({script,output:script.meta.title,width:script.meta.resolution[0],height:script.meta.resolution[1],fps:script.meta.fps})});
   const task=await res.json() as {id:string;error?:string};
   if(!res.ok)throw Error(task.error||'提交导出任务失败');
   await new Promise<void>((resolveTask,rejectTask)=>{
    if(this.exportTimer)clearInterval(this.exportTimer);
    const poll=async()=>{
     try{
      const lr=await apiFetch('/tasks');if(!lr.ok)return;
      const list=await lr.json() as {id:string;state:string;progress:number;message:string;output?:string}[];
      const cur=list.find(t=>t.id===task.id);
      if(!cur)return;
      if(cur.state==='running'||cur.state==='queued'){
       this.recordStatus=`⏳ 正在编译导出 MP4 (${Math.round(cur.progress*100)}%) · ${cur.message}`;
       this.update();return;
      }
      if(this.exportTimer){clearInterval(this.exportTimer);this.exportTimer=null;}
      if(cur.state==='completed'&&cur.output){
       const parts=cur.output.split(/[/\\]/);
       const folderName=parts[parts.length-2]||'battle';
       this.exportFolder=folderName;
       this.recordStatus=`✅ MP4 已导出至 z-剧本与视频导出/${folderName}/combined.mp4`;
       resolveTask();
      }else{
       rejectTask(Error(cur.message||'导出任务失败'));
      }
     }catch(err){
      if(this.exportTimer){clearInterval(this.exportTimer);this.exportTimer=null;}
      rejectTask(err as Error);
     }
    };
    this.exportTimer=setInterval(()=>void poll(),800);
    void poll();
   });
  }catch(e){
   this.error=(e as Error).message;
   this.recordStatus='导出失败';
  }finally{
   this.saving=false;this.update();
  }
 }
 async publishToBilibili(folder:string){
  if(this.saving)return;
  this.saving=true;this.error='';
  this.recordStatus='⏳ 正在检查 B 站登录状态…';
  this.update();
  try{
   const stRes=await apiFetch('/bilibili/status?verify=1');
   const st=await stRes.json() as {loggedIn?:boolean};
   if(!st.loggedIn){
    await apiFetch('/bilibili/login',{method:'POST'});
    throw Error('请先打开左上角 Nomos 控制面板「B站网页自动投稿」，扫描刚生成的登录二维码后再点击存草稿。');
   }
   this.recordStatus='⏳ 正在提交 B 站网页草稿上传任务…';
   this.update();
   const res=await apiFetch('/tasks/bilibili',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({folder,isDraft:true})});
   const task=await res.json() as {id:string;error?:string};
   if(!res.ok)throw Error(task.error||'提交 B 站任务失败');
   await new Promise<void>((resolveTask,rejectTask)=>{
    if(this.exportTimer)clearInterval(this.exportTimer);
    const poll=async()=>{
     try{
      const lr=await apiFetch('/tasks');if(!lr.ok)return;
      const list=await lr.json() as {id:string;state:string;progress:number;message:string;output?:string}[];
      const cur=list.find(t=>t.id===task.id);
      if(!cur)return;
      if(cur.state==='running'||cur.state==='queued'){
       this.recordStatus=`⏳ ${cur.message} (${Math.round(cur.progress*100)}%)`;
       this.update();return;
      }
      if(this.exportTimer){clearInterval(this.exportTimer);this.exportTimer=null;}
      if(cur.state==='completed'){
       this.recordStatus=`✅ ${cur.message}${cur.output?' · '+cur.output:''}`;
       resolveTask();
      }else rejectTask(Error(cur.message||'B 站投稿任务失败'));
     }catch(err){
      if(this.exportTimer){clearInterval(this.exportTimer);this.exportTimer=null;}
      rejectTask(err as Error);
     }
    };
    this.exportTimer=setInterval(()=>void poll(),1000);
    void poll();
   });
  }catch(e){
   this.error=(e as Error).message;
   this.recordStatus='B站投稿未完成';
  }finally{
   this.saving=false;this.update();
  }
 }
 releaseRecording(){this.recording=false;this.recordPaused=false;this.recordPendingBitmap=false;cancelAnimationFrame(this.recordFrame);this.stream?.getTracks().forEach(t=>t.stop());this.chunks=[];if(this.recordWorker){this.recordWorker.terminate();this.recordWorker=null;}}
 end(){this.diplomacy?.dismiss();this.redSelection=[];this.blueSelection=[];this.selected='';this.arrowMode=false;this.token++;this.stopRecording();this.active=false;this.opponent='';this.cacheKey='';this.update();}
}
