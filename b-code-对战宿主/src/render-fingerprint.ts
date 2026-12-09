import {createHash} from 'node:crypto';
import {createReadStream,existsSync} from 'node:fs';
import {readFile,stat} from 'node:fs/promises';
import {join,relative,resolve,sep} from 'node:path';
import {regionDirectory} from '../../../2026-052-NomosCore/b-code-底座服务/src/country-render-cache.js';
import {isTrafficRevision} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/traffic-field.js';

export async function hashFile(path:string,signal?:AbortSignal){
 const digest=createHash('sha256');
 for await(const part of createReadStream(path,{signal,highWaterMark:1024*1024}))digest.update(part);
 return digest.digest('hex');
}

// Reuse verified immutable inputs across jobs. Segment checks always read the bytes.
const known=new Map<string,{stamp:string;digest:string}>();
async function stamp(path:string){
 const info=await stat(path,{bigint:true});
 return [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':');
}
export async function hashRenderInput(path:string,signal:AbortSignal){
 signal.throwIfAborted();
 const before=await stamp(path),hit=known.get(path);
 if(hit?.stamp===before)return hit.digest;
 const digest=await hashFile(path,signal);
 if(await stamp(path)!==before)throw Error('Render input changed while fingerprinting: '+path);
 known.set(path,{stamp:before,digest});
 if(known.size>256)known.delete(known.keys().next().value!);
 return digest;
}

export async function renderBundleFiles(web:string,entries:string[],viewerEntry?:string){
 const manifest=JSON.parse(await readFile(join(web,'render-bundles.json'),'utf8')) as Record<string,string[]>;
 if(!Object.hasOwn(manifest,'main.js'))throw Error('Missing main.js in render bundle manifest');
 if(viewerEntry&&!Object.hasOwn(manifest,viewerEntry))throw Error('Missing '+viewerEntry+' in render bundle manifest');
 const files=new Set(entries);
 for(const entry of entries){
  const name=relative(web,entry).split(sep).join('/');
  const chunks=manifest[name];
  if(!chunks)continue;
  if(!Array.isArray(chunks)||chunks.some(path=>!/^chunks\/[\w.-]+\.js$/.test(path)))throw Error('Invalid render bundle manifest for '+name);
  for(const chunk of chunks)files.add(join(web,chunk));
 }
 return files;
}

export function renderIdentity(modeId:string,source:string,content:unknown,settings:object){
 const digest=createHash('sha256');
 let chunk='';
 function append(part:string){
  chunk+=part;
  if(chunk.length>=65536){digest.update(chunk);chunk='';}
 }
 // Stable JSON key order across file/object inputs. A large settlement never
 // needs a second full-size Unicode string merely to identify the render.
 function visit(value:unknown){
  if(Array.isArray(value)){
   if(value.length<=4&&value.every(n=>typeof n==='number')){append(JSON.stringify(value));return;}
   append('[');
   for(let i=0;i<value.length;i++){if(i)append(',');visit(value[i]);}
   append(']');
  }else if(value&&typeof value==='object'){
   const record=value as Record<string,unknown>;
   append('{');let separator='';
   for(const key of Object.keys(record).sort()){
    if(record[key]===undefined)continue;
    append(separator+JSON.stringify(key)+':');visit(record[key]);separator=',';
   }
   append('}');
  }else append(JSON.stringify(value)??'null');
 }
 visit([modeId,1,source,settings,content]);return digest.update(chunk).digest('hex');
}

/** Compact source revisions plus file identities for the packs actually selected by the GIS runtime. */
export async function mapDataFingerprint(data:string,signal:AbortSignal,trafficRevision?:string){
 const parts:string[]=[],packs=new Set<string>();
 const area=regionDirectory(data,'fields');
 const sourceName=(file:string)=>relative(data,file).split(sep).join('/');
 const catalog=async(file:string)=>{
  const exists=existsSync(file);
  parts.push(sourceName(file)+':'+(exists?await hashRenderInput(file,signal):'missing'));
  return exists;
 };
 for(const file of ['region-field.json','region-perimeters.json']){
  const path=join(area,file);
  if(await catalog(path)){
   const {segments}=JSON.parse(await readFile(path,'utf8'));
   if(typeof segments!=='string')throw Error('Missing segment source in '+file);
   packs.add(resolve(area,segments));
  }
 }
 packs.add(join(area,'coast-owners.bin'));
 const history=join(area,'history-regions.json');
 if(await catalog(history)){
  const {binFile}=JSON.parse(await readFile(history,'utf8'));
  packs.add(join(area,typeof binFile==='string'?binFile:'history-regions.bin'));
 }
 for(const field of ['高度场','景观场','经济场','水系场']){
  const dir=join(data,field),root=existsSync(join(dir,'field.json'))?dir:join(dir,'fields');
  await catalog(join(root,'field.json'));packs.add(join(root,'tiles.bin'));
 }
 const height=join(data,'高度场'),shared=join(data,'共享显示'),display=existsSync(join(shared,'display.json'))?shared:height;
 const flat=existsSync(join(display,'display.json')),dir=flat?display:join(display,'tiles');
 const index=join(dir,flat?'display.json':'index.json');
 if(await catalog(index)){
  const revision=JSON.parse(await readFile(index,'utf8')).revision;
  const selected=!flat&&!existsSync(join(dir,'overview.bin'))&&typeof revision==='string'&&/^[0-9a-f]{24}$/.test(revision)?join(dir,revision):dir;
  packs.add(join(selected,'overview.bin'));packs.add(join(selected,flat?'display.bin':'tiles.bin'));
  packs.add(join(display===shared?join(data,'水系场'):selected,'rivers.bin'));
 }
 for(const name of ['城市场/global-cities.json','城市场/europe-cities.json','城市场/history-cities.json','水系场/water-lines.json','水系场/water-field.json',
  '高度场/global-divides.json'])await catalog(join(data,name));
 const roads=join(data,'交通场'),latest=join(roads,'latest.json');
 const revisions=new Set<string>();
 if(await catalog(latest)){
  const {revision}=JSON.parse(await readFile(latest,'utf8'));
  if(isTrafficRevision(revision))revisions.add(revision);
 }
 if(isTrafficRevision(trafficRevision))revisions.add(trafficRevision);
 for(const revision of revisions){
  await catalog(join(roads,'transport-'+revision+'.json'));
  packs.add(join(roads,'transport-'+revision+'.bin'));
 }
 for(const name of ['城市场/minor-cities.bin','城市场/history-cities.bin','水系场/water-coast.bin','水系场/water-lines.bin','水系场/water-ranks.bin',
  '水系场/water-lakes.bin','水系场/water-lake-ranks.bin','水系场/water-tiles.bin','高度场/global-divides.bin'])packs.add(join(data,name));
 for(const file of packs){
  signal.throwIfAborted();
  try{parts.push(sourceName(file)+':'+await stamp(file));}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;parts.push(sourceName(file)+':missing');}
 }
 return createHash('sha256').update(parts.sort().join('\n')).digest('hex');
}
