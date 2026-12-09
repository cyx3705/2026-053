import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import type {ToolDiagnostic} from '../contracts/tool-sdk.js';

const execute=promisify(execFile);
const identifier=/^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/;
interface DevRequest {op:'check'|'try';moduleId?:string;methodId?:string;example?:string}
export interface DevReport {
 ok:boolean;issues:ToolDiagnostic[];module?:string;method?:string;example?:string;
 modules?:number;methods?:number;result?:unknown;
}

const inFlight=new Map<string,Promise<DevReport>>();
const maxConcurrentInspections=2;

function issue(request:DevRequest,message:string):DevReport{
 return {ok:false,issues:[{module:request.moduleId??'registry',method:request.methodId,message}]};
}

function inspect(request:DevRequest):Promise<DevReport>{
 const ids=request.op==='try'?[request.moduleId,request.methodId,request.example]:request.moduleId===undefined?[]:[request.moduleId];
 if(ids.some(id=>typeof id!=='string'||!identifier.test(id))){
  return Promise.resolve(issue(request,'只接受已登记的模块、方法和示例标识。'));
 }
 const key=JSON.stringify(request);
 const running=inFlight.get(key);
 if(running)return running;
 if(inFlight.size>=maxConcurrentInspections){
  return Promise.resolve(issue(request,'已有两项开发检查或试跑正在执行，请稍后重试。'));
 }
 const inspection=inspectSource(request).finally(()=>inFlight.delete(key));
 inFlight.set(key,inspection);
 return inspection;
}

async function inspectSource(request:DevRequest):Promise<DevReport>{
 const dir=await mkdtemp(join(tmpdir(),'nomos-module-dev-'));
 try{
  // The checker never inherits live service addresses, tokens, NODE_OPTIONS or user config.
  const env:NodeJS.ProcessEnv={
   SystemRoot:process.env.SystemRoot,PATH:dirname(process.execPath),HOME:dir,USERPROFILE:dir,
   TMP:dir,TEMP:dir,TMPDIR:dir,LOCALAPPDATA:dir,APPDATA:dir,NOMOS_RUNTIME_DIR:dir,
  };
  const options={cwd:dir,env,windowsHide:true,maxBuffer:512*1024,timeout:10000,encoding:'utf8' as const};
  // Rebundle the fixed source entry each invocation. Only the compiler sees the checkout.
  const builder=fileURLToPath(new URL('../dev-build.mjs',import.meta.url));
  const built=await execute(process.execPath,[builder,dir],options);
  if(built.stdout.trim())return JSON.parse(built.stdout) as DevReport;
  const sandbox=[ '--permission','--allow-fs-read='+dir,'--allow-fs-write='+dir,
   '--disallow-code-generation-from-strings','--max-old-space-size=96' ];
  const {stdout}=await execute(process.execPath,[...sandbox,join(dir,'run.mjs'),JSON.stringify(request)],options);
  return JSON.parse(stdout) as DevReport;
 }catch(error){
  const e=error as {killed?:boolean;stderr?:string;code?:string};
  return issue(request,e.killed?'开发检查或试跑超时。':(e.stderr?.trim().slice(0,1600)||'开发检查或试跑进程失败。'));
 }finally{await rm(dir,{recursive:true,force:true,maxRetries:3});}
}

export const callDevCheck=(moduleId?:string)=>inspect({op:'check',moduleId});
export const callDevTry=(moduleId:string,methodId:string,example:string)=>inspect({op:'try',moduleId,methodId,example});
