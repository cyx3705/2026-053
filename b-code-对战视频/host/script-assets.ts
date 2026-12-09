import {existsSync} from 'node:fs';
import {mkdir,readFile,rename,rm,stat,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {formatBattleScriptWithAssets,parseBattleScript,type BattleScript,type SettlementGeometryCache} from '../contracts/battle-script.js';
import type {BattleScriptAssetsFile,SettlementGeometryAsset} from '../contracts/settlement.js';

export function assetsPathFor(scriptPath:string):string{
 return `${scriptPath}.assets.json`;
}

export async function readScriptAssets(scriptPath:string):Promise<Record<string,SettlementGeometryAsset>|undefined>{
 const ap=assetsPathFor(scriptPath);
 if(!existsSync(ap))return undefined;
 const raw=JSON.parse(await readFile(ap,'utf8')) as BattleScriptAssetsFile|Record<string,SettlementGeometryAsset>;
 if(raw&&typeof raw==='object'&&'blobs' in raw&&raw.blobs&&typeof raw.blobs==='object'){
  return raw.blobs as Record<string,SettlementGeometryAsset>;
 }
 return raw as Record<string,SettlementGeometryAsset>;
}

export interface DraftGeometryAssets {
 cache:SettlementGeometryCache;
 sidecar?:{path:string;refs:string;stamp:string};
}

async function assetStamp(path:string){
 try{
  const file=await stat(path,{bigint:true});
  return [file.dev,file.ino,file.size,file.mtimeNs,file.ctimeNs].join('/');
 }catch{return undefined;}
}

export async function writeBattleScriptFile(scriptPath:string,script:BattleScript,draftAssets?:DraftGeometryAssets):Promise<{
 code:string;
 bytes:number;
 assetsPath?:string;
 assetCount:number;
}>{
 const {code,assets}=formatBattleScriptWithAssets(script,draftAssets?.cache);
 await mkdir(dirname(scriptPath),{recursive:true});
 const tmpScript=scriptPath+'.tmp';
 await writeFile(tmpScript,code,'utf8');
 await rename(tmpScript,scriptPath);
 const ap=assetsPathFor(scriptPath);
 const keys=Object.keys(assets);
 const assetCount=keys.length;
 if(assetCount>0){
  const refs=keys.join(' ');
  const previous=draftAssets?.sidecar;
  if(previous?.path!==ap||previous.refs!==refs||previous.stamp!==await assetStamp(ap)){
   const payload:BattleScriptAssetsFile={version:1,blobs:assets};
   const tmpAssets=ap+'.tmp';
   await writeFile(tmpAssets,JSON.stringify(payload),'utf8');
   await rename(tmpAssets,ap);
   if(draftAssets){
    const stamp=await assetStamp(ap);
    draftAssets.sidecar=stamp?{path:ap,refs,stamp}:undefined;
   }
  }
 }else{
  await rm(ap,{force:true}).catch(()=>{});
  if(draftAssets)draftAssets.sidecar=undefined;
 }
 return{
  code,
  bytes:Buffer.byteLength(code,'utf8'),
  ...(assetCount>0?{assetsPath:ap}:{}),
  assetCount
 };
}

export async function readBattleScriptFile(scriptPath:string,options?:{strict?:boolean;requireAssets?:boolean}):Promise<BattleScript>{
 const [raw,assets]=await Promise.all([
  readFile(scriptPath,'utf8'),
  readScriptAssets(scriptPath)
 ]);
 return parseBattleScript(raw,{strict:options?.strict,assets,requireAssets:options?.requireAssets});
}


export function inheritsViewerDynamics(source:unknown,hasAssets:boolean){
 return !hasAssets&&typeof source==='string'&&!/^\s*param\b/m.test(source)&&!source.trimStart().startsWith('{');
}
