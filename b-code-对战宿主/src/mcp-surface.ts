/* Unified MCP surface for Nomos: exposes directing, compilation, cover generation, Bilibili auth/publishing, task tracking, and host health over both stdio and Streamable HTTP. */
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {summarizeTelemetry} from '../../b-code-对战视频/host/telemetry-summary.js';
import battleModule,{type BattleToolContext} from '../../b-code-对战视频/host/tool-module.js';
import hostModule from './host-tool-module.js';
import {toolRegistry} from './registered-tool-modules.js';
import {createHostMap} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/host-map.js';
import type {ToolContext,ToolModule} from '../contracts/tool-sdk.js';
export {summarizeTelemetry} from '../../b-code-对战视频/host/telemetry-summary.js';
import {pageOf} from './mcp-pagination.js';
import {readStagedProject,selectVideoMode} from './video-modes.js';
import {isVideoFileInput} from './video-input-path.js';
import type {BilibiliPublishConfig,TaskInfo} from '../contracts/index.js';
import type {CountryDirectoryEntry} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/country-directory.js';
import {NomosDirector} from './director.js';
import {fetchHostHealth,ensureHostHandle,type HostHandle} from './host-client.js';
import {getBilibiliQrPath} from './bilibili.js';
import {workflowCommands as command} from '../contracts/workflow-commands.js';
import {workflowHandlers} from './workflow-commands.js';
import {coverPathFor4x3,previousExportSettings,readExportPage,readRenderSummary} from './export-directory.js';
import type {Tasks} from './tasks.js';
import {EXPORTS,ROOT,RUNTIME} from './paths.js';
import {ScriptInputError} from './script-input.js';
import {LiveSession} from '../../b-code-对战视频/host/live-session.js';

export interface RpcRequest {
 jsonrpc?:string;
 id?:string|number|null;
 method:string;
 params?:any;
}

export interface McpSurfaceOptions {
 registry?:typeof toolRegistry;
 tasks?:Tasks;
 hostUrl?:string;
 director?:NomosDirector;
 countryDirectory?:()=>Promise<CountryDirectoryEntry[]>;
}

async function completedExportDetails(task:TaskInfo|undefined){
 if(task?.kind!=='export'||task.state!=='completed'||!task.output)return {};
 const folder=dirname(task.output);
 const result=task.result as {coverPath?:string;coverPath4x3?:string;coverMode?:string;coverTime?:number}|undefined;
 const coverPath=result?.coverPath??join(folder,'cover.jpg');
 const coverPath4x3=result?.coverPath4x3??coverPathFor4x3(coverPath);
 const cover=existsSync(coverPath);
 return {cover,coverPath:cover?coverPath:undefined,coverPath4x3:cover&&existsSync(coverPath4x3)?coverPath4x3:undefined,
  coverMode:cover?result?.coverMode:undefined,coverTime:cover?result?.coverTime:undefined,render:await readRenderSummary(folder)};
}

function recentTasks(tasks:TaskInfo[],limit:number){
 return [...tasks].sort((a,b)=>(a.created??'').localeCompare(b.created??'')).slice(-limit);
}

export const NOMOS_MCP_TOOLS=toolRegistry.tools;

export class UnifiedNomosMcp {
 readonly live?:LiveSession;
 private currentDirector?:NomosDirector;
 private get director(){
  return this.currentDirector??=new NomosDirector({externalUrl:this.opts.hostUrl,countryDirectory:this.opts.countryDirectory});
 }
 private registry:typeof toolRegistry;
 private context:ToolContext;
 private builtinContexts:ReadonlyMap<ToolModule,ToolContext>;
 private localHostHandle?:Promise<HostHandle>;

 constructor(private opts:McpSurfaceOptions={}){
  this.currentDirector=opts.director;
  this.registry=opts.registry??toolRegistry;
  const url=()=>this.resolveLiveServer().then(server=>server.url);
  const host={map:createHostMap(async(path,init)=>fetch(new URL(path,await url()),init))};
  this.context={host};
  const surface=this;
  const battleContext:BattleToolContext={host,hostUrl:url,get director(){return surface.director;}};
  const hostContext={
   host,
   catalog:this.registry.catalog,describe:this.registry.describe,
   runHostTool:(name:string,args:unknown)=>this.runHostTool(name,args),
  };
  this.builtinContexts=new Map<ToolModule,ToolContext>(
   [[hostModule,hostContext],[battleModule,battleContext]],
  );
  if(opts.hostUrl&&opts.tasks)this.live=new LiveSession(opts.hostUrl,this.director,(name,args)=>this.callTool(name,args),(tel,mode)=>summarizeTelemetry(tel,{includeAnchorLocations:true,compactStep:mode==='step',compactCommands:mode==='commands',orderReceipt:mode==='commands'||mode==='verboseCommands'}));
 }

 private async resolveLiveServer():Promise<{mode:'local-tasks';tasks:Tasks;url:string}|{mode:'remote-http';url:string}>{
  if(this.opts.tasks&&this.opts.hostUrl){
   return{mode:'local-tasks',tasks:this.opts.tasks,url:this.opts.hostUrl};
  }
  const preferred=this.opts.hostUrl||process.env.NOMOS_URL||'http://127.0.0.1:8053';
  // The spawned host already owns a task queue. An embedded MCP client must use
  // that queue as well, so browser and MCP submissions see the same job IDs.
  this.localHostHandle??=ensureHostHandle(preferred).catch(error=>{this.localHostHandle=undefined;throw error;});
  const host=await this.localHostHandle;
  if(!host.owned)this.localHostHandle=undefined;
  return{mode:'remote-http',url:host.url};
 }

 private async waitRemoteTask(url:string,id:string,waitMs:number):Promise<TaskInfo|null>{
  const deadline=Date.now()+Math.max(0,waitMs);
  for(;;){
   const r=await fetch(`${url}/tasks/${encodeURIComponent(id)}`,{signal:AbortSignal.timeout(5000)}).catch(()=>null);
   if(r?.ok){
    const t=await r.json() as TaskInfo;
    if(t.state!=='running'||Date.now()>=deadline)return t;
   }else{
    const listR=await fetch(`${url}/tasks`,{signal:AbortSignal.timeout(5000)}).catch(()=>null);
    if(listR?.ok){
     const arr=await listR.json() as TaskInfo[];
     const found=arr.find(x=>x.id===id)||null;
     if(!found||found.state!=='running'||Date.now()>=deadline)return found;
    }
   }
   if(Date.now()>=deadline)throw Error('无法获取宿主任务状态');
   await new Promise(r=>setTimeout(r,350));
  }
 }

 async callTool(name:string,args:any={}){
  const result=await this.registry.invoke(name,args,this.context,this.builtinContexts);
  return result as {content:any[]};
 }

 private async runHostTool(name:string,args:any){
  if(name==='nomos_system_status'){
   const {hostUrl,hasActiveBattle,title,pair,currentTime,savedDraftExists,...details}=this.director.getDirectorSummary();
   const includeDiagnostics=args?.includeDiagnostics===true;
   const preferred=hostUrl||this.opts.hostUrl||(await this.localHostHandle)?.url||process.env.NOMOS_URL||'http://127.0.0.1:8053';
   const inServingHost=this.opts.tasks!==undefined&&this.opts.hostUrl===preferred;
   const health=inServingHost?undefined:await fetchHostHealth(preferred,1200);
   let taskSummary:TaskInfo[]=[];
   if(this.opts.tasks)taskSummary=this.opts.tasks.list();
   else if(health&&health.engine==='Nomos Battle Host'&&health.root===ROOT){
    const r=await fetch(preferred+'/tasks',{signal:AbortSignal.timeout(1500)}).catch(()=>null);
    if(r?.ok)taskSummary=await r.json() as TaskInfo[];
   }
   const settingsPath=join(RUNTIME,'viewer-settings.json');
   let viewSummary:Record<string,unknown>|null=null;
   if(includeDiagnostics&&existsSync(settingsPath)){
    try{
     const vs=JSON.parse(await readFile(settingsPath,'utf8')) as Record<string,unknown>;
     viewSummary={
      sunLon:vs.sunLon,
      globeLighting:vs.globeLighting,
      projection:vs.projection,
      frontFieldStrength:vs.frontFieldStrength,
      frontSurgeKm:vs.frontSurgeKm,
      frontTemperatureMin:vs.frontTemperatureMin,
      frontTemperature:vs.frontTemperature
     };
    }catch{}
   }
   return{content:[{type:'text',text:JSON.stringify({
    ready:inServingHost||Boolean(health),
    hostUrl:preferred,
    ...(includeDiagnostics?{view:viewSummary}:{}),
    director:{hasActiveBattle,title,pair,...(!this.live?{currentTime}:{}),savedDraftExists,...(includeDiagnostics?details:{})},
    recentTasks:recentTasks(taskSummary,3).map(t=>({id:t.id,kind:t.kind,state:t.state,progress:t.progress,...(includeDiagnostics&&t.output?{output:t.output}:{})}))
   })}]};
  }

  if(name===command.exportVideo){
   if(args?.workers!==undefined&&(!Number.isInteger(args.workers)||args.workers<1||args.workers>9))throw Error('workers 须为 1 至 9 的整数，也可省略由宿主自动选择');
   if([args?.project,args?.scriptSource,args?.folder].filter(v=>v!==undefined).length>1)throw Error('project、scriptSource、folder 只能选择一个输入；可用 output 指定续导目录');
   if(args?.reuseExportSettings&&(!args.folder||args.scriptSource))throw Error('reuseExportSettings 需要 folder，且不能同时传 scriptSource');
   const previous=args?.reuseExportSettings?await previousExportSettings(EXPORTS,args.folder):{};
   const stored=args?.folder?await readStagedProject(EXPORTS,args.folder):undefined;
   const input=args?.project!==undefined?{project:args.project}:stored?{project:stored}:
    args?.scriptSource!==undefined?{script:args.scriptSource}:{script:await this.director.resolveCompileScript({folder:args?.folder})};
   if(!isVideoFileInput('project' in input?input.project:input.script))selectVideoMode(input);
   if(!this.live?.state.session)await this.director.releaseBrowser();
   const requestedOutput=args?.output||(args?.resume&&args?.folder?args.folder:undefined);
   const exportCfg={
    ...previous,
    ...input,
    ...(!args?.scriptSource&&args?.folder?{timingReference:args.folder}:{}),
    ...(requestedOutput?{output:requestedOutput}:{}),
    ...(args?.width!==undefined?{width:args.width}:{}),
    ...(args?.height!==undefined?{height:args.height}:{}),
    ...(args?.fps!==undefined?{fps:args.fps}:{}),
    ...(args?.workers!==undefined?{workers:args.workers}:{}),
    ...(args?.start!==undefined?{start:args.start}:{}),
    ...(args?.duration!==undefined?{duration:args.duration}:{}),
    ...(args?.skipIntro!==undefined?{skipIntro:args.skipIntro}:{}),
    view:{...previous.view,showArrows:false},
    ...(args?.resume!==undefined?{resume:args.resume}:{}),
    ...(args?.generateCover!==undefined?{generateCover:args.generateCover}:{}),
    ...(args?.coverMode?{coverMode:args.coverMode}:{})
   };
   const waitMs=Math.max(0,Math.min(45,Number(args?.waitSeconds??0)))*1000;
   const srv=await this.resolveLiveServer();
   let task:TaskInfo|undefined;
   if(srv.mode==='local-tasks'){
    const created=workflowHandlers[command.exportVideo](srv.tasks,exportCfg);
    task=await workflowHandlers[command.taskStatus](srv.tasks,created.id,waitMs);
   }else{
    const r=await fetch(`${srv.url}/tasks/export`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(exportCfg)});
    const json=await r.json() as TaskInfo&{error?:string};
    if(!r.ok)throw Error(json.error||JSON.stringify(json));
    task=await this.waitRemoteTask(srv.url,json.id,waitMs)||json;
   }
   return{content:[{type:'text',text:JSON.stringify({taskId:task?.id,state:task?.state,progress:task?.progress,message:task?.message,output:task?.output,...await completedExportDetails(task)})}]};
  }

  if(name===command.listExports){
   const list=await workflowHandlers[command.listExports](EXPORTS,args?.completedOnly===true,args?.filter);
   const {rows,...page}=pageOf(list,args,12,50);
   return{content:[{type:'text',text:JSON.stringify({...page,exports:await readExportPage(EXPORTS,rows,args?.verbose===true)})}]};
  }

  if(name==='nomos_generate_cover'){
   const res=await this.director.generateCover(args||{});
   const paths=res.coverPath4x3?[res.coverPath,res.coverPath4x3]:[res.coverPath];
   const images=await Promise.all(paths.map(path=>readFile(path)));
   return{
    content:[
     {type:'text',text:JSON.stringify(res)},
     ...images.map(image=>({type:'image' as const,data:image.toString('base64'),mimeType:'image/jpeg'}))
    ]
   };
  }

  if(name===command.accountStatus){
   const status=await workflowHandlers[command.accountStatus](args?.verify??true,args?.account);
   const a=status.activeAccount;
   const others=status.accounts.filter(account=>account.key!==a?.key);
   return{content:[{type:'text',text:JSON.stringify({loggedIn:status.loggedIn,
    ...(a?{activeAccount:{uname:a.uname,mid:a.mid}}:{}),
    ...(others.length?{accounts:others.map(({uname,mid,loggedIn})=>({uname,mid,loggedIn}))}:{}),
    ...(status.loginInProgress?{loginInProgress:true}:{}),...(status.lastError?{lastError:status.lastError}:{})
   })}]};
  }

  if(name===command.login){
   const preferred=this.opts.hostUrl||process.env.NOMOS_URL||'http://127.0.0.1:8053';
   const h=await fetchHostHealth(preferred,1000);
   if(h&&h.engine==='Nomos Battle Host'&&h.root===ROOT&&!this.opts.tasks){
    await fetch(preferred+'/bilibili/login',{method:'POST'}).catch(()=>{});
    for(let i=0;i<10;i++){
     const qrRes=await fetch(preferred+'/bilibili/qr.png').catch(()=>null);
     const stRes=await fetch(preferred+'/bilibili/status').catch(()=>null);
     const st=stRes?.ok?await stRes.json():null;
     if(st?.loggedIn)return{content:[{type:'text',text:JSON.stringify({status:st,panelUrl:preferred})}]};
     if(qrRes?.ok){
      const buf=Buffer.from(await qrRes.arrayBuffer());
      return{content:[{type:'text',text:JSON.stringify({status:st,panelUrl:preferred})},{type:'image',data:buf.toString('base64'),mimeType:'image/png'}]};
     }
     await new Promise(r=>setTimeout(r,450));
    }
    const st=await (await fetch(preferred+'/bilibili/status')).json();
    return{content:[{type:'text',text:JSON.stringify({status:st,panelUrl:preferred})}]};
   }
   void workflowHandlers[command.login]().catch(()=>{});
   for(let i=0;i<10;i++){
    const st=await workflowHandlers[command.accountStatus](false);
    if(st.loggedIn)return{content:[{type:'text',text:JSON.stringify({status:st,panelUrl:preferred})}]};
    const qr=await getBilibiliQrPath();
    if(qr&&existsSync(qr)){
     const buf=await readFile(qr);
     return{content:[{type:'text',text:JSON.stringify({status:st,panelUrl:preferred})},{type:'image',data:buf.toString('base64'),mimeType:'image/png'}]};
    }
    await new Promise(r=>setTimeout(r,450));
   }
   return{content:[{type:'text',text:JSON.stringify({status:await workflowHandlers[command.accountStatus](false),panelUrl:preferred})}]};
  }

  if(name===command.logout){
   const res=await workflowHandlers[command.logout](args?.account);
   return{content:[{type:'text',text:JSON.stringify(res)}]};
  }

  if(name===command.publish){
   const cfg:BilibiliPublishConfig={
    ...(args?.account?{account:args.account}:{}),
    ...(args?.description?{description:args.description}:{}),
    ...(args?.descriptionMode?{descriptionMode:args.descriptionMode}:{}),
    ...(args?.coverPath?{coverPath:args.coverPath}:{}),
    ...(args?.coverMode?{coverMode:args.coverMode}:{}),
    ...(args?.folder?{folder:args.folder}:{}),
    ...(args?.videoPath?{videoPath:args.videoPath}:{}),
    ...(args?.declaration!==undefined?{declaration:String(args.declaration)}:{}),
    ...(args?.partition!==undefined?{partition:String(args.partition)}:{}),
    ...(Array.isArray(args?.tags)?{tags:args.tags.map(String)}:{}),
    ...(args?.appendToBvid?{appendToBvid:String(args.appendToBvid)}:{}),
    ...(args?.appendLatest!==undefined?{appendLatest:Boolean(args.appendLatest)}:{}),
    ...(args?.partTitle?{partTitle:String(args.partTitle)}:{}),
    isDraft:args?.isDraft??true
   };
   const status=await workflowHandlers[command.accountStatus](true,cfg.account);
   if(!status.loggedIn){
    void workflowHandlers[command.login]().catch(()=>{});
    throw Error('B 站账号未登录或会话已过期，请先调用 nomos_bilibili_login 扫码登录后重试。');
   }
   const waitMs=Math.max(0,Math.min(45,Number(args?.waitSeconds??5)))*1000;
   const srv=await this.resolveLiveServer();
   let task:TaskInfo|undefined;
   if(srv.mode==='local-tasks'){
    const created=workflowHandlers[command.publish](srv.tasks,cfg);
    task=await workflowHandlers[command.taskStatus](srv.tasks,created.id,waitMs);
   }else{
    const r=await fetch(`${srv.url}/tasks/bilibili`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(cfg)});
    const json=await r.json() as TaskInfo&{error?:string};
    if(!r.ok)throw Error(json.error||JSON.stringify(json));
    task=await this.waitRemoteTask(srv.url,json.id,waitMs)||json;
   }
   return{content:[{type:'text',text:JSON.stringify({taskId:task?.id,state:task?.state,progress:task?.progress,output:task?.output,...(task?.state==='failed'&&task.message?{message:task.message}:{})})}]};
  }

  if(name===command.taskStatus){
   const srv=await this.resolveLiveServer();
   const waitMs=Math.max(0,Math.min(60,Number(args?.waitSeconds??0)))*1000;
   if(args?.taskId){
    const task=srv.mode==='local-tasks'
     ?await workflowHandlers[command.taskStatus](srv.tasks,String(args.taskId),waitMs)
     :await this.waitRemoteTask(srv.url,String(args.taskId),waitMs);
    if(!task)throw Error('Task not found: '+args.taskId);
    return{content:[{type:'text',text:JSON.stringify(args.verbose?{taskId:task.id,state:task.state,progress:task.progress,created:task.created,message:task.message,output:task.output,...await completedExportDetails(task)}:{state:task.state,progress:task.progress,msg:task.message,output:task.output})}]};
   }
   const list=srv.mode==='local-tasks'
    ?workflowHandlers[command.taskStatus](srv.tasks)
    :await(await fetch(`${srv.url}/tasks`,{signal:AbortSignal.timeout(3000)})).json();
   const limit=Math.max(1,Math.min(50,Math.trunc(Number(args?.limit??5))||5));
   const trimmed=Array.isArray(list)?recentTasks(list,limit).map(t=>({id:t.id,kind:t.kind,state:t.state,progress:t.progress,created:t.created})):list;
   return{content:[{type:'text',text:JSON.stringify(trimmed)}]};
  }

  if(name===command.cancelTask){
   const srv=await this.resolveLiveServer();
   if(srv.mode==='local-tasks'){
    return{content:[{type:'text',text:JSON.stringify(workflowHandlers[command.cancelTask](srv.tasks,String(args.taskId)))}]};
   }
   const r=await fetch(`${srv.url}/tasks/${encodeURIComponent(String(args.taskId))}/cancel`,{method:'POST'});
   const json=await r.json() as {error?:string};
   if(!r.ok)throw Error(json.error||JSON.stringify(json));
   return{content:[{type:'text',text:JSON.stringify(json)}]};
  }

  throw Error('Unknown tool: '+name);
 }

 async handleRpc(req:RpcRequest):Promise<unknown|null>{
  const id=req.id;
  const isNotification=id===undefined||id===null||req.method?.startsWith('notifications/');
  if(req.method==='initialize'){
   const clientProto=typeof req.params?.protocolVersion==='string'?req.params.protocolVersion:'2024-11-05';
   return{jsonrpc:'2.0',id,result:{protocolVersion:clientProto,capabilities:{tools:{}},serverInfo:{name:'nomos-unified-mcp',version:'1.0.0'}}};
  }
  if(req.method==='notifications/initialized'||isNotification)return null;
  if(req.method==='ping')return{jsonrpc:'2.0',id,result:{}};
  if(req.method==='tools/list')return{jsonrpc:'2.0',id,result:{tools:this.registry.tools}};
  if(req.method==='tools/call'){
   try{
    const {name,args}=this.registry.resolveCall(req.params?.name,req.params?.arguments);
    const result=this.live?.handlesTool(name)?await this.live.tool(name,args):await this.callTool(name,args);
    return{jsonrpc:'2.0',id,result};
   }catch(err){
    if(err instanceof ScriptInputError)return{jsonrpc:'2.0',id,error:err.rpcError};
    return{jsonrpc:'2.0',id,result:{content:[{type:'text',text:(err as Error).message||String(err)}],isError:true}};
   }
  }
  return{jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found: '+req.method}};
 }

 async close(){
  this.live?.close();
  await this.currentDirector?.close().catch(()=>{});
  if(this.localHostHandle){
   await this.localHostHandle.then(host=>host.close()).catch(()=>{});
   this.localHostHandle=undefined;
  }
 }
}
