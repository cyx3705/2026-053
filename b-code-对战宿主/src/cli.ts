import type {TaskInfo} from '../contracts/index.js';
import {spawn} from 'node:child_process';
import {hostHeapArgument} from './export-memory.js';
import {existsSync} from 'node:fs';
import {mkdir,open,readFile,writeFile} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';
import {ROOT,HOST,RUNTIME,LAUNCHER,EXPORTS} from './paths.js';
import {getBilibiliStatus,listExportFolders,logoutBilibili,publishBilibiliVideo,startBilibiliLogin} from './bilibili.js';
import {readScriptInput} from './script-input.js';
import {inheritsViewerDynamics,readBattleScriptFile,readScriptAssets} from './script-assets.js';
import {anchorVideoInput} from './video-modes.js';
import {validateBattleScript} from '../../b-code-对战视频/contracts/script-validation.js';
import {replayTerritories} from '../../b-code-对战视频/contracts/territory-replay.js';
import {parseBattleScript} from '../../b-code-对战视频/contracts/battle-script.js';
import {directorAtlas} from '../../b-code-对战视频/host/director-territories.js';
import {hasLegacyTerritories,migrateTerritories} from '../../b-code-对战视频/host/territory-migration.js';
const action=process.argv[2]||'start',args=process.argv.slice(3),value=(key:string,fallback:string)=>{const i=args.indexOf(key);return i<0?fallback:args[i+1];},hasFlag=(key:string)=>args.includes(key),port=Number(value('--port','8053')),url='http://127.0.0.1:'+port;
async function health(){try{const r=await fetch(url+'/health',{signal:AbortSignal.timeout(1500)});return await r.json() as {engine:string;root:string;instance:string;mode:string};}catch{return null;}}
function callerPath(input:string){
 if(!input||input.startsWith('--'))throw Error('Missing input path');
 const paths=[resolve(process.env.INIT_CWD||process.cwd(),input),resolve(input),resolve(ROOT,input)];
 return paths.find(path=>existsSync(path))??paths[0];
}
if((action==='export'||action==='compile')&&(hasFlag('--help')||hasFlag('-h'))){
 console.log(`用法：npm run ${action} -- --script <剧本.nomos 或 .json> [选项]
  --start <秒>        正片起点，默认 0
  --duration <秒>     正片时长，${action==='export'?'默认 10 秒；整片可用 compile':'默认取剧本总时长'}。截取中段时同时指定起点和时长
  --width / --height  像素尺寸，16 至 4096 的偶数，默认取剧本设置
  --fps <整数>        帧率 1 至 120，默认取剧本设置
  --workers <整数>    设置并行路数上限（1 至 9），宿主按可用内存自动分配
  --skip-intro        从 0 秒开始时跳过片头
  --no-cover          只导出视频
  --output <名称>     在 z-剧本与视频导出 下另建编号目录
  --resume            搭配 --output <已有目录>，继续相同输入及设置的中断任务
  --project <JSON文件> 读取含 modeId、schemaVersion 和 payload 的视频项目
  --config <JSON文件> 从文件读取整套导出设置，可另用 --script 或 --project 指定输入
  --port <端口>       本机宿主端口，默认 8053
成功后打印 combined.mp4 路径。分段帧数、耗时和渲染页编号见同目录 render-report.json。`);
 process.exit(0);
}
const h=action==='validate:script'?null:await health();
if(action==='validate:script'){
 const result=validateBattleScript(await readScriptInput({scriptPath:callerPath(value('--script',''))}));
 console.log(JSON.stringify(result));
 if(!result.ok)process.exitCode=1;
}
else if(action==='status'){console.log(JSON.stringify(h??{running:false},null,2));}
else if(action==='prepare:territory'||action==='migrate:territory'){
 if(!h||h.engine!=='Nomos Battle Host'||h.root!==ROOT)throw Error('Start the project host first');
 const path=callerPath(value('--script',''));
 if(action==='prepare:territory'){
  const script=await readBattleScriptFile(path,{requireAssets:true});
  if(hasLegacyTerritories(script)){
   const {codeFor,load}=await directorAtlas(url);
   await replayTerritories(script.transitions??[],script.settlement,codeFor,load);
  }
  console.log('剧本所需行政底图已就绪');
 }else{
  const output=value('--output','');
  if(!output||output.startsWith('--')||!/\.json$/i.test(output))throw Error('Expected --output <new-file.nomos.json>');
  const target=resolve(process.env.INIT_CWD||process.cwd(),output);
  if(existsSync(target))throw Error('目标文件已存在：'+target);
  const [source,assets]=await Promise.all([readFile(path,'utf8'),readScriptAssets(path)]);
  const input=parseBattleScript(source,{assets,requireAssets:true});
  if(!hasLegacyTerritories(input))throw Error('剧本中没有 adm-v1 仲裁记录');
  if(inheritsViewerDynamics(source,Boolean(assets)))input.meta.inheritViewerDynamics=true;
  const {codeFor,load}=await directorAtlas(url);
  const migrated=await migrateTerritories(input,codeFor,load);
  const json=JSON.stringify(migrated.script);
  parseBattleScript(json,{requireAssets:true});
  await mkdir(dirname(target),{recursive:true});
  await writeFile(target,json,{encoding:'utf8',flag:'wx'});
  console.log(JSON.stringify({output:target,settlements:migrated.settlements,claims:migrated.claims}));
 }
}
 else if(action==='start'){
 const mode=hasFlag('--frontline-only')?'frontline':'full';
 if(h){if(h.engine!=='Nomos Battle Host'||h.root!==ROOT)throw Error('Port belongs to another service');if(h.mode!==mode)throw Error('Mode mismatch; stop this instance first');console.log(url);}
 else{await mkdir(RUNTIME,{recursive:true});const log=await open(resolve(RUNTIME,'host.log'),'a'),error=await open(resolve(RUNTIME,'host-error.log'),'a');
 const p=spawn(LAUNCHER,[process.execPath,hostHeapArgument(),resolve(HOST,'dist/server.js')],{cwd:ROOT,detached:true,windowsHide:true,stdio:['ignore',log.fd,error.fd],env:{...process.env,NOMOS_PORT:String(port),NOMOS_FRONTLINE:mode==='frontline'?'1':'0'}});p.on('error',e=>{console.error(e);process.exitCode=1;});p.unref();await log.close();await error.close();
 let ready=false;for(let i=0;i<60;i++){await new Promise(r=>setTimeout(r,100));const current=await health();if(current?.engine==='Nomos Battle Host'&&current.root===ROOT){ready=true;break;}}if(!ready)throw Error('Host did not become ready; inspect runtime logs');console.log(url);
 }
}else if(action==='stop'){
 if(!h)console.log('Not running');else{const record=JSON.parse(await readFile(resolve(RUNTIME,'instance-'+port+'.json'),'utf8'));if(h.engine!=='Nomos Battle Host'||h.root!==ROOT||record.instance!==h.instance)throw Error('Refusing to stop unknown instance');
 await fetch(url+'/host/stop',{method:'POST',headers:{'X-Nomos-Instance':h.instance}});let stopped=false;for(let i=0;i<60;i++){await new Promise(r=>setTimeout(r,100));if(!await health()){stopped=true;break;}}if(!stopped)throw Error('Host did not stop within six seconds');console.log('Stopped '+url);}
}else if(action==='export'||action==='compile'){
 if(!h||h.engine!=='Nomos Battle Host'||h.root!==ROOT)throw Error('Start the project host first');
 const configFile=hasFlag('--config')?callerPath(value('--config','')):undefined;
 const config:Record<string,any>=configFile?JSON.parse((await readFile(configFile,'utf8')).trimStart()):{
  ...(hasFlag('--start')?{start:Number(value('--start','0'))}:{}),
  ...(hasFlag('--duration')?{duration:Number(value('--duration','10'))}:action==='export'?{duration:Number(value('--duration','10'))}:{}),
  ...(hasFlag('--width')?{width:Number(value('--width','1920'))}:{}),
  ...(hasFlag('--height')?{height:Number(value('--height','1080'))}:{}),
  ...(hasFlag('--fps')?{fps:Number(value('--fps','30'))}:{}),
  ...(hasFlag('--workers')?{workers:Number(value('--workers',''))}:{}),
  ...(hasFlag('--skip-intro')?{skipIntro:true}:{}),
  ...(hasFlag('--output')?{output:value('--output','')}:{}),
  resume:hasFlag('--resume')
 };
 if(!config||typeof config!=='object'||Array.isArray(config))throw Error('Invalid export configuration');
 if(hasFlag('--no-cover'))config.generateCover=false;
 if(hasFlag('--script')&&hasFlag('--project'))throw Error('Specify either --project or --script');
 if(hasFlag('--script')||hasFlag('--project')){
  const isProject=hasFlag('--project');
  const rawPath=value(isProject?'--project':'--script','');
  const resolved=callerPath(rawPath);
  if(!existsSync(resolved))throw Error('Script file not found: '+rawPath);
  if(dirname(dirname(resolved))===EXPORTS)config.timingReference=basename(dirname(resolved));
  delete config.project;delete config.script;
  config[isProject?'project':'script']=resolved;
 }else if(configFile){
  const input=anchorVideoInput(config,dirname(configFile));
  delete config.project;delete config.script;Object.assign(config,input);
 }
 const response=await fetch(url+'/tasks/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(config)});const task=await response.json() as {id:string};if(!response.ok)throw Error(JSON.stringify(task));console.log('Task '+task.id);
 let readFailures=0;
 for(;;){
  await new Promise(r=>setTimeout(r,1000));
  let current:TaskInfo;
  try{
   const status=await fetch(url+'/tasks/'+encodeURIComponent(task.id),{signal:AbortSignal.timeout(10000)});
   if(!status.ok)throw Error('Export status HTTP '+status.status);
   current=await status.json() as TaskInfo;
   readFailures=0;
  }catch(error){
   if(++readFailures>=5)throw Error('Cannot read export status for '+task.id,{cause:error});
   continue;
  }
  console.log(Math.round(current.progress*100)+'% '+current.message);
  if(current.state==='completed'){console.log((current.result as {videoPath?:string}|undefined)?.videoPath??current.output);break;}
  if(current.state==='failed'||current.state==='cancelled')throw Error(current.message);
 }
}else if(action==='bilibili'){
 const sub=args[0]||'status';
 if(sub==='login'){
  console.log('Opening Bilibili login session (up to 300s)...');
  const res=await startBilibiliLogin(Number(value('--timeout','300000')),!hasFlag('--headed'));
  console.log(JSON.stringify(res,null,2));
 }else if(sub==='status'){
  console.log(JSON.stringify(await getBilibiliStatus(!hasFlag('--cached'),hasFlag('--account')?value('--account',''):undefined),null,2));
 }else if(sub==='logout'){
  console.log(JSON.stringify(await logoutBilibili(hasFlag('--account')?value('--account',''):undefined),null,2));
 }else if(sub==='list'){
  console.log(JSON.stringify(await listExportFolders(),null,2));
 }else if(sub==='publish'){
  const publishCfg={
   ...(hasFlag('--account')?{account:value('--account','')}:{}),
   ...(hasFlag('--folder')?{folder:value('--folder','')}:{}),
   ...(hasFlag('--video')?{videoPath:value('--video','')}:{}),
   ...(hasFlag('--desc')?{description:value('--desc','')}:{}),
   ...(hasFlag('--cover')?{coverPath:value('--cover','')}:{}),
   isDraft:hasFlag('--submit')?false:true,
   headless:!hasFlag('--headed')
  };
  if(h&&h.engine==='Nomos Battle Host'){
   const response=await fetch(url+'/tasks/bilibili',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(publishCfg)});
   const task=await response.json() as {id:string};if(!response.ok)throw Error(JSON.stringify(task));console.log('Task '+task.id);
   for(;;){await new Promise(r=>setTimeout(r,1000));const list=await(await fetch(url+'/tasks')).json() as {id:string;state:string;progress:number;message:string;output?:string;result?:unknown}[];const current=list.find(t=>t.id===task.id)!;console.log(Math.round(current.progress*100)+'% '+current.message);if(current.state==='completed'){console.log(JSON.stringify(current.result||current.output,null,2));break;}if(['failed','cancelled'].includes(current.state))throw Error(current.message);}
  }else{
   const ac=new AbortController();
   const res=await publishBilibiliVideo(publishCfg,ac.signal,(p,msg)=>console.log(Math.round(p*100)+'% '+msg));
   console.log(JSON.stringify(res,null,2));
  }
 }else throw Error('Use bilibili login, status, logout, list or publish');
}else throw Error('Use start, stop, status, export, compile, prepare:territory, migrate:territory, validate:script or bilibili');
