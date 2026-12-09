import {join,resolve} from 'node:path';
import {WEB,ROOT} from '../../b-code-对战宿主/src/paths.js';
import {Worker} from 'node:worker_threads';
import type {IncomingMessage,ServerResponse} from 'node:http';

export function solverMode(){
 const mode=process.env.NOMOS_FRONT_SOLVER||'cuda';
 if(mode!=='cuda'&&mode!=='audit'&&mode!=='cpu')throw Error('Unknown NOMOS_FRONT_SOLVER: '+mode);
 return mode;
}
declare const NOMOS_CUDA_FILENAME:string;
export const cudaAddon=resolve(ROOT,'b-code-求解器/build',typeof NOMOS_CUDA_FILENAME==='string'?NOMOS_CUDA_FILENAME:'NomosFrontlineCuda.node');
export class CudaSession {
 private worker?:Worker;
 private pending?:{resolve:(data:Uint8Array)=>void;reject:(e:Error)=>void};
 private failure?:Error;
 stats={gridUploads:0,ticks:0,substeps:0,cellUpdates:0,bytesSent:0,bytesReturned:0};
 constructor(private origin:string,private audit:boolean){}
 close(){void this.worker?.terminate();this.fail(Error('CUDA session closed'));}
 private fail(error:Error){this.failure=error;this.pending?.reject(error);this.pending=undefined;}
 private request(msg:unknown){
  if(this.failure)throw this.failure;
  if(this.pending)throw Error('Concurrent CUDA request');
  if(!this.worker){
   this.worker=new Worker(new URL('./cuda-worker.js',import.meta.url),{workerData:{solver:join(WEB,'frontline-worker.js'),origin:this.origin,audit:this.audit}});
   this.worker.on('error',e=>this.fail(e as Error));
   this.worker.on('exit',code=>this.fail(Error('CUDA worker exited '+code)));
   this.worker.on('message',m=>{
    if(m.error){this.fail(Error(m.error));return;}
    this.stats=m.stats;this.pending?.resolve(m.data);this.pending=undefined;
   });
  }
  return new Promise<Uint8Array>((resolve,reject)=>{this.pending={resolve,reject};this.worker!.postMessage(msg,msg instanceof ArrayBuffer?[msg]:[]);});
 }
 async handle(req:IncomingMessage,res:ServerResponse){
  try{
   const chunks:Buffer[]=[];let size=0;
   for await(const chunk of req){size+=chunk.length;if(size>256*1024*1024)throw Error('CUDA request too large');chunks.push(chunk);}
   const packet=Buffer.concat(chunks,size);
   const input=req.headers['content-type']?.startsWith('application/octet-stream')
    ? new Uint8Array(packet).buffer : JSON.parse(packet.toString());
   const result=await this.request(input);
   res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':result.length});res.end(result);
  }catch(e){res.writeHead(500);res.end(String(e));}
 }
}
