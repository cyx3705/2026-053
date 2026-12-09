import type {HostMap} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/host-map.js';
import type {FrameConfig,FrameTimings} from './index.js';

export interface VideoHost { readonly map:HostMap }

/** A mode owns and validates its payload. Version 1 describes this envelope. */
export interface VideoProject {
 modeId:string;
 schemaVersion:1;
 payload:unknown;
}

/** One browser rendering surface, shared by the encoder and the selected mode. */
export interface VideoRenderAPI {
 frameTimings?:FrameTimings;
 introDuration?:number;
 outroDuration?:number;
 loadVideoProject(project:VideoProject,config:FrameConfig):Promise<void>;
 renderAt(time:number,config:FrameConfig,nextTime?:number,reuseConfig?:boolean):Promise<void>;
 renderIntroAt?(time:number,config:FrameConfig,gazeOnly?:boolean):Promise<void>;
 renderOutroAt?(time:number,config:FrameConfig,endTime?:number):Promise<void>;
 advanceFrames?(start:number,begin:number,end:number,fps:number,config:FrameConfig):Promise<void>;
 captureExportCheckpoint?(url:string):Promise<void>;
 restoreExportCheckpoint?(url:string):Promise<void>;
 dispose():void;
}
