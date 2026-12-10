import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,readdir,readFile} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';
import {RUNTIME} from './paths.js';
import {exportVideo} from './export.js';
import {selectVideoMode} from './video-modes.js';
import {generateExportCover,publishBilibiliVideo,type ExportCoverResult} from './bilibili.js';
import type {BilibiliPublishConfig,ExportConfig,TaskInfo,TaskKind} from '../contracts/index.js';
export class Tasks{
 private entries=new Map<string,{info:TaskInfo;controller:AbortController}>();
 constructor(private url:string){}
 async restore(){await mkdir(resolve(RUNTIME,'tasks'),{recursive:true});for(const file of await readdir(resolve(RUNTIME,'tasks'))){if(!file.endsWith('.json'))continue;try{const info=JSON.parse(await readFile(resolve(RUNTIME,'tasks',file),'utf8')) as TaskInfo;if(info.state==='running'||info.state==='queued'){info.state='failed';info.message='Previous host interrupted; resume with identical export settings';}this.entries.set(info.id,{info,controller:new AbortController()});await this.save(info);}catch{}}}
 list(){return [...this.entries.values()].map(x=>x.info);}
 get(id:string){return this.entries.get(id)?.info;}
 async wait(id:string,waitMs=0):Promise<TaskInfo|undefined>{
  const deadline=Date.now()+Math.max(0,waitMs);
  for(;;){
   const cur=this.get(id);
   if(!cur||cur.state!=='running'||Date.now()>=deadline)return cur;
   await new Promise(r=>setTimeout(r,250));
  }
 }
 private save(info:TaskInfo){return writeFile(resolve(RUNTIME,'tasks',info.id+'.json'),JSON.stringify(info,null,2));}
 create(kind:TaskKind,config:ExportConfig|BilibiliPublishConfig){
  if(kind==='export'){
   if(!config||typeof config!=='object'||Array.isArray(config))throw Error('Invalid export configuration');
   const input=config as ExportConfig;
   if(input.project!==undefined&&input.script!==undefined||typeof input.project==='object'||typeof input.script==='object')selectVideoMode(input);
  }
  if(this.list().some(t=>t.kind===kind&&t.state==='running'))throw Error(kind+' task already running');
  const info:TaskInfo={id:randomUUID(),kind,state:'running',progress:0,message:'Starting',created:new Date().toISOString()},controller=new AbortController();this.entries.set(info.id,{info,controller});
  void this.run(info,controller,config);return info;
 }
 private async run(info:TaskInfo,controller:AbortController,config:ExportConfig|BilibiliPublishConfig){
  try{await this.save(info);const progress=(n:number,message:string)=>{info.progress=n;info.message=message;};
   if(info.kind==='export'){
    const expCfg=config as ExportConfig&{generateCover?:boolean;coverMode?:'auto'|'first-frame'};
    const coverMode=expCfg.coverMode||'auto';
    let prepared:ExportCoverResult|undefined;
    info.output=await exportVideo(this.url,expCfg,controller.signal,progress,expCfg.generateCover===false?undefined:async(video,page,coverPath,coverPath4x3)=>{
     if(coverPath){info.result={videoPath:video,coverPath,coverPath4x3,coverMode:prepared?.modeUsed,coverTime:prepared?.coverTime};return;}
     progress(0.99,'正在生成视频封面…');
     try{
      const cover=await generateExportCover({videoPath:video,folder:basename(dirname(video)),mode:coverMode,hostUrl:this.url},controller.signal,page);
      info.result={videoPath:video,coverPath:cover.coverPath,coverPath4x3:cover.coverPath4x3,coverMode:cover.modeUsed,coverTime:cover.coverTime};
     }catch{controller.signal.throwIfAborted();}
    },expCfg.generateCover===false?undefined:async(firstClip,folder,outputPath,page)=>{
     prepared=await generateExportCover({videoPath:firstClip,folder:basename(folder),outputPath,mode:coverMode,hostUrl:this.url},controller.signal,page);
     return prepared;
    });
   }else if(info.kind==='bilibili'){
    const res=await publishBilibiliVideo(config as BilibiliPublishConfig,controller.signal,progress);
    info.result=res;
    info.output=res.receiptPath||res.url;
   }else throw Error('Unsupported task kind');
   info.state='completed';info.progress=1;info.message=info.kind==='bilibili'?(info.result as {mode?:string})?.mode==='draft'?'B站草稿保存完成':'B站投稿提交完成':'Completed';
  }catch(e){info.state=controller.signal.aborted?'cancelled':'failed';info.message=(e as Error).message;}finally{await this.save(info);}
 }
 cancel(id:string){const t=this.entries.get(id);if(!t)throw Error('Unknown task');t.controller.abort();return t.info;}
 close(){for(const t of this.entries.values())if(t.info.state==='running')t.controller.abort();}
}
