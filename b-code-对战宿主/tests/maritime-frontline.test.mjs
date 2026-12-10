import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

async function moduleFrom(path){
 const result=await build({
  entryPoints:[new URL(path,import.meta.url).pathname.replace(/^\/(\w:)/,'$1')].map(decodeURIComponent),
  bundle:true,
  format:'esm',
  platform:'node',
  write:false,
 });
 return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
}

function buildCoastBin(rings){
 let bytes=4;
 for(const ring of rings)bytes+=4+ring.length*16;
 const buf=new ArrayBuffer(bytes);
 const dv=new DataView(buf);
 dv.setUint32(0,rings.length,true);
 let off=4;
 for(const ring of rings){
  dv.setUint32(off,ring.length,true);off+=4;
  for(const [x,y] of ring){
   dv.setFloat64(off,x,true);
   dv.setFloat64(off+8,y,true);
   off+=16;
  }
 }
 return buf;
}

const rectRing=(x0,y0,x1,y1)=>[[x0,y0],[x1,y0],[x1,y1],[x0,y1],[x0,y0]];

function polyBounds(rings){
 let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
 for(const r of rings)for(const [x,y] of r){
  if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
 }
 return [x0,y0,x1,y1];
}

test('maritime coalition builds active sea theater, preserves islands, and isolates sea from land shares',async()=>{
 const {buildCombatCoalition}=await moduleFrom('../../b-code-对战视频/viewer/combat-builder.ts');
 const {extractFrontlineAnchors,collectBattleTelemetry}=await moduleFrom('../../b-code-对战视频/viewer/battle-compiler-runtime.ts');
 const {NomosFrontModel}=await moduleFrom('../../b-code-对战视频/viewer/frontline-model.ts');
 const {planCityAdvancePressure}=await moduleFrom('../../b-code-对战视频/viewer/battle-orders.ts');

 // Projected coordinates ~720km x 550km at mid-latitude (~38N, Greece-Turkey scale)
 const redMain=rectRing(2340000,4250000,2560000,4750000);
 const redIsland=rectRing(2620000,4460000,2675000,4515000); // ~55x55km island in active sea
 const blueMain=rectRing(2765000,4250000,3020000,4750000);
 const neutralNorth=rectRing(2340000,4770000,3020000,4850000);

 const redEntry={
  id:'RedSeaState',name:'RedSeaState',zhName:'红方海国',
  rings:[redMain,redIsland],bounds:polyBounds([redMain,redIsland]),
 };
 const blueEntry={
  id:'BlueSeaState',name:'BlueSeaState',zhName:'蓝方海国',
  rings:[blueMain],bounds:polyBounds([blueMain]),
 };
 const neutralEntry={
  id:'NeutralShore',name:'NeutralShore',zhName:'中立岸国',
  rings:[neutralNorth],bounds:polyBounds([neutralNorth]),
 };
 const countriesData={
  crs:'EPSG:3857',
  countries:[redEntry,blueEntry,neutralEntry],
  borders:[],
 };
 const cities=[
  {name:'RedPort',zhName:'红港',x:2520000,y:4500000,country:'RedSeaState',capital:true},
  {name:'IslandPort',zhName:'岛港',x:2648000,y:4488000,country:'RedSeaState'},
  {name:'BluePort',zhName:'蓝港',x:2782000,y:4500000,country:'BlueSeaState',capital:true},
 ];

 const coastBuf=buildCoastBin([redMain,redIsland,blueMain,neutralNorth]);
 const mockFetcher=async(url)=>{
  if(url==='/_engine/water/coast.bin')return new Response(coastBuf,{status:200});
  if(url==='/global-cities')return new Response(JSON.stringify({cities:[]}),{status:200});
  if(url.includes('/cities'))return new Response(JSON.stringify({crs:'EPSG:3857',cities:[]}),{status:200});
  return new Response('[]',{status:200});
 };

 const built=await buildCombatCoalition(
  countriesData,
  cities,
  [redEntry],
  [blueEntry],
  {includeDefaultCampaign:false,skipField:true},
  undefined,
  mockFetcher
 );

 const m=built.model;
 assert.ok(m.sea,'maritime coalition should populate model.sea');
 const seaCells=Array.from(m.sea).filter(Boolean).length;
 assert.ok(seaCells>100,`expected substantial active sea corridor, got ${seaCells}`);

 const w=m.width,h=m.height,b=m.bounds;
 const dx=(b[2]-b[0])/(w-1),dy=(b[3]-b[1])/(h-1);
 const idxAt=(wx,wy)=>Math.round((b[3]-wy)/dy)*w+Math.round((wx-b[0])/dx);

 // Small island inside active sea is preserved in domain (not demoted) and remains Red (< 0).
 const islIdx=idxAt(2648000,4488000);
 assert.equal(m.domain[islIdx],1);
 assert.equal(m.sea[islIdx],0);
 assert.ok(m.phi[islIdx]<0,`expected small Red island phi < 0, got ${m.phi[islIdx]}`);

 // Mid-channel between island (~2675km) and Blue coast (~2765km) is active sea with opposing sides.
 const westStrait=idxAt(2700000,4490000);
 const eastStrait=idxAt(2742000,4490000);
 assert.equal(m.domain[westStrait],1);
 assert.equal(m.sea[westStrait],1);
 assert.ok(m.phi[westStrait]<0);
 assert.equal(m.domain[eastStrait],1);
 assert.equal(m.sea[eastStrait],1);
 assert.ok(m.phi[eastStrait]>0);

 // Neutral north coast outside warring territory must stay inactive (domain=0).
 const neutralIdx=idxAt(2700000,4810000);
 if(neutralIdx>=0&&neutralIdx<w*h){
  assert.equal(m.domain[neutralIdx],0);
 }

 // Telemetry: shares reflect land only, uninvaded island is NOT flagged as pocket, front crosses water.
 const cx=(b[0]+b[2])/2,cy=(b[1]+b[3])/2;
 const front={
  time:0,
  modelData:m,
  scene:{peacetime:false},
  activeFactions:()=>({red:['RedSeaState'],blue:['BlueSeaState']}),
 };
 const telem=collectBattleTelemetry(front,{x:cx,y:cy,scale:1500},1280,720,m.cities,{RedSeaState:'红方',BlueSeaState:'蓝方'});
 assert.equal(telem.pockets.red,0,'uninvaded island separated by sea must not be reported as a Red pocket');
 assert.equal(telem.pockets.blue,0);
 // Red has main + small island (220kmx500km + 55kmx55km), Blue has 255kmx500km -> Red land share around 46%, unaffected by sea area
 assert.ok(telem.shares.red>40&&telem.shares.red<55,`unexpected land share ${telem.shares.red}%`);

 // Frontline anchors & coastal cityAdvance across sea work smoothly.
 const anchors=extractFrontlineAnchors(front,{x:cx,y:cy,scale:1500},1280,720,8);
 const redAnchors=anchors.filter(a=>a.side==='red'&&a.role==='concave');
 const blueAnchors=anchors.filter(a=>a.side==='blue'&&a.role==='concave');
 assert.ok(redAnchors.length>0&&blueAnchors.length>0,'expected maritime frontline anchors on both sides');

 const plan=planCityAdvancePressure(
  m,
  i=>m.phi[i],
  {name:'BluePort',zhName:'蓝港',x:2782000,y:4500000},
  {factions:{red:['RedSeaState'],blue:['BlueSeaState']},pressure:85,duration:18}
 );
 assert.equal(plan.side,'red');
 assert.ok(plan.items.length===1&&plan.items[0].kind==='pressure');

 // Calm stepping does not auto-crush the uninvaded island, while an amphibious push advances across the strait.
 const solver=new NomosFrontModel(m);
 for(let s=0;s<60;s++)solver.step(1/30);
 assert.ok(solver.phi[islIdx]<0,`calm maritime stepping must preserve uninvaded island (phi=${solver.phi[islIdx]})`);

 solver.addDrive({
  kind:'attack',
  actor:'RedSeaState',
  x:2715000,
  y:4500000,
  headingDegrees:0,
  start:solver.time,
  duration:12,
  rampSeconds:0.5,
  lengthMetres:120000,
  sectorMetres:90000,
  pressureGroundMetresPerSecond:14000,
 });
 const blueCoastIdx=idxAt(2772000,4500000);
 const phiBefore=solver.phi[blueCoastIdx];
 for(let s=0;s<180;s++)solver.step(1/30);
 assert.ok(solver.phi[eastStrait]<0,`amphibious offensive should push across east strait (phi=${solver.phi[eastStrait]})`);
 assert.ok(solver.phi[blueCoastIdx]<phiBefore,`amphibious landing should pressure opposite Blue shore (${phiBefore} -> ${solver.phi[blueCoastIdx]})`);
});
