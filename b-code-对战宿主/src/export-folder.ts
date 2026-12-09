import {mkdir,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {EXPORTS} from './paths.js';

function sanitizeFolderLabel(raw:string,fallback='battle'):string{
 const clean=String(raw||'').trim()
  .replace(/[\\/:*?"<>|\x00-\x1f]+/g,'-')
  .replace(/\s+/g,'-')
  .replace(/-+/g,'-')
  .replace(/^[-.]+|[-.]+$/g,'')
  .slice(0,60);
 return clean||fallback;
}

export async function allocateExportFolder(requestedOutput?:string,resume=false,fallbackName='battle',root=EXPORTS):Promise<{folderName:string;folder:string}>{
 await mkdir(root,{recursive:true});
 const entries=await readdir(root,{withFileTypes:true});
 const dirs=entries.filter(e=>e.isDirectory()).map(e=>e.name);
 let maxIdx=0;
 for(const name of dirs){
  const m=/^(\d+)-/.exec(name);
  if(m){const n=Number(m[1]);if(Number.isInteger(n)&&n>maxIdx)maxIdx=n;}
 }
 const safeFallback=sanitizeFolderLabel(fallbackName,'battle');
 const rawName=requestedOutput?sanitizeFolderLabel(requestedOutput,safeFallback):safeFallback;
 if(resume&&requestedOutput){
  if(dirs.includes(rawName))return{folderName:rawName,folder:resolve(root,rawName)};
  const matches=dirs.filter(d=>d.endsWith('-'+rawName));
  if(matches.length>1)throw Error('Several exports match; resume with the full numbered folder name');
  if(matches.length)return{folderName:matches[0],folder:resolve(root,matches[0])};
 }
 const stripped=rawName.replace(/^\d+-/,'')||safeFallback;
 let folderName=/^\d+-/.test(rawName)?rawName:String(++maxIdx)+'-'+stripped;
 for(;;){
  const folder=resolve(root,folderName);
  try{await mkdir(folder);return{folderName,folder};}
  catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  folderName=String(++maxIdx)+'-'+stripped;
 }
}
