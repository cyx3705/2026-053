import {mkdir,stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {EXPORTS} from './paths.js';

const TITLE_LIMIT=80;
const forbidden='\\/:*?"<>|';
const fullwidth='＼／：＊？＂＜＞｜';
const truncateTitle=(title:string,limit:number)=>title.slice(0,limit).replace(/[\uD800-\uDBFF]$/u,'');

export function normalizeVideoTitle(raw:string,fallback='地图推演'){
 const safe=raw.replace(/[\u0000-\u001f\u007f]/g,' ').trim().replace(/^[. ]+|[. ]+$/g,'');
 const mapped=[...safe].map(char=>{
  const index=forbidden.indexOf(char);
  return index>=0?fullwidth[index]:char;
 }).join('');
 const title=truncateTitle(mapped,TITLE_LIMIT).replace(/[. ]+$/g,'');
 if(/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(title))return '视频 '+truncateTitle(title,TITLE_LIMIT-3).trimEnd();
 return title||fallback;
}

export async function allocateExportFolder(requestedOutput?:string,resume=false,fallbackName='battle',root=EXPORTS):Promise<{folderName:string;folder:string}>{
 if(requestedOutput!==undefined&&typeof requestedOutput!=='string')throw Error('视频标题须为文字');
 await mkdir(root,{recursive:true});
 const title=normalizeVideoTitle(requestedOutput??'',normalizeVideoTitle(fallbackName));
 if(resume){
  const folderName=requestedOutput??title;
  if(!folderName||folderName.startsWith('.')||/[\\/:*?"<>|\x00-\x1f]/.test(folderName)||/[. ]$/.test(folderName))throw Error('续导需要完整导出目录名');
  const folder=resolve(root,folderName);
  if(!(await stat(folder).catch(error=>{if(error.code!=='ENOENT')throw error;}))?.isDirectory())throw Error('找不到续导目录：'+folderName);
  return{folderName,folder};
 }
 for(let number=1;;number++){
  const suffix=number===1?'':` (${number})`;
  const folderName=truncateTitle(title,TITLE_LIMIT-suffix.length).trimEnd()+suffix;
  const folder=resolve(root,folderName);
  try{await mkdir(folder);return{folderName,folder};}
  catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
 }
}
