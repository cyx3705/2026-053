import type {ToolCatalog,ToolDetail} from '../contracts/tool-sdk.js';

async function call<T>(name:string,args:Record<string,string>):Promise<T>{
 const response=await fetch('/mcp',{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})
 });
 if(!response.ok)throw Error('HTTP '+response.status);
 const reply=await response.json();
 if(reply.error)throw Error(reply.error.message);
 const message=reply.result?.content?.find((block:{type:string})=>block.type==='text')?.text;
 if(reply.result?.isError)throw Error(message||'宿主调用失败');
 if(typeof message!=='string')throw Error('宿主未返回目录数据');
 return JSON.parse(message) as T;
}

export async function loadCatalog():Promise<ToolCatalog>{
 const catalog=await call<ToolCatalog>('nomos_dev_catalog',{});
 if(!Array.isArray(catalog.modules)||!Array.isArray(catalog.methods))throw Error('工具目录格式错误');
 return catalog;
}

export async function describeMethod(module:string,method:string,version:string):Promise<ToolDetail>{
 const detail=await call<ToolDetail>('nomos_dev_describe',{module,method});
 if(detail.module!==module||detail.id!==method)throw Error('宿主返回的方法不一致');
 if(detail.version!==version)throw Error('方法版本已更新，请刷新工具清单');
 return detail;
}
