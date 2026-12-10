import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

async function source(name){
 const entry=new URL('../src/'+name+'.ts',import.meta.url);
 const {outputFiles}=await build({entryPoints:[fileURLToPath(entry)],platform:'node',format:'esm',bundle:true,
  write:false,define:{'import.meta.url':JSON.stringify(entry.href)}});
 return import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
}
const {mapDataFingerprint,renderIdentity,renderBundleFiles,hashRenderInput}=await source('render-fingerprint');
const {allocateExportFolder}=await source('export-folder');
async function temp(t){
 const dir=await mkdtemp(join(tmpdir(),'nomos-fingerprint-'));
 t.after(()=>rm(dir,{force:true,recursive:true}));
 return dir;
}
test('map revision tracks catalog-selected packs, rasters and pinned transport without walking the dataset',async t=>{
 const dir=await temp(t),signal=new AbortController().signal;
 const region=join(dir,'区域场'),display=join(dir,'共享显示'),roads=join(dir,'交通场');
 await Promise.all([region,display,roads].map(folder=>mkdir(folder)));
 await writeFile(join(region,'region-field.json'),JSON.stringify({segments:'selected.bin'}));
 await writeFile(join(region,'selected.bin'),'coordinate-data');
 await writeFile(join(region,'history-regions.json'),JSON.stringify({binFile:'history-regions-active.bin'}));
 await writeFile(join(region,'history-regions-active.bin'),'time-indexed geometry');
 await writeFile(join(display,'display.json'),JSON.stringify({revision:'rev-a'}));
 await writeFile(join(display,'display.bin'),'display-a');
 const pinned='1'.repeat(64),key=()=>mapDataFingerprint(dir,signal,pinned);
 let previous=await key();
 await writeFile(join(region,'archived.bin'),'unused data');
 await writeFile(join(region,'borders.json'),'offline source');
 assert.equal(await key(),previous);
 for(const [file,contents] of [
  [join(region,'selected.bin'),'different coordinates'],
  [join(region,'history-regions-active.bin'),'different historical geometry'],
  [join(region,'history-regions.json'),JSON.stringify({binFile:'history-regions-active.bin',maxYear:2000})],
  [join(display,'display.bin'),'next display'],
  [join(display,'display.json'),JSON.stringify({revision:'rev-b'})],
  [join(roads,'transport-'+pinned+'.bin'),'pinned roads'],
  [join(region,'region-field.json'),JSON.stringify({segments:'rebuilt.bin'})]
 ]){
  await writeFile(file,contents);const next=await key();assert.notEqual(next,previous);previous=next;
 }
});

test('render identity includes the selected reachable bundles and ignores JSON setting order',async t=>{
 const dir=await temp(t),signal=new AbortController().signal;
 await writeFile(join(dir,'render-bundles.json'),JSON.stringify({
  'main.js':['chunks/shared.js'],'battle-viewer.js':['chunks/shared.js','chunks/battle.js'],'other.js':['chunks/other.js']
 }));
 const main=join(dir,'main.js'),battle=join(dir,'battle-viewer.js');
 const files=await renderBundleFiles(dir,[main,battle],'battle-viewer.js');
 assert.deepEqual(files,new Set([main,battle,join(dir,'chunks/shared.js'),join(dir,'chunks/battle.js')]));
 await assert.rejects(renderBundleFiles(dir,[main],'absent.js'),/Missing/);
 await writeFile(main,'one');const first=await hashRenderInput(main,signal);
 await writeFile(main,'changed');const next=await hashRenderInput(main,signal);assert.notEqual(first,next);
 assert.equal(renderIdentity('battle',first,{foo:1},{view:{a:1,b:2},width:16}),
  renderIdentity('battle',first,{foo:1},{width:16,view:{b:2,a:1}}));
 assert.notEqual(renderIdentity('battle',first,{},{}),renderIdentity('battle',next,{},{}));
});

test('concurrent outputs allocate independent directories and resumes require an unambiguous folder',async t=>{
 const dir=await temp(t);
 const attempts=await Promise.all(Array.from({length:3},()=>allocateExportFolder('same',false,'test',dir)));
 assert.equal(new Set(attempts.map(result=>result.folderName)).size,3);
 assert.deepEqual(new Set(attempts.map(result=>result.folderName)),new Set(['same','same (2)','same (3)']));
 await assert.rejects(allocateExportFolder('missing',true,'test',dir),/找不到续导目录/);
 assert.deepEqual(await allocateExportFolder(attempts[0].folderName,true,'test',dir),attempts[0]);
 const fallback=await allocateExportFolder('...',false,'../../outside',dir);
 assert.equal(relative(dir,fallback.folder),fallback.folderName);assert.doesNotMatch(fallback.folderName,/[\\/]/);
});
