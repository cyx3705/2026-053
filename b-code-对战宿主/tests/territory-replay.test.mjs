import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';

const bundled=await build({stdin:{contents:`
 export * from '../b-code-对战视频/contracts/battle-script.ts';
 export * from '../b-code-对战视频/host/director-territories.ts';
 export * from '../b-code-对战视频/host/territory-migration.ts';
 export * from '../b-code-对战视频/contracts/territory-replay.ts';
 export * from '../b-code-对战视频/contracts/territory-topology.ts';`,resolveDir:fileURLToPath(new URL('..',import.meta.url))},
 bundle:true,format:'esm',platform:'node',write:false});
const {DirectorTerritories,LiveTerritorySnapshots,TerritoryTopology,TerritoryOwners,replayTerritories,hydrateFrozenSettlement,arbitrationScript,formatBattleScriptWithAssets,parseBattleScript,migrateTerritories}=await import(
 'data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].contents).toString('base64'));

function grid(w,h,members){
 const arcs=[],faces=[],samples=[],ids=new Map();
 function arc(a,b){
  const key=JSON.stringify([a,b]),rev=ids.get(JSON.stringify([b,a]));
  if(rev)return -rev;
  const id=arcs.push([a,b]);ids.set(key,id);return id;
 }
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const p=[[x,y],[x+1,y],[x+1,y+1],[x,y+1]];
  faces.push(p.map((a,i)=>arc(a,p[(i+1)%4])));
  samples.push([x+0.5,y+0.5,1]);
 }
 return new TerritoryTopology({arcs,faces,samples,members,regions:{}});
}

test('zero-cession peace preserves a large frozen union, islands, holes and empty owners',async()=>{
 const polygons=Array.from({length:4616},(_,x)=>[[[x,0],[x+1,0],[x,1],[x,0]]]);
 polygons[0].push([[0.1,0.1],[0.2,0.1],[0.1,0.2],[0.1,0.1]]);
 const base={Union:polygons,Other:[polygons[0]],Absorbed:[]};
 const s={topology:'adm-v1',pair:['Other','Union'],claims:[],affectedIds:Object.keys(base),
  sequence:{steps:[{marks:[{shape:'Union'}]}],shapes:{}}};
 await hydrateFrozenSettlement(s,base,()=>undefined,()=>assert.fail('frozen countries must not load an atlas'));
 for(const [id,shape] of Object.entries(base))assert.equal(s.countryBorders[id],shape);
 assert.deepEqual(s.borders,[base.Other,polygons]);
 assert.deepEqual(s.sequence.shapes.Union,polygons.flat());
 const legacy={borders:s.borders};
 const payload=arbitrationScript({transitions:[{settlement:s},{settlement:legacy}]});
 assert.equal(payload.transitions[1].settlement,legacy);
 assert.deepEqual(payload.transitions[0].settlement.borders,[[],[]]);
 assert.deepEqual(payload.transitions[0].settlement.sequence.shapes,{});
 assert.equal(s.countryBorders.Union,polygons);
});

test('ADM-v1 stitches shells, enclaves and point-touching islands',()=>{
 const t=grid(3,3,{});
 const polys=t.paths(t.boundary([0,1,2,3,5,6,7,8]));
 assert.equal(polys.length,1);assert.equal(polys[0].length,2);
 for(const ring of polys[0])assert.deepEqual(ring.at(-1),ring[0]);
 assert.deepEqual(t.paths(t.boundary([0,4,8])).map(p=>p.length),[1,1,1]);
});

test('a province with a returned county retains the same hole after a standalone script round-trip',async()=>{
 const t=grid(4,1,{'country:AAA':[0,1,2],'country:BBB':[3],'AAA-1-1':[0,1,2],'AAA-2-1':[1]});
 const script=parseBattleScript('battle "A" vs "B" duration=40');
 script.settlement={topology:'adm-v1',affectedIds:['A','B'],time:1,pair:['A','B'],budget:[0,0],spent:[0,0],borders:[[],[]],
  claims:[{region:'AAA-1-1',from:'A',to:'B',price:0,excludedRegions:['AAA-2-1']}]};
 const loaded=parseBattleScript(formatBattleScriptWithAssets(script).code);
 assert.deepEqual(loaded.settlement.claims[0].excludedRegions,['AAA-2-1']);
 await replayTerritories([],loaded.settlement,id=>id==='A'?'AAA':'BBB',async()=>t);
 assert.deepEqual(loaded.settlement.countryBorders.A,t.paths(t.boundary([1])));
 const extents=loaded.settlement.countryBorders.B.map(([ring])=>{
  const xs=ring.map(([x])=>x);return [Math.min(...xs),Math.max(...xs)];
 }).sort(([a],[b])=>a-b);
 assert.deepEqual(extents,[[0,1],[2,4]]);
});

test('ADM-v1 cession, split, annex and terminal county award replay immutable snapshots from a standalone file',async()=>{
 const t=grid(4,1,{'country:AAA':[0,1,2],'country:BBB':[3],'AAA-1-1':[1],'AAA-2-2':[2]});
 const script=parseBattleScript('battle "A" vs "B" duration=40');
 const record=(time,ids,claims=[])=>({topology:'adm-v1',affectedIds:ids,time,pair:['A','B'],budget:[0,0],spent:[0,0],claims,borders:[[],[]]});
 const tr=(id,time,settlement,extra)=>({id,time,duration:2,country:'A',fromSide:'red',toSide:'neutral',settlement,...extra});
 const claim=(region,from,to)=>({region,from,to,price:0});
 script.transitions=[tr('cession',1,record(1,['A','B'],[claim('AAA-1-1','A','B')])),
  tr('split',5,record(5,['B','C']),{kind:'split',country:'B',split:{id:'C',name:'C',parentCountry:'B',side:'neutral',regions:['AAA-1-1']}}),
  tr('annex',10,{...record(10,['C','A']),annex:{from:'C',to:'A'}},{kind:'annex',country:'C',targetCountry:'A'})];
 script.settlement=record(18,['A','B'],[claim('AAA-2-2','A','B')]);
 const load=async()=>t,codes=id=>({A:'AAA',B:'BBB'})[id];
 await replayTerritories(script.transitions,script.settlement,codes,load);
 const snapshots=script.transitions.map(tr=>tr.settlement.countryBorders);
 assert.equal(snapshots[0].A.length,2);
 assert.equal(snapshots[1].C.length,1);
 assert.equal(snapshots[2].C.length,0);
 assert.equal(snapshots[2].A.length,1);
 assert.equal(snapshots[2].A[0][0].length,9);
 assert.equal(script.settlement.countryBorders.B[0][0].length,7);
 const {code,assets}=formatBattleScriptWithAssets(script);
 assert.deepEqual(assets,{});
 assert.doesNotMatch(code,/"(?:countryBorders|borders|shapes|geometryRef)"/);
 const restored=parseBattleScript(code,{strict:true});
 await replayTerritories(restored.transitions,restored.settlement,codes,load);
 assert.deepEqual(restored.transitions.map(tr=>tr.settlement.countryBorders),snapshots);
 assert.deepEqual(restored.settlement.countryBorders,script.settlement.countryBorders);
});

test('MAP-COMBAT-017: retries of the same union retain Nordic members and add each new member once',async()=>{
 const atlas=grid(4,1,{'country:SWE':[0],'country:FIN':[1],'country:DNK':[2],'country:IRL':[3]});
 const merge=(id,countries)=>({id,time:444,duration:2.6,kind:'merge',country:countries[0],
  fromSide:'neutral',toSide:'blue',merge:{id:'Union',name:'Union',side:'blue',countries},
  settlement:{time:444,pair:[countries[0],'Union'],affectedIds:[...countries,'Union'],topology:'adm-v1',claims:[],
   sequence:{shapes:{},steps:[{marks:[...countries,'Union'].map(shape=>({shape}))}]}}});
 const records=[merge('a',['SWE','FIN','DNK']),merge('b',['DNK','SWE']),merge('c',['DNK','IRL']),merge('d',['FIN','DNK'])];
 await replayTerritories(records,undefined,id=>id,async()=>atlas);
 const extent=t=>t.settlement.countryBorders.Union[0][0].map(p=>p[0]);
 for(const [index,end] of [3,3,4,4].entries()){
  const xs=extent(records[index]);assert.equal(Math.min(...xs),0);assert.equal(Math.max(...xs),end);
  for(const id of records[index].merge.countries)assert.ok(records[index].settlement.sequence.shapes[id].length);
 }
});

test('an unavailable county fails the replay atomically',async()=>{
 const t=grid(1,1,{'country:AAA':[0]});
 const settlement={topology:'adm-v1',affectedIds:['A','B'],time:2,pair:['A','B'],budget:[0,0],spent:[0,0],
  claims:[{region:'AAA-2-99',from:'A',to:'B',price:1}]};
 await assert.rejects(replayTerritories([],settlement,id=>id==='A'?'AAA':'BBB',async()=>t),/AAA-2-99/);
 assert.equal(settlement.countryBorders,undefined);
});

test('MAP-COMBAT-014 restores a verified political prefix and replays only outstanding awards',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'nomos-territory-test-'));
 t.after(()=>rm(dir,{force:true,recursive:true}));
 const first={id:'t1',time:1,duration:2,country:'A',fromSide:'red',toSide:'neutral',
  settlement:{time:1,topology:'adm-v1',affectedIds:['A','B'],pair:['A','B'],budget:[0,0],spent:[0,0],
   claims:[{region:'AAA-1-1',from:'A',to:'B',price:0}]}};
 const make=(...transitions)=>({...parseBattleScript('battle "A" vs "B" duration=40'),transitions:structuredClone(transitions)});
 const initial={'country:AAA':[0,1,2],'country:BBB':[3],'AAA-1-1':[1],'AAA-1-2':[2]};
 const atlas=(members,inspect=()=>{})=>async()=>({codeFor:id=>id==='A'?'AAA':'BBB',load:async spec=>{
  inspect(spec);return grid(4,1,members);
 }});
 const store=new DirectorTerritories(dir),cold=make(first);
 await store.restore(cold,atlas(initial));await store.save(cold);
 const duplicate={...first,id:'t2'};
 const warm=make(first);
 await new DirectorTerritories(dir).restore(warm,async()=>assert.fail('queried atlas on cache hit'));
 assert.deepEqual(warm.transitions[0].settlement.borders,cold.transitions[0].settlement.borders);
 const tail=structuredClone(first);
 tail.id='t3';tail.time=tail.settlement.time=9;tail.settlement.claims[0].region='AAA-1-2';
 const extended=make(first,duplicate,tail),reference=make(first,tail);
 await new DirectorTerritories(dir).restore(extended,atlas({...initial,'owner:A':[0,2],'owner:B':[1,3]},spec=>{
  assert.deepEqual(spec.overrides.A,cold.transitions[0].settlement.countryBorders.A);
 }));
 await replayTerritories(reference.transitions,undefined,id=>id==='A'?'AAA':'BBB',async()=>grid(4,1,initial));
 assert.deepEqual(extended.transitions[0].settlement.borders,extended.transitions[1].settlement.borders);
 // A fresh atlas can start a closed ring at a different vertex. Compare every directed edge by side.
 const edges=borders=>borders.map(polys=>polys.flatMap(poly=>poly.flatMap(r=>r.slice(1).map((p,i)=>JSON.stringify([r[i],p])))).sort());
 assert.deepEqual(edges(extended.transitions[2].settlement.borders),edges(reference.transitions[1].settlement.borders));
 const branch=make(first);
 branch.transitions[0].settlement.claims[0].region='AAA-1-9';
 await assert.rejects(new DirectorTerritories(dir).restore(branch,atlas(initial)),/AAA-1-9/);
 await writeFile(join(dir,'current.territories.v1.gz'),'truncated');
 const repaired=make(first);
 await store.restore(repaired,atlas(initial));await store.save(repaired);
 await new DirectorTerritories(dir).restore(make(first),async()=>assert.fail('cache was not repaired'));
 const cachePath=join(dir,'current.territories.v1.gz'),originalCache=await readFile(cachePath);
 const peace=make(first);
 peace.settlement={time:20,topology:'adm-v1',affectedIds:['A','B'],pair:['A','B'],claims:[],borders:[[],[]]};
 const peaceStore=new DirectorTerritories(dir);
 await peaceStore.restore(peace,async()=>assert.fail('zero-cession treaty reuses the frozen map'));
 assert.deepEqual(peace.settlement.countryBorders,repaired.transitions[0].settlement.countryBorders);
 await peaceStore.save(peace);
 assert.deepEqual(await readFile(cachePath),originalCache);
});

test('annexing overlapping source footprints keeps one exterior and allows later county cessions',()=>{
 const topology=grid(4,1,{'country:AAA':[0,1],'country:BBB':[1,2],'country:CCC':[3],'AAA-2-1':[1]});
 const owners=new TerritoryOwners(topology,{A:'country:AAA',B:'country:BBB',C:'country:CCC'});
 owners.annex('A','B');
 assert.equal(owners.size('B'),3);
 assert.deepEqual(owners.perimeter('B'),topology.boundary([0,1,2]));
 const county=owners.select('B',['AAA-2-1']);
 owners.move('B','C',county,topology.boundary(county));
 owners.annex('C','B');
 assert.deepEqual(owners.perimeter('B'),topology.boundary([0,1,2,3]));
 assert.equal(owners.size('B'),4);
});

test('live ownership survives atlas refinement and restores a country without loading the unrelated EU atlas',async()=>{
 const snapshots=new LiveTerritorySnapshots(),history=[],specs=[];
 const codes={Russia:'RUS',Ukraine:'UKR',France:'FRA',Poland:'POL'};
 const cells={RUS:[0,1],UKR:[2],FRA:[3],POL:[4]};
 const load=async spec=>{
  specs.push(spec);
  assert.equal(spec.overrides,undefined);
  const members=Object.fromEntries(spec.codes.map(code=>['country:'+code,cells[code]]));
  const topology=grid(5,1,members);
  if(!spec.layers.length)return topology;
  const {atlas}=topology;
  return new TerritoryTopology({...atlas,faces:[...atlas.faces].reverse(),samples:[...atlas.samples].reverse(),
   members:{...Object.fromEntries(Object.entries(members).map(([id,faces])=>[id,faces.map(f=>4-f)])),
    'RUS-1-1':[4],'RUS-1-2':[3]},
   regions:{'RUS-1-1':{point:[0.5,0.5],name:'West',area:1},'RUS-1-2':{point:[1.5,0.5],name:'East',area:1}}});
 };
 const append=async(time,pair,extra,operation)=>{
  const tr={id:'t'+time,time,duration:2,country:pair[0],fromSide:'red',toSide:'neutral',...extra,
   settlement:{time,pair,topology:'adm-v1',affectedIds:pair,claims:[],borders:[[],[]],...operation}};
  await snapshots.materialize(history,tr,id=>codes[id],load,()=>assert.fail('hydrated polygons were sent back to the atlas'));
  history.push({...tr});
  return tr.settlement;
 };
 const annex=await append(300,['Ukraine','Russia'],{kind:'annex',targetCountry:'Russia'},{annex:{from:'Ukraine',to:'Russia'}});
 const annexGeometry=annex.countryBorders.Russia;
 await append(380,['France','Union'],{kind:'merge',merge:{id:'Union',countries:['France','Poland'],name:'Union',side:'blue'}},
  {affectedIds:['France','Poland','Union']});
 const candidates=await snapshots.regions(history,515,'Russia','RUS',id=>codes[id],load);
 assert.deepEqual(candidates.map(c=>c.name),['West','East']);
 const split=await append(516,['Russia','IndependentUkraine'],{kind:'split',split:{id:'IndependentUkraine',parentCountry:'Russia',
  side:'neutral',regions:['country:UKR']}});
 const extent=(s,id)=>{
  const x=s.countryBorders[id].flat(1).flat(1).map(point=>point[0]);
  return [Math.min(...x),Math.max(...x)];
 };
 assert.deepEqual(extent(split,'Russia'),[0,2]);
 assert.deepEqual(extent(split,'IndependentUkraine'),[2,3]);
 assert.deepEqual(extent(annex,'Russia'),[0,3]);
 assert.equal(annex.countryBorders.Russia,annexGeometry);
 assert.deepEqual(specs.map(spec=>[spec.codes,spec.layers]),[
  [['RUS','UKR'],[]],[['FRA','POL'],[]],[['RUS','UKR'],['RUS-1']]
 ]);
});


test('ARB-MIG-001 materializes the exact awarded face, the previous county hole and duplicate legacy records',async()=>{
 const topology=grid(5,2,{
  'country:AAA':[0,1,2,5,6,7],'country:BBB':[3,4,8,9],
  'AAA-1-1':[0,1,2],'AAA-2-1':[1],'AAA-2-2':[5,6,7],'cut:0':[5,6]
 });
 topology.atlas.seams={'cut:0':[[[2,1],[2,2]]]};
 topology.atlas.highlights={'cut:0':[[[0,1],[2,1],[0,2],[0,1]]]};
 const factions={red:['A'],blue:['B']};
 const terms=(time,claims,shape)=>({topology:'adm-v1',time,pair:['A','B'],factions,claims,affectedIds:['A','B'],
  sequence:{duration:4,ratify:2,steps:[{at:0,title:'',text:'',marks:[{shape,kind:'award'}]}]}});
 const s=parseBattleScript('battle A vs B duration=20 viewerDynamics=1');
 const transfer=terms(2,[{region:'AAA-1-1',excludedRegions:['AAA-2-1'],from:'A',to:'B'}],'AAA-1-1');
 const first={id:'a',time:2,duration:4,kind:'switch',country:'A',fromSide:'red',toSide:'neutral',settlement:transfer};
 const recorded={...first,id:'fixed',time:0,duration:2,settlement:{time:0,pair:['A','B'],claims:[],
  geometryRef:'sha256-recorded',borders:[[],[]],countryBorders:{}}};
 s.transitions=[first,{...structuredClone(first),id:'b'},recorded];
 s.settlement=terms(10,[{region:'AAA-2-2',from:'A',to:'B',cut:{start:[2,1],end:[2,2],inside:[1,1.5]}}],'AAA-2-2-award');
 const snapshot=structuredClone(s),codes=id=>id==='A'?'AAA':'BBB';
 const {script,settlements,claims}=await migrateTerritories(s,codes,async()=>topology);
 assert.deepEqual(s,snapshot,'the input script has not been hydrated in place');
 assert.deepEqual({settlements,claims},{settlements:3,claims:3});
 assert.deepEqual(script.transitions[0].settlement.claims[0].geometry,topology.paths(topology.boundary([0,2])));
 assert.deepEqual(script.transitions[0].settlement,script.transitions[1].settlement);
 assert.equal(script.transitions[2].settlement.geometryRef,undefined);
 assert.deepEqual(script.transitions[2].settlement.countryBorders,recorded.settlement.countryBorders);
 assert.deepEqual(script.settlement.claims[0].geometry,topology.paths(topology.boundary([5,6])));
 const shapes=script.settlement.sequence.shapes;
 const cut=Object.keys(shapes).find(key=>key.endsWith('-cut'));
 assert.deepEqual(shapes[cut],topology.atlas.seams['cut:0']);
 assert.deepEqual(shapes[cut.replace(/-cut$/,'-award')],topology.atlas.highlights['cut:0']);
 const legacy=structuredClone(s);
 await replayTerritories(legacy.transitions,legacy.settlement,codes,async()=>topology);
 assert.deepEqual(script.settlement.countryBorders,legacy.settlement.countryBorders);
 assert.deepEqual(Object.values(shapes),Object.values(legacy.settlement.sequence.shapes));
 const {code,assets}=formatBattleScriptWithAssets(script);
 assert.doesNotMatch(code,/adm-v1|AAA-[12]-|excludedRegions|parentRegion/);
 const loaded=parseBattleScript(code,{strict:true,assets,requireAssets:true});
 assert.equal(loaded.meta.inheritViewerDynamics,true);
 assert.deepEqual(loaded.settlement.claims,script.settlement.claims);
 await replayTerritories(loaded.transitions,loaded.settlement,codes,async()=>assert.fail('geometry playback queried the atlas'));
 assert.equal((await migrateTerritories(loaded,codes,()=>assert.fail('already migrated'))).settlements,0);
});

test('ARB-MIG-001 a migrated country split takes its two ownership polygons from the replay',async()=>{
 const topology=grid(3,1,{'country:AAA':[0,1],'country:BBB':[2],'AAA-1-1':[1]});
 const script=parseBattleScript('battle A vs B duration=10');
 script.transitions=[{id:'split',time:2,duration:2,kind:'split',country:'A',fromSide:'red',toSide:'red',
  split:{id:'C',name:'C',parentCountry:'A',side:'red',regions:['AAA-1-1']},
  settlement:{time:2,pair:['A','C'],topology:'adm-v1',affectedIds:['A','C'],claims:[]}}];
 const {script:result}=await migrateTerritories(script,id=>id==='A'?'AAA':'BBB',async()=>topology);
 const [split]=result.transitions;
 assert.equal(split.split.regions,undefined);
 assert.deepEqual({...split.settlement.countryBorders},{A:topology.paths(topology.boundary([0])),C:topology.paths(topology.boundary([1]))});
});
