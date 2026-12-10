import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {listExportDirectory,previousExportSettings,readExportPage,readRenderSummary} from '../src/export-directory.ts';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

test('MCP-005: export directory orders by time, finds named videos and hydrates selected folders',async t=>{
 const root=await mkdtemp(join(tmpdir(),'nomos-export-directory-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const make=async name=>{const folder=join(root,name);await mkdir(folder);return folder;};
 const cover=await make('03-cover'),earlier=await make('02-earlier'),later=await make('02-later');
 const file=join(later,'02-later.mp4'),old=join(earlier,'combined.mp4');
 await Promise.all([writeFile(join(cover,'cover.jpg'),'cover'),writeFile(file,'video'),writeFile(old,'video'),
  writeFile(join(later,'compiled-script.json'),JSON.stringify({version:1,meta:{duration:15}}))]);
 await Promise.all([utimes(file,200,200),utimes(old,100,100)]);
 const folders=await listExportDirectory(root,false);
 assert.deepEqual(folders,['03-cover','02-later','02-earlier']);
 assert.deepEqual(await listExportDirectory(root,true),['02-later','02-earlier']);
 assert.deepEqual(await readExportPage(root,folders.slice(1,2)),[{folder:'02-later',title:'02-later',dur:15,hasMp4:true,mp4:file,cover:false}]);
 assert.deepEqual(await readExportPage(root,folders.slice(0,1)),[{folder:'03-cover',title:'03-cover',dur:undefined,hasMp4:false,mp4:undefined,cover:true}]);
 const coverPath4x3=join(cover,'cover-4x3.jpg');
 await writeFile(coverPath4x3,'4:3 cover');
 assert.equal((await readExportPage(root,['03-cover']))[0].coverPath4x3,coverPath4x3);
 assert.equal((await readExportPage(root,['03-cover'],false))[0].coverPath4x3,undefined);
 assert.deepEqual(await listExportDirectory(join(root,'missing'),true),[]);
});

test('partial exports retain their source duration, clip window and effective output settings',async t=>{
 const root=await mkdtemp(join(tmpdir(),'nomos-render-summary-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const folder='38-P2',dir=join(root,folder);
 await mkdir(dir);
 await writeFile(join(dir,'compiled-script.json'),JSON.stringify({version:1,meta:{duration:1032,fps:30,resolution:[2560,1440]},initialDynamics:{},payload:'x'.repeat(20000)}));
 await writeFile(join(dir,'render-report.json'),JSON.stringify({config:{start:612,duration:420,skipIntro:true,workers:9,output:'original',resume:true},completedFrames:12600,timing:{workers:3,wallMs:284959}}));
 assert.deepEqual(await listExportDirectory(root,false,'p2'),[folder]);
 const [entry]=await readExportPage(root,[folder]);
 assert.equal(entry.dur,1032);
 assert.deepEqual(await readExportPage(root,[folder],false),[{folder,title:folder,dur:1032,hasMp4:false,cover:false}]);
 assert.deepEqual(entry.render,{start:612,duration:420,width:2560,height:1440,fps:30,frames:12600,videoSeconds:420,workers:3,wallSeconds:284.959});
 assert.deepEqual(await readRenderSummary(dir),entry.render);
 const settings=await previousExportSettings(root,folder);
 assert.equal(settings.start,612);assert.equal(settings.duration,420);assert.equal(settings.skipIntro,true);
 assert.ok(!('output' in settings)&&!('resume' in settings)&&!('workers' in settings));
 const format={start:1,duration:12,width:1280,height:720,fps:24,view:{projection:'flat'}};
 const music=[{track:'test.mp3',videoStart:0,videoEnd:3,trackStart:12}];
 await writeFile(join(dir,'render-report.json'),JSON.stringify({config:{workers:9,generateCover:false},format,streams:{videoCodec:'h264',audioCodec:'aac'},music}));
 const rendered=await readRenderSummary(dir);
 assert.equal(rendered.audioCodec,'aac');assert.deepEqual(rendered.music,music);
 assert.ok(!('music' in (await readExportPage(root,[folder]))[0].render));
 const saved=await previousExportSettings(root,folder);
 assert.equal(saved.fps,24);assert.deepEqual(saved.view,format.view);assert.equal(saved.generateCover,false);
 await writeFile(join(dir,'compiled-script.json'),JSON.stringify({version:1,initialDynamics:{},payload:'x'.repeat(20000),meta:{duration:1032}}));
 assert.equal((await readExportPage(root,[folder]))[0].dur,1032);
 await assert.rejects(previousExportSettings(root,'../other'));
 await assert.rejects(previousExportSettings(root,'missing'));
});

test('bilibili auto description uses fixed text without battle situation nodes and defaults to 60fps',async()=>{
 const srcBase=new URL('../src/',import.meta.url);
 const compiled=await build({
  stdin:{resolveDir:fileURLToPath(srcBase),contents:`export {buildDefaults} from './bilibili.ts';`},
  bundle:true,platform:'node',format:'esm',packages:'external',write:false,
  define:{'import.meta.url':JSON.stringify(new URL('bilibili.ts',srcBase).href)},
  plugins:[{name:'playwright',setup(b){b.onResolve({filter:/^playwright$/},()=>({path:import.meta.resolve('playwright'),external:true}));}}]
 });
 const {buildDefaults}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
 const res=buildDefaults({
  version:1,
  meta:{pair:['Greece','Turkey'],names:['希腊','土耳其'],title:'希腊 VS 土耳其',seed:47,duration:180,fps:60,resolution:[2560,1440],includeIntro:true},
  initialDynamics:{fieldStrength:1,temperature:1},
  orders:[],dynamicsChanges:[],
  situations:[{id:'s1',time:1,title:'不该出现在简介',text:'详情'}],
  cameras:[]
 },'希腊 VS 土耳其','timeline');
 assert.match(res.description,/2K 60fps/);
 assert.equal(res.description.includes('战局节点'),false);
 assert.equal(res.description.includes('不该出现在简介'),false);
});
