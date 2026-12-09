import {allocateExportFolder} from './export-folder.js';
import {coverPathFor4x3} from './export-directory.js';
export {allocateExportFolder} from './export-folder.js';
import {createHostMap} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/host-map.js';
import {createLaneEncoder,type LaneSegmentTimings} from './lane-encoder.js';
import {resolveVideoInput,stagedPayloadPath} from './video-modes.js';
import type {PreparedVideo} from './video-mode-host.js';
import {launchRenderBrowser,type Browser,type JSHandle,type Page} from './render-browser.js';
import {spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {availableParallelism} from 'node:os';
import {availableMiB,planExportMemory,retryExportMemory} from './export-memory.js';
import {rm,rmdir,mkdir,readFile,readdir,writeFile,rename,stat} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {hashFile,hashRenderInput,mapDataFingerprint,renderBundleFiles,renderIdentity} from './render-fingerprint.js';
import {createHash,randomUUID} from 'node:crypto';
import {createServer as createHttpServer} from 'node:http';
import {resolve,join,relative} from 'node:path';
import {once} from 'node:events';
import {BATTLE_FIELD_BIN,DATA,EXPORTS,HOST,WEB,ROOT,COMPUTE,RUNTIME} from './paths.js';
import type {ExportConfig,FrameConfig,VideoRenderAPI,RenderMusicSegment,ViewSettings} from '../contracts/index.js';
import {economyOverlaySetting,waterOverlaySetting} from '../contracts/panel.js';
interface RecordFile {
 identity:string;
 config:ExportConfig;
 format?:{start:number;duration:number;width:number;height:number;fps:number;view?:ViewSettings};
 streams?:{videoCodec:string;audioCodec:string|null};
 music?:RenderMusicSegment[];
 clips:{file:string;frames:number;sha:string;elapsedMs?:number;worker?:number}[];
 completedFrames?:number;
 timing?:{workers:number;prefixMs:number;checkpointsSaved:number;checkpointsRestored:number;frameSegments:number;
  memoryAttempts?:ReturnType<typeof planExportMemory>[];wallMs?:number;finalMuxValidateMs?:number;segments?:Record<string,LaneSegmentTimings>};
 modeId?:string;
 schemaVersion?:1;
 payloadFile?:string|null;
}
const hash=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');

async function renameWithRetry(fromPath:string,toPath:string){
 for(let attempt=0;attempt<10;attempt++){
  try{await rename(fromPath,toPath);return;}
  catch(err:unknown){
   const code=(err as NodeJS.ErrnoException)?.code;
   if(attempt===9||(code!=='EBUSY'&&code!=='EPERM'&&code!=='EACCES'))throw err;
   await new Promise(r=>setTimeout(r,150*(attempt+1)));
  }
 }
}

async function fingerprint(inputs:PreparedVideo['fingerprint'],signal:AbortSignal){
 const values:string[]=[];
 async function walk(dir:string){
  if(!existsSync(dir))return;
  for(const entry of await readdir(dir,{withFileTypes:true})){
   signal.throwIfAborted();
   const p=join(dir,entry.name);
   if(entry.isDirectory())await walk(p);
   else{const s=await stat(p);values.push(relative(ROOT,p).replaceAll('\\','/')+':'+s.size+':'+s.mtimeMs);}
  }
 }

 for(const dir of inputs.directories??[])await walk(dir);
 const files=['main','coastline-worker','field-worker','region-worker','line-render-worker','water-worker','record-worker','country-pack-worker'].map(name=>join(WEB,name+'.js'));
 files.push(COMPUTE,BATTLE_FIELD_BIN,resolve(HOST,'dist/export.js'),resolve(HOST,'dist/base/map-geometry-worker.js'),...inputs.files);
 values.push(await mapDataFingerprint(DATA,signal,inputs.trafficRevision));
 for(const path of await renderBundleFiles(WEB,files,inputs.viewerEntry))values.push(relative(ROOT,path).replaceAll('\\','/')+':'+await hashRenderInput(path,signal));
 if(inputs.backend)values.push(inputs.backend);
 return hash(values.sort().join('\n'));
}

async function run(cmd:string,args:string[],signal:AbortSignal){
 const p=spawn(cmd,args,{windowsHide:true,signal,stdio:['ignore','pipe','pipe']});
 let out='',err='';
 p.stdout.on('data',b=>out+=b);
 p.stderr.on('data',b=>err=(err+b).slice(-10000));
 const [code]=await once(p,'close');
 if(code!==0)throw Error(err||cmd+' failed');
 return out;
}

let cachedFallbackEncoderArgs:string[]|null=null;
function resolveFallbackEncoderArgs():string[]{
 if(cachedFallbackEncoderArgs)return cachedFallbackEncoderArgs;
 const candidates:string[][]=[
  ['h264_nvenc','-preset','p4','-cq','20'],
  ['h264_qsv','-preset','veryfast','-global_quality','20'],
  ['h264_amf','-quality','speed'],
  ['libx264','-threads','0','-preset','veryfast','-crf','20']
 ];
 for(const args of candidates){
  const probe=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=black:s=256x256:d=0.1:r=30','-c:v',...args,'-pix_fmt','yuv420p','-f','null','-'],{windowsHide:true});
  if(probe.status===0){cachedFallbackEncoderArgs=args;return args;}
 }
 cachedFallbackEncoderArgs=['libx264','-threads','0','-preset','veryfast','-crf','20'];
 return cachedFallbackEncoderArgs;
}

function check(signal:AbortSignal){signal.throwIfAborted();}

function definedOnly<T extends Record<string,unknown>>(obj?:T):Partial<T>{
 if(!obj)return {};
 const out:Record<string,unknown>={};
 for(const [k,v] of Object.entries(obj))if(v!==undefined)out[k]=v;
 return out as Partial<T>;
}

/** Merge display/view settings with latest webpage settings (`viewer-settings.json`) overriding stale script snapshots, while explicit call-site `configView` wins last. */
export function mergeExportView(persistedView?:ViewSettings,scriptView?:ViewSettings,configView?:ViewSettings):ViewSettings{
 const mergedLayers:Record<string,boolean>={};
 for(const view of [scriptView,persistedView,configView]){
  if(view?.layers){
   for(const [k,v] of Object.entries(view.layers))if(k!=='arrows'&&typeof v==='boolean')mergedLayers[k]=v;
  }
  if(view?.layer==='boundary'&&view.layers?.boundaryOverlay===undefined)mergedLayers.boundaryOverlay=true;
  if(view?.layer==='frontfield'&&view.layers?.frontfieldOverlay===undefined)mergedLayers.frontfieldOverlay=true;
  const water=waterOverlaySetting(view?.layer,view?.layers);
  if(water!==undefined)mergedLayers.waterOverlay=water;
  const economy=economyOverlaySetting(view?.layer,view?.layers);
  if(economy!==undefined)mergedLayers.economyOverlay=economy;
 }
 const baseView:ViewSettings={
  ...definedOnly(scriptView as Record<string,unknown>|undefined),
  ...definedOnly(persistedView as Record<string,unknown>|undefined),
  ...definedOnly(configView as Record<string,unknown>|undefined),
  showArrows:false,
  displayQuality:configView?.displayQuality??scriptView?.displayQuality??2,
  ...(Object.keys(mergedLayers).length?{layers:mergedLayers}:{})
 };
 if(baseView.layer==='economy'||baseView.layer==='boundary'||baseView.layer==='frontfield'||baseView.layer==='coast'){
  baseView.layer='background';
 }
 return baseView;
}

export function capWorkersForVram(requestedWorkers:number,freeMiB:number|null,pixels:number):number{
 if(freeMiB===null||!Number.isFinite(freeMiB)||pixels<2560*1440)return requestedWorkers;
 if(freeMiB<5*1024)return Math.min(requestedWorkers,1);
 if(freeMiB<7*1024)return Math.min(requestedWorkers,2);
 if(freeMiB<8704)return Math.min(requestedWorkers,3);
 return requestedWorkers;
}

// This host-local ceiling is calibrated for an output format. Short clips and low-memory
// runs can still choose fewer pages; an explicitly requested lane count takes precedence.
export function calibratedWorkerCeiling(profile:unknown,width:number,height:number,fps:number){
 const p=profile as {width?:number;height?:number;fps?:number;maxWorkers?:number}|null;
 if(p?.width!==width||p.height!==height||p.fps!==fps)return undefined;
 const limit=p.maxWorkers;
 return typeof limit==='number'&&Number.isInteger(limit)&&limit>=1&&limit<=4?limit:undefined;
}

export function exportSegmentFrames(frames:number,fps:number):number[]{
 if(!frames)return [0];
 // Checkpoint the video every ten seconds or less. Independent of encoder
 // lanes, scene events and available VRAM, so retries keep the same files.
 const count=Math.max(Math.ceil(frames/(fps*10)),frames>=240?4:1);
 return Array.from({length:count+1},(_,index)=>Math.round(index*frames/count));
}

// Segments stay intact. Only the boundaries between contiguous render lanes move.
export function exportLaneCuts(segments:{name:string;count:number}[],workers:number,report?:RecordFile){
 const prior=new Map((report?.clips??[]).map(clip=>[clip.file,clip]));
 const measured=report?.timing?.workers===workers&&prior.size===segments.length&&segments.every(seg=>{
  const clip=prior.get(seg.name);
  return clip?.frames===seg.count&&Number.isFinite(clip.elapsedMs)&&clip.elapsedMs!>0;
 });
 const prefix=[0];
 for(const seg of segments)prefix.push(prefix[prefix.length-1]+(measured?prior.get(seg.name)!.elapsedMs!:seg.count));
 const total=prefix[prefix.length-1];
 // Later lanes replay a longer prefix before their first frame. Cap the estimate
 // so a machine stall in the reference cannot leave a lane with almost no work.
 const warmup=measured&&Number.isFinite(report?.timing?.prefixMs)
  ?Math.max(0,Math.min(report!.timing!.prefixMs,total/(2*workers))):0;
 const cuts=[0];
 for(let i=1;i<workers;i++){
  const target=total*i/workers+warmup*i*(workers-i)/(2*(workers-1));
  const limit=segments.length-(workers-i);
  let cut=cuts[i-1]+1;
  while(cut<limit&&Math.abs(prefix[cut+1]-target)<Math.abs(prefix[cut]-target))cut++;
  cuts.push(cut);
 }
 return [...cuts,segments.length];
}

// Runs in the render page. A verified clip can rebuild display history without reading pixels back.
async function renderRawFrames({seg,frame,start,endTime,fps,chunkUrl}:{
 seg:{begin:number;count:number;isIntro:boolean;isOutro?:boolean};frame:FrameConfig;start:number;endTime?:number;fps:number;chunkUrl?:string;
}){
 const api=(window as unknown as {nomosRender:VideoRenderAPI}).nomosRender;
 for(let i=0;i<seg.count;i++){
  if(seg.isIntro)await api.renderIntroAt?.(i/fps,frame);
  else if(seg.isOutro)await api.renderOutroAt?.(i/fps,frame,endTime);
  else await api.renderAt(start+(seg.begin+i)/fps,frame,i+1<seg.count?start+(seg.begin+i+1)/fps:undefined);
  if(!chunkUrl)continue;
  const canvas=document.getElementById('renderSurface') as HTMLCanvasElement;
  const pixels=canvas.getContext('2d')!.getImageData(0,0,frame.width,frame.height);
  const response=await fetch(chunkUrl,{method:'POST',body:pixels.data.buffer});
  if(!response.ok)throw Error('Frame upload failed: '+response.status);
 }
}

export async function exportVideo(url:string,config:ExportConfig,signal:AbortSignal,progress:(value:number,message:string)=>void,
 afterVideo?:(video:string,page?:Page,coverPath?:string,coverPath4x3?:string)=>Promise<void>,
 prepareCover?:(firstClip:string,folder:string,output:string,page:Page)=>Promise<{coverPath4x3?:string}>){
 const exportStarted=performance.now();
 if(config.workers!==undefined&&(!Number.isInteger(config.workers)||config.workers<1||config.workers>9))throw Error('Export workers must be an integer from 1 to 9');
 const persistedPath=join(RUNTIME,'viewer-settings.json');
 let persistedRaw:Record<string,unknown>|null=null;
 if(existsSync(persistedPath)){try{persistedRaw=JSON.parse(await readFile(persistedPath,'utf8'));}catch{}}
 const {mode,payload,sourceFile}=await resolveVideoInput(config);
 const prepared=await mode.prepare(payload,persistedRaw,{map:createHostMap((path,init)=>fetch(new URL(path,url),init))},sourceFile);
 const {duration:scenarioDuration,fps:scenarioFps,resolution:scenarioRes}=prepared;
 const baseView=mergeExportView(prepared.persistedView,prepared.view,config.view);

 const start=config.start??0,duration=config.duration??scenarioDuration,fps=config.fps??scenarioFps,width=config.width??scenarioRes[0],height=config.height??scenarioRes[1];
 if(![start,duration,fps,width,height].every(Number.isFinite)||start<0||duration<=0||start+duration>scenarioDuration||!Number.isInteger(fps)||fps<1||fps>120||!Number.isInteger(width)||!Number.isInteger(height)||width<16||height<16||width%2||height%2||width>4096||height>4096)throw Error('Invalid export settings');

 const includeIntro=start===0&&!config.skipIntro&&prepared.includeIntro;
 const includeOutro=!config.skipOutro&&Boolean(prepared.includeOutro)&&start+duration>=scenarioDuration-1e-6;
 const endTime=start+duration;
 const {script:_script,project:_project,...jobSettings}=config;
 const identity=renderIdentity(mode.id,await fingerprint(prepared.fingerprint,signal),prepared.identity,
  {baseView,start,duration,fps,width,height,includeIntro,includeOutro,workers:config.workers});
 const {folder}=await allocateExportFolder(config.output,!!config.resume,prepared.title);
 let timingReport:RecordFile|undefined;
 const reference=config.timingReference;
 if(typeof reference==='string'&&reference&&!/[\\/:]/.test(reference)&&!reference.startsWith('.')){
  try{
   const hint:RecordFile=JSON.parse(await readFile(join(EXPORTS,reference,'render-report.json'),'utf8'));
   const settings=hint.config;
   if(hint.completedFrames&&Array.isArray(hint.clips)&&hint.clips.every(clip=>clip&&typeof clip.file==='string')&&
      (settings.start??0)===start&&(settings.width??width)===width&&(settings.height??height)===height&&
      (settings.fps??fps)===fps)timingReport=hint;
  }catch{/* A missing or incomplete report leaves the frame-count schedule in place. */}
 }
 const recordPath=join(folder,'render-report.json');
 let record:RecordFile={identity,modeId:mode.id,schemaVersion:1,clips:[],config:jobSettings,format:{start,duration,width,height,fps,view:baseView}};
 try{
  const previous=JSON.parse(await readFile(recordPath,'utf8')) as RecordFile;
  if(!config.resume)throw Error('Output exists; use resume or another output name');
  if(previous.identity!==identity)throw Error('Export inputs changed; use another output name');
  record=previous;
 }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
 const staged=await prepared.stage(folder);
 const payloadUrl=staged?new URL('/exports/'+relative(EXPORTS,stagedPayloadPath(folder,staged)).split(/[\\/]/).map(encodeURIComponent).join('/'),url).href:null;
 record.payloadFile=staged;

 const save=async()=>{await writeFile(recordPath+'.tmp',JSON.stringify(record,null,2));await rename(recordPath+'.tmp',recordPath);};
 await save();

 const simTotal=Math.round(duration*fps),indices=exportSegmentFrames(simTotal,fps);
 if(simTotal===0&&!includeIntro)throw Error('Export duration is shorter than one frame');
 const browserArgs=['--enable-webgl','--ignore-gpu-blocklist'];
 if(process.platform==='win32')browserArgs.push('--use-gl=angle','--use-angle=vulkan','--log-file='+join(RUNTIME,'chromium-export.log'));
 const work=join(folder,'.render-parts');
 const final=join(folder,'combined.mp4');
 const pendingCover=join(work,'cover.pending.jpg');
 const listPath=join(work,'clips.txt');
 const hasMusic=Boolean(prepared.soundtrack);
 const audioPartial=join(work,'combined.audio.m4a');
 async function cleanup(){
  for(const clip of record.clips){
   if(!/^clip-(?:intro|outro|[0-9]+)\.mp4$/.test(clip.file))throw Error('Invalid segment name');
   await rm(join(work,clip.file),{force:true});
  }
  await rm(join(work,'combined.video.mp4'),{force:true}); // Intermediate left by earlier exporters.
  await rm(audioPartial,{force:true});
  await rm(pendingCover,{force:true});
  await rm(coverPathFor4x3(pendingCover),{force:true});
  await rm(listPath,{force:true});
  const workFiles=await readdir(work).catch(e=>{if(e.code!=='ENOENT')throw e;return [];});
  for(const file of workFiles)if(/^checkpoint-\d+\.bin(?:\.tmp)?$/.test(file))await rm(join(work,file),{force:true});
  await rmdir(work).catch(e=>{if(e.code!=='ENOENT'&&e.code!=='ENOTEMPTY')throw e;});
 }
 async function validate(file:string,frames:number,decode:boolean,requireAudio=false){
  const data=JSON.parse(await run('ffprobe',['-v','error','-show_entries','stream=codec_type,codec_name,width,height,avg_frame_rate,nb_frames','-of','json',file],signal));
  const v=data.streams.find((s:{codec_type:string})=>s.codec_type==='video'), [num,den]=String(v?.avg_frame_rate).split('/').map(Number);
  if(v?.codec_name!=='h264'||v.width!==width||v.height!==height||!den||Math.abs(num/den-fps)>0.05)throw Error('Video validation failed: '+file);
  const audio=data.streams.find((s:{codec_type:string})=>s.codec_type==='audio');
  if(requireAudio&&audio?.codec_name!=='aac')throw Error('Audio validation failed (expected aac): '+file);
  let count=Number(v.nb_frames);
  if(decode){
   // Keep decoded surfaces in video memory. Count output frames after the decoder has drained.
   const decoded=(options:string[])=>run('ffmpeg',['-nostdin','-v','error','-xerror','-nostats',...options,'-i',file,
    '-map','0:v:0','-fps_mode','passthrough','-c:v','wrapped_avframe','-f','null','-','-progress','pipe:1'],signal);
   let progress:string;
   try{progress=await decoded(['-hwaccel','cuda','-hwaccel_output_format','cuda']);}
   catch{check(signal);progress=await decoded([]);}
   const counts=[...progress.matchAll(/^frame=(\d+)\s*$/gm)];
   if(!/^progress=end\s*$/m.test(progress))throw Error('Incomplete video decode: '+file);
   count=Number(counts.at(-1)?.[1]);
  }
  if(count!==frames)throw Error('Video frame count mismatch: '+file);
  return {videoCodec:String(v.codec_name),audioCodec:audio?String(audio.codec_name):null};
 }
 if(record.completedFrames&&existsSync(final)){
  record.streams=await validate(final,record.completedFrames,true,hasMusic);await save();await cleanup();await afterVideo?.(final);progress(1,'Completed');return final;
 }
 await mkdir(work,{recursive:true});
 const desired=Math.max(1,Math.min(4,Math.floor(availableParallelism()/4)));
 const envWorkers=Number(process.env.NOMOS_EXPORT_WORKERS);
 const override=config.workers??(Number.isInteger(envWorkers)&&envWorkers>=1&&envWorkers<=4?envWorkers:undefined);
 // Additional pages each initialize their own GIS/GPU data and replay the simulation prefix.
 const pagesForLength=simTotal<=240?1:Math.max(2,Math.ceil(simTotal/360));
 let requestedWorkers=Math.min(Math.max(1,simTotal),override??Math.min(desired,pagesForLength));
 if(override===undefined&&requestedWorkers>1){
  const profile=await readFile(join(RUNTIME,'export-worker-profile.json'),'utf8').then(text=>JSON.parse(text)).catch(()=>null);
  requestedWorkers=Math.min(requestedWorkers,calibratedWorkerCeiling(profile,width,height,fps)??requestedWorkers);
 }
 if(override===undefined&&requestedWorkers>1&&width*height>=2560*1440&&process.platform==='win32'){
  // Cap parallel 1440p WebGL2/NVENC pages according to available GPU VRAM.
  const probeSignal=AbortSignal.any([signal,AbortSignal.timeout(2500)]);
  const freeMiB=await run('nvidia-smi',['--query-gpu=memory.free','--format=csv,noheader,nounits'],probeSignal).catch(()=>'');
  check(signal);
  const parsedFree=/^\d+$/.test(freeMiB.trim())?Number(freeMiB.trim()):null;
  requestedWorkers=capWorkersForVram(requestedWorkers,parsedFree,width*height);
 }
 const maxLanes=Math.min(requestedWorkers,Math.max(1,indices.length-1+Number(includeIntro)));
 let memory=planExportMemory(maxLanes,width*height,start+duration);
 const workers=memory.workers;
 const laneBrowsers:Promise<Browser>[]=[];
 const closeLaneBrowsers=()=>Promise.allSettled(laneBrowsers.map(async launch=>(await launch).close()));
 let coverPage:Page|undefined;
 let preparingCover:Promise<{coverPath4x3?:string}|undefined>|undefined;
 const stopBrowser=()=>{void closeLaneBrowsers();};
 signal.addEventListener('abort',stopBrowser,{once:true});
 let doneFrames=0,total=0,activeWorkers=workers;
 const audioController=new AbortController();
 let soundtrack:Promise<RenderMusicSegment[]>|undefined;
  const timing:NonNullable<RecordFile['timing']>=record.timing={workers,prefixMs:0,checkpointsSaved:0,checkpointsRestored:0,
   frameSegments:indices.length-1,segments:{...record.timing?.segments}};
  const checkpointFile=(at:number)=>join(work,'checkpoint-'+at+'.bin');
  const checkpointIdentity=Buffer.from(identity,'hex');
  const savedCheckpoints=new Set((await readdir(work))
   .filter(name=>/^checkpoint-\d+\.bin$/.test(name))
   .map(name=>Number(name.slice(11,-4))));
  const checkpointGates=new Map<number,{ready:Promise<boolean>;publish:(saved:boolean)=>void}>();
  function checkpointGate(at:number){
   let gate=checkpointGates.get(at);
   if(!gate){
    let publish!:(saved:boolean)=>void;
    const ready=new Promise<boolean>(resolve=>{publish=resolve;});
    gate={ready,publish};checkpointGates.set(at,gate);
   }
   return gate;
  }
  async function readCheckpoint(at:number):Promise<Buffer|null>{
   try{
    const saved=await readFile(checkpointFile(at)),offset=checkpointIdentity.length;
    return saved.length>offset+4&&saved.subarray(0,offset).equals(checkpointIdentity)&&saved.readUInt32LE(offset)===at
     ?saved.subarray(offset+4):null;
   }catch{return null;}
  }
 let pendingSave=Promise.resolve();
 const saveProgress=()=>pendingSave=pendingSave.then(save);
 async function worker(workerIndex:number,onCrash:(error:Error)=>void){
  let encoder:ChildProcess|undefined;
  let onChunkBatch:((buf:Buffer,frames:number,part:number)=>Promise<void>)|null=null;
  const muxers=new Set<ChildProcess>();
  const validating=new Set<Promise<void>>();
  let muxFailure:Error|undefined;
  const chunkSecret='/'+randomUUID();
   const checkpointRoute=chunkSecret+'/checkpoint';
   let sendingCheckpoint:Buffer|null=null,receivedCheckpoint:Buffer|null=null,receivingCheckpoint=false;
  const service=prepared.openLane?.(url);
   const chunkServer=createHttpServer(async(req,res)=>{
   res.setHeader('Access-Control-Allow-Origin','*');
    res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers','Content-Type');
   if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
    if(req.url===checkpointRoute){
     if(req.method==='GET'&&sendingCheckpoint){
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':sendingCheckpoint.length});
      res.end(sendingCheckpoint);
     }else if(req.method==='POST'&&receivingCheckpoint){
      try{
       const parts:Buffer[]=[];let size=0;
       for await(const part of req){
        size+=part.length;
        if(size>256*1024*1024)throw Error('Export checkpoint exceeds size limit');
        parts.push(part);
       }
       receivedCheckpoint=Buffer.concat(parts,size);
       res.writeHead(204);res.end();
      }catch{res.writeHead(400);res.end();}
     }else{res.writeHead(404);res.end();}
     return;
    }
   if(req.method!=='POST'||!req.url?.startsWith(chunkSecret)){res.writeHead(404);res.end();return;}
   const u=new URL(req.url,'http://127.0.0.1');
   if(service?.dispatch(u.pathname.slice(chunkSecret.length),req,res))return;
   const frames=Math.max(0,Number(u.searchParams.get('frames')||0));
   const chunks:Buffer[]=[];
   req.on('data',c=>chunks.push(c));
   req.on('end',()=>{
    const buf=Buffer.concat(chunks);
    const handler=onChunkBatch;
    if(!handler||signal.aborted){res.writeHead(499);res.end();return;}
    void handler(buf,frames,Number(u.searchParams.get('part')??-1)).then(()=>{res.writeHead(204);res.end();}).catch(err=>{
     if(!res.headersSent){res.writeHead(500);res.end(String(err?.message||err));}
    });
   });
  });
  const listening=once(chunkServer,'listening');
  chunkServer.listen(0,'127.0.0.1');
  try{await listening;}catch(error){service?.close();throw error;}
  const chunkPort=(chunkServer.address() as import('node:net').AddressInfo).port;
  const chunkUrl=`http://127.0.0.1:${chunkPort}${chunkSecret}`;
  const abort=()=>{for(const child of muxers)child.kill();encoder?.kill();chunkServer.closeAllConnections?.();};
  signal.addEventListener('abort',abort,{once:true});
  try{
   check(signal);
   if(attemptFailed)return;
   // Register the launch first so cancellation also closes a browser still starting up.
   const launch=launchRenderBrowser([...browserArgs,'--js-flags=--max-old-space-size='+memory.heapMiB]);
   laneBrowsers.push(launch);
   const browser=await launch;
   const disconnected=()=>onCrash(Error('Render browser '+(workerIndex+1)+' crashed'));
   browser.once('disconnected',disconnected);
   const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1});

   let pageError='';
   page.on('pageerror',e=>{
    pageError=e.message;
    if(/out of memory|allocation failed/i.test(pageError))onCrash(e);
   });
   page.on('crash',()=>{
    pageError='Render page '+(workerIndex+1)+' crashed';
    // A crashed renderer may never return from its current page.evaluate().
    onCrash(Error(pageError));
   });
   page.on('console',msg=>{
    const text=msg.text();
    if(msg.type()==='error'&&service?.isError(text))onCrash(Error(text));
    else if(/GL_OUT_OF_MEMORY|CONTEXT_LOST_WEBGL|GL_CONTEXT_LOST_KHR/i.test(text))onCrash(Error('GPU 上下文丢失: '+text));
   });
   const params=new URLSearchParams({render:'1',batch:'1',mode:mode.id});
   service?.configure(params,chunkUrl);
   await page.goto(url+'/?'+params,{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>!!(window as unknown as {nomosRender?:unknown}).nomosRender,{timeout:30000});
   const frame:FrameConfig={width,height,introHud:includeIntro,...baseView};
   if(workerIndex===0&&!doneFrames)progress(0,'正在加载地图和剧本');
   await page.evaluate(async({modeId,payloadUrl,frame})=>{
    let payload:unknown=null;
    if(payloadUrl){
     const response=await fetch(payloadUrl);
     if(!response.ok)throw Error('无法读取导出项目: '+response.status);
     payload=await response.json();
    }
    await (window as unknown as {nomosRender:VideoRenderAPI}).nomosRender.loadVideoProject({modeId,schemaVersion:1,payload},frame);
   },{modeId:mode.id,payloadUrl,frame});
   const wcCodec=width*height>2073600?'avc1.640033':'avc1.640028';
   if(workerIndex===0&&!doneFrames)progress(0,start>0?'正在预演至源剧本第 '+start+' 秒并准备首帧':'正在准备首帧');
   const wcBitrate=Math.max(10_000_000,Math.round(width*height*fps*0.14));
   const useWebCodecs=!fallbackAfterInitFailure&&await page.evaluate(async({w,h,fps,codec,bitrate})=>{
    if(typeof VideoEncoder==='undefined')return false;
    try{
     const r=await VideoEncoder.isConfigSupported({
      codec,width:w,height:h,bitrate,framerate:fps,
      bitrateMode:'variable',latencyMode:'quality',
      hardwareAcceleration:'prefer-hardware',avc:{format:'annexb'}
     });
     return !!r?.supported;
    }catch{return false;}
   },{w:width,h:height,fps,codec:wcCodec,bitrate:wcBitrate});
   const introDuration=includeIntro?(await page.evaluate(()=>((window as unknown as {nomosRender:VideoRenderAPI}).nomosRender.introDuration)||0)):0;
   const introFrames=includeIntro&&introDuration>0?Math.round(introDuration*fps):0;
   const outroDuration=includeOutro?(await page.evaluate(()=>((window as unknown as {nomosRender:VideoRenderAPI}).nomosRender.outroDuration)||0)):0;
   const outroFrames=includeOutro&&outroDuration>0?Math.round(outroDuration*fps):0;
   total=introFrames+simTotal+outroFrames;
   if(prepared.soundtrack&&!soundtrack){
    soundtrack=prepared.soundtrack(audioPartial,{
     totalVideoDuration:total/fps,startOffset:start,introDuration:includeIntro?introFrames/fps:0
    },AbortSignal.any([signal,audioController.signal]));
    // The render and audio jobs run concurrently. Propagate audio errors at mux time.
    void soundtrack.catch(()=>{});
   }
   const segList:{name:string;count:number;isIntro:boolean;isOutro?:boolean;begin:number}[]=[];
   if(introFrames>0){
    segList.push({name:'clip-intro.mp4',count:introFrames,isIntro:true,begin:0});
   }
   for(let segment=0;segment<indices.length-1;segment++){
    const begin=indices[segment],finish=indices[segment+1];
    segList.push({name:'clip-'+String(segment).padStart(3,'0')+'.mp4',count:finish-begin,isIntro:false,begin});
   }
   let cursor=0;
   if(outroFrames>0){
    segList.push({name:'clip-outro.mp4',count:outroFrames,isIntro:false,isOutro:true,begin:simTotal});
   }
   let introGazeReady=false;
   const solarView=frame.globeLighting==='solar'&&frame.projection!=='flat';
   const fallbackEncArgs=useWebCodecs?null:resolveFallbackEncoderArgs();
   const cuts=exportLaneCuts(segList,activeWorkers,timingReport);
   const first=cuts[workerIndex],last=cuts[workerIndex+1];
   async function warmIntro(){
    if(solarView&&introFrames&&!introGazeReady){
     await page.evaluate(async({introFrames,fps,frame})=>{
      const api=(window as unknown as {nomosRender:VideoRenderAPI}).nomosRender;
      for(let i=0;i<introFrames;i++)await api.renderIntroAt!(i/fps,frame,true);
     },{introFrames,fps,frame});
    }
    introGazeReady=true;
   }
   async function warmTo(at:number){
    if(at<=cursor)return;
    for(const candidate of [...savedCheckpoints].sort((a,b)=>b-a)){
     if(candidate>cursor&&candidate<=at&&await restoreCheckpoint(candidate,await readCheckpoint(candidate)))break;
    }
    if(at<=cursor)return;
    const started=performance.now();
    await page.evaluate(async args=>{const api=(window as unknown as {nomosRender:VideoRenderAPI}).nomosRender;await api.advanceFrames!(args.start,args.cursor,args.at,args.fps,args.frame);},{start,cursor,at,fps,frame});
    timing.prefixMs+=Math.round(performance.now()-started);
    cursor=at;
   }
   async function restoreCheckpoint(at:number,saved:Buffer|null){
    if(!saved)return false;
    sendingCheckpoint=saved;
    try{
     await page.evaluate(checkpointUrl=>(window as unknown as {nomosRender:VideoRenderAPI}).nomosRender.restoreExportCheckpoint!(checkpointUrl),chunkUrl+'/checkpoint');
     cursor=at;introGazeReady=true;timing.checkpointsRestored++;
     return true;
    }catch{check(signal);return false;}
    finally{sendingCheckpoint=null;}
   }
   async function captureCheckpoint(){
    receivingCheckpoint=true;
    try{
     await page.evaluate(checkpointUrl=>(window as unknown as {nomosRender:VideoRenderAPI}).nomosRender.captureExportCheckpoint!(checkpointUrl),chunkUrl+'/checkpoint');
     return receivedCheckpoint;
    }catch{check(signal);return null;}
    finally{receivingCheckpoint=false;receivedCheckpoint=null;}
   }
   const needsReplay=prepared.needsReplay?.(frame)??false;
   if(needsReplay&&activeWorkers>1){
    // The last lane already needs the longest prefix. Reuse its checkpoints
    // for the other lanes instead of warming all of those prefixes again.
    const starts=cuts.slice(1,-1).map(cut=>segList[cut].begin).filter(at=>at>0);
    if(workerIndex===activeWorkers-1){
     for(const at of starts){
      check(signal);
      let saved=await readCheckpoint(at);
      if(!await restoreCheckpoint(at,saved)){
       await warmIntro();await warmTo(at);
       saved=await captureCheckpoint();
       if(saved){
        const file=checkpointFile(at);
        const frameNumber=Buffer.alloc(4);frameNumber.writeUInt32LE(at);
        await writeFile(file+'.tmp',Buffer.concat([checkpointIdentity,frameNumber,saved]));
        await renameWithRetry(file+'.tmp',file);
        savedCheckpoints.add(at);
        timing.checkpointsSaved++;
       }
      }
      checkpointGate(at).publish(Boolean(saved));
     }
    }else if(workerIndex>0&&segList[first].begin>0){
     if(attemptFailed)return;
     const at=segList[first].begin;
     const saved=await checkpointGate(at).ready;
     if(attemptFailed)return;
     if(saved)await restoreCheckpoint(at,await readCheckpoint(at));
    }
   }
   let lane:JSHandle<ReturnType<typeof createLaneEncoder>>|undefined;
   const activeParts=new Map<number,{received:number;started:number;write:(data:Buffer)=>Promise<void>;finish:()=>Promise<void>}>();
   async function publishClip(file:string, name:string, count:number, started:number){
    const partial=file+'.partial.mp4';
    await validate(partial,count,false);
    await renameWithRetry(partial,file);
    record.clips.push({file:name,frames:count,sha:await hashFile(file,signal),elapsedMs:Math.round(performance.now()-started),worker:workerIndex});
    await saveProgress();
   }
   if(useWebCodecs)onChunkBatch=async(buf,frames,part)=>{
    check(signal);
    if(muxFailure)throw muxFailure;
    const sink=activeParts.get(part);
    if(!sink||!buf.length||!Number.isInteger(frames)||frames<=0||sink.received+frames>segList[part].count)throw Error('Unexpected encoded segment batch');
    await sink.write(buf);
    sink.received+=frames;
    doneFrames+=frames;progress(doneFrames/total,'GPU 编码 '+doneFrames+' / '+total);
    if(sink.received===segList[part].count){
     activeParts.delete(part);
     // Bound background multiplexing and verification on slow disks.
     if(validating.size>=2)await Promise.race(validating);
     const seg=segList[part];
     const task=sink.finish().then(()=>publishClip(join(work,seg.name),seg.name,seg.count,sink.started));
     validating.add(task);
     void task.then(()=>validating.delete(task),e=>{validating.delete(task);muxFailure=e;});
    }
   };
   const savedClips=new Map(record.clips.map(clip=>[clip.file,clip]));
   let lastMissing=last-1;
   while(lastMissing>=first&&savedClips.has(segList[lastMissing].name))lastMissing--;
   for(let sIdx=first;sIdx<last;sIdx++){
    // Each pending validation owns a muxer or ffprobe process. Apply backpressure
    // before starting another segment if storage is slower than the encoder.
    while(validating.size>=2)await Promise.race(validating);
    if(muxFailure)throw muxFailure;
    check(signal);const seg=segList[sIdx],file=join(work,seg.name),existing=savedClips.get(seg.name);
    if(activeWorkers>1&&availableMiB()<768)throw Error('可用内存低于 768 MiB，需要减少导出路数');
    if(existing){
     if(existing.frames!==seg.count||await hashFile(file,signal)!==existing.sha)throw Error('Saved segment changed; choose another output');
     doneFrames+=seg.count;progress(doneFrames/total,'Reusing '+seg.name);
     if(sIdx>lastMissing)continue;
     // A later missing clip needs the poses fixed by the first on-screen appearance of each label.
    }
    const started=performance.now(),begin=seg.begin;
    if(!seg.isIntro){
     // A later worker or resumed clip needs the iris history of the skipped intro.
     await warmIntro();
    }
    introGazeReady=true;
    if(!seg.isIntro&&begin>cursor){
     if(needsReplay){
      await warmTo(begin);
     }else if(solarView&&cursor===0){
      // A fixed shot needs only its first sample; the gaze clock integrates the time gap.
      await page.evaluate(async({start,frame})=>(window as unknown as {nomosRender:VideoRenderAPI}).nomosRender.renderAt(start,frame),{start,frame});
     }
    }
    if(!seg.isIntro&&!seg.isOutro)cursor=begin+seg.count;
    const partial=file+'.partial.mp4';let error='';
    if(useWebCodecs){
     lane??=await page.evaluateHandle(createLaneEncoder,{frame,fps,start,endTime,codec:wcCodec,bitrate:wcBitrate,chunkUrl});
     if(existing){
      await lane.evaluate((encoder,segment)=>encoder.render(segment),{...seg,part:null});
      if(pageError)throw Error(pageError);
      continue;
     }
     const child=spawn('ffmpeg',['-hide_banner','-loglevel','error','-y','-fflags','+genpts','-r',String(fps),'-f','h264','-framerate',String(fps),'-i','-','-an','-c:v','copy','-video_track_timescale',String(fps*1000),'-movflags','+faststart',partial],{windowsHide:true,stdio:['pipe','ignore','pipe']});
     muxers.add(child);
     child.stderr.on('data',b=>{error=(error+b).slice(-10000);});
     child.stdin.on('error',()=>{});
     const exited=once(child,'exit');
     void exited.catch(()=>{});
     activeParts.set(sIdx,{received:0,started,
      write:data=>new Promise<void>((resolve,reject)=>child.stdin.write(data,e=>e?reject(e):resolve())),
      finish:async()=>{child.stdin.end();const [code]=await exited;muxers.delete(child);if(code!==0)throw Error(error||'Encoder mux failed');}
     });
     timing.segments![seg.name]=await lane.evaluate((encoder,segment)=>encoder.render(segment),{...seg,part:sIdx});
     if(pageError)throw Error(pageError);
     continue;
    }else{
     if(existing){
      await page.evaluate(renderRawFrames,{seg,frame,start,endTime,fps});
      if(pageError)throw Error(pageError);
      continue;
     }
     encoder=spawn('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','rawvideo','-pixel_format','rgba','-video_size',width+'x'+height,'-r',String(fps),'-i','-','-an','-c:v',...fallbackEncArgs!,'-pix_fmt','yuv420p','-video_track_timescale',String(fps*1000),'-movflags','+faststart',partial],{windowsHide:true,stdio:['pipe','ignore','pipe']});
     encoder.stderr!.on('data',b=>{error=(error+b).slice(-10000);});encoder.stdin!.on('error',()=>{});
     const completed=once(encoder,'exit');void completed.catch(()=>{});
     onChunkBatch=async(buf)=>{
      check(signal);
      if(buf.length!==width*height*4)throw Error('Incomplete RGBA frame');
      if(!encoder!.stdin!.write(buf))await once(encoder!.stdin!,'drain',{signal});
      progress(++doneFrames/total,'FFmpeg '+fallbackEncArgs![0]+' '+doneFrames+' / '+total);
     };
     await page.evaluate(renderRawFrames,{seg,frame,start,endTime,fps,chunkUrl});
     onChunkBatch=null;
     if(pageError)throw Error(pageError);
     encoder.stdin!.end();const [code]=await completed;encoder=undefined;if(code!==0)throw Error(error||'Encoder failed');
    }
    await publishClip(file,seg.name,seg.count,started);
   }
   if(lane){
    await lane.evaluate(encoder=>encoder.finish());
    await Promise.all(validating);
    if(muxFailure)throw muxFailure;
    if(activeParts.size)throw Error('Incomplete encoded segments');
    await lane.dispose();
   }
   const diagnostic=await service?.finish?.(page);
   if(diagnostic){
    const reports=record as unknown as Record<string,{pages:Record<string,unknown>[]}>;
    const key=diagnostic.key;
    (reports[key]??={...diagnostic.metadata,pages:[]}).pages.push(diagnostic.page);
   }
   browser.off('disconnected',disconnected);
   if(workerIndex===0&&afterVideo)coverPage=page;
   else await browser.close();
  }finally{for(const child of muxers)child.kill();await Promise.allSettled(validating);service?.close();signal.removeEventListener('abort',abort);onChunkBatch=null;encoder?.kill();chunkServer.closeAllConnections?.();chunkServer.close();}
 }
  let attemptFailed=false;
  let retriedSingleLane=false;
  let fallbackAfterInitFailure=false;
  try{
  for(;;){
    attemptFailed=false;checkpointGates.clear();timing.workers=activeWorkers;
    (timing.memoryAttempts??=[]).push(memory);
    await saveProgress();
    progress(0,'正在启动 '+activeWorkers+' 路渲染，每路 JS 老生代堆上限 '+memory.heapMiB+' MiB');
   let reportCrash!:(error:Error)=>void;
   const crashed=new Promise<never>((_,reject)=>{reportCrash=reject;});
   const jobs=Array.from({length:activeWorkers},(_,i)=>worker(i,reportCrash));
   try{await Promise.race([Promise.all(jobs),crashed]);break;}
   catch(error){
     attemptFailed=true;
     if(!signal.aborted)progress(total?doneFrames/total:0,'渲染中断：'+String(error));
     for(const gate of checkpointGates.values())gate.publish(false);
    await closeLaneBrowsers();await Promise.allSettled(jobs);check(signal);
    laneBrowsers.length=0;
    coverPage=undefined;
    // Some drivers advertise a supported format but reject it on the first
    // encode. Before the first validated clip we can safely switch encoders.
    if(activeWorkers===1&&!fallbackAfterInitFailure&&!record.clips.length&&/encoder initialization error/i.test(String(error))){
     fallbackAfterInitFailure=true;
     memory=planExportMemory(1,width*height,start+duration);
     doneFrames=0;
     progress(0,'硬件编码器初始化失败，改用 FFmpeg');
     continue;
    }
    if(retriedSingleLane)throw error;
    const next=retryExportMemory(memory,error,width*height,start+duration);
    if(!next)throw error;
    retriedSingleLane=activeWorkers===1;
    memory=next;
    activeWorkers=memory.workers;doneFrames=0;
    progress(0,'重试：使用 '+activeWorkers+' 路并行渲染');
   }
  }
  const clipOrder=(name:string)=>name==='clip-intro.mp4'?-1:name==='clip-outro.mp4'?1e9:Number(name.slice(5,-4));
  record.clips.sort((a,b)=>clipOrder(a.file)-clipOrder(b.file));
  if(coverPage&&prepareCover){
   const page=coverPage;
   // Start once all render lanes have finished so the cover only overlaps mux and decode.
   preparingCover=prepareCover(join(work,record.clips[0].file),folder,pendingCover,page).then(async(result)=>{
    await page.context().close().catch(()=>{});
    coverPage=undefined;
    return result;
   },()=>undefined);
  }
  await writeFile(listPath,record.clips.map(c=>"file '"+c.file+"'\nduration "+(c.frames/fps).toFixed(9)).join('\n')+'\n');
  const partial=join(work,'combined.partial.mp4');
  const mix=await soundtrack;
  record.music=mix??[];
  const audioInputs=hasMusic?['-i',audioPartial,'-map','0:v:0','-map','1:a:0','-shortest']:[];
  progress(0.99,'正在封装并校验成片');
  const muxStarted=performance.now();
  await run('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','concat','-safe','0','-i',listPath,
   ...audioInputs,'-c','copy','-movflags','+faststart',partial],signal);
  record.streams=await validate(partial,total,true,hasMusic);
  timing.finalMuxValidateMs=Math.round(performance.now()-muxStarted);
  timing.wallMs=Math.round(performance.now()-exportStarted);
  await renameWithRetry(partial,final);record.completedFrames=total;await save();
  let coverPath:string|undefined,coverPath4x3:string|undefined;
  const preparedCover=await preparingCover;
  if(preparedCover){
   check(signal);
   const target=join(folder,'cover.jpg');
   try{
    if(preparedCover.coverPath4x3){
     const target4x3=coverPathFor4x3(target);
     await renameWithRetry(preparedCover.coverPath4x3,target4x3);
     coverPath4x3=target4x3;
    }
    await renameWithRetry(pendingCover,target);
    coverPath=target;
   }catch{check(signal);}
  }
  await cleanup();await afterVideo?.(final,coverPage,coverPath,coverPath4x3);
  progress(1,'Completed');return final;
 }finally{
  audioController.abort();
  signal.removeEventListener('abort',stopBrowser);
  await Promise.all([closeLaneBrowsers(),soundtrack?.catch(()=>{}),preparingCover]);
 }
}
