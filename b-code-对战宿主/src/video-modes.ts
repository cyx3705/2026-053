import {legacyModeId,registeredModes} from './registered-video-modes.js';
import {readFile} from 'node:fs/promises';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import {isVideoFileInput,resolveInputPath} from './video-input-path.js';
import type {ExportConfig} from '../contracts/index.js';
import {ROOT} from './paths.js';

/** Legacy jobs carry an inline script, a local path, or no script for the bundled demo. */
export function selectVideoMode(config:Pick<ExportConfig,'project'|'script'>,modes=registeredModes){
 if(config.project!==undefined&&config.script!==undefined)throw Error('Specify either project or script');
 let input:unknown=config.project!==undefined?config.project:config.script;
 if(typeof input==='string'&&input.trimStart().startsWith('{'))input=JSON.parse(input.trimStart());
 const envelope=input!==null&&typeof input==='object'&&('modeId' in input||'schemaVersion' in input)?input:undefined;
 if(config.project!==undefined&&!envelope)throw Error('Invalid video project');
 if(envelope&&(!('modeId' in envelope)||!('schemaVersion' in envelope)||envelope.schemaVersion!==1||!('payload' in envelope)))throw Error('Unsupported or incomplete video project');
 const id=envelope&&'modeId' in envelope?envelope.modeId:legacyModeId;
 const mode=typeof id==='string'?modes.get(id):undefined;
 if(!mode)throw Error('Unknown video mode: '+String(id));
 return {mode,payload:envelope&&'payload' in envelope?envelope.payload:input};
}

/** Identify the mode from the contents before passing a file to its script parser. */
export async function resolveVideoInput(config:Pick<ExportConfig,'project'|'script'>,base=ROOT){
 if(config.project!==undefined&&config.script!==undefined)throw Error('Specify either project or script');
 const explicit=config.project!==undefined,value=explicit?config.project:config.script;
 if(!isVideoFileInput(value))return {...selectVideoMode(config),sourceFile:undefined};
 const sourceFile=resolveInputPath(value,base);
 const source=await readFile(sourceFile,'utf8');
 const selected=selectVideoMode(explicit?{project:source}:{script:source});
 return {...selected,sourceFile};
}

/** Make CLI config references portable before sending them to the local host. */
export function anchorVideoInput(config:Pick<ExportConfig,'project'|'script'>,directory:string){
 if(config.project!==undefined&&config.script!==undefined)throw Error('Specify either project or script');
 const key=config.project!==undefined?'project':'script';
 const value=config[key];
 if(isVideoFileInput(value))return {[key]:resolveInputPath(value,directory)};
 if(key==='project'||(typeof value==='object'&&value!==null&&('modeId' in value||'schemaVersion' in value))||
    (typeof value==='string'&&value.trimStart().startsWith('{'))){
  const {mode,payload}=selectVideoMode(config);
  return {project:{modeId:mode.id,schemaVersion:1,payload:mode.resolvePayloadPaths?.(payload,directory)??payload}};
 }
 return config.script===undefined?{}:{script:config.script};
}

export function stagedPayloadPath(folder:string,file:string){
 const path=resolve(folder,file),rel=relative(folder,path);
 if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)||isAbsolute(file))throw Error('Invalid staged video payload path');
 return path;
}

/** Old exports without the mode record are restored by their original director. */
export async function readStagedProject(exportsRoot:string,folder:string){
 if(!folder||folder.startsWith('.')||/[\\/:]/.test(folder))throw Error('folder 需要导出目录全名');
 const directory=resolve(exportsRoot,folder);
 let report;
 try{report=JSON.parse(await readFile(resolve(directory,'render-report.json'),'utf8'));}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}
 if(!Object.hasOwn(report,'payloadFile'))return undefined;
 const project={modeId:report.modeId,schemaVersion:report.schemaVersion,payload:null as unknown};
 selectVideoMode({project});
 if(report.payloadFile!==null)project.payload=JSON.parse(await readFile(stagedPayloadPath(directory,report.payloadFile),'utf8'));
 return project;
}
