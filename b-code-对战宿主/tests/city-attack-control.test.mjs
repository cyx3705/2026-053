import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

async function loadBundle(contents){
 const result=await build({
  stdin:{
   resolveDir:fileURLToPath(new URL('../../',import.meta.url)),
   contents,
  },
  bundle:true,
  format:'esm',
  platform:'node',
  packages:'external',
  write:false,
 });
 return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
}

test('guaranteed city corridor captures distant high-resistance city and across-sea island',async(t)=>{
 const {NomosFrontModel,planCityAdvancePressure,resolveBattleOrders,expandOrderItems,cityPressureOrder,parseBattleScript,formatBattleScript}=await loadBundle(`
  export {NomosFrontModel} from './b-code-对战视频/viewer/frontline-model.ts';
  export {planCityAdvancePressure,resolveBattleOrders} from './b-code-对战视频/viewer/battle-orders.ts';
  export {expandOrderItems} from './b-code-对战视频/viewer/battle-compiler-runtime.ts';
  export {cityPressureOrder} from './b-code-对战视频/contracts/director.ts';
  export {parseBattleScript,formatBattleScript} from './b-code-对战视频/contracts/battle-script.ts';
 `);

 // 48x24 grid spanning ~600km east-west with mountain barrier + strait crossing.
 const w=48,h=24,n=w*h;
 const bounds=[0,0,600000,300000];
 const domain=new Uint8Array(n).fill(1);
 const sea=new Uint8Array(n);
 const evidence=new Float32Array(n);
 const phi=new Float32Array(n);
 const nearest=new Int32Array(n);

 // Strait at gx=34..36 separates mainland from eastern island holding TargetIslandCity.
 for(let gy=0;gy<h;gy++){
  for(let gx=0;gx<w;gx++){
   const i=gy*w+gx;
   nearest[i]=i;
   const redOwned=gx<10;
   phi[i]=redOwned?-30000:30000;
   if(gx>=20&&gx<=24)evidence[i]=0.92; // heavy mountain barrier
   if(gx>=34&&gx<=36){sea[i]=1;evidence[i]=0.15;} // strait channel
  }
 }

 const modelData={
  participants:['RedState','BlueState'],
  factions:{red:['RedState'],blue:['BlueState']},
  bounds,width:w,height:h,dt:0.1,metric:1,
  domain,sea,phi,evidence,nearest,drives:[],
  dynamics:{
   seed:47,stableSeconds:3,temperature:1,correlationGroundMetres:10000,
   correlationSeconds:1.3,thermalSpeedGroundMetresPerSecond:1200,
   fieldStrength:1.2,temperatureStrength:1.0,temperatureMin:0
  },
  campaign:{enabled:false,winner:'RedState',start:0,duration:120},
  cities:[
   {name:'DistantFort',x:380000,y:150000},
   {name:'IslandPort',x:525000,y:150000}
  ]
 };

 // Distant city > 350km is allowed when allowDistant=true (unlike strict 350km default).
 assert.throws(()=>planCityAdvancePressure(modelData,i=>modelData.phi[i],{name:'IslandPort',x:525000,y:150000},{factions:modelData.factions}));
 const islandPlan=planCityAdvancePressure(
  modelData,
  i=>modelData.phi[i],
  {name:'IslandPort',x:525000,y:150000},
  {factions:modelData.factions,allowDistant:true,guaranteed:true,untilTarget:true}
 );
 assert.equal(islandPlan.side,'red');
 assert.equal(islandPlan.guaranteed,true);
 assert.equal(islandPlan.untilTarget,true);
 assert.ok(islandPlan.frontDistanceKm>350,`expected distance > 350km, got ${islandPlan.frontDistanceKm}km`);

 const resolved=await resolveBattleOrders([{
  kind:'pressure',cityPush:true,guaranteed:true,untilTarget:true,
  side:islandPlan.side,actor:islandPlan.actor,
  point:{x:islandPlan.point[0],y:islandPlan.point[1]},
  target:{x:islandPlan.target[0],y:islandPlan.target[1]},
  pressure:islandPlan.pressure,duration:islandPlan.duration,sectorMetres:islandPlan.sectorMetres
 }],{
  model:modelData,factions:modelData.factions,simTime:0,remaining:120,
  getPhi:i=>modelData.phi[i],probe:async()=>({owner:'RedState'}),engaged:()=>true
 });

 const solver=new NomosFrontModel({...modelData,drives:resolved.map(r=>r.drive)});
 const targetIdx=Math.round((bounds[3]-150000)/((bounds[3]-bounds[1])/(h-1)))*w+Math.round(525000/((bounds[2]-bounds[0])/(w-1)));
 const initialTargetPhi=solver.phi[targetIdx];
 assert.ok(initialTargetPhi>0);

 // Step simulation until capture (check within 45s).
 let capturedAt=-1;
 for(let step=1;step<=450;step++){
  solver.step();
  if(solver.phi[targetIdx]<0){capturedAt=solver.time;break;}
 }
 assert.ok(capturedAt>0,`expected IslandPort to fall within 45s across mountains & strait (phi=${solver.phi[targetIdx]})`);

 await t.test('staged city attack advances one red arrow at a time and turns off on capture',async()=>{
  const plan=planCityAdvancePressure(modelData,i=>modelData.phi[i],{name:'IslandPort',x:525000,y:150000},
   {factions:modelData.factions,allowDistant:true,guaranteed:true,untilTarget:true,staged:true});
  assert.ok(plan.cityWaypoints.length>=2);
  const order={...cityPressureOrder(plan),id:'attack-island',time:0};
  const script=parseBattleScript('battle RedState vs BlueState');
  script.orders.push(order);
  const savedOrder=parseBattleScript(formatBattleScript(script),{strict:true}).orders[0];
  assert.deepEqual(savedOrder.cityWaypoints,plan.cityWaypoints);
  const items=expandOrderItems(savedOrder,undefined,{modelData,gridPhi:i=>modelData.phi[i]});
  const staged=await resolveBattleOrders(items,{
   model:modelData,factions:modelData.factions,simTime:0,remaining:120,
   getPhi:i=>modelData.phi[i],probe:()=>({owner:'RedState'})
  });
  assert.equal(staged.length,plan.cityWaypoints.length+1);
  const grid={...modelData,drives:staged.map(r=>r.drive)};
  const stagedSolver=new NomosFrontModel(grid);
  const visibleTargets=[];
  let checkpoint;
  for(let i=0;i<800&&stagedSolver.phi[targetIdx]>0;i++){
   const arrows=stagedSolver.cityAttackArrows();
   assert.ok(arrows.length<=1);
   if(arrows.length){
    const [arrow]=arrows;
    assert.equal(arrow.side,'red');
    const target=arrow.to.join(',');
    if(target!==visibleTargets.at(-1))visibleTargets.push(target);
    if(visibleTargets.length>1&&!checkpoint){
     checkpoint={tick:stagedSolver.tick,grid:stagedSolver.captureSnapshot(),arrows};
     const regridded=new NomosFrontModel(grid);
     regridded.setEpochInitialState(stagedSolver.tick,stagedSolver.phi);
     regridded.carryCityAttackProgress(stagedSolver);
     assert.deepEqual(regridded.cityAttackArrows(),arrows);
    }
   }
   stagedSolver.step();
  }
  assert.ok(checkpoint,'the second stage should activate before capture');
  assert.ok(visibleTargets.length>1);
  assert.equal(visibleTargets.at(-1),plan.target.join(','));
  assert.ok(stagedSolver.phi[targetIdx]<0,'staged attack should capture the city');
  assert.deepEqual(stagedSolver.cityAttackArrows(),[]);
  stagedSolver.step();
  assert.ok(stagedSolver.driveWeightsBuf.every(weight=>weight===0));
  stagedSolver.restoreSnapshot(checkpoint.tick,checkpoint.grid);
  assert.deepEqual(stagedSolver.cityAttackArrows(),checkpoint.arrows);
 });
});

test('summarizeTelemetry returns distance-tiered cities (near includes minor, far only major) without anchors',async()=>{
 const {summarizeTelemetry}=await loadBundle(`
  export {summarizeTelemetry} from './b-code-对战视频/host/telemetry-summary.ts';
 `);
 const tel={
  time:12,duration:120,
  participants:['Greece','Turkey'],
  factions:{red:['Greece'],blue:['Turkey']},
  transitionsCount:0,
  names:['希腊','土耳其'],
  shares:{red:32,blue:68,redLabel:'希腊',blueLabel:'土耳其'},
  frontBounds:[0,0,700000,400000],
  sceneBounds:[0,0,800000,500000],
  camera:{x:400000,y:250000,scale:1500,width:1280,height:720},
  anchors:[{id:'R0',side:'red',role:'concave',world:[100,100],norm:[100,100]}],
  cities:[
   {name:'NearTown',zhName:'近战小镇',minor:true,owner:'Turkey',inView:true,norm:[400,400],world:[100000,200000],frontDistanceKm:18},
   {name:'NearMajor',zhName:'近战大城',owner:'Greece',inView:true,norm:[350,400],world:[150000,200000],frontDistanceKm:22,pop:180000},
   {name:'FarSmall',zhName:'远方小村',minor:true,owner:'Turkey',inView:true,norm:[800,400],world:[600000,200000],frontDistanceKm:260,pop:5000},
   {name:'Ankara',zhName:'安卡拉',capital:true,owner:'Turkey',inView:false,norm:[900,400],world:[700000,220000],frontDistanceKm:310,pop:4500000},
  ],
  pockets:{red:1,blue:0,cellsRed:5,cellsBlue:0},
  situation:null,
  activeEvents:[{id:'sit-1',time:10,duration:5,endTime:15,remainingSeconds:3,title:'强攻近战大城',text:'',side:'red',point:[150000,200000],norm:[350,400],inView:true}],
  concurrency:{status:'under_target',activeCount:1,targetMin:2,targetMax:3,minRequired:1,nextEventEndTime:15,hint:''},
  momentum:{redDeltaPct:4.2,redRatePctPerSec:0.7,elapsedStepSeconds:6}
 };

 const summary=summarizeTelemetry(tel,{orderReceipt:true,compactCommands:true});
 assert.equal('anchors' in summary,false,'anchors must be omitted');
 assert.equal('encircle' in summary,false,'encircle must be omitted');
 const names=summary.cities.map(c=>c.city);
 assert.ok(names.includes('NearTown'),'near minor city must appear');
 assert.ok(names.includes('NearMajor'),'near major city must appear');
 assert.ok(names.includes('Ankara'),'far capital city must appear');
 assert.equal(names.includes('FarSmall'),false,'far minor city must be excluded');
 assert.equal(summary.cities.find(c=>c.city==='NearTown').km,18);
 assert.equal(summary.cities.find(c=>c.city==='NearTown').tier,'minor');
 assert.equal(summary.cities.find(c=>c.city==='Ankara').tier,'capital');
});
