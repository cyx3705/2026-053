import {spawn,type ChildProcess} from 'node:child_process';
import {hostHeapArgument} from './export-memory.js';
import {createServer} from 'node:net';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {HOST,LAUNCHER,ROOT,RUNTIME} from './paths.js';

export interface HostHealth {
 engine:string;
 version?:string;
 mode:string;
 instance:string;
 pid:number;
 root:string;
 compute?:unknown;
 diagnostic?:unknown;
}

export interface HostHandle {
 url:string;
 owned:boolean;
 close():Promise<void>;
}

export async function findFreePort():Promise<number>{
 return await new Promise((resolvePort,reject)=>{
  const srv=createServer();
  srv.unref();
  srv.on('error',reject);
  srv.listen(0,'127.0.0.1',()=>{
   const addr=srv.address();
   const port=typeof addr==='object'&&addr?addr.port:0;
   srv.close(()=>resolvePort(port));
  });
 });
}

export async function fetchHostHealth(url:string,timeoutMs=1200):Promise<HostHealth|null>{
 try{
  const r=await fetch(url+'/health',{signal:AbortSignal.timeout(timeoutMs)});
  if(!r.ok)return null;
  return await r.json() as HostHealth;
 }catch{return null;}
}

/** Connect to the workspace's running Nomos host when healthy, or boot a managed ephemeral one. */
export async function ensureHostHandle(preferredUrl=process.env.NOMOS_URL||'http://127.0.0.1:8053'):Promise<HostHandle>{
 const h=await fetchHostHealth(preferredUrl);
 if(h&&h.engine==='Nomos Battle Host'&&h.root===ROOT&&h.mode==='full'){
  return{url:preferredUrl,owned:false,async close(){}};
 }
 const port=await findFreePort();
 const url='http://127.0.0.1:'+port;
 await mkdir(RUNTIME,{recursive:true});
 const proc:ChildProcess=spawn(LAUNCHER,[process.execPath,hostHeapArgument(),resolve(HOST,'dist/server.js')],{
  cwd:ROOT,
  windowsHide:true,
  stdio:['ignore','ignore','pipe'],
  env:{...process.env,NOMOS_PORT:String(port),NOMOS_FRONTLINE:'0'}
 });
 proc.stderr?.on('data',b=>process.stderr.write('[nomos-host] '+b.toString()));
 let instance='';
 for(let i=0;i<80;i++){
  const cur=await fetchHostHealth(url,800);
  if(cur&&cur.engine==='Nomos Battle Host'&&cur.root===ROOT){
   instance=cur.instance;
   break;
  }
  await new Promise(r=>setTimeout(r,100));
 }
 if(!instance){
  try{proc.kill();}catch{}
  throw Error('Failed to boot internal Nomos host');
 }
 return{
  url,
  owned:true,
  async close(){
   try{
    await fetch(url+'/host/stop',{method:'POST',headers:{'X-Nomos-Instance':instance},signal:AbortSignal.timeout(1500)});
   }catch{}
   try{proc.kill();}catch{}
  }
 };
}
