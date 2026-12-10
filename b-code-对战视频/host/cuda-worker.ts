import {packSolverPacket,unpackSolverPacket,type NativeFramePreparation} from '../contracts/solver-packet.js';
import {parentPort,workerData} from 'node:worker_threads';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {RUNTIME} from '../../b-code-对战宿主/src/paths.js';
import {cudaAddon} from './cuda-session.js';

type CudaDispatch = ((data:ArrayBuffer)=>ArrayBuffer|undefined) & NativeFramePreparation & {reserveCpus?:(cpus:number[])=>number};
function loadAddon(){
 try{return createRequire(import.meta.url)(cudaAddon) as CudaDispatch;}
 catch(error){throw Error('无法载入战线 CUDA 内核，请检查 NVIDIA 驱动并运行 buildCudaSolver。'+String(error));}
}
const dispatch=loadAddon();
function scheduling(){
 if(process.platform!=='win32')return;
 try{
  const reservedCpus=JSON.parse(readFileSync(join(RUNTIME,'frontline-reserved-cpus.json'),'utf8').replace(/^\uFEFF/,''));
  if(!Array.isArray(reservedCpus))throw Error('Expected an array of logical processor numbers');
  if(!reservedCpus.length)return;
  if(!dispatch.reserveCpus)throw Error('This CUDA module does not support CPU affinity');
  return {threadId:dispatch.reserveCpus(reservedCpus),reservedCpus};
 }catch(error){
  if((error as NodeJS.ErrnoException).code==='ENOENT')return;
  return {error:String(error)};
 }
}
const stats={gridUploads:0,ticks:0,substeps:0,cellUpdates:0,bytesSent:0,bytesReturned:0,scheduling:scheduling(),sampleThreads:0,packThreads:0,historyThreads:0};
const frames:NativeFramePreparation={
 appendSample(...args){return stats.sampleThreads=dispatch.appendSample(...args);},
 packField(...args){return stats.packThreads=dispatch.packField(...args);},
 rebuildHistory(...args){return stats.historyThreads=dispatch.rebuildHistory(...args);}
};
const globals=globalThis as any;
globals.nomosCuda={verify:workerData.audit,frames,dispatch:(packet:ArrayBuffer)=>{
 const result=dispatch(packet),header=new Int32Array(packet,0,1);
 stats.bytesSent+=packet.byteLength;stats.bytesReturned+=result?.byteLength??0;
 if(header[0]===2){const [,cells,sub]=new Int32Array(packet,0,3);if(new Int32Array(packet,0,10)[9])stats.gridUploads++;stats.ticks++;stats.substeps+=sub;stats.cellUpdates+=cells*sub;}
 return result;
}};
// The browser worker and the Node exporter execute the same model and history code.
const fetchLocal=globalThis.fetch;
globalThis.fetch=(input,init)=>fetchLocal(typeof input==='string'?new URL(input,workerData.origin):input,init);
let outputs:unknown[]=[];
globals.self={postMessage:(msg:unknown)=>outputs.push(msg)};
let lastField:Uint32Array|undefined;
let scratch=new Uint32Array(0);
// The exported renderer needs the exact Float32 bits. Most grid cells retain
// the same five values between frames, so send only runs of changed words.
function fieldDelta(now:Uint32Array){
 const old=lastField;lastField=now;
 if(!old||old.length!==now.length)return;
 if(scratch.length<now.length)scratch=new Uint32Array(now.length);
 const packed=scratch;let size=0;
 for(let i=0;i<now.length;){
  if(now[i]===old[i]){i++;continue;}
  const start=i++;let end=i;
  while(i<now.length&&i-end<3){if(now[i]!==old[i])end=i+1;i++;}
  const len=end-start;if(size+2+len>=now.length)return;
  packed[size++]=start;packed[size++]=len;packed.set(now.subarray(start,end),size);size+=len;
 }
 return packed.subarray(0,size);
}
function encode(messages:unknown[]){
 const blocks:Uint8Array[]=[];let length=0;
 const header=Buffer.from(JSON.stringify(messages,(key,v)=>{
  if(!ArrayBuffer.isView(v))return v;
  let b=new Uint8Array(v.buffer,v.byteOffset,v.byteLength),delta=false;
  if(key==='field'&&v instanceof Float32Array){
   const changes=fieldDelta(new Uint32Array(v.buffer,v.byteOffset,v.length));
   if(changes){b=new Uint8Array(changes.buffer,changes.byteOffset,changes.byteLength).slice();delta=true;}
  }
  const offset=length;length+=b.byteLength;blocks.push(b);
  return {typed:v.constructor.name,offset,bytes:b.byteLength,delta};
 }));
 const result=new Uint8Array(4+header.length+length);new DataView(result.buffer).setUint32(0,header.length,true);
 result.set(header,4);let pos=4+header.length;for(const block of blocks){result.set(block,pos);pos+=block.length;}
 return result;
}
await import(pathToFileURL(workerData.solver).href);
parentPort!.on('message',async(input)=>{
 try{
  const msg=input instanceof ArrayBuffer?unpackSolverPacket(input):input;
  if(msg.type==='init'||msg.type==='restore-export'||msg.type==='restore-round')lastField=undefined;
  outputs=[];
  let reply:unknown;
  const hasReply=msg.type==='read-field'||msg.type==='capture-export'||msg.type==='restore-export'||msg.type==='save-round'||msg.type==='restore-round';
  if(hasReply)msg.reply={postMessage:(value:unknown)=>{reply=value;},close(){}};
  await globals.self.onmessage({data:msg});
  const failure=outputs.find((v:any)=>v.type==='solver-error') as {message:string}|undefined;
  if(failure)throw Error(failure.message);
  const data=hasReply?new Uint8Array(await packSolverPacket(reply).arrayBuffer()):encode(outputs);
  outputs=[];
  parentPort!.postMessage({data,stats},[data.buffer]);
 }catch(error){parentPort!.postMessage({error:String(error)});}
});
