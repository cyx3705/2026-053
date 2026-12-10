import {cityAttackOrder} from '../contracts/director.js';
import {settlementEnd} from '../contracts/settlement.js';
import type {BattleCameraKeyframe,BattleDynamicChange,BattleOrderEntry,BattleScript} from '../contracts/battle-script.js';
import {applyCurrentBattleRules,createEmptyBattleScript,hasBattleOrderFaction,isCityAttackOrder,normalizeBattleScript,parseBattleScript,scriptFactions} from '../contracts/battle-script.js';
import type {PanelCommand} from '../../b-code-对战宿主/contracts/panel.js';
import type {ViewSettings} from '../../b-code-对战宿主/contracts/index.js';
import type {MapState} from '../contracts/battle-types.js';
import type {NomosCities} from '../../../2026-052-NomosCore/b-code-图引擎/src/cities.js';
import type {NomosFrontline} from './frontline.js';
import type {CombatArrows} from './combat-arrows.js';
import type {CombatLayer} from './combat-layer.js';
import type {createRecordBridge} from './record-bridge.js';
import type {ResolvedTargetCity} from './battle-orders.js';
import {buildControlRegionEntries,buildSceneFromBattleScript,expandOrderItems,prepareSceneEpochPlans,resolveScriptHistoricalYears,type TransitionVisualPolys} from './battle-compiler-runtime.js';
import {sceneDomainBounds} from './record-intro.js';

interface PlaybackContext {
 frontline:InstanceType<typeof NomosFrontline>;
 arrows:CombatArrows;
 cities:InstanceType<typeof NomosCities>;
 combatLayer:CombatLayer;
 state:MapState;
 sharedMapReady:Promise<unknown>;
 draw():void;
 text:Record<string,string>;
 applyCameraPose(cx:number,cy:number,scale:number):void;
 clearHighlightState():void;
 focusFrontline(overview?:boolean):void;
 restoreFrontLayer(generic?:boolean):void;
 selectLayer(layer:'background'):void;
 updateDataset():void;
 updateLabels():void;
 preferredSurgeKm():number|undefined;
 viewSettings():ViewSettings;
 combatRegionCodes(ids:string[]):(string|undefined)[];
 bridge():ReturnType<typeof createRecordBridge>;
}
export function createBattlePlayback(deps:PlaybackContext){
 const {frontline,arrows,cities,combatLayer,state,sharedMapReady,draw,text,applyCameraPose,clearHighlightState,focusFrontline,restoreFrontLayer,selectLayer,updateDataset,updateLabels,viewSettings,combatRegionCodes}=deps;
 let liveTransitionPolys:Record<string,[number,number][][][]>={};
 let liveTransitionDetails:Record<string,TransitionVisualPolys>={};
 async function syncLiveEpochPlans(){
  if(!frontline.scene||!frontline.modelData)return;
  const previous=frontline.epochPlans;
  const first=previous[0];
  const baseScene={...frontline.scene,bounds:first.scene.bounds,borderBounds:first.scene.borderBounds,
   political:first.scene.political,controlStyle:first.scene.controlStyle,factions:frontline.initialFactions,participants:first.scene.participants};
  const {plans,transitionPolys,transitionDetails}=await prepareSceneEpochPlans(combatLayer.data,cities.data?.cities||[],baseScene,first.model,undefined,{previous});
  liveTransitionPolys=transitionPolys;
  liveTransitionDetails=transitionDetails;
  frontline.setEpochPlans(plans);
  const active=frontline.activeFactions();
  const hasSides=active.red.length>0&&active.blue.length>0;
  state.combatPair=hasSides?[active.red[0]||active.blue[0]||'Austria',active.blue[0]||active.red[0]||'Austria']:[];
  state.combatCountries=hasSides?[...active.red,...active.blue]:undefined;
  state.combatBounds=frontline.scene.bounds;
  state.combatActive=hasSides&&!frontline.scene?.showcase;
  frontline.active=state.combatActive;
  combatLayer.active=state.combatActive;
 }

 type LiveScriptEvent={time:number;seq:number;kind:'dyn'|'order'|'camera';dyn?:{fieldStrength?:number;temperature?:number;temperatureMin?:number;surgeKm?:number};order?:BattleOrderEntry;camera?:BattleCameraKeyframe};
 let liveScriptPlan:{script:BattleScript;events:LiveScriptEvent[];appliedIdx:number;lastTime:number}|null=null;
 let liveScriptBusy=false;
 async function advanceLiveScriptTo(targetTime:number,seek=false){
  if(!liveScriptPlan||liveScriptBusy)return;
  liveScriptBusy=true;
  try{
   const plan=liveScriptPlan;
   while(plan===liveScriptPlan&&plan.appliedIdx<plan.events.length){
    const ev=plan.events[plan.appliedIdx];
    if(ev.time>(frontline.scene?.settlement?.time??Infinity))break;
    if(ev.time>targetTime+1e-4)break;
    if(seek&&ev.kind!=='camera')await deps.bridge().waitForSimulationAt(ev.time);
    if(ev.kind==='dyn'&&ev.dyn){
     if(ev.dyn.fieldStrength!==undefined)frontline.setFieldStrength(ev.dyn.fieldStrength);
     if(ev.dyn.temperature!==undefined||ev.dyn.temperatureMin!==undefined||ev.dyn.surgeKm!==undefined){
      frontline.setTemperature(ev.dyn.temperature??frontline.temperature,ev.dyn.temperatureMin,ev.dyn.surgeKm);
     }
    }else if(ev.kind==='order'&&ev.order){
     await deps.bridge().prepareFullCityAttackGrid(ev.order);
     const items=expandOrderItems(ev.order,arrows,frontline);
     if(items.length&&frontline.workerReady){
      await frontline.addArrows(items,{atTime:ev.time,ignoreCap:true});
     }
    }else if(ev.kind==='camera'&&ev.camera){
     const c=ev.camera;
     if(c.mode==='focus'&&c.center){
      const w=Math.max(1,state.width),h=Math.max(1,state.height);
      const sb=sceneDomainBounds(frontline.scene,frontline.scene.bounds,state.projection==='globe')||frontline.scene.bounds;
      const fitScale=c.scale??Math.max((sb[2]-sb[0])/w,(sb[3]-sb[1])/h)*1.08;
      applyCameraPose(c.center[0],c.center[1],fitScale);
     }else if(c.mode==='overview'){
      focusFrontline(true);
     }else if(c.mode==='theater'||c.mode==='auto'){
      focusFrontline(false);
     }
    }
    plan.appliedIdx++;
   }
   if(plan===liveScriptPlan)plan.lastTime=targetTime;
  }finally{liveScriptBusy=false;}
 }
 async function loadBattleScriptLive(script:BattleScript,autoPlay=true){
  const {regionYear,cityYear}=resolveScriptHistoricalYears(script.meta);
  await sharedMapReady;await combatLayer.loadDataset(regionYear);
  frontline.pause();arrows.cancel();
  const {scene,model}=await buildSceneFromBattleScript(script);
  state.regionYear=regionYear;
  state.regionTimeline=regionYear<2000;
  await cities.setHistoricalYear(cityYear);
  state.dataset='europe';state.region='europe';selectLayer('background');updateDataset();
  const participants=scene.participants||[];
  const factions=scriptFactions({pair:participants as [string,string],factions:scene.factions,scenario:scene.scenario?.generator});
  const isPeacetime=!!scene.peacetime;
  const isShowcase=!!(scene as any).showcase||(!isPeacetime&&participants.length<2);
  frontline.loadSession(scene,model,isPeacetime?[]:isShowcase?combatRegionCodes(participants):buildControlRegionEntries(combatLayer.data,factions));
  restoreFrontLayer(!!scene.generic);
  state.combatVisible=true;
  state.combatBounds=scene.bounds;
  state.combatPair=isPeacetime?[]:participants;
  state.combatCountries=(isShowcase||isPeacetime)?undefined:[...factions.red,...factions.blue];
  state.combatActive=!isShowcase&&!isPeacetime;
  frontline.active=state.combatActive;
  combatLayer.generic=true;
  combatLayer.selected=participants[0]||'';
  combatLayer.opponent=(isShowcase||isPeacetime)?'':(participants[1]||'');
  combatLayer.active=state.combatActive;
  combatLayer.show(true);
  if(!isShowcase)await syncLiveEpochPlans();
  if(isShowcase&&!isPeacetime){
   (state as any).highlightCountry=participants[0]||'China';
   (state as any).highlightColor=[196,48,43];
   (state as any).soloHighlight=false;
  }else{
   clearHighlightState();
  }
  resetLiveDynamics();
  const events:LiveScriptEvent[]=[];let seq=0;
  for(const d of script.dynamicsChanges||[])events.push({time:d.time,seq:seq++,kind:'dyn',dyn:d});
  for(const o of script.orders||[])events.push({time:o.time,seq:1000+seq++,kind:'order',order:o});
  for(const k of script.cameras||[])events.push({time:k.time,seq:2000+seq++,kind:'camera',camera:k});
  events.sort((a,b)=>a.time!==b.time?a.time-b.time:a.seq-b.seq);
  liveScriptPlan={script,events,appliedIdx:0,lastTime:0};
  if(!isShowcase&&!isPeacetime){
   await deps.bridge().waitUntil(()=>!!frontline.workerReady&&!!frontline.colors,'场景初始化');
  }
  await advanceLiveScriptTo(0);
  const firstCam=(script.cameras||[]).find(k=>k.time<=1e-6);
  if(!firstCam)focusFrontline();
  text.frontStatus=(script.meta.title||'已编译场景')+' · '+Math.round(script.meta.duration)+' 秒';
  if(autoPlay)frontline.play();
  combatLayer.update();
  draw();
 }
 let liveInitialDynamics:BattleScript['initialDynamics']={fieldStrength:1,temperature:1,temperatureMin:0};
 let liveDynamicChanges:BattleDynamicChange[]=[];
 let liveCameras:BattleCameraKeyframe[]=[];
 function resetLiveDynamics(){
  liveInitialDynamics={fieldStrength:frontline.fieldStrength,temperature:frontline.temperature,temperatureMin:frontline.temperatureMin,surgeKm:frontline.surgeKm};
  liveDynamicChanges=[];
  liveCameras=[];
 }
 function recordLiveCamera(cam:Omit<BattleCameraKeyframe,'id'|'time'>&{time?:number}){
  const t=Math.max(0,Math.round((cam.time??frontline.time)*10)/10);
  const existing=liveCameras.find(k=>Math.abs(k.time-t)<0.05);
  const entry:BattleCameraKeyframe={id:existing?.id||`cam-${liveCameras.length+1}`,time:t,mode:cam.mode,...(cam.center?{center:[...cam.center] as [number,number]}:{}),...(cam.scale!==undefined?{scale:cam.scale}:{})};
  if(existing)Object.assign(existing,entry);
  else liveCameras.push(entry);
 }
 function recordLiveDynamicChange(patch:{fieldStrength?:number;temperature?:number;temperatureMin?:number;surgeKm?:number}){
  if(!state.combatActive||!frontline.scene)return;
  const t=Math.max(0,Math.round(frontline.time*10)/10);
  if(t<=0.05){Object.assign(liveInitialDynamics,patch);return;}
  const last=liveDynamicChanges.find(d=>Math.abs(d.time-t)<0.05);
  if(last)Object.assign(last,patch);
  else liveDynamicChanges.push({id:'dyn-'+(liveDynamicChanges.length+1),time:t,...patch});
 }
 async function attackCities(target:ResolvedTargetCity){
  const scene=frontline.scene;
  if(!scene||!state.combatActive||frontline.frozen)throw Error('请在交战期间选择目标城市');
  if(frontline.clockAt().activeTransition)throw Error('请在外交转场结束后选择目标城市');
  const bridge=deps.bridge();
  const plan=await bridge.planCityAttackAt(target);
  const time=frontline.time;
  const order={...cityAttackOrder(plan),id:'ord-'+crypto.randomUUID(),time};
  if(!await bridge.stageBattleOrders([order],false))throw Error('未能下达城市进攻指令');
  if(scene!==frontline.scene)throw Error('交战场景已改变');
  liveScriptPlan?.script.orders.push(order);
  frontline.writeSituation({time,title:order.caption,point:[target.x,target.y],side:order.side,orderId:order.id});
  frontline.play();
  return order.caption;
 }
 function buildLiveBattleScript(durationOverride?:number):BattleScript|null{
  if(!frontline.scene)return null;
  const p=frontline.scene.participants as [string,string]|undefined;
  const initFactions=frontline.initialFactions??(p&&p.length>=2?{red:[p[0]],blue:[p[1]]}:undefined);
  const isPeacetime=!!frontline.scene.peacetime||!initFactions?.red?.length||!initFactions?.blue?.length;
  const isMulti=!!initFactions&&(initFactions.red.length>1||initFactions.blue.length>1);
  const maxDur=frontline.scene.scenario.duration||300;
  const dur=frontline.scene.settlement?settlementEnd(frontline.scene.settlement):durationOverride!==undefined?Math.max(2,Math.min(maxDur,durationOverride)):maxDur;
  const bs=createEmptyBattleScript({
   ...(isPeacetime?{scenario:'peacetime' as const}:isMulti?{factions:initFactions}:{pair:[initFactions!.red[0],initFactions!.blue[0]]}),
   title:frontline.scene.title,
   trafficRevision:frontline.modelData?.trafficRevision,
   landscapeModel:frontline.modelData?.landscapeModel,
   thermalDamping:frontline.modelData?.thermalDamping,
   seed:frontline.modelData?.dynamics?.seed??47,
   duration:dur,
   fps:liveScriptPlan?.script.meta.fps??30,
   resolution:liveScriptPlan?.script.meta.resolution??[2560,1440],
   ...(combatLayer.historicalYear!==null?{historicalYear:combatLayer.historicalYear}:{}),
   includeIntro:liveScriptPlan?.script.meta.includeIntro??true,
   view:viewSettings()
  },liveInitialDynamics);
  bs.dynamicsChanges=liveDynamicChanges.filter(d=>d.time<=dur+1e-6).map(d=>({...d}));
  bs.situations=(frontline.situations||[]).filter(s=>s.time<=dur+1e-6).map((s,i)=>({...s,id:s.id||`sit-${i+1}`}));
  if(frontline.chronicles?.length)bs.chronicles=frontline.chronicles.filter(e=>e.time<=dur+1e-6).map(e=>({...e}));
  bs.cameras=liveCameras.filter(k=>k.time<=dur+1e-6).map(k=>({...k,...(k.center?{center:[...k.center] as [number,number]}:{})}));
  bs.orders=(frontline.scene.scenario.commands||[])
   .filter((c:any)=>!c.cityAttack&&(((c.pointPush||c.encirclePush||c.cityPush)&&(Array.isArray(c.point)||Array.isArray(c.target)))||(Array.isArray(c.from)&&Array.isArray(c.to)))&&hasBattleOrderFaction(c)&&c.start<=dur+1e-6&&(!liveScriptPlan||!c.orderId))
   .map((c:any,i:number)=>(c.pointPush||c.encirclePush||c.cityPush)&&(Array.isArray(c.point)||Array.isArray(c.target))
    ?{id:c.id||`ord-${i+1}`,time:c.start,kind:(c.encirclePush?'encircle':'pressure') as 'encircle'|'pressure',actor:c.actor,side:c.side,point:(Array.isArray(c.point)?[c.point[0],c.point[1]]:[c.target[0],c.target[1]]) as [number,number],...(Array.isArray(c.target)?{target:[c.target[0],c.target[1]] as [number,number]}:{}),pressure:c.pressure,duration:c.duration,sectorMetres:c.sectorMetres,...(c.cityPush?{cityPush:true as const}:{}),caption:c.caption}
    :{
     id:c.id||`ord-${i+1}`,time:c.start,kind:(c.kind==='defend'?'defend':'attack') as 'attack'|'defend',
     actor:c.actor,side:c.side,from:[c.from[0],c.from[1]] as [number,number],to:[c.to[0],c.to[1]] as [number,number],
     duration:c.duration,sectorMetres:c.sectorMetres,pressureGroundMetresPerSecond:c.pressureGroundMetresPerSecond,caption:c.caption
    });
  if(liveScriptPlan){
   const source=liveScriptPlan.script;
   bs.orders=[...structuredClone(source.orders),...bs.orders];
   bs.cameras=liveCameras.length?bs.cameras:structuredClone(source.cameras);
   bs.dynamicsChanges=[...structuredClone(source.dynamicsChanges),...bs.dynamicsChanges.filter(d=>!source.dynamicsChanges.some(original=>Math.abs(d.time-original.time)<.05))];
  }else{
   const cityAttacks=(frontline.scene.scenario.scriptOrders??[]).filter(o=>isCityAttackOrder(o)&&o.time<=dur+1e-6);
   bs.orders.push(...structuredClone(cityAttacks));
  }
  if(frontline.scene.transitions?.length)bs.transitions=frontline.scene.transitions.filter(tr=>tr.time<=dur+1e-6).map(tr=>({...tr}));
  if(frontline.scene.settlement)bs.settlement=frontline.scene.settlement;
  return bs;
 }

 async function execute(command:Extract<PanelCommand,{kind:'import'|'seek'|'situation'}>){
  if(command.kind==='seek'){
   if(!frontline.scene||!Number.isFinite(command.time)||command.time<0||(frontline.scene.settlement&&command.time>frontline.scene.scenario.duration))throw Error('无效交战时间');
   frontline.pause();
   if(command.time>frontline.scene.scenario.duration){frontline.openEnded=true;frontline.scene.scenario.duration=command.time;if(liveScriptPlan)liveScriptPlan.script.meta.duration=command.time;}
   if(liveScriptBusy)await deps.bridge().waitUntil(()=>!liveScriptBusy,'当前剧本事件');
   const openEnded=frontline.openEnded;
   const crossesDynamicChange=!liveScriptPlan&&liveDynamicChanges.some(d=>d.time>command.time&&d.time<=frontline.time+.05);
   if(crossesDynamicChange){
    const recorded=buildLiveBattleScript();
    if(recorded)await loadBattleScriptLive(recorded,false);
   }else if(liveScriptPlan&&command.time<liveScriptPlan.lastTime-1e-6){
    const source=liveScriptPlan.script;
    const recorded=frontline.scene.showcase?null:buildLiveBattleScript();
    await loadBattleScriptLive(recorded?{...source,orders:recorded.orders,dynamicsChanges:recorded.dynamicsChanges,
     situations:recorded.situations,chronicles:recorded.chronicles,transitions:recorded.transitions,settlement:recorded.settlement}:source,false);
   }
   frontline.openEnded=openEnded;
   if(liveScriptPlan){
    await advanceLiveScriptTo(command.time,true);
   }
   await deps.bridge().waitForSimulationAt(command.time);
   draw();return;
  }
  if(command.kind==='situation'){if(!frontline.scene)throw Error('请先开始交战后再写入态势');frontline.writeSituation({title:command.title,text:command.text,time:command.time});updateLabels();return;}
  if(command.kind==='import'){
   const raw=command.scene as any;
   let script:BattleScript|null=null;
   if(typeof raw==='string'){
    script=parseBattleScript(raw);
   }else if(raw&&typeof raw==='object'&&raw.version===1&&raw.meta){
    script=normalizeBattleScript(raw);
   }else if(raw&&typeof raw==='object'&&raw.schemaVersion===8&&Array.isArray(raw.scenario?.commands)){
    const participants=Array.isArray(raw.participants)&&raw.participants.length>=2?raw.participants as [string,string]:undefined;
    const converted=createEmptyBattleScript({...(participants?{pair:participants}:{scenario:'showcase'}),title:String(raw.title||'已编译场景'),seed:Number(raw.scenario?.seed??47),duration:Number(raw.scenario?.duration??180),fps:Number(raw.scenario?.fps??30),resolution:Array.isArray(raw.scenario?.resolution)&&raw.scenario.resolution.length===2?raw.scenario.resolution:[2560,1440],includeIntro:true});
    converted.situations=Array.isArray(raw.scenario?.situations)?raw.scenario.situations:[];
    converted.orders=raw.scenario.commands.filter((c:any)=>Array.isArray(c.from)&&Array.isArray(c.to)&&hasBattleOrderFaction(c)).map((c:any,i:number)=>({id:c.id||`ord-${i+1}`,time:Number(c.start||0),kind:c.kind==='defend'?'defend':'attack',actor:c.actor,side:c.side,from:c.from,to:c.to,duration:c.duration,sectorMetres:c.sectorMetres,pressureGroundMetresPerSecond:c.pressureGroundMetresPerSecond,caption:c.caption}));
    script=converted;
   }else{
    throw Error('请载入有效的 .nomos 剧本或 JSON 场景文件');
   }
   applyCurrentBattleRules(script,deps.preferredSurgeKm());
   await loadBattleScriptLive(script,true);
   text.frontStatus='已载入场景：'+(script.meta.title||'未命名战局');
   draw();return;
  }
 }
 return {
  syncLiveEpochPlans, loadBattleScriptLive, advanceLiveScriptTo, resetLiveDynamics, recordLiveDynamicChange, recordLiveCamera, attackCities, buildLiveBattleScript, execute,
  get plan(){return liveScriptPlan;},
  clear(){liveScriptPlan=null;},
  get transitionDetails(){return liveTransitionDetails;},
  get transitionPolys(){return liveTransitionPolys;}
 };
}
