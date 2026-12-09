import {createToolRegistry} from './tool-registry.js';
import {registeredToolModules} from './registered-tool-modules.js';
import {readFile} from 'node:fs/promises';
import type {HostMap,MapFeature,MapPoint} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/host-map.js';
import type {ToolContext,ToolDiagnostic,ToolModule} from '../contracts/tool-sdk.js';
import type {DevReport} from './dev-tools.js';

const city:MapFeature={id:'city:fixture',kind:'city',name:'Fixture City',point:[5,5],bounds:[5,5,5,5]};
function unavailable():never{throw Error('该能力没有离线示例夹具');}
const countyRing:MapPoint[]=[[0,0],[10,0],[10,10],[0,10],[0,0]];
const queryAreas=(async({level,point,country,bounds},options)=>{
 options?.signal?.throwIfAborted();
 if(level!==2||country&&country!=='TST'||point&&point.some(v=>v<0||v>10)||
    bounds&&(bounds[0]>10||bounds[1]>10||bounds[2]<0||bounds[3]<0))return [];
 return [{level,country:'TST',name:'Fixture County',bounds:[0,0,10,10],
  polygons:options&&'packed' in options&&options.packed?[[Float64Array.from(countyRing.flat())]]:[[countyRing]]}];
}) as HostMap['queryAreas'];
const fixture:ToolContext={host:{map:{
 async findFeatures(kind,[west,south,east,north],options){
  options?.signal?.throwIfAborted();
  const inLongitude=west<=east?west<=5&&east>=5:west<=5||east>=5;
  const hit=kind==='city'&&inLongitude&&south<=5&&north>=5&&!options?.cursor;
  return {items:hit?[structuredClone(city)]:[]};
 },
 getCatalog:unavailable,getBoundary:unavailable,queryAreas,readField:unavailable,samplePoint:unavailable,queryEvents:unavailable,
}}};

// An example may pin only the stable parts of a result. For arrays also check
// cardinality, so an empty expected list cannot silently pass with extra data.
function mismatch(expected:unknown,actual:unknown,path='result'):string|undefined{
 if(Object.is(expected,actual))return;
 if(expected===null||typeof expected!=='object'||actual===null||typeof actual!=='object')return path;
 if(Array.isArray(expected)!==Array.isArray(actual))return path;
 if(Array.isArray(expected)&&Array.isArray(actual)&&expected.length!==actual.length)return path+'.length';
 for(const [key,value] of Object.entries(expected)){
  if(!Object.hasOwn(actual,key))return path+'.'+key;
  const failed=mismatch(value,(actual as Record<string,unknown>)[key],path+'.'+key);
  if(failed)return failed;
 }
}
function unwrap(result:any):unknown{
 const block=result?.content?.[0];
 if(block?.type!=='text')return result;
 try{return JSON.parse(block.text);}catch{return block.text;}
}
interface Request {op:'check'|'try';moduleId?:string;methodId?:string;example?:string}
export async function run(request:Request):Promise<DevReport>{
 const {moduleId,methodId,example}=request;
 const base={module:moduleId,method:methodId,example};
 const fail=(message:string):DevReport=>({...base,ok:false,issues:[{module:moduleId??'registry',method:methodId,message}]});
 try{
  const modules:readonly ToolModule[]=registeredToolModules;
  const module=modules.find(m=>m.id===moduleId);
  if(moduleId!==undefined&&!module)return fail('模块未登记');
  const registry=createToolRegistry(modules);
  const issues:ToolDiagnostic[]=registry.check().filter(i=>!moduleId||i.module===moduleId);
  if(issues.length){
   const locations:Record<string,{file:string;methods:Record<string,string>}>=JSON.parse(await readFile('locations.json','utf8'));
   return {...base,ok:false,issues:issues.map(issue=>{
    const source=Object.hasOwn(locations,issue.module)?locations[issue.module]:undefined;
    const at=source&&issue.method&&Object.hasOwn(source.methods,issue.method)?source.methods[issue.method]:undefined;
    const file=issue.file??at??source?.file;
    return {...issue,...(file?{file}:{})};
   })};
  }
  const selected=module?[module]:modules;
  if(request.op==='check')return {...base,ok:true,issues:[],modules:selected.length,methods:selected.reduce((n,m)=>n+m.methods.length,0)};
  const method=module?.methods.find(m=>m.id===methodId);
  if(!method)return fail('方法未登记');
  const sample=method.examples?.find(e=>e.id===example);
  if(!sample)return fail('该方法没有这个命名示例');
  const args=structuredClone(sample.args);
  let result:unknown,errored=false;
  try{
   let wire:unknown;
   if(method.run&&!sample.binding)wire=await method.run(args,fixture);
   else{
    const name=sample.binding??(method.ai?.length===1?method.ai[0]:undefined);
    const binding=module?.bindings.find(b=>b.name===name);
    if(!binding||!method.ai?.includes(binding.name))return fail('示例缺少可执行的绑定');
    wire=await registry.invoke(binding.name,args,fixture);
   }
   errored=(wire as {isError?:boolean}|null)?.isError===true;
   result=unwrap(wire);
  }catch(error){
   errored=true;result={error:error instanceof Error?error.message:String(error)};
  }
  if(errored!==Boolean(sample.expectError))return {...fail(errored?'试跑方法返回错误':'示例预期出现错误'),result};
  const at=mismatch(sample.expect,result);
  if(at)return {...fail('示例结果与预期不符：'+at),result};
  return {...base,ok:true,issues:[],result};
 }catch(error){return fail(error instanceof Error?error.message:String(error));}
}
