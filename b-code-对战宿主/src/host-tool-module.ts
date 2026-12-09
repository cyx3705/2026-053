import {defineToolModule,type ToolCatalogQuery,type ToolContext,type ToolMethod,type ToolSchema} from '../contracts/tool-sdk.js';
import {workflowCommands as command} from '../contracts/workflow-commands.js';
import {hostMcpSchemas} from './host-mcp-schemas.js';
import {mapToolMethods} from './map-tool-contracts.js';

interface HostRuntime extends ToolContext {
 runHostTool(name:string,args:unknown):unknown;
 catalog(query:ToolCatalogQuery):unknown;
 describe(module:string,method:string):unknown;
}
const version='1.0.0';
const object={type:'object'};
const string={type:'string'};
const task={type:'object',properties:{taskId:string,state:string,progress:{type:'number'}}};
const report={type:'object',required:['ok','issues'],properties:{ok:{type:'boolean'},issues:{type:'array',items:{type:'object'}},module:string,method:string,example:string,result:{}}};
const workflow:Record<string,{label:string;group:string;outputSchema:ToolSchema;id?:string;map?:string;panel?:string;contextual?:boolean}>={
 [command.exportVideo]:{id:'export',label:'导出视频',group:'output',map:'播放与场景',panel:'历史验收测试 › 奥匈历史剧本与离线导出',outputSchema:task},
 [command.listExports]:{label:'查看已导出视频',group:'output',panel:'主界面 › 刷新视频列表',outputSchema:{type:'object',properties:{exports:{type:'array'}}}},
 nomos_generate_cover:{label:'生成成片封面',group:'output',outputSchema:{type:'object',properties:{coverPath:string,coverPath4x3:string}}},
 [command.publish]:{id:'bili',label:'投稿或保存 B 站草稿',group:'accounts',map:'播放与场景',panel:'主界面 › 保存草稿或立即投稿',outputSchema:task},
 [command.accountStatus]:{label:'查看 B 站登录状态',group:'accounts',panel:'主界面 › 刷新登录态',outputSchema:{type:'object',properties:{loggedIn:{type:'boolean'}}}},
 [command.login]:{label:'登录 B 站账号',group:'accounts',panel:'主界面 › 生成 B 站登录二维码',outputSchema:object},
 [command.logout]:{label:'退出 B 站账号',group:'accounts',panel:'主界面 › 退出当前号',outputSchema:object},
 [command.taskStatus]:{label:'查看任务进度',group:'tasks',panel:'主界面及历史验收测试 › 当前投稿或导出进度',outputSchema:{anyOf:[{type:'object',properties:{state:string,progress:{type:'number'},msg:string,output:string}},{type:'array',items:object}]}},
 [command.cancelTask]:{label:'取消后台任务',group:'tasks',panel:'主界面或历史验收测试 › 取消正在运行的任务',outputSchema:object},
 nomos_system_status:{label:'查看宿主与导播状态',group:'tasks',outputSchema:{type:'object',properties:{ready:{type:'boolean'},hostUrl:string,director:object,recentTasks:{type:'array'}}}},
};
const workflowMethods:ToolMethod[]=hostMcpSchemas.map(({name,description,inputSchema})=>{
 const info=workflow[name];
 return {id:name,...info,version:name===command.taskStatus||name===command.listExports?'2.0.0':version,description,inputSchema,ai:[name]};
});

function argumentsSchema(properties:Record<string,unknown>,required:string[]=[]){
 return {type:'object',properties,required,additionalProperties:false};
}
function identifier(args:Record<string,unknown>,key:string,optional?:false):string;
function identifier(args:Record<string,unknown>,key:string,optional:true):string|undefined;
function identifier(args:Record<string,unknown>,key:string,optional=false){
 const value=args?.[key];
 if(optional&&value===undefined)return;
 if(typeof value!=='string'||!value.trim())throw Error('需要非空字符串参数 '+key);
 return value;
}
const dev={group:'development',version};
const authorNotes=[
 "从模块的 host/tool-module.ts 导入 import { defineToolModule, type ToolContext } from '../../b-code-对战宿主/contracts/tool-sdk.js'。",
 "默认导出 defineToolModule({id:'demo',label:'示例',version:'1.0.0',hostMajor:1,groups:{inspect:'查询'},requires:['host.map.findFeatures'],methods:[{id:'cities',group:'inspect',label:'查询城市',description:'查询小视口内的城市',version:'1.0.0',mcp:'demo_cities',inputSchema:{type:'object',properties:{}},outputSchema:{type:'object'},examples:[{id:'small',label:'城市样例',args:{},expect:{items:[{id:'city:fixture'}]}}],run:(_, {host})=>host.map.findFeatures('city',[0,0,10,10])}]})。",
 '在工作流宿主 src/registered-tool-modules.ts 注册模块一次。已有模块添加方法只修改模块声明。通过 dev.check 检查当前源码，通过 dev.try 执行具名样例；更新运行中宿主需重新构建并启动。',
];
export default defineToolModule({
 id:'host',label:'宿主',version,hostMajor:1,groups:{map:'只读地图',output:'视频与封面',tasks:'宿主与任务',accounts:'账号与投稿',development:'模块开发'},
 bindings:hostMcpSchemas.map(schema=>({...schema,run:(args,context)=>(context as HostRuntime).runHostTool(schema.name,args)})),
 methods:[...workflowMethods,...mapToolMethods,
  {...dev,id:'dev.catalog',mcp:'nomos_dev_catalog',label:'查询工具目录',description:'查模块、分类与方法摘要。详情用nomos_dev_describe。',
   inputSchema:argumentsSchema({module:string,group:string,query:string}),outputSchema:{type:'object',required:['modules','methods'],properties:{modules:{type:'array'},methods:{type:'array'}}},
   notes:['开发时先查 module=host。group=map 列出可在 ToolContext 中调用的只读地图方法。'],
   run:(args,ctx)=>(ctx as HostRuntime).catalog({module:identifier(args,'module',true),group:identifier(args,'group',true),query:identifier(args,'query',true)})},
  {...dev,id:'dev.describe',mcp:'nomos_dev_describe',label:'读取方法契约',description:'查方法版本、参数、返回值、入口与样例。',
   inputSchema:argumentsSchema({module:string,method:string},['module','method']),outputSchema:{type:'object',required:['module','id','version','bindings']},
   notes:authorNotes,run:(args,ctx)=>(ctx as HostRuntime).describe(identifier(args,'module'),identifier(args,'method'))},
  {...dev,id:'dev.check',mcp:'nomos_dev_check',label:'检查模块源码',description:'检查当前源码的方法版本、调用名、依赖与实现。',
   inputSchema:argumentsSchema({module:string}),outputSchema:report,notes:authorNotes,
   run:async args=>(await import('./dev-tools.js')).callDevCheck(identifier(args,'module',true))},
  {...dev,id:'dev.try',mcp:'nomos_dev_try',label:'试跑模块样例',description:'在独立进程用地图夹具执行具名样例，比较预期。',
   inputSchema:argumentsSchema({module:string,method:string,example:string},['module','method','example']),outputSchema:report,
   notes:['先调用 dev.describe 查看 examples 中的 ID。可试跑 host / map.findFeatures / one-city。'],
   run:async args=>(await import('./dev-tools.js')).callDevTry(identifier(args,'module'),identifier(args,'method'),identifier(args,'example'))},
 ],
});
