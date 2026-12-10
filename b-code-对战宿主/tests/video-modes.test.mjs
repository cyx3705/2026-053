import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const entry=new URL('../src/video-modes.ts',import.meta.url);
const {outputFiles}=await build({entryPoints:[fileURLToPath(entry)],platform:'node',format:'esm',bundle:true,write:false,
 define:{'import.meta.url':JSON.stringify(entry.href)}});
const {selectVideoMode,resolveVideoInput,anchorVideoInput,readStagedProject}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

test('video project selection accepts battle scripts and registered modes and rejects unknown or ambiguous inputs',()=>{
 const timeline={id:'timeline',prepare:async()=>{throw Error('selection must not initialize a mode');}};
 const payload={years:[1200,1250]};
 const registry=new Map([[timeline.id,timeline]]);
 const project={modeId:'timeline',schemaVersion:1,payload};
 assert.equal(selectVideoMode({}).mode.id,'battle');
 assert.equal(selectVideoMode({script:'battle A vs B'}).payload,'battle A vs B');
 assert.equal(selectVideoMode({project},registry).payload,payload);
 assert.deepEqual(selectVideoMode({script:JSON.stringify(project)},registry),{mode:timeline,payload});
 assert.throws(()=>selectVideoMode({project}),/Unknown video mode/);
 assert.throws(()=>selectVideoMode({project,script:'other'}),/either/);
 assert.throws(()=>selectVideoMode({project:{...project,schemaVersion:4}},registry),/Unsupported/);
 assert.throws(()=>selectVideoMode({project:null}),/Invalid/);
});

test('project and script files resolve nested payloads and large sidecars relative to their source',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'nomos-video-source-'));
 t.after(()=>rm(dir,{force:true,recursive:true}));
 const scripts=join(dir,'scripts');await mkdir(scripts);
 const file=join(scripts,'scene.nomos');
 const settlement={time:1,pair:['Austria','Hungary'],claims:[],geometryRef:'legacy'};
 const source='battle Austria vs Hungary duration=5 fps=24 title=Cup\nsettlement '+JSON.stringify(settlement);
 const ring=[[0,0],[1,0],[1,1],[0,0]],borders=[[[ring]],[]];
 await writeFile(file,source);
 const project={modeId:'battle',schemaVersion:1,payload:'scripts/scene.nomos'};
 const projectFile=join(dir,'project.json');await writeFile(projectFile,'\ufeff'+JSON.stringify(project));
 const prepare=async config=>{
  const {mode,payload,sourceFile}=await resolveVideoInput(config,dir);
  return mode.prepare(payload,null,undefined,sourceFile);
 };
 await assert.rejects(prepare({project:'project.json'}),/Missing settlement geometry asset/);
 await writeFile(file+'.assets.json',JSON.stringify({version:1,blobs:{legacy:{borders}}}));
 const prepared=await prepare({project:'project.json'});
 assert.deepEqual(prepared.identity.settlement.borders,borders);
 assert.deepEqual((await prepare({script:'scripts/scene.nomos'})).identity,prepared.identity);
 assert.deepEqual((await prepare({script:'project.json'})).identity,prepared.identity);
 assert.deepEqual((await prepare(anchorVideoInput({project},dir))).identity,prepared.identity);
 await writeFile(projectFile,JSON.stringify({...project,modeId:'missing'}));
 await assert.rejects(prepare({script:'project.json'}),/Unknown video mode/);
 await writeFile(projectFile,JSON.stringify(project));
 assert.deepEqual((await prepare({project:'project.json'})).identity,prepared.identity);
});

test('staged projects restore their selected payload within the export folder',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'nomos-video-staged-'));
 t.after(()=>rm(dir,{force:true,recursive:true}));
 const folder='1-test',output=join(dir,folder);
 await mkdir(output);
 await assert.rejects(readStagedProject(dir,folder),{code:'ENOENT'});
 const report=join(output,'render-report.json'),payload={meta:{title:'staged'}};
 const record={modeId:'battle',schemaVersion:1,payloadFile:'compiled-script.json'};
 await writeFile(report,JSON.stringify(record));await writeFile(join(output,record.payloadFile),JSON.stringify(payload));
 assert.deepEqual(await readStagedProject(dir,folder),{modeId:'battle',schemaVersion:1,payload});
 await writeFile(report,JSON.stringify({...record,payloadFile:'../project.json'}));
 await assert.rejects(readStagedProject(dir,folder),/Invalid staged/);
 await assert.rejects(readStagedProject(dir,'../outside'),/folder/);
 await writeFile(report,JSON.stringify({...record,modeId:'missing'}));
 await assert.rejects(readStagedProject(dir,folder),/Unknown video mode/);
});

test('battle mode stages one shared browser payload for both battle scripts and explicit video projects',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'nomos-video-mode-'));
 t.after(()=>rm(dir,{force:true,recursive:true}));
 await assert.rejects(selectVideoMode({}).mode.prepare(undefined,null,{}),/须提供对战剧本/);
 const source='battle Austria vs Hungary duration=5 intro=0 fps=24 title=Cup\n@0 situation text=Opening';
 const {mode,payload}=selectVideoMode({script:source});
 const clip=await mode.prepare(payload,null);
 assert.equal(clip.title,'Cup');assert.equal(clip.duration,5);assert.equal(clip.fps,24);
 assert.equal(clip.includeIntro,false);
 assert.equal(clip.needsReplay({width:1280,height:720}),true);
 assert.equal(clip.needsReplay({width:1280,height:720,camera:{x:0,y:0,scale:1}}),false);
 const file=await clip.stage(dir);
 assert.equal(file,'compiled-script.json');
 const stored=JSON.parse(await readFile(join(dir,file),'utf8'));
 assert.match(await readFile(join(dir,'compiled-script.nomos'),'utf8'),/Austria/);
 const explicit=selectVideoMode({project:{modeId:'battle',schemaVersion:1,payload:stored}});
 const roundTrip=await explicit.mode.prepare(explicit.payload,null);
 assert.deepEqual(roundTrip.identity,clip.identity);
});
