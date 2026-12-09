/* Each transport connects to the workspace host, which owns the shared director. */
import {createInterface} from 'node:readline';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import type {RpcRequest} from './mcp-surface.js';
import {fetchHostHealth} from './host-client.js';
import {ROOT,HOST} from './paths.js';
import {ScriptInputError,validateScriptTool} from './script-input.js';
import {battleMcpTool} from '../../b-code-对战视频/contracts/command-bindings.js';

const url=new URL(process.env.NOMOS_URL||'http://127.0.0.1:8053');
let starting:Promise<void>|undefined;
async function connect(){
 if(url.protocol!=='http:'||!['localhost','127.0.0.1'].includes(url.hostname))throw Error('A local Nomos host is required');
 let health=await fetchHostHealth(url.origin);
 if(!health){
  starting??=promisify(execFile)(process.execPath,[join(HOST,'dist/cli.js'),'start','--port',url.port||'80'],{cwd:ROOT,windowsHide:true}).then(()=>{}).finally(()=>{starting=undefined;});
  await starting;
  health=await fetchHostHealth(url.origin);
 }
 if(health?.root!==ROOT||health.engine!=='Nomos Battle Host'||health.mode!=='full')throw Error('Nomos workspace host mismatch');
}

function send(msg:unknown){
 process.stdout.write(JSON.stringify(msg)+'\n');
}

const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
rl.on('line',line=>{
 const trimmed=line.trim();
 if(!trimmed)return;
 void(async()=>{
  let req:RpcRequest;
  try{req=JSON.parse(trimmed);}catch{return;}
  try{
   const {name,arguments:args}=req.params??{};
   const groupedValidation=name===battleMcpTool&&args?.action==='call'&&args.operation==='nomos_validate_script'&&
    (args.arguments===undefined||args.arguments&&typeof args.arguments==='object'&&!Array.isArray(args.arguments));
   if(req.method==='tools/call'&&(name==='nomos_validate_script'||groupedValidation)){
    const result=await validateScriptTool(groupedValidation?args.arguments:args);
    send({jsonrpc:'2.0',id:req.id,result});
    return;
   }
   await connect();
   const response=await fetch(new URL('/mcp',url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(req)});
   if(!response.ok)throw Error('Nomos HTTP '+response.status);
   if(response.status!==202)send(await response.json());
  }catch(e){
   if(req.id!==undefined&&req.id!==null){
    const error=e instanceof ScriptInputError?e.rpcError:{code:-32603,message:(e as Error).message||String(e)};
    send({jsonrpc:'2.0',id:req.id,error});
   }
  }
 })();
});
