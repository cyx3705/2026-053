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

test('city attack branches retry independently, cross a strait and hold pressure after reaching their goals',async()=>{
 const {NomosFrontModel,planCityAttack,planCityAttackPaths,resolveBattleOrders,expandOrderItems,cityAttackOrder,parseBattleScript,formatBattleScript}=await loadBundle(`
  export {NomosFrontModel} from './b-code-对战视频/viewer/frontline-model.ts';
  export {planCityAttack,resolveBattleOrders} from './b-code-对战视频/viewer/battle-orders.ts';
  export {planCityAttackPaths} from './b-code-对战视频/viewer/city-attack-layout.ts';
  export {expandOrderItems} from './b-code-对战视频/viewer/battle-compiler-runtime.ts';
  export {cityAttackOrder} from './b-code-对战视频/contracts/director.ts';
  export {parseBattleScript,formatBattleScript} from './b-code-对战视频/contracts/battle-script.ts';
 `);

 // A long front with room for all tracks, plus a mountain barrier and a strait.
 const w=48,h=72,n=w*h;
 const bounds=[0,0,600000,900000];
 const domain=new Uint8Array(n).fill(1);
 const sea=new Uint8Array(n);
 const evidence=new Float32Array(n);
 const phi=new Float32Array(n);
 const nearest=new Int32Array(n);

 // Leave the target on the local side of the full-front threshold.
 for(let gy=0;gy<h;gy++){
  for(let gx=0;gx<w;gx++){
   const i=gy*w+gx;
   nearest[i]=i;
   const redOwned=gx<10;
   phi[i]=redOwned?-30000:30000;
   if(gx>=19&&gx<=23)evidence[i]=0.92; // heavy mountain barrier
   if(gx>=25&&gx<=27){sea[i]=1;evidence[i]=0.15;} // strait channel
  }
 }

 const modelData={
  participants:['RedState','BlueState'],
  factions:{red:['RedState'],blue:['BlueState']},
  bounds,width:w,height:h,dt:0.1,metric:1,
  domain,sea,phi,evidence,nearest,drives:[],
  dynamics:{
   seed:47,stableSeconds:3,temperature:0,correlationGroundMetres:10000,
   correlationSeconds:1.3,thermalSpeedGroundMetresPerSecond:1200,
   fieldStrength:1.2,temperatureStrength:1.0,temperatureMin:0
  },
  campaign:{enabled:false,winner:'RedState',start:0,duration:120},
  cities:[
   {name:'DistantFort',x:380000,y:450000},
   {name:'IslandPort',x:400000,y:450000}
  ]
 };

 const plan=(name,x,getPhi=i=>modelData.phi[i])=>planCityAttack(modelData,getPhi,{name,x,y:450000},modelData.factions);
 const nearPlan=plan('BorderTown',133000);
 const midPlan=plan('DistantFort',240000);
 const islandPlan=plan('IslandPort',400000);
 const context={modelData,gridPhi:i=>modelData.phi[i]};
 const compiled=plan=>expandOrderItems({...cityAttackOrder(plan),id:'city',time:0},undefined,context)[0];
 const [near,mid,island]=[nearPlan,midPlan,islandPlan].map(compiled);
 assert.ok(near.sectorMetres<mid.sectorMetres&&mid.sectorMetres<island.sectorMetres);
 assert.ok(near.cityAttack.layout[0]<mid.cityAttack.layout[0]&&mid.cityAttack.layout[0]<island.cityAttack.layout[0]);
 const advancedPlan=plan('IslandPort',400000,i=>i%w<29?-30000:30000);
 assert.ok(compiled(advancedPlan).sectorMetres<island.sectorMetres,'the same target narrows as the front approaches');
 assert.equal(islandPlan.side,'red');
 const order={...cityAttackOrder(islandPlan),id:'attack-island',time:0};
 assert.equal(order.guaranteed,true);
 assert.equal(order.untilTarget,true);

 const targetIdx=Math.round((bounds[3]-450000)/((bounds[3]-bounds[1])/(h-1)))*w+Math.round(400000/((bounds[2]-bounds[0])/(w-1)));
 const cell=Math.max((bounds[2]-bounds[0])/(w-1),(bounds[3]-bounds[1])/(h-1));
 assert.deepEqual(island.cityAttack.layout,[350000,140000]);
 const script=parseBattleScript('battle RedState vs BlueState');
 script.orders.push(order);
 const savedOrder=parseBattleScript(formatBattleScript(script)).orders[0];
 assert.equal('cityAttackLayout' in savedOrder,false);
 assert.equal(island.sectorMetres,Math.round(cell*3.1));
 const items=expandOrderItems(savedOrder,undefined,context);
 const nearItems=expandOrderItems({...cityAttackOrder(nearPlan),id:'border-town',time:0},undefined,context);
 assert.equal(items[0].cityAttack.fullFront,false);
 assert.ok(items[0].cityAttack.lateralScale>nearItems[0].cityAttack.lateralScale);
 assert.ok(nearItems[0].cityAttack.arrowWidth<items[0].cityAttack.arrowWidth);
 const resolve=orders=>resolveBattleOrders(orders,{
  model:modelData,factions:modelData.factions,simTime:0,remaining:120,
  getPhi:i=>modelData.phi[i],probe:()=>({owner:'RedState'})
 });
 const staged=await resolve(items);
 for(const extra of ['sector=42000','sector=42000 cityAttackLayout=[9,3]']){
  const draft=parseBattleScript(formatBattleScript(script).replace('cityPush=1','cityPush=1 '+extra));
  const replay=await resolve(expandOrderItems(draft.orders[0],undefined,context));
  assert.deepEqual(replay,staged);
  const manualSolver=new NomosFrontModel({...modelData,drives:staged.map(r=>r.drive)});
  const replaySolver=new NomosFrontModel({...modelData,drives:replay.map(r=>r.drive)});
  for(const t of [1,6]){
   manualSolver.advance(t);
   replaySolver.advance(t);
   assert.deepEqual(replaySolver.cityAttackArrows(),manualSolver.cityAttackArrows());
   assert.deepEqual(replaySolver.phi,manualSolver.phi);
  }
 }
 const [{drive:reference}]=await resolve(items.map(({cityAttack,...item})=>item));
 assert.equal(staged.length,1);
 assert.equal(staged[0].drive.pressureGroundMetresPerSecond,reference.pressureGroundMetresPerSecond*.375*.75);
 const grid={...modelData,drives:staged.map(r=>r.drive)};
 const [drive]=grid.drives;
 const initialRoutes=planCityAttackPaths(grid,phi,drive,1);
 const advancedPhi=Float32Array.from(phi,(value,i)=>i%w<29?-30000:value);
 const advancedRoutes=planCityAttackPaths(grid,advancedPhi,drive,1);
 assert.ok(initialRoutes.length>=6&&initialRoutes.length<=8&&advancedRoutes.length>0&&advancedRoutes.length<initialRoutes.length);
 assert.ok(advancedRoutes.every(({from})=>from[0]>initialRoutes[0].from[0]+cell));
 const initialRows=initialRoutes.map(({from})=>from[1]).sort((a,b)=>a-b);
 for(let i=1;i<initialRows.length;i++)assert.ok(initialRows[i]-initialRows[i-1]>=87500-cell);
 const stagedSolver=new NomosFrontModel(grid);
 const [corridor]=stagedSolver.cityDriveSectors({...staged[0].drive,launchX:200000,launchY:450000,x:300000,y:450000});
 assert.ok(corridor.spatial[30*w+19]>0,'the branch should reach cells inside the widened lateral band');
 assert.equal(corridor.spatial[26*w+19],0,'pressure should stay inside the wider band');
 assert.equal(corridor.spatial[36*w+27],0,'the wider band should retain the original reach past the tip');
 const retrySolver=new NomosFrontModel(grid);
 retrySolver.step();
 const beforeFailure=retrySolver.captureSnapshot();
 const waitingTick=retrySolver.tick;
 retrySolver.restoreSnapshot(waitingTick,{...beforeFailure,phi:new Float32Array(n).fill(30000)});
 retrySolver.step();
 const waiting=retrySolver.captureSnapshot();
 assert.equal(waiting.cityAttacks[0][1].branches.length,initialRoutes.length);
 assert.ok(waiting.cityAttacks[0][1].branches.every(branch=>!branch.active&&branch.retries===1));
 retrySolver.restoreSnapshot(retrySolver.tick,{...waiting,phi:beforeFailure.phi});
 retrySolver.advance(retrySolver.time+1.3);
 assert.equal(retrySolver.captureSnapshot().cityAttacks[0][1].branches.length,initialRoutes.length);
 assert.ok(retrySolver.cityAttackArrows().filter(arrow=>arrow.completedAt===undefined).length>1);
 const originPositions=new Set();
 let closestArrow=Infinity;
 let checkpoint;
 for(let i=0;i<800&&stagedSolver.phi[targetIdx]>0;i++){
  const arrows=stagedSolver.cityAttackArrows();
  if(arrows.length){
   assert.ok(arrows.every(arrow=>arrow.side==='red'&&arrow.width===items[0].cityAttack.arrowWidth));
   for(const {from,to} of arrows){
    originPositions.add(from[0]);
    closestArrow=Math.min(closestArrow,Math.hypot(to[0]-order.target[0],to[1]-order.target[1]));
   }
   if(originPositions.size>1&&!checkpoint){
    checkpoint={tick:stagedSolver.tick,grid:stagedSolver.captureSnapshot(),arrows};
    const regridded=new NomosFrontModel(grid);
    regridded.setEpochInitialState(stagedSolver.tick,stagedSolver.phi);
    regridded.carryCityAttackProgress(stagedSolver);
    assert.deepEqual(regridded.cityAttackArrows(),arrows);
   }
  }
  stagedSolver.step();
 }
 assert.ok(checkpoint,'the arrows should move with the advance before capture');
 assert.ok(originPositions.size>=3&&closestArrow<cell);
 assert.ok(stagedSolver.phi[targetIdx]<0,'staged attack should capture the city');
 for(const row of [3,68]){
  for(let gx=0;gx<w;gx++)assert.equal(stagedSolver.phi[row*w+gx]<0,phi[row*w+gx]<0,`distant front moved at row ${row}`);
 }
 const captureTime=stagedSolver.time,captureTick=stagedSolver.tick,capture=stagedSolver.captureSnapshot();
 const finalArrows=stagedSolver.cityAttackArrows().filter(arrow=>arrow.completedAt===captureTime);
 assert.ok(finalArrows.length>0);
 assert.deepEqual(capture.cityAttacks,[]);
 assert.equal(capture.driveCompletedAt[0],captureTime);
 assert.ok(stagedSolver.cityAttackArrows().every(arrow=>arrow.completedAt!==undefined),'all visible branches must be winding down when the city changes hands');
 const fromCapture=new NomosFrontModel(grid);
 fromCapture.restoreSnapshot(captureTick,capture);
 assert.deepEqual(fromCapture.cityAttackArrows(),stagedSolver.cityAttackArrows());
 const withoutPressure=new NomosFrontModel(grid);
 withoutPressure.restoreSnapshot(captureTick,{...capture,cityAttackHolds:[]});
 stagedSolver.step();
 withoutPressure.step();
 assert.equal(stagedSolver.driveWeightsBuf[0],0,'only the one-second hold may apply pressure after capture');
 assert.ok(stagedSolver.phi.some((value,i)=>value!==withoutPressure.phi[i]),'the retained arrows should still move the solver field');
 stagedSolver.advance(captureTime+.9);
 assert.ok(stagedSolver.cityAttackArrows().some(arrow=>arrow.completedAt===captureTime));
 stagedSolver.advance(captureTime+1.3);
 assert.deepEqual(stagedSolver.cityAttackArrows(),[]);
 fromCapture.advance(captureTime+6);
 assert.deepEqual(fromCapture.cityAttackArrows(),[],'resuming the next AI round must not recreate the arrows');
 stagedSolver.restoreSnapshot(checkpoint.tick,checkpoint.grid);
 assert.deepEqual(stagedSolver.cityAttackArrows(),checkpoint.arrows);
});

test('short city orders start on every nearby arm of a folded front and exclude its distant bends',async()=>{
 const {createCityAttackPlanner}=await loadBundle(`
  export {createCityAttackPlanner} from './b-code-对战视频/viewer/city-attack-layout.ts';
 `);
 const width=61,height=61,cell=5000,domain=new Uint8Array(width*height).fill(1);
 const grid={width,height,domain,bounds:[0,0,300000,300000]};
 const drive={x:150000,y:150000,launchX:125000,launchY:150000,cityAttack:{layout:[27000,42000]}};
 for(const arms of [2,3])for(const side of [1,-1]){
  const phi=Float32Array.from(domain,(_,i)=>{
   const x=i%width-30,y=Math.floor(i/width)-30;
   const outside=x<=-5||x>=5||y>=20||(arms===3&&(y<=-20||x===0&&y<=-6));
   return (outside?-1:1)*side*10000;
  });
  const planner=createCityAttackPlanner(grid,phi,drive,side);
  const paths=planner.initialPaths();
  const arm=([x,y])=>x<=125000?'west':x>=175000?'east':y>=180000?'north':'unexpected';
  assert.deepEqual(new Set(paths.map(p=>arm(p.from))),new Set(arms===2?['west','east']:['west','east','north']));
  assert.equal(planner.scope[50*width+30],0,'the distant connecting front receives no city pressure');
  for(const path of paths){
   const retry=planner.nextPath(path,path.from,[drive.x,drive.y],[],1);
   assert.ok(retry);
   assert.equal(arm(retry.from),arm(path.from));
   for(const [x,y] of [path.from,path.to,retry.from,retry.to]){
    assert.ok(planner.scope[Math.round((300000-y)/cell)*width+Math.round(x/cell)]);
   }
  }
 }
 // Nine fingers share a rear boundary outside the radius. The usual five-arrow
 // density budget may limit extra arrows, but must not silence an entire finger.
 const fingers=[18,21,24,27,30,33,36,39,42];
 const comb=Float32Array.from(domain,(_,i)=>{
  const row=Math.floor(i/width);
  return row<=5||row<=22&&fingers.includes(i%width)?-10000:10000;
 });
 const many=createCityAttackPlanner(grid,comb,{...drive,launchX:150000,launchY:190000,cityAttack:{layout:[70000,42000]}},1);
 assert.deepEqual(new Set(many.initialPaths().map(p=>p.from[0]/cell)),new Set(fingers));
 assert.equal(many.scope[5*width+30],0);
});

test('300 km city attacks design staggered routes along the selected continuous front only',async()=>{
 const {NomosFrontModel,planCityAttack,resolveBattleOrders,expandOrderItems,cityAttackOrder}=await loadBundle(`
  export {NomosFrontModel} from './b-code-对战视频/viewer/frontline-model.ts';
  export {planCityAttack,resolveBattleOrders} from './b-code-对战视频/viewer/battle-orders.ts';
  export {expandOrderItems} from './b-code-对战视频/viewer/battle-compiler-runtime.ts';
  export {cityAttackOrder} from './b-code-对战视频/contracts/director.ts';
 `);
 const width=56,height=40,n=width*height,frontCol=9;
 const domain=Uint8Array.from({length:n},(_,i)=>Math.floor(i/width)<24||Math.floor(i/width)>25?1:0);
 const phi=Float32Array.from({length:n},(_,i)=>i%width<frontCol?-30000:30000);
 const grid={bounds:[0,0,550000,390000],width,height,domain,phi,dt:.1,metric:1,
  participants:['RedState','BlueState'],factions:{red:['RedState'],blue:['BlueState']},
  pocketGeography:{capitals:[0,width-1,26*width,27*width-1]},
  evidence:new Float32Array(n),nearest:Int32Array.from({length:n},(_,i)=>i),drives:[],cities:[],
  dynamics:{seed:47,stableSeconds:3,temperature:0,correlationGroundMetres:10000,correlationSeconds:1.3,thermalSpeedGroundMetresPerSecond:1200},
  campaign:{enabled:false,winner:'RedState',start:0,duration:120}};
 const plan=planCityAttack(grid,i=>phi[i],{name:'FarCity',x:430000,y:310000},grid.factions);
 const order={...cityAttackOrder(plan),id:'far-city',time:0};
 const expand=order=>expandOrderItems(order,undefined,{modelData:grid,gridPhi:i=>phi[i]})[0];
 const below=expand({...order,point:[0,0],target:[299999,0]});
 const limit=expand({...order,point:[0,0],target:[300000,0]});
 assert.equal(below.cityAttack.fullFront,false);
 assert.equal(limit.cityAttack.fullFront,true);
 assert.equal(limit.cityAttack.lateralScale,1.5);
 const item=expand(order);
 const [{drive}]=await resolveBattleOrders([item],{model:grid,factions:grid.factions,simTime:0,remaining:120,getPhi:i=>phi[i],probe:()=>({owner:'RedState'})});
 const solver=new NomosFrontModel({...grid,drives:[drive]});
 solver.step();
 const branches=solver.captureSnapshot().cityAttacks[0][1].branches;
 const rows=branches.map(({path})=>Math.round((390000-path.from[1])/10000));
 assert.ok(Math.min(...rows)<=3&&Math.max(...rows)>=20&&rows.every(row=>row<24),JSON.stringify(rows));
 assert.ok(new Set(branches.map(({path})=>path.start)).size>1,'branches should have separate launch times');
 assert.ok(new Set(branches.map(({path:{from,to}})=>Math.atan2(to[1]-from[1],to[0]-from[0]))).size>1,'axes should vary with the target and front');
 assert.ok(solver.cityAttackArrows().length>0&&solver.cityAttackArrows().length<branches.length,'only the first batch should appear when the order begins');
 solver.advance(12);
 for(const row of [1,12,22])assert.ok(solver.phi[row*width+frontCol]<0,`selected front should advance at row ${row}`);
 assert.ok(solver.phi.subarray(26*width).every((value,i)=>(value<0)===(phi[26*width+i]<0)),'the disconnected front should retain its ownership');
});

test('city attack advances into opposing land on a perpendicular flank',async()=>{
 const {NomosFrontModel,planCityAttackPaths}=await loadBundle(`
  export {NomosFrontModel} from './b-code-对战视频/viewer/frontline-model.ts';
  export {planCityAttackPaths} from './b-code-对战视频/viewer/city-attack-layout.ts';
 `);
 const width=51,height=31,n=width*height;
 const domain=new Uint8Array(n),phi=new Float32Array(n).fill(30000);
 const launch=15*width+8,edge=13*width+8,objective=15*width+40;
 for(const row of [12,13,14,15])domain[row*width+8]=1;
 domain[objective]=1;
 phi[launch]=-30000;
 const drive={kind:'attack',actor:'RedState',cityPush:true,untilTarget:true,guaranteed:true,
  cityAttack:{layout:[60000,20000],arrowWidth:3},launchX:80000,launchY:150000,
  x:400000,y:150000,targetX:400000,targetY:150000,sectorMetres:20000,headingDegrees:0,
  pressureGroundMetresPerSecond:8500,start:0,duration:30,rampSeconds:1};
 const grid={bounds:[0,0,500000,300000],width,height,domain,phi,dt:0.1,metric:1,
  participants:['RedState','BlueState'],factions:{red:['RedState'],blue:['BlueState']},
  evidence:new Float32Array(n),nearest:Int32Array.from({length:n},(_,i)=>i),drives:[drive],cities:[],
  dynamics:{seed:47,stableSeconds:3,temperature:0,correlationGroundMetres:10000,correlationSeconds:1.3,thermalSpeedGroundMetresPerSecond:1200},
  campaign:{enabled:false,winner:'RedState',start:0,duration:30}};
 assert.deepEqual(planCityAttackPaths(grid,phi,drive,1),[{from:[80000,150000],to:[80000,180000]}]);
 const solver=new NomosFrontModel(grid);
 solver.advance(6);
 assert.ok(solver.phi[edge]<0,'pressure should advance through the side-facing front');
 assert.ok(solver.phi[objective]>0,'flank pressure should stay within the local corridor');
});

test('summarizeTelemetry returns distance-tiered cities (near includes minor, far only major) without anchors',async()=>{
 const {summarizeTelemetry,roundFrontCities}=await loadBundle(`
  export {summarizeTelemetry,roundFrontCities} from './b-code-对战视频/host/telemetry-summary.ts';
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
   {name:'TooCloseTown',zhName:'过近小镇',minor:true,owner:'Turkey',inView:true,norm:[420,400],world:[120000,200000],frontDistanceKm:3,tooCloseToFront:true},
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

 const summary=summarizeTelemetry(tel);
 assert.deepEqual(roundFrontCities({...tel,capturedCities:[{name:'NearTown',from:'Greece',to:'Turkey'}]}),{
  red:[{city:'NearMajor',km:22}],blue:[{city:'NearTown',km:18}]
 });
 assert.deepEqual(roundFrontCities({...tel,cities:[]}),{red:[],blue:[]});
 assert.equal('anchors' in summary,false,'anchors must be omitted');
 assert.equal('encircle' in summary,false,'encircle must be omitted');
 const names=summary.cities.map(c=>c.city);
 assert.ok(names.includes('NearTown'),'near minor city must appear');
 assert.ok(names.includes('NearMajor'),'near major city must appear');
 assert.ok(names.includes('Ankara'),'far capital city must appear');
 assert.equal(names.includes('FarSmall'),false,'far minor city must be excluded');
 assert.equal(names.includes('TooCloseTown'),false,'too-close city below 2% threshold must be excluded');
 assert.equal(roundFrontCities(tel).blue.some(c=>c.city==='TooCloseTown'),false,'roundFrontCities must exclude too-close city');
 assert.equal(summary.cities.find(c=>c.city==='NearTown').km,18);
 assert.equal(summary.cities.find(c=>c.city==='NearTown').tier,'minor');
 assert.equal(summary.cities.find(c=>c.city==='Ankara').tier,'capital');
});
