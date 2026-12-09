import {freemem} from 'node:os';

const MiB=1024**2;
export function availableMiB(){
 const free=freemem();
 const available=process.availableMemory();
 return Math.floor((available>0?Math.min(free,available):free)/MiB);
}

export function hostHeapArgument(freeMiB=availableMiB()){
 const heapMiB=Math.max(512,Math.min(8192,Math.floor(freeMiB/3/128)*128));
 return '--max-old-space-size='+heapMiB;
}

export function planExportMemory(requested:number,pixels:number,endTime:number,freeMiB=availableMiB(),retryHeapMiB=0){
 // Leave room for OS, Node project data and final muxing. Chromium caps old space
 // per isolate. Allow for both the page and its busy solver, plus native buffers.
 const reserveMiB=Math.min(3072,Math.max(512,Math.ceil(freeMiB/5)));
 const nativeMiB=512+Math.ceil(pixels*96/MiB);
 const budget=freeMiB-reserveMiB;
 const frameHeapMiB=1024+Math.ceil(pixels/(1920*1080))*256;
 const workloadMiB=frameHeapMiB+Math.min(6,Math.ceil(endTime/300))*128;
 const targetMiB=Math.min(3072,Math.max(workloadMiB,retryHeapMiB));
 // Prefer full-sized heaps on every lane. If only one fits, trade the optional
 // long-replay headroom for a second lane. Keep a full frame working set and
 // the first replay allowance on both isolates, including on the second lane.
 const fullHeapLanes=Math.floor(budget/(nativeMiB+2*targetMiB));
 const pairHeapMiB=Math.min(targetMiB,frameHeapMiB+128);
 const pairFits=!retryHeapMiB&&budget>=2*(nativeMiB+2*pairHeapMiB);
 const workers=Math.max(1,Math.min(requested,Math.max(fullHeapLanes,pairFits?2:1)));
 const affordableMiB=Math.floor((budget/workers-nativeMiB)/2/128)*128;
 if(affordableMiB<512)throw Error('导出内存不足：当前可用 '+freeMiB+' MiB，无法启动一路渲染');
 const heapMiB=Math.min(affordableMiB,targetMiB);
 return {workers,heapMiB,freeMiB};
}

export function retryExportMemory(previous:ReturnType<typeof planExportMemory>,error:unknown,pixels:number,endTime:number,freeMiB=availableMiB()){
 const message=String(error);
 const heapFailure=/out.of.memory|allocation failed|bad allocation|bad_alloc|crash|target closed/i.test(message);
 const resourceFailure=/可用内存|memory|resource|context lost|GPU 上下文丢失|encoder|encoding error|session/i.test(message);
 if(!heapFailure&&(!resourceFailure||previous.workers===1))return null;
 const lanes=Math.max(1,Math.floor(previous.workers/2));
 const next=planExportMemory(lanes,pixels,endTime,freeMiB,heapFailure?3072:0);
 return previous.workers===1&&next.heapMiB<=previous.heapMiB?null:next;
}
