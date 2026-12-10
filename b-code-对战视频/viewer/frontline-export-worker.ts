import {packSolverPacket,unpackSolverPacket} from '../contracts/solver-packet.js';
import {sampleTick,type TickCache} from './frontline-sample.js';
import type {WorkerInput,ExportWorkerInput} from '../contracts/battle-types.js';

const params=new URLSearchParams(location.search);
let endpoint=params.get('cuda');
async function sessionEndpoint(){
 if(endpoint)return endpoint;
 const lifetime=await fetch('/frontline-session',{method:'POST',priority:'high',headers:{'X-Nomos-Worker':'1'}});
 if(!lifetime.ok)throw Error(await lifetime.text());
 endpoint=lifetime.headers.get('Location');
 if(!endpoint)throw Error('CUDA session has no endpoint');
 // Terminating the browser worker closes the response and releases its device buffers.
 void lifetime.arrayBuffer().catch(()=>{});
 return endpoint;
}
const types={Float32Array,Float64Array,Uint32Array,Int32Array,Uint8Array};
const reference=params.get('audit')==='1'?new Worker('/frontline-worker.js'):undefined;
const queue:any[]=[];let notify:(()=>void)|undefined;
if(reference)reference.onmessage=e=>{if(e.data.type==='colors'){queue.push(e.data);notify?.();}};
let compared=0;
async function checkColors(output:any){
 if(!queue.length)await new Promise<void>((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('Timed out waiting for CPU audit frame')),30000);
  notify=()=>{clearTimeout(timer);notify=undefined;resolve();};
 });
 const cpu=queue.shift();
 for(const key of ['time','revision','frontBounds','tugDrives','cityAttackArrows']){
  if(JSON.stringify(cpu[key])!==JSON.stringify(output[key]))throw Error('CPU / CUDA state mismatch at '+output.time+' in '+key);
 }
 for(const key of ['field','occupation','controlPaint']){
  const a=cpu[key],b=output[key];if(!a&&!b)continue;
  if(!a||!b||a.length!==b.length)throw Error('CPU / CUDA array length mismatch in '+key);
  const x=new Uint32Array(a.buffer,a.byteOffset,a.length),y=new Uint32Array(b.buffer,b.byteOffset,b.length);
  for(let i=0;i<x.length;i++)if(x[i]!==y[i])throw Error('CPU / CUDA bits differ at '+output.time+' in '+key+'['+i+']');
 }
 output.auditCompared=++compared;
}
let lastField:Uint32Array|undefined;
const ticks=new Map<number,TickCache>();let dt=0,version=0,lastTime=-Infinity;
let occupationError='';
let roundCache:{dt:number;version:number;lastTime:number;ticks:Map<number,TickCache>;occupationError:string}|undefined;
async function forward(msg:WorkerInput|ExportWorkerInput){
 if(msg.type==='read-field'||msg.type==='capture-export'||msg.type==='restore-export'||msg.type==='save-round'||msg.type==='restore-round'){
  const {reply,...request}=msg;
  try{
   const response=await fetch(await sessionEndpoint(),{method:'POST',body:packSolverPacket(request)});
   if(!response.ok)throw Error(await response.text());
   const result=unpackSolverPacket(await response.arrayBuffer()) as {error?:string};
   if(result.error)throw Error(result.error);
   if(msg.type==='restore-export'){
    dt=msg.model.dt;ticks.clear();lastField=undefined;lastTime=-Infinity;
    version=0;occupationError='';
   }
   if(msg.type==='save-round')roundCache={dt,version,lastTime,ticks:new Map(ticks),occupationError};
   if(msg.type==='restore-round'&&roundCache){
    ({dt,version,lastTime,occupationError}=roundCache);
    ticks.clear();for(const [t,v] of roundCache.ticks)ticks.set(t,v);
    lastField=undefined;
   }
   if(reference){
    const {port1,port2}=new MessageChannel();
    const checked=new Promise<void>((resolve,reject)=>{port1.onmessage=({data})=>{
     port1.close();if(data.error)reject(Error(data.error));else resolve();
    };});
    reference.postMessage({...request,reply:port2},[port2]);await checked;
   }
   reply.postMessage(result);
  }catch(error){reply.postMessage({error:String(error)});throw error;}
  finally{reply.close();}
  return;
 }
 reference?.postMessage(msg);
 if(msg.type==='init'||msg.type==='set-epoch'){dt=msg.model.dt;if(msg.type==='init'){lastField=undefined;version=0;}}
 if(msg.type==='time'){
  if(msg.time<lastTime)ticks.clear();
  lastTime=msg.time;
 }else if(msg.type!=='prefetch-export'&&msg.type!=='probe'){
  ticks.clear();lastTime=-Infinity;
 }
 const timed=msg.type!=='set-epoch'&&'time' in msg&&'gpuMode' in msg&&msg.gpuMode;
 const exact=timed?msg.time/dt:0,t0=Math.floor(exact+1e-7),frac=Math.max(0,Math.min(1,exact-t0));
 const t1=frac>1e-3?t0+1:t0,started=performance.now();
 let outputs:any[]=[];
 if(msg.type!=='time'||!timed||!ticks.has(t0)||!ticks.has(t1)){
  const request={...msg,resident:[...ticks.keys()]};
  const bodyData=msg.type==='set-epoch'||msg.type==='init'?packSolverPacket(request):JSON.stringify(request);
  const response=await fetch(await sessionEndpoint(),{method:'POST',priority:'high',body:bodyData});
  if(!response.ok)throw Error(await response.text());
  const body=await response.arrayBuffer(),size=new DataView(body).getUint32(0,true);
  outputs=JSON.parse(new TextDecoder().decode(new Uint8Array(body,4,size)),(key,v)=>{
   if(!v?.typed)return v;
   const Type=types[v.typed as keyof typeof types];
   const bytes=body.slice(4+size+v.offset,4+size+v.offset+v.bytes);
   if(v.delta){
    const runs=new Uint32Array(bytes);
    for(let p=0;p<runs.length;){const offset=runs[p++],len=runs[p++];lastField!.set(runs.subarray(p,p+len),offset);p+=len;}
    return new Float32Array(lastField!.slice().buffer);
   }
   if(key==='field')lastField=new Uint32Array(bytes.slice(0));
   return new Type(bytes);
  });
 }
 for(const output of outputs){
  if(output.type==='export-ticks'){occupationError=output.occupationError;for(const step of output.steps)ticks.set(step.tick,step);}
 }
 outputs=outputs.filter(output=>output.type!=='export-ticks');
 if(timed&&ticks.has(t0)&&ticks.has(t1)){
  outputs.push({...sampleTick(ticks.get(t0)!,t1===t0?undefined:ticks.get(t1),frac,msg.time,msg.revision,++version,performance.now()-started),occupationError});
  for(const tick of ticks.keys())if(tick<t0-1||tick>t0+1)ticks.delete(tick);
 }
 for(const output of outputs){
  if(reference&&output.type==='colors')await checkColors(output);
  const transfers:ArrayBuffer[]=[];
  for(const value of Object.values(output)){if(ArrayBuffer.isView(value))transfers.push(value.buffer as ArrayBuffer);}
  (self as any).postMessage(output,transfers);
 }
}
// Preserve command order across HTTP and per-session checkpoint operations.
let pending=Promise.resolve();
self.onmessage=e=>{pending=pending.then(()=>forward(e.data)).catch(error=>{
 console.error('Frontline CUDA failed:',String(error));(self as any).postMessage({type:'solver-error',message:String(error)});
});};
