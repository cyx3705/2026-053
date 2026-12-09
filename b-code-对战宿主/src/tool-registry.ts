import {TOOL_HOST_MAJOR,type ToolBinding,type ToolCatalog,type ToolCatalogQuery,type ToolContext,type ToolDetail,
 type ToolDiagnostic,type ToolMethod,type ToolModule,type ToolSummary,type ToolWireDefinition} from '../contracts/tool-sdk.js';

const identifier=/^[A-Za-z][A-Za-z0-9_.-]*$/;
const versionPattern=/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.+-]+)?$/;
const validId=(value:unknown)=>typeof value==='string'&&identifier.test(value);
const nonempty=(value:unknown)=>typeof value==='string'&&Boolean(value.trim());
const argumentObject=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const moduleInputSchema={type:'object',required:['action'],additionalProperties:false,properties:{
 action:{enum:['list','describe','call']},
 group:{type:'string',description:'list 可按组 ID 筛选'},
 operation:{type:'string',description:'describe 或 call 使用 list 返回的操作名'},
 arguments:{type:'object',description:'call 的操作参数，按 describe 返回的契约填写'},
}};

/** Index small declarations once. Discovery never invokes a method or resolves map data. */
export function createToolRegistry(modules:readonly ToolModule[]){
 const toolIndex=new Map<string,{module:ToolModule;binding:ToolBinding}>();
 const toolSchemas=new Map<string,ToolWireDefinition>();
 const publicTools=new Map<string,ToolWireDefinition>();
 const moduleOperations=new Map<string,ReadonlyMap<string,ToolMethod>>();
 const methodIndex=new Map<string,Map<string,ToolMethod>>();
 const rows:ToolSummary[]=[];
 const issues:ToolDiagnostic[]=[];
 const capabilities=new Map<string,{module:string;method:string}>();
 const conflictingBindings=new Set<string>();
 for(const module of modules){
  const issue=(message:string,method?:string)=>issues.push({module:module.id,method,message});
  if(methodIndex.has(module.id))issue('模块 ID 重复');
  if(!validId(module.id)||!nonempty(module.label))issue('缺少有效的模块 ID 或名称');
  if(!versionPattern.test(module.version))issue('模块版本须为语义版本');
  if(module.hostMajor!==TOOL_HOST_MAJOR)issue('不兼容的宿主主版本 '+module.hostMajor);
  const methods=new Map<string,ToolMethod>();
  methodIndex.set(module.id,methods);
  const localBindings=new Set<string>();
  function registerBinding(binding:ToolBinding,advertise:boolean){
   const previous=toolIndex.get(binding.name);
   if(previous){
    const message='MCP 名称重复：'+binding.name;
    issue(message);
    if(previous.module.id!==module.id)issues.push({module:previous.module.id,message});
    conflictingBindings.add(binding.name);
   }
   if(!validId(binding.name)||!nonempty(binding.description)||!binding.inputSchema||typeof binding.run!=='function')issue('MCP 声明不完整：'+binding.name);
   const {run,listed,...wire}=binding;
   toolIndex.set(binding.name,{module,binding});
   if(listed!==false)toolSchemas.set(binding.name,wire);
   if(advertise)publicTools.set(binding.name,wire);
  }
  for(const binding of module.bindings){
   const discoverable=binding.listed!==false;
   registerBinding(binding,discoverable&&!module.mcpTool);
   if(discoverable)localBindings.add(binding.name);
  }
  const used=new Set<string>();
  const operations=new Map<string,ToolMethod>();
  for(const method of module.methods){
   const {id,group,label,description,version,map,panel,contextual,sdk,ai=[]}=method;
   if(methods.has(id))issue('方法 ID 重复',id);
   if(!validId(id)||!nonempty(label)||!nonempty(description))issue('缺少有效的方法 ID、名称或说明',id);
   if(!versionPattern.test(version))issue('方法版本须为语义版本',id);
   if(!Object.hasOwn(module.groups,group))issue('类别未注册：'+group,id);
   if(!map&&!panel&&!ai.length&&!sdk)issue('未声明可用入口',id);
   if(method.mcp&&(!method.inputSchema||typeof method.run!=='function'))issue('MCP 方法缺少参数契约或实现',id);
   if(sdk){
    const previous=capabilities.get(sdk);
    if(previous){
     const message='SDK 能力名称重复：'+sdk;
     issue(message,id);
     issues.push({...previous,message});
    }
    capabilities.set(sdk,{module:module.id,method:id});
    if(!method.inputSchema||!method.outputSchema||typeof method.run!=='function')issue('SDK 能力缺少参数、返回契约或实现',id);
   }
   for(const name of ai){
    used.add(name);
    if(!localBindings.has(name))issue('MCP 入口未在本模块注册：'+name,id);
    else if(module.mcpTool&&(id===name||!operations.has(name)))operations.set(name,method);
   }
   const exampleIds=new Set<string>();
   for(const example of method.examples??[]){
    if(!validId(example.id)||exampleIds.has(example.id))issue('示例 ID 无效或重复：'+example.id,id);
    if(example.binding&&!ai.includes(example.binding))issue('示例引用未声明的 MCP 入口：'+example.binding,id);
    if(!method.run&&!example.binding&&ai.length!==1)issue('示例需要指定可执行的 MCP 入口：'+example.id,id);
    exampleIds.add(example.id);
   }
   methods.set(id,method);
   rows.push({module:module.id,id,group,label,description,version,map,panel,contextual,ai,sdk});
  }
  for(const name of localBindings)if(!used.has(name))issue('MCP 入口未关联目录方法：'+name);
  if(module.mcpTool){
   const {name,description}=module.mcpTool;
   if(!operations.size)issue('MCP 模块入口没有可展开的操作：'+name);
   moduleOperations.set(name,operations);
   registerBinding({name,description,inputSchema:moduleInputSchema,run(args){
    if(!argumentObject(args))throw Error('需要模块操作参数对象');
    if(args.action==='list'){
     const {group}=args;
     if(group!==undefined&&(typeof group!=='string'||!Object.hasOwn(module.groups,group)))throw Error('未知工具分类');
     const items=[...operations].filter(([,method])=>group===undefined||method.group===group).map(([operation,method])=>({
      operation,group:method.group,label:method.label,description:toolSchemas.get(operation)!.description,
     }));
     return {content:[{type:'text',text:JSON.stringify({module:module.id,groups:module.groups,operations:items})}]};
    }
    if(args.action!=='describe')throw Error('action 须为 list、describe 或 call');
    const operation=readOperation(operations,args.operation);
    const {group,label,version,aiHint,notes,examples,outputSchema}=operations.get(operation)!;
    const wire=toolSchemas.get(operation)!;
    return {content:[{type:'text',text:JSON.stringify({operation,group,label,version,description:wire.description,
     inputSchema:wire.inputSchema,outputSchema,aiHint,notes,examples})}]};
   }},true);
  }
 }
 for(const module of modules){
  for(const reference of module.requires??[]){
   if(!capabilities.has(reference)&&!methodIndex.has(reference))issues.push({module:module.id,message:'依赖的能力未注册：'+reference});
  }
 }
 // A scoped check also reports a broken module further along its dependency chain.
 const invalidModules=new Set(issues.map(issue=>issue.module));
 let previousSize=0;
 while(previousSize!==invalidModules.size){
  previousSize=invalidModules.size;
  for(const module of modules){
   if(invalidModules.has(module.id))continue;
   const dependency=module.requires?.find(ref=>invalidModules.has(capabilities.get(ref)?.module??ref));
   if(dependency){
    issues.push({module:module.id,message:'依赖的模块或能力未通过检查：'+dependency});
    invalidModules.add(module.id);
   }
  }
 }
 const summaries=modules.map(({id,label,version,groups,mcpTool})=>({id,label,version,groups,...(mcpTool?{mcpTool:mcpTool.name}:{})}));
 const lookup=new Map(rows.map(row=>[row,[row.id,row.module,row.group,row.label,row.description,row.sdk,...row.ai].join(' ').toLowerCase()]));
 const tools=[...publicTools.values()];
 function catalog(query:ToolCatalogQuery={}):ToolCatalog{
  const term=query.query?.trim().toLowerCase();
  const methods=rows.filter(row=>(!query.module||row.module===query.module)&&(!query.group||row.group===query.group)&&(!term||lookup.get(row)!.includes(term)));
  return {modules:summaries.filter(m=>!query.module||m.id===query.module),methods};
 }
 function describe(moduleId:string,methodId:string):ToolDetail{
  const method=methodIndex.get(moduleId)?.get(methodId);
  if(!method)throw Error('未知模块方法：'+moduleId+'.'+methodId);
  const {id,group,label,description,version,map,panel,contextual,ai=[],aiHint,sdk,signature,typescriptImport,notes=[],examples=[],outputSchema}=method;
  const bindings=ai.flatMap(name=>{const schema=toolSchemas.get(name);return schema?[schema]:[];});
  const mcpTool=ai.length?summaries.find(module=>module.id===moduleId)?.mcpTool:undefined;
  return {module:moduleId,id,group,label,description,version,map,panel,contextual,ai,aiHint,sdk,signature,typescriptImport,mcpTool,
   inputSchema:method.inputSchema??bindings[0]?.inputSchema??{type:'object',properties:{}},outputSchema,notes,examples,bindings};
 }
 function assertUniqueBinding(name:string){
  if(conflictingBindings.has(name))throw Error('MCP 名称重复：'+name);
 }
 function readOperation(operations:ReadonlyMap<string,ToolMethod>,name:unknown){
  if(typeof name!=='string'||!operations.has(name))throw Error('未知模块操作，请先用 list 查询');
  assertUniqueBinding(name);
  return name;
 }
 function resolveCall(name:string,args:unknown){
  assertUniqueBinding(name);
  const operations=moduleOperations.get(name);
  if(!operations||!argumentObject(args)||args.action!=='call')return {name,args};
  const operation=readOperation(operations,args.operation);
  if(args.arguments!==undefined&&!argumentObject(args.arguments))throw Error('arguments 需要操作参数对象');
  return {name:operation,args:args.arguments};
 }
 async function invoke(name:string,args:unknown,context:ToolContext,builtins?:ReadonlyMap<ToolModule,ToolContext>){
  const call=resolveCall(name,args);
  const entry=toolIndex.get(call.name);
  if(!entry)throw Error('Unknown tool: '+call.name);
  return entry.binding.run(call.args??{},builtins?.get(entry.module)??{host:context.host});
 }
 return {tools,catalog,describe,resolveCall,invoke,check:()=>issues.slice()};
}
