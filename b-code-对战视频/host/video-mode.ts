import {readFile,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {HOST,ROOT,WEB} from '../../b-code-对战宿主/src/paths.js';
import {CudaSession,cudaAddon,solverMode} from './cuda-session.js';
import {listBgmCatalog,renderBattleSoundtrack,resolveBgmTrack} from './bgm.js';
import {inheritsViewerDynamics,readScriptAssets,writeBattleScriptFile} from './script-assets.js';
import {isVideoFileInput,resolveInputPath} from '../../b-code-对战宿主/src/video-input-path.js';
import type {ExportLaneService,VideoHostMode} from '../../b-code-对战宿主/src/video-mode-host.js';
import {applyCurrentBattleRules,BATTLE_TERRAIN_LAYERS,battleScriptForStorage,normalizeBattleScript,parseBattleScript,viewerSettingsToDefaults} from '../contracts/battle-script.js';
import type {BattleScript} from '../contracts/battle-script.js';
import type {ViewSettings} from '../../b-code-对战宿主/contracts/index.js';

/* A script render lights itself from its own bounds (explicit `sunLon` still
   wins); it must not inherit the sun a live session left in viewer settings. */
function scriptLightingView(script:BattleScript):Partial<ViewSettings>{
 return script.meta.view?.sunLon!==undefined?{}:{sunLonFromScene:true};
}

async function inputScript(input:unknown,sourceFile?:string){
 if(isVideoFileInput(input)){
  sourceFile=resolveInputPath(input,sourceFile?dirname(sourceFile):ROOT);
  input=await readFile(sourceFile,'utf8');
 }
 const assets=sourceFile?await readScriptAssets(sourceFile):undefined;
 const script=typeof input==='string'?parseBattleScript(input.trimStart(),{assets,requireAssets:true}):normalizeBattleScript(input,assets,true);
 const useViewerDynamics=script.meta.inheritViewerDynamics===true||inheritsViewerDynamics(input,Boolean(assets));
 return {script,useViewerDynamics};
}

function openBattleLane(url:string,backend:ReturnType<typeof solverMode>):ExportLaneService{
 const audit=backend==='audit';
 const cuda=backend==='cpu'?undefined:new CudaSession(url,audit);
 return {
  configure(params,channelUrl){
   if(cuda){params.set('cuda',channelUrl+'/step');params.set('audit',audit?'1':'0');}
   else params.set('solver','cpu');
  },
  dispatch(path,request,response){
   if(!cuda||path!=='/step')return false;
   void cuda.handle(request,response);
   return true;
  },
  isError(text){return Boolean(cuda)&&text.startsWith('Frontline CUDA');},
  finish:cuda?async page=>{
   const compared=audit?await page.evaluate(()=>(window as any).nomos.frontline.colors?.auditCompared??0):0;
   return {key:'cuda',metadata:{audit},page:{...cuda.stats,compared}};
  }:undefined,
  close(){cuda?.close();}
 };
}

export const battleVideoMode:VideoHostMode={
 id:'battle',
 resolvePayloadPaths:(payload,directory)=>isVideoFileInput(payload)?resolveInputPath(payload,directory):payload,
 async prepare(input,settings,_host,sourceFile){
  if(input===undefined||input===null||input==='')throw Error('导出须提供对战剧本');
  const persisted=viewerSettingsToDefaults(settings);
  const {script,useViewerDynamics}=await inputScript(input,sourceFile);
  if(useViewerDynamics){
   const {fieldStrength,temperatureMin,temperature}=persisted.dynamics;
   if(fieldStrength!==undefined)script.initialDynamics.fieldStrength=fieldStrength;
   if(temperatureMin!==undefined)script.initialDynamics.temperatureMin=temperatureMin;
   if(temperature!==undefined)script.initialDynamics.temperature=temperature;
   delete script.meta.inheritViewerDynamics;
  }
  applyCurrentBattleRules(script,persisted.dynamics.surgeKm);
  const backend=solverMode();
  const files=['battle-viewer','frontline-worker','combat-countries-worker'].map(name=>join(WEB,name+'.js'));
  const tracks=new Set(script.music?.flatMap(cue=>cue.track?[cue.track]:[])??[]);
  if(tracks.size){
   const catalog=await listBgmCatalog();
   for(const track of tracks)files.push((await resolveBgmTrack(track,catalog)).absPath);
  }
  if(backend!=='cpu')files.push(join(WEB,'frontline-export-worker.js'),join(HOST,'dist/cuda-worker.js'),cudaAddon);
  return {
   title:script.meta.title,
   duration:script.meta.duration,
   fps:script.meta.fps,
   resolution:script.meta.resolution,
   includeIntro:script.meta.includeIntro!==false,
   includeOutro:true,
   view:{...script.meta.view,...scriptLightingView(script),layers:{...BATTLE_TERRAIN_LAYERS,...script.meta.view?.layers}},
   persistedView:{...persisted.view,sunLon:undefined},
   identity:script,
   fingerprint:{files,viewerEntry:'battle-viewer.js',backend,trafficRevision:script.meta.trafficRevision},
   openLane:url=>openBattleLane(url,backend),
   needsReplay:frame=>!frame.camera,
   async stage(folder){
    await writeBattleScriptFile(join(folder,'compiled-script.nomos'),script);
    await writeFile(join(folder,'compiled-script.json'),JSON.stringify(battleScriptForStorage(script)),'utf8');
    return 'compiled-script.json';
   },
   soundtrack:script.music?.length?async(output,times,signal)=>{
    const mix=await renderBattleSoundtrack(script.music!,output,{...times,format:'aac'},signal);
    return mix.segments.map(s=>({track:s.relPath,videoStart:s.startT,videoEnd:s.endT,trackStart:s.clipStart}));
   }:undefined
  };
 }
};
