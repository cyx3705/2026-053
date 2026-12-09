import {readFile,realpath,stat} from 'node:fs/promises';
import {extname,isAbsolute,relative,resolve,sep} from 'node:path';
import {validateBattleScript} from '../contracts/script-validation.js';
import {ROOT} from '../../b-code-对战宿主/src/paths.js';

export interface ScriptInput {
 script?:string;
 scriptPath?:string;
}

export class ScriptInputError extends Error {
 constructor(readonly reason:'invalid_arguments'|'script_not_found'|'script_unreadable',message:string){
  super(message);
 }

 get rpcError(){return {code:-32602,message:this.message,data:{reason:this.reason}};}
}

function within(root:string,file:string){
 const rel=relative(root,file);
 return Boolean(rel&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel));
}

export async function readScriptInput({script,scriptPath}:ScriptInput){
 if(typeof script==='string'&&scriptPath===undefined)return script;
 if(script!==undefined||typeof scriptPath!=='string'||!scriptPath.trim()){
  throw new ScriptInputError('invalid_arguments','请提供 script 或 scriptPath，两者只能选一个');
 }
 const candidate=resolve(ROOT,scriptPath);
 const validPath=()=>new ScriptInputError('invalid_arguments','scriptPath 须指向项目内的 .nomos 或 .json 剧本文件');
 if(!within(ROOT,candidate))throw validPath();
 try{
  const [root,file]=await Promise.all([realpath(ROOT),realpath(candidate)]);
  if(!within(root,file)||!['.nomos','.json'].includes(extname(file).toLowerCase())||!(await stat(file)).isFile())throw validPath();
  return await readFile(file,'utf8');
 }catch(error){
  if(error instanceof ScriptInputError)throw error;
  const code=(error as NodeJS.ErrnoException).code;
  if(code==='ENOENT'||code==='ENOTDIR')throw new ScriptInputError('script_not_found','未找到 scriptPath 指定的剧本');
  throw new ScriptInputError('script_unreadable','无法读取 scriptPath 指定的剧本');
 }
}

export async function validateScriptTool(args?:ScriptInput){
 const result=validateBattleScript(await readScriptInput(args??{}));
 return {content:[{type:'text',text:JSON.stringify(result)}]};
}
