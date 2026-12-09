import {fixtureMap} from './battle-map-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

async function moduleFrom(path){
 const result=await build({entryPoints:[new URL(path,import.meta.url).pathname.replace(/^\/(\w:)/,'$1')].map(decodeURIComponent),bundle:true,format:'esm',platform:'node',write:false});
 return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
}

test('unpriced treaties keep the named country in focus and older scripts retain their recorded outcome',async()=>{
 const {readSettlement,settlementSubject}=await moduleFrom('../../b-code-对战视频/contracts/settlement.ts');
 const treaty={time:1,pair:['A','B'],topology:'adm-v1',affectedIds:['A','B'],
  claims:[{region:'AAA-1-1',from:'A',to:'B'}]};
 const result=readSettlement(treaty);
 assert.equal(settlementSubject(result),'A');
 assert.equal(settlementSubject(readSettlement({...treaty,subject:'B'})),'B');
 assert.equal(settlementSubject(readSettlement({...treaty,claims:[],spent:[0,3],budget:[0,0]})),'A');
 assert.equal(settlementSubject(readSettlement({...treaty,claims:[]})),'B');
});

test('replaying a whole-country treaty uses current borders and the saved surge distance',async()=>{
 const {applyCurrentBattleRules,battleScriptForStorage,parseBattleScript}=await moduleFrom('../../b-code-对战视频/contracts/battle-script.ts');
 const archived=[[[[0,0],[1,0],[1,1],[0,0]]]];
 const peace={time:2,subject:'Austria',exitReason:'peace',pair:['France','Austria'],claims:[],
  countryBorders:{Serbia:archived,Austria:archived,France:archived},borders:[archived,archived],
  sequence:{duration:2,ratify:1,steps:[{at:0,title:'',text:'',marks:[{shape:'Austria',kind:'proposal'}]}],shapes:{Austria:archived.flat()}}};
 for(const distance of [0,46,101]){
  const script=parseBattleScript('battle France vs Austria');
  script.initialDynamics.surgeKm=101;
  script.transitions=[{id:'peace',time:2,duration:2,country:'Austria',fromSide:'blue',toSide:'neutral',settlement:structuredClone(peace)}];
  applyCurrentBattleRules(script,distance);
  const replay=parseBattleScript(JSON.stringify(battleScriptForStorage(script)));
  assert.equal(replay.initialDynamics.surgeKm,distance);
  assert.equal(replay.meta.thermalDamping,2);
  const treaty=replay.transitions[0].settlement;
  assert.equal(treaty.topology,'adm-v1');
  assert.ok(treaty.affectedIds.includes('Serbia'));
  assert.equal(treaty.countryBorders,undefined);
  assert.deepEqual(treaty.sequence.steps,peace.sequence.steps);
 }
 const parcel=structuredClone(peace);
 parcel.claims=[{from:'Austria',to:'France',geometry:archived}];
 const script=parseBattleScript('battle France vs Austria');
 script.settlement=parcel;applyCurrentBattleRules(script,46);
 assert.deepEqual(script.settlement.countryBorders.Serbia,archived);
});

test('region worker transfers raw export rows once and still packs preview rows',async t=>{
 const source=new ArrayBuffer(56);
 const header=new DataView(source);
 header.setUint32(0,0x4e4d5247,true);
 header.setUint32(12,1,true);
 header.setFloat64(16,800,true);
 header.setFloat64(24,900,true);
 t.mock.method(globalThis,'fetch',async()=>new Response(source,{headers:{'Content-Type':'application/octet-stream'}}));
 const replies=[];
 const previous=Object.getOwnPropertyDescriptor(globalThis,'self');
 globalThis.self={postMessage:(message,options)=>replies.push({message,transfer:options.transfer})};
 t.after(()=>{if(previous)Object.defineProperty(globalThis,'self',previous);else delete globalThis.self;});
 await moduleFrom('../../../2026-052-NomosCore/b-code-图引擎/src/region-worker.ts');
 for(const type of ['fetchRows','fetchAndPack']){
  await self.onmessage({data:{id:replies.length,type,queryString:'kind=regions',anchorLon:0,anchorLat:0}});
 }
 const [raw,preview]=replies;
 assert.deepEqual(Object.keys(raw.message).sort(),['data','id']);
 assert.deepEqual(raw.transfer,[raw.message.data.binBuffer]);
 assert.equal(raw.message.data.binSegCount,1);
 assert.deepEqual([preview.message.x,preview.message.y,preview.message.count],[800,900,1]);
 assert.equal(preview.message.values.length,8);
 assert.equal(preview.transfer.length,2);
});

test('MAP-COMBAT-015 restores the paint winner in sub-grid overlaps after undo',async()=>{
 const {SpatialControl}=await moduleFrom('../../b-code-对战视频/viewer/spatial-control.ts');
 const strip=(left,right)=>[[left,.7],[right,.7],[right,1.1],[left,1.1],[left,.7]];
 // The strips overlap between grid samples 2 and 3 even though their grid cells are disjoint.
 const geometry={counties:[
  {homeSide:0,cells:Int32Array.from([0,3]),mercRings:[strip(-.2,.3),strip(2.3,3.2)]},
  {homeSide:0,cells:Int32Array.from([1,2]),mercRings:[strip(.6,2.7)]},
 ],provinces:[]};
 const create=()=>{
  const grid={w:4,h:2,n:8,phi:new Float32Array(8).fill(-10),time:0,tick:0,data:{bounds:[0,0,3,1],dt:1}};
  return {grid,control:new SpatialControl(grid,geometry,1),unbreached:[grid.phi.slice(),grid.phi.slice()]};
 };
 const original=create(),restored=create();
 original.control.update(4,original.unbreached);
 restored.control.restore(original.control.capture(),4);
 for(const {grid,control,unbreached} of [original,restored]){
  grid.phi.fill(10,1,4);
  grid.time=grid.tick=1;
  control.update(4,unbreached);
 }
 const before=original.control.output(original.unbreached);
 const after=restored.control.output(restored.unbreached);
 assert.equal(before.highlightAt,15);
 assert.deepEqual(after.controlPaint,before.controlPaint);
});

test('3-tier control zones: Tier 1->2 delay, stall vanish, counter-attack, defender unbreached, Tier 3 county fade & province flash',async()=>{
 const {
  ControlZoneTracker,
  prepareControlFootprints,
  TIER2_DELAY_SECONDS,
  TIER3_HOLD_SECONDS,
  TIER3_FADE_SECONDS,
  PROVINCE_FLASH_SECONDS,
 }=await moduleFrom('../../b-code-对战视频/viewer/control-zones.ts');

 // 10x4 grid: x=0..4 initially Red (phi < 0), x=5..9 initially Blue (phi >= 0)
 // Three footprints cover x=0..4, x=5..6, and x=7..9.
 const w=10,h=4,n=w*h,dt=0.1;
 const cellsInRect=(x0,x1)=>{
  const list=[];
  for(let y=0;y<h;y++)for(let x=x0;x<=x1;x++)list.push(y*w+x);
  return Int32Array.from(list);
 };
 const domain=new Uint8Array(n).fill(1);
 const initialPhi=new Float32Array(n);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)initialPhi[y*w+x]=(x-4.5)*1500;

 const makeMockModel=()=>{
  const m={
   n,w,h,cell:1500,tick:0,time:0,
   phi:initialPhi.slice(),
   domain,
   outside:new Int32Array(0),
   outsideNearest:new Int32Array(0),
   outsideCount:0,
   data:{dt,dynamics:{stableSeconds:TIER2_DELAY_SECONDS}},
   snapshots:new Map(),
   extend(){},
   reset(){m.phi.set(initialPhi);m.tick=0;m.time=0;},
   restore(t){
    const target=Math.floor(t/dt+1e-7);
    let best=0;
    for(const k of m.snapshots.keys())if(k<=target&&k>best)best=k;
    if(best){
     const s=m.snapshots.get(best);
     m.phi.set(s);m.tick=best;m.time=best*dt;
    }else{
     m.reset();
    }
   },
  };
  return m;
 };

 const regions=prepareControlFootprints(
  [
   {homeSide:0,cells:cellsInRect(0,4),complete:true,mercRings:[]},
   {homeSide:1,cells:cellsInRect(5,6),complete:true,mercRings:[]},
   {homeSide:1,cells:cellsInRect(7,9),complete:true,mercRings:[]},
  ],
  [
   {homeSide:0,cells:cellsInRect(0,4),complete:true,mercRings:[]},
   {homeSide:1,cells:cellsInRect(5,9),complete:true,mercRings:[]},
  ],
  w,h,domain,
 );


 const model=makeMockModel();
 const tracker=new ControlZoneTracker(model,regions);
 const {CONTROL_PAINT_STRIDE,controlPaintSize,freezeOccupation}=await moduleFrom('../../b-code-对战视频/contracts/frozen-control.ts');
 const frozen=output=>freezeOccupation(model.time,{width:w,height:h,bounds:[0,0,w,h]},output.controlPaint,output.highlightAt);
 const [paintWidth,paintHeight]=controlPaintSize(w,h);
 function layerAt(output,cell,side,highlight=false){
  const col=Math.floor((cell+.5)*paintWidth/w),row=Math.floor(paintHeight/(2*h));
  const begin=highlight?output.highlightAt*CONTROL_PAINT_STRIDE:0;
  const end=highlight?output.controlPaint.length:output.highlightAt*CONTROL_PAINT_STRIDE;
  let result=0,start=-1;
  for(let i=begin;i<end;i+=CONTROL_PAINT_STRIDE){
   const [a,b,y]=output.controlPaint.subarray(i,i+3);
   if(y===row&&a<=col&&col<b){result=output.controlPaint[i+3+side];start=output.controlPaint[i+5+side];}
  }
  if(highlight)return result?Math.max(0,Math.min(1,(model.time-result+1)/PROVINCE_FLASH_SECONDS)):0;
  const phase=Math.abs(result);
  const u=Math.max(0,Math.min(1,(model.time-start)/TIER3_FADE_SECONDS));
  return {fade:phase===3?1:phase>=4?u*u*(3-2*u):0,latched:[2,3,6].includes(phase)};
 }
 const comparable=({paintRevision,...output})=>output;
 let resumed;
 const stepTo=(targetSec,mutate)=>{
  const targetTick=Math.round(targetSec/dt);
  while(model.tick<targetTick){
   model.tick++;
   model.time=model.tick*dt;
   mutate?.(model.tick,model.time);
   tracker.onStep();
   if(resumed){
    resumed.model.tick=model.tick;
    resumed.model.time=model.time;
    resumed.model.phi.set(model.phi);
    resumed.tracker.onStep();
    assert.deepEqual(resumed.tracker.packField(),tracker.packField());
    assert.deepEqual(comparable(resumed.tracker.packOutputs()),comparable(tracker.packOutputs()));
   }
   if(model.tick%100===0)model.snapshots.set(model.tick,model.phi.slice());
  }
 };

 // 1. At t=0: native counties are Tier 3 (fade=1, latched=1), with no foreign occupation.
 let out=tracker.packOutputs();
 assert.equal(out.controlPaint.length,0);
 assert.equal(frozen(out),undefined);

 // 2. Defender never downgrades & partial bite keeps untouched cells Tier 3.
 // At t=0.1, Blue bites x=3..4 of RED-2-1 (leaves x=0..2 untouched Red).
 stepTo(1.0,(tick)=>{
  if(tick>=1){
   for(let y=0;y<h;y++){
    model.phi[y*w+3]=1200;
    model.phi[y*w+4]=2400;
   }
  }
 });
 out=tracker.packOutputs();
 // RED-2-1 is partially breached: fadeRed=0, latchedRed=1 (untouched x=0..2 stays Tier 3 via unbreachedA < 0).
 assert.equal(layerAt(out,3,0).fade,0);
 assert.equal(layerAt(out,3,0).latched,true);
 assert.ok(tracker.unbreachedA[0]<0&&tracker.unbreachedA[3]>=0);
 // Blue cells at x=3..4 are Tier 1 (<3s): winLow[3] < 0 because tick 0 had phi < 0.
 assert.ok(tracker.winLow[3]<0);

 // 3. Counter-attack / recapture at t=1.5: Red retakes x=3..4; Blue does NOT leak Tier 2 anywhere,
 //    and RED-2-1 retaken cells stay Tier 1/2 (unbreachedA[3] >= 0) while untouched x=0..2 stays Tier 3.
 stepTo(2.0,(tick)=>{
  if(tick>=15){
   for(let y=0;y<h;y++){
    model.phi[y*w+3]=-3000;
    model.phi[y*w+4]=-2000; // minDist=2000 <= frontDistThreshold(4500)
   }
  }
 });
 out=tracker.packOutputs();
 assert.ok(tracker.winHigh[3]>=0,'retaken cells start in Tier 1');
 assert.ok(tracker.unbreachedA[3]>=0,'retaken cells remain unbreached=false until county promotes');
 assert.equal(layerAt(out,3,0).fade,0,'still not faded back to Tier 3 while minDist <= threshold');
 const resumedModel=makeMockModel();
 resumedModel.tick=model.tick;resumedModel.time=model.time;resumedModel.phi.set(model.phi);
 const resumedTracker=new ControlZoneTracker(resumedModel,regions);
 resumedTracker.restoreExportCheckpoint(structuredClone(tracker.captureExportCheckpoint()));
 assert.deepEqual(resumedTracker.packField(),tracker.packField());
 resumed={model:resumedModel,tracker:resumedTracker};

 // 4. Stall for 3s on x=3..4 (from t=1.5 to t=4.6), keeping minDist=2000 <= 4500:
 //    Tier 1 vanishes completely (winHigh === phi < 0), yet Tier 3 does NOT trigger while minDist <= 4500!
 stepTo(6.0);
 resumed=undefined;
 out=tracker.packOutputs();
 assert.ok(tracker.winHigh[3]<0&&tracker.winHigh[4]<0,'Tier 1 disappears after 3s');
 assert.equal(layerAt(out,3,0).fade,0,'distance gate prevents Tier 3 hold while frontline is <= threshold');

 // 5. Push frontline deep into Blue (Red captures x=5..6 at t=6.1 so RED-2-1 has minDist > 4500, and BLU-2-1 is conquered!).
 //    Let's make Red capture x=5..9 at t=6.1 with deep phi values so RED-2-1 and BLU-2-1/2 all advance cleanly:
 //    Actually put x=5..6 at minDist=5000 (phi=-5000) and x=7..9 at minDist=2000 (phi=-2000) first so we test county-by-county vs whole province!
 stepTo(9.1,(tick)=>{
  if(tick>=61){
   for(let y=0;y<h;y++){
    model.phi[y*w+0]=-12500;
    model.phi[y*w+1]=-11000;
    model.phi[y*w+2]=-9500;
    model.phi[y*w+3]=-8000;
    model.phi[y*w+4]=-6500; // RED-2-1 minDist=6500 > 4500
    model.phi[y*w+5]=-5500;
    model.phi[y*w+6]=-5000; // BLU-2-1 minDist=5000 > 4500
    model.phi[y*w+7]=-2000;
    model.phi[y*w+8]=-2000;
    model.phi[y*w+9]=-2000; // BLU-2-2 minDist=2000 <= 4500
   }
  }
 });
 // At t=9.1 (3.0s since t=6.1): RED-2-1 was ALREADY all Tier 2 at t=6.1, so RED-2-1 starts 1s fade NOW (at t=9.1)!
 // Meanwhile BLU-2-1 just became all Tier 2 at t=9.2 (3.0s after tick 61 at t=6.1), so it must wait ANOTHER 3.0s (Rule 2A)!
 out=tracker.packOutputs();
 assert.equal(layerAt(out,3,0).fade,0,'fade starts at 0 at t=9.1');
 stepTo(9.6);
 out=tracker.packOutputs();
 assert.ok(layerAt(out,3,0).fade>0.4&&layerAt(out,3,0).fade<0.6,'RED-2-1 fades smoothly at 0.5s into 1s fade');
 assert.equal(layerAt(out,5,0).fade,0,'BLU-2-1 still waiting 3s hold after turning Tier 2 (Rule 2A)');
 assert.equal(layerAt(out,3,0,true),0,'RED-1-1 flash starts only when RED-2-1 completes Tier 3');

 // At t=10.1 RED-2-1 finishes 1s fade -> fullTier3=1 AND recaptured homeland province RED-1-1 triggers a 2s flash (Rule 1.2)!
 stepTo(10.2);
 out=tracker.packOutputs();
 assert.equal(layerAt(out,3,0).fade,0,'a completed native recovery uses the base control field');
 assert.ok(tracker.unbreachedA[3]<0,'unbreachedA refreshed on recaptured county');
 assert.ok(layerAt(out,3,0,true)>0,'recaptured homeland province triggers 3s highlight (Rule 1.2)');
 assert.equal(frozen(out),undefined,'BLU-2-1 not yet Tier 3');

 // At t=13.3: BLU-2-1 completed Tier 2 at t=9.2 -> +3s hold = t=12.2 -> +1s fade = t=13.2 -> fullTier3!
 // And BLU-1-1 must NOT flash yet because BLU-2-2 is still Tier 2 (Rule 1.1)!
 stepTo(13.3);
 out=tracker.packOutputs();
 assert.equal(layerAt(out,5,0).fade,1,'BLU-2-1 promoted to Red Tier 3 after 3s Tier2 + 3s hold + 1s fade');
 assert.ok(frozen(out).runs.some((value,i)=>i%4===3&&value===1),'freeze includes established foreign control');
 assert.equal(out.occupation[5*2],1,'border occupation grid tracks occupied Tier 3 county');
 assert.equal(out.occupation[5*2+1],1);
 assert.equal(layerAt(out,7,0,true),0,'BLU-1-1 does not flash until ALL counties are Tier 3 (Rule 1.1)');
 assert.equal(layerAt(out,3,0,true),0,'RED-1-1 2s highlight ended by t=13.2');

 // Push BLU-2-2 past distance threshold at t=13.4 -> +3s hold (16.4) +1s fade (17.4) -> BLU-1-1 flashes for 2s!
 const mutateLate=(tick)=>{
  if(tick>=134){
   for(let y=0;y<h;y++){
    model.phi[y*w+7]=-5000;
    model.phi[y*w+8]=-5500;
    model.phi[y*w+9]=-6000;
   }
  }
 };
 stepTo(17.5,mutateLate);
 out=tracker.packOutputs();
 assert.ok(layerAt(out,7,0,true)>0&&layerAt(out,7,0,true)<1,'BLU-1-1 flashes once all child counties reach Tier 3');
 const flashAt17_5=layerAt(out,7,0,true);
 stepTo(17.5+PROVINCE_FLASH_SECONDS);
 out=tracker.packOutputs();
 assert.equal(layerAt(out,7,0,true),0,'BLU-1-1 flash returns to 0 after 2s');

 // 6. Checkpoint & restore determinism check:
 const expectedOccupation=frozen(out);
 const expectedState=out.controlPaint.slice();
 const expectedField=tracker.packField().slice();
 tracker.restore(17.5);
 stepTo(17.5+PROVINCE_FLASH_SECONDS,mutateLate);
 const replayedOut=tracker.packOutputs();
 assert.deepEqual(frozen(replayedOut),expectedOccupation);
 assert.deepEqual(replayedOut.controlPaint,expectedState);
 assert.deepEqual(tracker.packField(),expectedField);
 assert.ok(flashAt17_5>0);

 // The first 3 seconds after a sign change straddle the rewind snapshot.
 // A restored extrema window starts at tick 100; controller readiness must
 // still remember the change at tick 99.
 model.snapshots.clear();model.reset();tracker.reset();
 const occupy=(tick)=>{
  if(tick>=99)for(let y=0;y<h;y++)for(let x=5;x<=6;x++)model.phi[y*w+x]=-8000;
 };
 stepTo(16.3,occupy);
 const fading=tracker.packOutputs();
 assert.ok(layerAt(fading,5,0).fade>0&&layerAt(fading,5,0).fade<1);
 assert.equal(frozen(fading),undefined,'a fade-in is not established occupation');
 const baseline={field:tracker.packField(),control:comparable(fading)};
 const checkpoint=structuredClone(tracker.captureExportCheckpoint());
 const lateModel=makeMockModel();
 lateModel.tick=model.tick;lateModel.time=model.time;lateModel.phi.set(model.phi);
 const lateTracker=new ControlZoneTracker(lateModel,regions);
 lateTracker.restoreExportCheckpoint(checkpoint);
 resumed={model:lateModel,tracker:lateTracker};
 stepTo(17.3,occupy);
 resumed=undefined;
 const established=frozen(tracker.packOutputs());
 assert.ok(established,'next segment reaches stable foreign occupation');
 tracker.restore(16.3);
 stepTo(16.3,occupy);
 assert.deepEqual({field:tracker.packField(),control:comparable(tracker.packOutputs())},baseline);
 stepTo(17.3,occupy);
 assert.deepEqual(frozen(tracker.packOutputs()),established);
});

test('old scripts keep duration and settlement JSON and text preserve the same fractional stop',async()=>{
 const {createEmptyBattleScript,formatBattleScript,parseBattleScript}=await moduleFrom('../../b-code-对战视频/contracts/battle-script.ts');
 const script=createEmptyBattleScript({pair:['A','B'],duration:1});
 assert.equal(parseBattleScript(formatBattleScript(script)).meta.duration,1);
 script.settlement={time:.123456,pair:['A','B'],budget:[0,0],spent:[0,0],claims:[],borders:[[],[]]};
 for(const source of [formatBattleScript(script),JSON.stringify(script)]){
  const replay=parseBattleScript(source);
  assert.deepEqual(replay.settlement,script.settlement);
  assert.equal(replay.meta.duration,3.123456);
 }
});

test('peace restores the map hierarchy, assigns enclave ink to its owner and invalidates the war line cache on seek',async()=>{
 const {settlementFrame}=await moduleFrom('../../b-code-对战视频/viewer/settlement-map.ts');
 const {coloredRegions}=await moduleFrom('../../../2026-052-NomosCore/b-code-图引擎/src/region-window.ts');
 const square=(lo,hi)=>[[lo,lo],[hi,lo],[hi,hi],[lo,hi],[lo,lo]];
 const enclave=square(3,5),outer=square(0,10);
 const result={pair:['Austria','Czechia'],claims:[{}],borders:[[[enclave]],[[outer,enclave]]]};
 const war={combatActive:true,combatVisible:true,regionControl:{field:1},regionPalette:{participants:result.pair,colors:[]}};
 const peace=settlementFrame(war,result);
 const data={countryCodes:['Austria','Czechia'],administrative:[
  [0,0,10,0,0,0,1],[0,1,2,1,1,0,1,100],[3,4,5,4,2,0,1,50]]};
 const window={x:0,y:0,data};
 const battle=coloredRegions(window,war);
 assert.equal(battle.values[7]&2,2);
 assert.equal(peace.regionControl,undefined);
 assert.equal(peace.settlementMap.ownerAt(4,4,''),'Austria');
 assert.equal(peace.settlementMap.ownerAt(2,2,''),'Czechia');
 const after=coloredRegions(window,peace);
 assert.equal(after.count,10);
 assert.deepEqual([0,1,2].map(i=>(after.values[i*8+7]>>3)&3),[1,2,0]);
 assert.notEqual(after.values[5],after.values[13]);
 assert.equal(after.values[13],after.values[21]);
 assert.deepEqual(coloredRegions(window,war).values,battle.values);
 const statusQuo=settlementFrame(war,{...result,claims:[]});
 assert.equal(statusQuo.settlementMap,undefined);
 assert.equal(coloredRegions(window,statusQuo).values[7],0);
 const annex=settlementFrame(war,{...result,annex:{from:'Austria',to:'Czechia'},claims:[],borders:[[],[[outer]]]});
 assert.deepEqual(annex.settlementMap.countries.map(c=>c.id),['Czechia']);
});

test('administrative segment ownership survives recoloring and expires with geometry or an implicit binary anchor',async()=>{
 const {borderRows}=await moduleFrom('../../../2026-052-NomosCore/b-code-图引擎/src/region-window.ts');
 const {computeCountryColorPalette}=await moduleFrom('../../b-code-对战视频/viewer/map-markers.ts');
 const color=[10,20,30],palette=()=>computeCountryColorPalette({B:{rgb:color,mix:1}});
 const first=palette();assert.equal(first,palette());
 color[0]=90;const changed=palette();assert.notEqual(first,changed);assert.equal(first.B[0],10);
 assert.equal(computeCountryColorPalette({B:{rgb:color,mix:0.49}}),undefined);
 const binary=new Float32Array([1,0,3,0,7,0]);new Uint32Array(binary.buffer)[5]=1;
 const inputs=[{countryCodes:['A'],administrative:[[1,0,3,0,1,0,0,7]]},
  {countryCodes:['A'],binBuffer:binary.buffer,binSegOffset:0,binSegCount:1}];
 for(const data of inputs){
  let calls=0;
  const map={affectedIds:new Set(['A']),ownerIds:['A','B'],provinceBorders:[],boundaries:[],
   ownerAt(x,y,fallback){calls++;return x<10?'B':fallback;}};
  const state={combatVisible:true,settled:true,settlementMap:map,regionPalette:{countryColors:first}};
  const rows=(x=0)=>borderRows(data,{x,y:0},state).values;
  assert.equal(rows()[5],0x0a141e);state.regionPalette.countryColors=changed;
  assert.equal(rows()[5],0x5a141e);assert.equal(calls,1);
  if(data.binBuffer){
   assert.notEqual(rows(20)[5],0x5a141e);assert.equal(calls,2);
   state.regionPalette.countryColors={A:[1,2,3]};assert.equal(rows(20)[5],0x010203);assert.equal(calls,2);
  }else{assert.equal(rows(20)[5],0x5a141e);assert.equal(calls,1);}
  state.settlementMap={...map,ownerAt(){return 'A';}};state.regionPalette.countryColors={A:[4,5,6]};
  assert.equal(rows()[5],0x040506);
  state.warBorderMap=map;
  state.regionPalette.parcelOwners=['B'];
  assert.equal(rows().length,0,'the selectable polygon supplies this historical owner’s outline');
  state.regionPalette.parcelOwners=['A'];
  assert.equal(rows().length,8,'a different owner keeps its base administrative outline');
 }
});

test('indexed ownership matches ordered ray crossings at holes, touching vertices and overlapping awards',async()=>{
 const {SettlementMap}=await moduleFrom('../../b-code-对战视频/viewer/settlement-map.ts');
 const ring=(cx,cy,r)=>Array.from({length:85},(_,i)=>{
  const angle=2*Math.PI*i/85,radius=i%2?r:r*.7;
  return [cx+Math.cos(angle)*radius,cy+Math.sin(angle)*radius];
 });
 const square=[[0,0],[16000,0],[16000,16000],[0,16000],[0,0]];
 const polygons=[[[ring(0,0,60000),ring(0,0,18000)],[ring(120000,0,9000)]],[[square],[ring(25000,22000,27000)]],[[ring(27000,23000,31000)]]];
 const points=[];
 for(let y=-60700;y<65000;y+=2300)for(let x=-61000;x<135000;x+=3200)points.push([x,y]);
 for(const polygon of polygons.flat())for(const r of polygon)for(const [x,y] of r){
  points.push([x,y],[x+1e-10,y],[x-1e-10,y],[x,y+1e-10],[x,y-1e-10]);
 }
 for(const ids of [['A','B','C'],['A','B','A']]){
  const map=new SettlementMap(['A','B'],polygons,undefined,ids);
  for(const [x,y] of points){
   const active=new Set();
   for(const [i,group] of polygons.entries())for(const rings of group)for(const r of rings)for(let j=0;j<r.length;j++){
    const a=r[j],b=r[(j+1)%r.length];
    if((a[1]>y)!==(b[1]>y)&&x<a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1])){
     if(active.has(ids[i]))active.delete(ids[i]);else active.add(ids[i]);
    }
   }
   assert.equal(map.ownerAt(x,y,'outside'),active.values().next().value??'outside');
  }
 }
});

test('export recoloring preserves all border rows across war and peace fades',async()=>{
 const {borderRows,coloredRegions}=await moduleFrom('../../../2026-052-NomosCore/b-code-图引擎/src/region-window.ts');
 const {SettlementMap}=await moduleFrom('../../b-code-对战视频/viewer/settlement-map.ts');
 const ring=[[0,0],[20,0],[20,20],[0,20]];
 const map=new SettlementMap(['A','B'],[[],[[ring]]],undefined,['A','B']);
 const window={data:{countryCodes:['isoA','C'],administrative:[
  [1,1,2,2,1,0,0,1500],[21,0,26,1,2,0,0,900],[30,0,40,0,0,0,1],[90,1,92,1,1,1]
 ]},x:0,y:0};
 const palette={aliases:{isoA:'A'},sides:{A:0,B:1},colors:[[1,2,3],[4,5,6],[7,8,9],[1,2,3],[4,5,6],[10,11,12]],
  sameFactionBorders:[{a:[5,0],b:[6,0],side:1}]};
 const state={combatVisible:true,deterministicFields:true,regionPalette:palette,warBorderMap:map,settled:false};
 function compare(){
  const result=coloredRegions(window,state);
  assert.deepEqual(result,borderRows(window.data,window,state));
  return result;
 }
 const original=compare(),snapshot=original.values.slice();
 state.settled=true;state.settlementMap=map;compare();
 state.settled=false;state.settlementMap=undefined;assert.equal(compare(),original);
 palette.colors=palette.colors.map(c=>c.map(x=>x+10));palette.countryColors={B:[200,155,40]};
 const recolored=compare();assert.notEqual(recolored,original);assert.deepEqual(original.values,snapshot);
 palette.colors=palette.colors.map(c=>[...c]);assert.equal(compare(),recolored);
 window.x=7;compare();
 palette.sides={A:1,C:0};compare();
});

test('an export window can draw political borders first and lazily recover the original border buffer',async()=>{
 const {borderRows,coloredRegions}=await moduleFrom('../../../2026-052-NomosCore/b-code-图引擎/src/region-window.ts');
 const data={countryCodes:['A'],administrative:[[0,1,2,1,0,0,0],[3,4,5,4,2,0,0,500]]};
 const win={data,x:0,y:0};
 const war={combatVisible:true,regionPalette:{sides:{A:0}}};
 const colored=coloredRegions(win,war);
 assert.deepEqual(colored,borderRows(data,win,war));
 assert.equal(win.values,undefined);
 assert.equal(coloredRegions(win,{combatVisible:false}),win);
 const neutral=win.values;
 assert.deepEqual(neutral,borderRows(data,win,{}).values);
 assert.equal(coloredRegions(win,war),colored);
 assert.equal(coloredRegions(win,{combatVisible:false}).values,neutral);
});

test('former border intersections spanning multiple latitude bands match a scan of every ring edge',async()=>{
 const {SettlementIndex}=await moduleFrom('../../b-code-对战视频/viewer/settlement-index.ts');
 const index=new SettlementIndex(['A','B']);
 const rings=[1,0.5,0.25].map(scale=>Array.from({length:64},(_,i)=>{
  const angle=i*Math.PI/32,r=(i%2?60000:85000)*scale;
  return [Math.cos(angle)*r,Math.sin(angle)*r];
 }));
 for(const ring of rings)index.addRing('A',ring);
 for(const [a,b] of [[[0,-92000],[0,92000]],[[-85000,0],[85000,0]],[[-80000,-56000],[54000,92000]],[[95000,200],[95000,90000]]]){
  const dx=b[0]-a[0],dy=b[1]-a[1],expected=[0,1];
  for(const ring of rings)for(let i=0;i<ring.length;i++){
   const p=ring[i],q=ring[(i+1)%ring.length],ex=q[0]-p[0],ey=q[1]-p[1],det=dx*ey-dy*ex;
   if(!det)continue;
   const px=p[0]-a[0],py=p[1]-a[1],t=(px*ey-py*ex)/det,u=(px*dy-py*dx)/det;
   if(t>0&&t<1&&u>=0&&u<=1)expected.push(t);
  }
  assert.deepEqual(index.cutsAlong(a,b),expected.sort((x,y)=>x-y));
 }
});

test('old border becomes ADM1 only along intervals now inside one country',async()=>{
 const {settlementFrame}=await moduleFrom('../../b-code-对战视频/viewer/settlement-map.ts');
 const {borderRows}=await moduleFrom('../../../2026-052-NomosCore/b-code-图引擎/src/region-window.ts');
 // The old border is one horizontal segment; only its western half was ceded.
 const outlineA=[[0,-10],[10,-10],[10,0],[5,0],[5,5],[0,5],[0,-10]];
 const outlineB=[[5,0],[10,0],[10,10],[0,10],[0,5],[5,5],[5,0]];
 const source=[{left:'B',right:'A',points:[[0,0],[10,0]]},{left:'A',right:'C',points:[[0,-10],[0,5]]}];
 const war={combatVisible:true,combatActive:true,regionPalette:{participants:['A','B']}};
 const result={pair:['A','B'],claims:[{}],borders:[[[outlineA]],[[outlineB]]]};
 const peace=settlementFrame(war,result,source);
 assert.deepEqual(peace.settlementMap.provinceBorders,[{a:[0,0],b:[5,0],owner:'A'}]);
 const rows=borderRows({countryCodes:['A','B','C'],administrative:[]},{x:0,y:0},peace).values;
 assert.equal((rows[7]>>3)&3,1);
 assert.equal(rows[7]&2,0); // Ordinary provincial ink, visible with no active control field.
 const annex={...result,claims:[],annex:{from:'A',to:'B'},borders:[[],[[[[0,-10],[10,-10],[10,10],[0,10],[0,-10]]]]]};
 assert.deepEqual(settlementFrame(war,annex,source).settlementMap.provinceBorders,[{a:[0,0],b:[10,0],owner:'B'}]);
 assert.equal(settlementFrame(war,undefined,source),war);
});

test('a timed award round-trips and restores the old map when seeking before ratification',async()=>{
 const {createEmptyBattleScript,formatBattleScript,parseBattleScript}=await moduleFrom('../../b-code-对战视频/contracts/battle-script.ts');
 const {settlementFrame}=await moduleFrom('../../b-code-对战视频/viewer/settlement-map.ts');
 const script=createEmptyBattleScript({pair:['A','B'],duration:240});
 const ring=[[0,0],[5,0],[5,5],[0,0]];
 script.settlement={time:49,pair:['A','B'],budget:[1,0],spent:[1,0],claims:[{region:'B-2-1',from:'B',to:'A',price:1}],
  borders:[[[ring]],[]],sequence:{duration:191,ratify:158,shapes:{award:[ring]},
   steps:[{at:0,title:'提案',text:'裁定待生效',marks:[{shape:'award',kind:'award'}]}]}};
 const replay=parseBattleScript(formatBattleScript(script));
 assert.equal(replay.meta.duration,240);
 assert.deepEqual(replay.settlement,script.settlement);
 for(const [time,ratified] of [[49,false],[207,true],[239,true],[206.99,false]]){
  assert.equal(Boolean(settlementFrame({},replay.settlement,undefined,time).settlementMap),ratified);
 }
});

test('loadControlRegions binds sub-cell ADM2 polygons to nearest active grid cell instead of dropping them',async()=>{
 const {loadControlRegions}=await moduleFrom('../../b-code-对战视频/viewer/control-zones.ts');
 const EARTH_R=6378137.0,RAD=Math.PI/180;
 const toLonLat=(x,y)=>[x/(EARTH_R*RAD),(2*Math.atan(Math.exp(y/EARTH_R))-Math.PI/2)/RAD];
 // 10x10 grid spanning [0..90000, 0..90000], cell=10km. Put a tiny 2km x 2km commune strictly between grid centers at [44000..46000, 44000..46000].
 const model={
  bounds:[0,0,90000,90000],width:10,height:10,
  domain:new Array(100).fill(1),
  participants:['Austria','Romania']
 };
 const tinyRing=[[44000,44000],[46000,44000],[46000,46000],[44000,46000],[44000,44000]].map(([x,y])=>toLonLat(x,y));
 const provRing=[[10000,10000],[80000,10000],[80000,80000],[10000,80000],[10000,10000]].map(([x,y])=>toLonLat(x,y));
 const map=fixtureMap({'ROU-1':[{geometry:{type:'Polygon',coordinates:[provRing]}}],
  'ROU-2':[{geometry:{type:'Polygon',coordinates:[tinyRing]}}]});
  const regions=await loadControlRegions(model,[{id:'Romania',code:'ROU',side:1}],undefined,true,map);
  assert.equal(regions.counties.length,1,'tiny sub-cell ADM2 commune must not be dropped');
  assert.ok(regions.counties[0].cells.length>=1,'tiny commune binds to nearest domain cell');
  assert.ok(regions.provinces[0].cells.length,'the parent footprint remains available');
  const world=2*Math.PI*EARTH_R,requests=[];
  const worldwide={...model,bounds:[-.52*world,0,.52*world,90000]};
  const fullMap={...map,queryAreas(query,options){
   requests.push(query.bounds);
   return map.queryAreas(query,options);
  }};
  const restored=await loadControlRegions(worldwide,[{id:'Romania',code:'ROU',side:1}],undefined,true,fullMap);
  assert.equal(requests.length,2);
  assert.ok(requests.every(bounds=>bounds[0]===-world/2&&bounds[2]===world/2),'padded grids query one longitude period');
  assert.equal(restored.counties.length,1);
});

test('peacetime split/merge/annex transitions allow empty factions while war peace treaties require non-empty sides',async()=>{
 const [{readSettlement,readTransition},{parseBattleScript,formatBattleScriptWithAssets}]=await Promise.all([
  moduleFrom('../../b-code-对战视频/contracts/settlement.ts'),
  moduleFrom('../../b-code-对战视频/contracts/battle-script.ts')
 ]);
 const ring=[[[0,0],[10,0],[10,10],[0,10],[0,0]]];
 for(const kind of ['split','merge','annex']){
  const tr=readTransition({
   id:`tr-${kind}`,time:2,duration:2.6,kind,
   country:'Austria',targetCountry:kind==='annex'?'Hungary':undefined,
   fromSide:'neutral',toSide:'neutral',
   ...(kind==='split'?{split:{id:'Moravia',name:'摩拉维亚',side:'neutral',parentCountry:'Austria'}}
    :kind==='merge'?{merge:{id:'Danubia',name:'多瑙联邦',side:'neutral',countries:['Austria','Hungary'],rgb:[45,160,95]}}
    :{}),
   settlement:{
    time:2,pair:['Austria','Hungary'],factions:{red:[],blue:[]},
    claims:[],borders:[[],[]],countryBorders:{Austria:[ring]},
    ...(kind==='annex'?{annex:{from:'Austria',to:'Hungary'}}:{})
   }
  });
  assert.deepEqual(tr.settlement.factions,{red:[],blue:[]});
 }
 assert.throws(()=>readSettlement({time:10,pair:['Austria','Hungary'],factions:{red:[],blue:[]},claims:[],borders:[[],[]]}),/无效的阵营分组/);
 assert.throws(()=>readTransition({id:'tr-sw',time:5,duration:2,kind:'switch',country:'Austria',fromSide:'red',toSide:'neutral',settlement:{time:5,pair:['Austria','Hungary'],factions:{red:[],blue:[]},claims:[],borders:[[],[]]}}),/无效的阵营分组/);
 assert.throws(()=>readTransition({id:'tr-bad',time:5,duration:2,kind:'split',country:'Austria',fromSide:'neutral',toSide:'neutral',split:{id:'Moravia',name:'摩拉维亚',side:'neutral',parentCountry:'Austria'},settlement:{time:5,pair:['Austria','Hungary'],factions:{red:'Austria',blue:[]},claims:[],borders:[[],[]]}}),/无效的阵营分组/);

 const script=parseBattleScript('battle scenario="peacetime" duration=20 intro=0');
 script.transitions=[
  {id:'tr-split',time:2,duration:2.6,kind:'split',country:'Austria',fromSide:'neutral',toSide:'neutral',
   split:{id:'Moravia',name:'摩拉维亚',side:'neutral',parentCountry:'Austria'},
   settlement:{time:2,pair:['Austria','Moravia'],factions:{red:[],blue:[]},claims:[],borders:[[],[]],countryBorders:{Austria:[ring],Moravia:[ring]}}},
  {id:'tr-merge',time:6,duration:2.6,kind:'merge',country:'Austria',fromSide:'neutral',toSide:'neutral',
   merge:{id:'Danubia',name:'多瑙联邦',side:'neutral',countries:['Austria','Moravia'],rgb:[44,155,88]},
   settlement:{time:6,pair:['Danubia','Hungary'],factions:{red:[],blue:[]},claims:[],borders:[[],[]],countryBorders:{Danubia:[ring],Hungary:[ring]}}},
  {id:'tr-annex',time:10,duration:2.6,kind:'annex',country:'Slovakia',targetCountry:'Danubia',fromSide:'neutral',toSide:'neutral',
   settlement:{time:10,pair:['Slovakia','Danubia'],factions:{red:[],blue:[]},annex:{from:'Slovakia',to:'Danubia'},claims:[],borders:[[],[]],countryBorders:{Danubia:[ring]}}},
  {id:'tr-war',time:14,duration:2.6,kind:'alliance',country:'Danubia',fromSide:'neutral',toSide:'red',
   changes:[{country:'Danubia',fromSide:'neutral',toSide:'red'},{country:'Hungary',fromSide:'neutral',toSide:'blue'}],
   attackers:['Danubia'],defenders:['Hungary'],joinedRed:['Danubia'],joinedBlue:['Hungary'],declaration:'red'}
 ];
 const {code,assets}=formatBattleScriptWithAssets(script);
 const parsed=parseBattleScript(code,{assets,requireAssets:true,strict:true});
 assert.equal(parsed.transitions.length,4);
 assert.deepEqual(parsed.transitions[0].settlement.factions,{red:[],blue:[]});
 assert.deepEqual(parsed.transitions[1].merge.rgb,[44,155,88]);
 assert.deepEqual(parsed.transitions[3].joinedRed,['Danubia']);
});
