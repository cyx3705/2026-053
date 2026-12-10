import type {VideoHost} from '../contracts/video-mode.js';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {Page} from 'playwright';
import type {FrameConfig,RenderMusicSegment,ViewSettings} from '../contracts/index.js';

/** Private integration between the host's export scheduler and a registered mode. */
export interface ExportLaneService {
 configure(params:URLSearchParams,channelUrl:string):void;
 dispatch(path:string,request:IncomingMessage,response:ServerResponse):boolean;
 isError(text:string):boolean;
 finish?(page:Page):Promise<{key:string;metadata:Record<string,unknown>;page:Record<string,unknown>}>;
 close():void;
}
export interface PreparedVideo {
 title:string;
 duration:number;
 fps:number;
 resolution:readonly [number,number];
 includeIntro:boolean;
 includeOutro?:boolean;
 persistedView?:ViewSettings;
 view?:ViewSettings;
 identity:unknown;
 /** Write the browser-readable payload once for all lanes. Null selects a bundled scene. */
 stage(folder:string,title:string):Promise<string|null>;
 needsReplay?(frame:FrameConfig):boolean;
 openLane?(url:string):ExportLaneService;
 fingerprint:{files:string[];directories?:string[];viewerEntry?:string;backend?:string;trafficRevision?:string};
 soundtrack?(output:string,times:{totalVideoDuration:number;startOffset:number;introDuration:number},signal:AbortSignal):Promise<RenderMusicSegment[]>;
}
export interface VideoHostMode {
 id:string;
 resolvePayloadPaths?(payload:unknown,directory:string):unknown;
 prepare(payload:unknown,settings:Record<string,unknown>|null,host:VideoHost,sourceFile?:string):Promise<PreparedVideo>;
}
