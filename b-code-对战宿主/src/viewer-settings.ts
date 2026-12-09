import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {RUNTIME} from './paths.js';

const path=join(RUNTIME,'viewer-settings.json');
let pending:Promise<unknown>=Promise.resolve();

export async function readViewerSettings():Promise<Record<string,unknown>>{
 try{return JSON.parse(await readFile(path,'utf8'));}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return {};throw error;}
}

export function updateViewerSettings(patch:Record<string,unknown>,defaults=false){
 const write=pending.catch(()=>{}).then(async()=>{
  const saved=await readViewerSettings();
  const updated=defaults?{...patch,...saved}:{...saved,...patch};
  await mkdir(RUNTIME,{recursive:true});
  await writeFile(`${path}.${process.pid}.tmp`,JSON.stringify(updated,null,2),'utf8');
  await rename(`${path}.${process.pid}.tmp`,path);
  return updated;
 });
 pending=write;
 return write;
}
