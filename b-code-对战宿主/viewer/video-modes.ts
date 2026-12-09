import type {VideoHost,VideoRenderAPI} from '../contracts/video-mode.js';

type MountViewer=(host:VideoHost)=>Promise<VideoRenderAPI>;

/** One timeline per page. Parallel load requests share the same mount and map client. */
export function createViewerModeRegistry(modes:Readonly<Record<string,MountViewer>>,host:VideoHost){
 let current:{id:string;ready:Promise<VideoRenderAPI>}|undefined;
 return {
  open(id:string):Promise<VideoRenderAPI>{
   if(!Object.hasOwn(modes,id))return Promise.reject(Error('未知视频模式：'+id));
   if(current){
    if(current.id!==id)return Promise.reject(Error('此录制页面已载入模式：'+current.id));
    return current.ready;
   }
   const ready=Promise.resolve().then(()=>modes[id](host)).catch(error=>{
    current=undefined;
    throw error;
   });
   current={id,ready};
   return ready;
  }
 };
}
