import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

async function load(source){
 const result=await build({entryPoints:[fileURLToPath(new URL(source,import.meta.url))],bundle:true,platform:'node',format:'esm',write:false});
 return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
}

test('a 30-minute 1440p export shares available RAM even with nine requested lanes',async()=>{
 const {planExportMemory,retryExportMemory,hostHeapArgument}=await load('../src/export-memory.ts');
 const plan=(free,seconds=1800,lanes=9,retry=0)=>planExportMemory(lanes,2560*1440,seconds,free,retry);
 assert.equal(plan(4096).workers,1);
 assert.equal(plan(10240).workers,1);
 // Free RAM observed during the original single-lane 30-minute runs.
 for(const free of [10467,11598]){
  const pair=plan(free);
  assert.equal(pair.workers,2);
  assert.ok(pair.heapMiB>=1664&&pair.heapMiB<plan(free,1800,1).heapMiB);
  const native=512+Math.ceil(2560*1440*96/2**20);
  assert.ok(2*(native+2*pair.heapMiB)+Math.ceil(free/5)<=free);
  assert.equal(retryExportMemory(pair,Error('out of memory'),2560*1440,1800,free).workers,1);
 }
 assert.ok(plan(4096).heapMiB<plan(32768).heapMiB);
 assert.ok(plan(32768).workers>1&&plan(32768).workers<9);
 assert.ok(plan(32768).heapMiB>plan(32768,30).heapMiB);
 assert.ok(plan(32768,1800,1,3072).heapMiB>plan(32768).heapMiB);
 assert.deepEqual(plan(32768,7200),plan(32768));
 assert.throws(()=>plan(1024),/导出内存不足/);
 assert.notEqual(hostHeapArgument(4096),hostHeapArgument(32768));
 const retry=(old,error,free)=>retryExportMemory(old,Error(error),2560*1440,1800,free);
 const first=plan(32768);
 const reduced=retry(first,'可用内存低于 768 MiB',8192);
 assert.ok(reduced.workers<first.workers);
 const single=plan(16384,1800,1);
 const expanded=retry(single,'Array buffer allocation failed',16384);
 assert.ok(expanded.heapMiB>single.heapMiB);
 assert.equal(retry(expanded,'out of memory',16384),null);
 assert.equal(retry(first,'invalid input',32768),null);
});

test('30 minutes of solver history stays bounded and reproduces a rewind to an evicted snapshot',async()=>{
 const [{NomosFrontModel},{ControlZoneTracker},{trimExportHistory}]=await Promise.all([
  load('../../b-code-对战视频/viewer/frontline-model.ts'),load('../../b-code-对战视频/viewer/control-zones.ts'),load('../../b-code-对战视频/viewer/export-history.ts')
 ]);
 const width=10,height=8,n=width*height,dt=.05;
 const grid={participants:['A','B'],width,height,dt,metric:1,bounds:[0,0,13500,10500],
  domain:new Array(n).fill(1),nearest:Array.from({length:n},(_,i)=>i),
  phi:Array.from({length:n},(_,i)=>(i%width-4.5)*1500),evidence:new Array(n).fill(.2),drives:[],
  dynamics:{seed:47,stableSeconds:3,temperature:1,temperatureStrength:1,fieldStrength:1,
   correlationGroundMetres:10000,correlationSeconds:1.3,thermalSpeedGroundMetresPerSecond:2600},
  campaign:{enabled:false,winner:'A',start:0,duration:1800}};
 const model=new NomosFrontModel(grid),zones=new ControlZoneTracker(model);
 const step=()=>{
  model.step();zones.onStep();
  if(model.tick%100===0){
   trimExportHistory(model.snapshots,model.epochStartTick,model.tick);
   trimExportHistory(zones.checkpoints,model.epochStartTick,model.tick);
   assert.ok(model.snapshots.size<=2&&zones.checkpoints.size<=3);
  }
 };
 while(model.tick<200)step();
 const expected=zones.packField().slice();
 while(model.tick<1800/dt)step();
 assert.deepEqual([...zones.checkpoints.keys()],[0,35900,36000]);
 zones.restore(200*dt);
 while(model.tick<200)step();
 assert.deepEqual(zones.packField(),expected);
});
