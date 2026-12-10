import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const base=new URL('../src/',import.meta.url);
const compiled=await build({
 stdin:{resolveDir:fileURLToPath(base),contents:`
  export {defineToolModule} from '../contracts/tool-sdk';
  export {createToolRegistry} from './tool-registry';
  export {registeredToolModules} from './registered-tool-modules';
  export {UnifiedNomosMcp,NOMOS_MCP_TOOLS} from './mcp-surface';
 `},
 bundle:true,platform:'node',format:'esm',packages:'external',write:false,
 define:{'import.meta.url':JSON.stringify(new URL('mcp-surface.ts',base).href)},
 plugins:[{name:'playwright',setup(b){b.onResolve({filter:/^playwright$/},()=>({path:import.meta.resolve('playwright'),external:true}));}}],
});
const {defineToolModule,createToolRegistry,registeredToolModules,UnifiedNomosMcp,NOMOS_MCP_TOOLS}=await import(
 'data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));

test('the full tools/list response maintains the director schema byte budget',async()=>{
 const surface=new UnifiedNomosMcp();
 const {result:{tools}}=await surface.handleRpc({id:1,method:'tools/list'});
 assert.deepEqual(tools,NOMOS_MCP_TOOLS);
 assert.ok(tools.some(tool=>tool.name==='nomos_dev_try'));
 const size=Buffer.byteLength(JSON.stringify(tools));
 assert.ok(size<29000,`MCP tools/list contains ${size} schema bytes`);
 await surface.close();
});

test('MCP-011 lists one battle module entry and expands and routes its operations',async t=>{
 const surface=new UnifiedNomosMcp({hostUrl:'http://127.0.0.1:1',tasks:{},director:{close:async()=>{}}});
 t.after(()=>surface.close());
 const rpc=(method,params)=>surface.handleRpc({id:1,method,params});
 const call=(name,args)=>rpc('tools/call',{name,arguments:args});
 const battle=args=>call('nomos_battle',args);
 const body=reply=>JSON.parse(reply.result.content[0].text);
 const module=registeredToolModules.find(module=>module.id==='battle');
 const operations=module.bindings.filter(binding=>binding.listed!==false);
 const {result:{tools}}=await rpc('tools/list');
 assert.equal(tools.length,15);
 assert.equal(tools.filter(tool=>tool.name==='nomos_battle').length,1);
 assert.ok(tools.every(tool=>!module.bindings.some(binding=>binding.name===tool.name)));
 const listed=body(await battle({action:'list'}));
 assert.equal(listed.module,'battle');
 assert.deepEqual(listed.groups,module.groups);
 assert.deepEqual(listed.operations.map(item=>item.operation).sort(),operations.map(item=>item.name).sort());
 assert.ok(listed.operations.every(item=>!('inputSchema' in item)));
 assert.equal(listed.operations.some(item=>item.operation==='nomos_write_situation'),false);
 assert.equal(listed.operations.some(item=>item.operation==='nomos_issue_commands'),false);
 assert.equal(listed.operations.some(item=>item.operation==='nomos_attack_city'),true);
 const music=body(await battle({action:'list',group:'music'})).operations;
 assert.equal(music.length,3);
 assert.ok(music.every(item=>item.group==='music'));
 for(const {name,inputSchema} of operations){
  const detail=body(await battle({action:'describe',operation:name}));
  assert.equal(detail.operation,name);
  assert.deepEqual(detail.inputSchema,inputSchema);
 }
 const atkDetail=body(await battle({action:'describe',operation:'nomos_attack_city'}));
 assert.match(atkDetail.description,/10 座不同城市/);
 assert.match(atkDetail.description,/同一时刻最多显示 1 个事件/);
 assert.ok(atkDetail.notes.some(n=>n.includes('10 座不同城市')&&!n.includes('3座不同')));
 const startDetail=body(await battle({action:'describe',operation:'nomos_start_battle'}));
 assert.equal(startDetail.inputSchema.properties.fps.default,60);
 const operation='nomos_validate_script';
 const detail=body(await battle({action:'describe',operation}));
 const args={script:detail.inputSchema.properties.script.examples[0]};
 const validated=await battle({action:'call',operation,arguments:args});
 assert.equal(body(validated).ok,true);
 assert.deepEqual(validated,await call(operation,args));
 assert.equal((await battle({action:'call',operation})).error.code,-32602);
 for(const operation of ['nomos_system_status','nomos_battle','nomos_arbitrate','constructor']){
  assert.equal((await battle({action:'call',operation})).result.isError,true);
 }
 assert.equal((await battle({action:'call',operation,arguments:[]})).result.isError,true);
 // A grouped mutation must pass through the same live-session dispatch as the old entry.
 const receipt={content:[{type:'text',text:'{}'}]};
 surface.live.tool=async(name,args)=>{
  assert.equal(name,'nomos_attack_city');
  assert.deepEqual(args,{expectedRevision:7,attacks:[{city:'Graz',title:'进攻格拉茨'}]});
  return receipt;
 };
 assert.deepEqual((await battle({action:'call',operation:'nomos_attack_city',arguments:{expectedRevision:7,attacks:[{city:'Graz',title:'进攻格拉茨'}]}})).result,receipt);
});

test('MAP-DIPLOMACY-002 exposes coalition changes and country peace to both map and AI',()=>{
 const registry=createToolRegistry(registeredToolModules);
 const rows=registry.catalog({module:'battle'}).methods;
 for(const [id,wire] of [['faction','nomos_switch_faction'],['peace','nomos_separate_peace']]){
  const method=registry.describe('battle',id);
  assert.equal(method.map,'外交系统');
  assert.deepEqual(method.ai,[wire]);
 }
 assert.equal(registry.describe('battle','warStart').map,'外交系统');
 assert.equal(registry.describe('battle','record').map,'播放与场景');
 assert.equal(registry.describe('battle','frontPlay').map,'播放与场景');
 assert.equal(rows.some(row=>['coalition','switch','download','nomos_declare_war'].includes(row.id)),false);
 assert.deepEqual(registry.describe('host','export').ai,['nomos_compile_video']);
});

test('MCP-DRAFT-001 advertises one finish command across draft editors',()=>{
 const registry=createToolRegistry(registeredToolModules);
 const finish=registry.describe('battle','finish');
 assert.deepEqual(finish.ai,['nomos_finish_settlement']);
 assert.deepEqual(finish.inputSchema.properties.action.enum,['confirm','cancel']);
 for(const id of ['province','county','split']){
  const properties=registry.describe('battle',id).inputSchema.properties;
  for(const key of ['confirm','cancel','continueAfter','mapMarker'])assert.equal(key in properties,false,id+' '+key);
 }
 const actions=registry.describe('battle','faction').inputSchema.properties.action.enum;
 assert.ok(!actions.includes('confirm')&&!actions.includes('cancel'));
});

test('TOOLS-SDK-001 one module declaration reaches RPC discovery, detail and dispatch without a live session',async()=>{
 const inputSchema={type:'object',properties:{text:{type:'string'}},required:['text']};
 let calls=0;
 const module=defineToolModule({id:'fixture',label:'示例',version:'1.0.0',hostMajor:1,groups:{inspect:'查看'},requires:['host.map.findFeatures'],
  methods:[{id:'echo',group:'inspect',label:'回声',description:'返回输入文本',version:'1.0.0',mcp:'fixture_echo',
   inputSchema,outputSchema:{type:'string'},run(args,context){
    assert.deepEqual(Reflect.ownKeys(context),['host']);
    assert.equal(typeof context.host.map.findFeatures,'function');
    calls++;return args.text;
   }}]});
 const registry=createToolRegistry([...registeredToolModules,module]);
 assert.deepEqual(registry.check(),[]);
 const surface=new UnifiedNomosMcp({registry});
 const rpc=async(method,params)=>(await surface.handleRpc({id:1,method,params})).result;
 const call=async(name,args)=>JSON.parse((await rpc('tools/call',{name,arguments:args})).content[0].text);
 const entry=(await rpc('tools/list')).tools.find(t=>t.name==='fixture_echo');
 assert.deepEqual(entry,{name:'fixture_echo',description:'返回输入文本',inputSchema});
 const found=await call('nomos_dev_catalog',{module:'fixture',group:'inspect',query:'回声'});
 assert.deepEqual(found.methods.map(m=>[m.id,m.ai]),[['echo',['fixture_echo']]]);
 assert.equal('inputSchema' in found.methods[0],false);
 const detail=await call('nomos_dev_describe',{module:'fixture',method:'echo'});
 assert.deepEqual(detail.inputSchema,inputSchema);
 assert.deepEqual(detail.bindings,[entry]);
 assert.equal(calls,0);
 assert.equal(await call('fixture_echo',{text:'hello'}),'hello');
 assert.equal(calls,1);
 const missing=await rpc('tools/call',{name:'fixture_missing'});
 assert.equal(missing.isError,true);
 assert.match(missing.content[0].text,/Unknown tool/);
 await surface.close();
});

test('TOOLS-SDK-001 diagnoses broken links and accepts a private compatibility binding',async()=>{
 const context={host:{map:{}}};
 const old={name:'fixture_old',listed:false,description:'兼容入口',inputSchema:{type:'object'},run:()=>({ok:true})};
 const spec={id:'fixture',label:'示例',version:'1.0.0',hostMajor:1,groups:{inspect:'查看'},methods:[],bindings:[old]};
 const good=createToolRegistry([defineToolModule(spec)]);
 assert.deepEqual(good.check(),[]);
 assert.deepEqual(good.tools,[]);
 assert.deepEqual(await good.invoke('fixture_old',{},context),{ok:true});
 const broken=defineToolModule({...spec,hostMajor:20,requires:['host.missing'],methods:[{
  id:'missing',label:'查找',group:'undeclared',version:'bad',description:'未完成的方法',mcp:'fixture_missing',inputSchema:{type:'object'},
 }]});
 const issues=createToolRegistry([broken]).check();
 assert.ok(issues.some(i=>i.method==='missing'&&i.message.includes('实现')));
 assert.ok(issues.some(i=>i.method==='missing'&&i.message.includes('类别')));
 assert.ok(issues.some(i=>i.method==='missing'&&i.message.includes('版本')));
 assert.ok(issues.some(i=>i.message.includes('host.missing')));
 assert.ok(issues.some(i=>i.message.includes('20')));
 const other=defineToolModule({...spec,id:'other'});
 const consumer=defineToolModule({...spec,id:'consumer',bindings:[],requires:['other']});
 const collision=createToolRegistry([defineToolModule(spec),other,consumer]);
 assert.deepEqual(new Set(collision.check().map(i=>i.module)),new Set(['fixture','other','consumer']));
 await assert.rejects(collision.invoke('fixture_old',{},context),/重复/);
});
