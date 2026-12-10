import {existsSync} from 'node:fs';
import {open,readFile,readdir,stat} from 'node:fs/promises';
import {basename,extname,join} from 'node:path';
import type {ExportConfig,RenderMusicSegment} from '../contracts/index.js';

export function coverPathFor4x3(widePath:string){
 const extension=extname(widePath);
 return widePath.slice(0,widePath.length-extension.length)+'-4x3'+extension;
}

export function exportMediaPaths(directory:string){
 const title=basename(directory);
 const videoPath=join(directory,title+'.mp4');
 const coverPath=join(directory,title+'.jpg');
 return {title,videoPath,coverPath};
}

/** Find the media already on disk, including exports made before unified naming. */
export function findExportMedia(directory:string){
 const paths=exportMediaPaths(directory);
 const stored=(current:string,previousName:string)=>{
  const previous=join(directory,previousName);
  return existsSync(current)||!existsSync(previous)?current:previous;
 };
 return {...paths,videoPath:stored(paths.videoPath,'combined.mp4'),coverPath:stored(paths.coverPath,'cover.jpg')};
}

function missing(error:NodeJS.ErrnoException){
 return error.code==='ENOENT'||error.code==='ENOTDIR';
}

async function statIfPresent(path:string){
 return stat(path).catch(error=>{if(!missing(error))throw error;});
}

async function readOptionalJson<T>(path:string):Promise<T|undefined>{
 try{return JSON.parse(await readFile(path,'utf8'));}catch{return undefined;}
}

type SavedSettings=Pick<ExportConfig,'start'|'duration'|'width'|'height'|'fps'|'skipIntro'|'view'>&{generateCover?:boolean;coverMode?:'auto'|'first-frame'};
interface ExportReport {title?:string;config:SavedSettings;format?:Pick<SavedSettings,'start'|'duration'|'width'|'height'|'fps'|'view'>;streams?:{videoCodec:string;audioCodec:string|null};music?:RenderMusicSegment[];completedFrames?:number;timing?:{wallMs?:number;workers?:number}}
interface ScriptMeta {title?:string;duration?:number;resolution?:number[];fps?:number}

export async function readExportTitle(directory:string){
 const report=await readOptionalJson<ExportReport>(join(directory,'render-report.json'));
 return typeof report?.title==='string'?report.title:undefined;
}

export async function previousExportSettings(root:string,folder:string):Promise<SavedSettings>{
 if(!folder||folder.startsWith('.')||/[\\/:]/.test(folder))throw Error('请提供导出目录名 folder，可用 nomos_list_exports 查找');
 const report=await readOptionalJson<ExportReport>(join(root,folder,'render-report.json'));
 if(!report?.config)throw Error('该目录没有可复用的 render-report.json，请明确指定导出参数');
 const {start,duration,width,height,fps,skipIntro,view,generateCover,coverMode}={...report.config,...report.format};
 return {start,duration,width,height,fps,skipIntro,view,generateCover,coverMode};
}

function renderSummary(report:ExportReport,meta?:ScriptMeta){
 const format=report.format??report.config;
 const fps=format.fps??meta?.fps;
 return {start:format.start??0,duration:format.duration??meta?.duration,width:format.width??meta?.resolution?.[0],height:format.height??meta?.resolution?.[1],
  fps,frames:report.completedFrames,videoSeconds:fps&&report.completedFrames?report.completedFrames/fps:undefined,
  ...report.streams,workers:report.timing?.workers,wallSeconds:report.timing?.wallMs===undefined?undefined:report.timing.wallMs/1000};
}

export async function readRenderSummary(dir:string){
 const report=await readOptionalJson<ExportReport>(join(dir,'render-report.json'));
 if(!report?.config)return;
 const meta=report.format?undefined:await readScriptMeta(join(dir,'compiled-script.json'));
 return {...renderSummary(report,meta),...(report.music?{music:report.music}:{})};
}

// Generated scripts put metadata before the potentially multi-megabyte order and geometry arrays.
async function readScriptMeta(path:string):Promise<ScriptMeta|undefined>{
 const file=await open(path,'r').catch(error=>{if(!missing(error))throw error;});
 if(!file)return;
 try{
  const buffer=Buffer.alloc(8192);
  const {bytesRead}=await file.read(buffer,0,buffer.length,0);
  const prefix=buffer.toString('utf8',0,bytesRead);
  const end=prefix.search(/,\s*"initialDynamics"\s*:/);
  if(end>=0){
   try{
    const meta=JSON.parse(prefix.slice(0,end)+'}').meta;
    if(meta)return meta;
   }catch{/* Other layouts use the full file below. */}
  }
  if(bytesRead<buffer.length)return JSON.parse(prefix).meta;
  return (await readOptionalJson<{meta?:ScriptMeta}>(path))?.meta;
 }catch{return undefined;}finally{await file.close();}
}

async function mapDirectories<T,R>(items:T[],read:(item:T)=>Promise<R>){
 const results:R[]=[];
 for(let i=0;i<items.length;i+=16)results.push(...await Promise.all(items.slice(i,i+16).map(read)));
 return results;
}

export async function listExportDirectory(root:string,completedOnly:boolean,filter=''){
 const entries=await readdir(root,{withFileTypes:true}).catch(error=>{if(missing(error))return [];throw error;});
 const needle=filter.toLowerCase();
 const folders=entries.filter(e=>e.isDirectory()&&e.name.toLowerCase().includes(needle)).map(e=>e.name);
 const results=await mapDirectories(folders,async folder=>{
  const dir=join(root,folder);
  const video=await statIfPresent(findExportMedia(dir).videoPath);
  if(completedOnly&&!video)return null;
  return {folder,mtime:(video??await statIfPresent(dir))?.mtimeMs??0};
 });
 return results.filter(row=>row!==null).sort((a,b)=>b.mtime-a.mtime||b.folder.localeCompare(a.folder,undefined,{numeric:true})).map(row=>row.folder);
}

export function readExportPage(root:string,folders:string[],verbose=true){
 return mapDirectories(folders,async folder=>{
  const dir=join(root,folder),{videoPath:mp4,coverPath}=findExportMedia(dir);
  const coverPath4x3=coverPathFor4x3(coverPath);
  const [video,cover,cover4x3,meta,report,receipt]=await Promise.all([
   statIfPresent(mp4),statIfPresent(coverPath),verbose&&statIfPresent(coverPath4x3),
   readScriptMeta(join(dir,'compiled-script.json')),verbose?readOptionalJson<ExportReport>(join(dir,'render-report.json')):undefined,
   readOptionalJson<{bvid?:string}>(join(dir,'bilibili-publish.json'))
  ]);
  return {folder,title:report?.title??meta?.title??folder,dur:meta?.duration||undefined,...(report&&report.config?{render:renderSummary(report,meta)}:{}),hasMp4:Boolean(video),...(verbose?{mp4:video?mp4:undefined}:{}),cover:Boolean(cover),
   ...(cover4x3?{coverPath4x3}:{}),...(receipt?.bvid?{bvid:receipt.bvid}:{})};
 });
}
