import {defineToolModule,type ToolBinding,type ToolContext,type ToolMethod,type ToolSchema} from '../../b-code-对战宿主/contracts/tool-sdk.js';
import type {NomosDirector} from './director.js';
import {BATTLE_MAP_MARKER_KINDS} from '../contracts/battle-script.js';
import {battleCommandHints,battleCommandTools,battleMcpCommands,battleMcpTool} from '../contracts/command-bindings.js';
import {DIRECTOR_ROUND_SECONDS,MIN_AI_CITY_TARGETS,MIN_AI_ROUND_EVENTS,MIN_CITY_FRONT_DISTANCE_RATIO} from '../contracts/director.js';
import {battleToolCatalog} from '../contracts/tool-catalog.js';
import {battleToolGroups} from '../contracts/tool-groups.js';
import {battleDiplomacyTools,battleDirectingTools,isolatedBattleNote,validScriptExample} from './tool-schemas.js';

const version='1.0.0';
const groups={...battleToolGroups,narrative:'画面与叙事',music:'音乐'};
const schemas=[...battleDiplomacyTools,...battleDirectingTools];
const {orders,timeline}=battleMcpCommands;
const markerTools=new Set<string>(schemas.filter(schema=>'mapMarker' in schema.inputSchema.properties).map(schema=>schema.name));
const markerNote=`外交操作自动使用对应国家首都。mapMarker 可传布尔值、图标类型（${BATTLE_MAP_MARKER_KINDS.join('/')}）或对象 { marker, country, targetCountry, title, point, to, scale }；宣战或流亡可用 targetCountry 指定目的国。`;
function notesFor(names:readonly string[]){
 const notes:string[]=[];
 if(names.some(name=>markerTools.has(name)))notes.push(markerNote);
 if(names.some(name=>name==='nomos_start_battle'||name==='nomos_resume_battle'))notes.push(isolatedBattleNote);
 if(names.includes(orders))notes.push(`attacks 至少含 ${MIN_AI_CITY_TARGETS} 座不同城市，每轮至少 ${MIN_AI_ROUND_EVENTS} 条战报（可填 title/text）；delaySeconds 省略时自动排期。城市进攻及普通时间推进每轮 ${DIRECTOR_ROUND_SECONDS} 秒。同一时刻最多显示 1 条事件且相邻事件至少间隔 1 秒。两侧城市按距战线公里数排序，且已过滤低于当前战线尺幅 ${MIN_CITY_FRONT_DISTANCE_RATIO*100}% 阈值（过近）的城市。`);
 if(names.includes(battleMcpCommands.finish))notes.push('可处理全局停战、带割地的改盟、单独媾和及投降草案。确认时可附图上标识，终局和约可用 continueAfter 转为阶段条约。');
 if(names.some(name=>name===battleMcpCommands.provinces||name===battleMcpCommands.counties||name===battleMcpCommands.cut))notes.push('预览只给实际绘制的标签发回对应坐标。临时代号仅与图像回执的 view 和当前草案版本配合使用。');
 if(names.includes('nomos_split_country'))notes.push('regions 可传 {point, level}（EPSG:3857 米）、区划名称或 country:ISO3。');
 if(names.includes('nomos_settlement_status'))notes.push('deferredCandidates 为 true 表示尚未加载候选。用 nomos_redraw_provinces 打开选地列表，或直接签署当前预览。');
 return notes;
}
const aiActions:Record<string,[keyof typeof groups,string]>={
 nomos_list_countries:['scene','查看国家和邻国'],
 nomos_validate_script:['scene','校验剧本'],
 nomos_start_battle:['scene','创建宿主战局'],
 nomos_resume_battle:['scene','恢复宿主战局'],
 nomos_get_script:['scene','读取或保存当前剧本'],
 [orders]:['orders','向城市发起进攻'],
 [timeline]:['playback','推进20秒或定位时间'],
 nomos_undo_round:['playback','撤销上一轮'],
 nomos_direct_annex:['diplomacy','立即吞并国家'],
 nomos_split_country:['diplomacy','分裂国家'],
 nomos_set_capital:['diplomacy','重定都'],
 nomos_rename_city:['diplomacy','城市改名'],
 nomos_merge_countries:['diplomacy','合并国家'],
 nomos_settlement_status:['draft','查询仲裁草案与候选地块'],
 nomos_continue_battle:['draft','将停战转为阶段条约并继续'],
 nomos_write_chronicle:['narrative','写入大事记'],
 nomos_set_country_color:['narrative','设置国家版图颜色'],
 nomos_list_bgm:['music','浏览配乐曲库'],
 nomos_listen_bgm:['music','试听配乐'],
 nomos_set_bgm:['music','设置配乐或静音'],
};

const compactTools=new Set<string>([orders,battleMcpCommands.provinces,battleMcpCommands.faction,battleMcpCommands.finish,
 'nomos_direct_annex','nomos_split_country','nomos_set_capital','nomos_rename_city','nomos_merge_countries','nomos_write_chronicle','nomos_set_country_color',
 'nomos_list_countries','nomos_list_bgm','nomos_listen_bgm','nomos_get_script','nomos_settlement_status']);
const telemetry:ToolSchema={type:'object',properties:{t:{type:'number',description:'当前战局秒数'},red:{type:'number'},blue:{type:'number'},cities:{type:'array',description:'按距前线分级返回的城市与距离(km)'}}};
const frontCities={type:'array',items:{type:'object',additionalProperties:false,required:['city','km'],properties:{city:{type:'string'},km:{type:'integer',minimum:0,description:'到最近战线的公里数'}}}};
const roundReceipt:ToolSchema={type:'object',additionalProperties:false,required:['red','blue'],properties:{red:frontCities,blue:frontCities}};
const settlement:ToolSchema={type:'object',description:'当前草案、选择或确认结果，内容随操作和仲裁阶段变化。'};
const receipt:ToolSchema={type:'object',properties:{ok:{type:'boolean'},id:{type:'string'},t:{type:'number'},rev:{type:'integer'}}};
const political:ToolSchema={type:'object',properties:{...receipt.properties as object,dur:{type:'number'},factions:{type:'object'},transition:{type:['object','null']}}};
const page=(key:string):ToolSchema=>({type:'object',properties:{total:{type:'integer'},count:{type:'integer'},nextOffset:{type:'integer'},[key]:{type:'array'}}});
const outputs:Record<string,ToolSchema>={
 [battleMcpCommands.finish]:{anyOf:[political,{type:'object',required:['action','phase','session','revision','time','mode','claimsCount','continued'],properties:{
  action:{enum:['confirm','cancel']},phase:{enum:['confirmed','cancelled']},session:{type:'string'},revision:{type:'integer'},time:{type:'number'},
  mode:{enum:['terminal','switch']},subject:{type:'string'},exitReason:{enum:['peace','surrender']},fromSide:{type:'string'},toSide:{type:'string'},
  claimsCount:{type:'integer'},annex:{type:'object'},continued:{type:'boolean'},videoDuration:{type:'number'},settlementDuration:{type:'number'}
 }}]},
 [battleMcpCommands.provinces]:settlement,[battleMcpCommands.counties]:settlement,
 [battleMcpCommands.cut]:settlement,[battleMcpCommands.faction]:settlement,nomos_settlement_status:settlement,
 nomos_write_chronicle:receipt,nomos_set_country_color:receipt,
 [orders]:roundReceipt,[timeline]:roundReceipt,
 nomos_list_countries:page('countries'),nomos_list_bgm:page('tracks'),
 [battleMcpCommands.peace]:settlement,nomos_direct_annex:political,nomos_split_country:political,nomos_set_capital:political,nomos_merge_countries:political,nomos_continue_battle:{type:'object',properties:{transition:{type:['object','null']},telemetry}},
 nomos_get_script:{type:['string','object'],description:'剧本文本，或按参数选择的摘要、保存信息。'},
 nomos_validate_script:{type:'object',required:['ok','errors','warnings'],properties:{ok:{type:'boolean'},errors:{type:'array'},warnings:{type:'array'},frames:{type:'integer'},duration:{type:'number'}}},
 nomos_listen_bgm:{type:'object',description:'试听曲目和片段窗口。includeAudio 控制附加音频块。'},
 nomos_set_bgm:{type:'object',description:'所选音乐操作的结果。preview 可返回音频块。'},
};
const methods:ToolMethod[]=[];
const revisedDraftCommands=new Set<string>([battleMcpCommands.provinces,battleMcpCommands.counties,battleMcpCommands.cut,battleMcpCommands.faction]);
for(const [group,{tab,tools}] of Object.entries(battleToolCatalog)){
 for(const [id,label,description,contextual] of tools){
  if(id==='export'||id==='bili')continue; // Host workflow methods own these two map controls.
  const ai=battleCommandTools[id]??[];
  const methodVersion=ai.some(name=>compactTools.has(name))?'3.0.0':ai.some(name=>revisedDraftCommands.has(name))?'2.0.0':id==='peace'?'1.1.0':version;
  methods.push({id,group,label,description,version:methodVersion,map:tab,contextual,ai,aiHint:battleCommandHints[id],
   notes:notesFor(ai),outputSchema:ai.length?outputs[ai[0]]??telemetry:{type:'null',description:'通过地图交互生效。'}});
 }
}
for(const {name,description} of schemas){
 const action=aiActions[name];
 if(!action)continue; // The remaining bindings are already represented by the map operations above.
 const [group,label]=action;
 methods.push({id:name,group,label,description,version:name===orders||name===timeline?'5.0.0':compactTools.has(name)?'3.0.0':version,ai:[name],outputSchema:outputs[name]??telemetry,
  notes:notesFor([name]),...(name==='nomos_validate_script'?{examples:[
   {id:'valid',label:'有完整字幕的五秒剧本',args:{script:validScriptExample},expect:{ok:true,frames:120,warnings:[]}},
   {id:'invalid',label:'第三行的字幕坐标有误',args:{script:validScriptExample+' point=Vienna'},expect:{ok:false,errors:[{line:3}]}},
  ]}:{})});
}

/** Existing director services are private to the battle adapter. */
export interface BattleToolContext extends ToolContext {
 readonly director:NomosDirector;
 hostUrl():Promise<string>;
}
const bindings:ToolBinding[]=schemas
 .map(schema=>({...schema,async run(args,context){
  if(schema.name==='nomos_validate_script'){
   const {validateScriptTool}=await import('./script-input.js');
   return validateScriptTool(args);
  }
  const {battleToolHandlers}=await import('./mcp-tools.js');
  return battleToolHandlers[schema.name](args,context as BattleToolContext);
 }}));
export default defineToolModule({
 id:'battle',label:'对战模块',version:'4.1.0',hostMajor:1,groups,methods,bindings,
 mcpTool:{name:battleMcpTool,description:'对战模块：战局、指令、回放、外交、字幕和配乐。list 按分类列出操作，describe 展开参数，call 执行操作。'},
});
