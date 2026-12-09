import {inSettlementTheater} from '../contracts/settlement.js';
import {countryColorChronicle} from '../contracts/director.js';
import {battleMcpCommands} from '../contracts/command-bindings.js';
import {BGM_CATEGORIES,type battleDiplomacyTools,type battleDirectingTools} from './tool-schemas.js';
import type {BattleTelemetry} from '../contracts/battle-script.js';
import type {BattleGuidance} from '../../b-code-对战宿主/contracts/index.js';
import {summarizeTelemetry} from './telemetry-summary.js';
import type {BattleToolContext} from './tool-module.js';
import {pageOf} from '../../b-code-对战宿主/src/mcp-pagination.js';

function imageBlock(imageBase64?:string,include=true){
 if(!include||!imageBase64)return null;
 return{type:'image',data:imageBase64,mimeType:imageBase64.startsWith('iVBOR')?'image/png':'image/jpeg'};
}

function summarizeGuidance(g:BattleGuidance){
 return{
  spanKm:[g.theaterSpanKm.width,g.theaterSpanKm.height],
  cellKm:g.gridCellKm,
  scale:g.scaleAttenuation,
  pressureSpeedMultiplier:g.pressureSpeedMultiplier,
  encKm:g.encirclementJudgmentKm,
  ...(g.maxCityAdvanceKm!==undefined?{cityKm:g.maxCityAdvanceKm}:{}),
  push:{
   probe:g.recommendedProbePressure0to100,
   steady:g.recommendedSteadyPressure0to100,
   heavy:g.recommendedBreakthroughPressure0to100
  },
  defaultDur:g.defaultPushDuration
 };
}

function battleOpening(t:BattleTelemetry,g:BattleGuidance,verbose:boolean){
 return verbose?{...summarizeTelemetry(t,{includeCities:8}),guidance:summarizeGuidance(g)}:
  {...summarizeTelemetry(t,{compactCommands:true}),dur:t.duration};
}

function summarizeSettlementPreview(preview:any){
 if(!preview||typeof preview!=='object')return preview;
 const {borders,countryBorders,sequence,claims,...rest}=preview;
 const countryBorderCounts=countryBorders&&typeof countryBorders==='object'
  ?Object.fromEntries(Object.entries(countryBorders as Record<string,unknown[]>).map(([k,v])=>[k,Array.isArray(v)?v.length:0]))
  :undefined;
 const compactSeq=sequence&&typeof sequence==='object'
  ?{
    duration:sequence.duration,
    ...(sequence.ratify!==undefined?{ratify:sequence.ratify}:{}),
    ...(sequence.shapes&&typeof sequence.shapes==='object'
     ?{shapeKeys:Object.keys(sequence.shapes)}
     :{})
   }
  :undefined;
 return{
  ...rest,
  ...(Array.isArray(claims)?{claims:claims.map(({geometry:_,...claim}:any)=>claim)}:{}),
  ...(Array.isArray(borders)?{polygonCounts:borders.map((p:unknown)=>Array.isArray(p)?p.length:0)}:{}),
  ...(countryBorderCounts?{countryBorderCounts}:{}),
  ...(compactSeq?{sequence:compactSeq}:{})
 };
}

function politicalReceipt(result:any){
 const tr=result.transition;
 return {ok:true,id:tr?.id??result.session,t:tr?.time??result.time??result.telemetry?.time,dur:tr?.duration??result.settlementDuration,factions:result.factions};
}

function summarizeTransition(tr:any){
 if(!tr||typeof tr!=='object')return tr;
 const {settlement,...rest}=tr;
 return{
  ...rest,
  ...(settlement?{settlement:summarizeSettlementPreview(settlement)}:{})
 };
}

function politicalResult(res:{summary:any;imageBase64?:string},verbose:boolean){
 const {transition,factions}=res.summary;
 const compact=verbose?{transition:summarizeTransition(transition),factions}:politicalReceipt(res.summary);
 const img=imageBlock(res.imageBase64);
 return {content:[{type:'text',text:JSON.stringify(compact)},...(img?[img]:[])]};
}

function sanitizeArbitrationPayload(raw:any,args:any={}){
 if(!raw||typeof raw!=='object')return raw;
 const action=String(args?.action||'');
 const verbose=args?.verbose===true;
 const compactMode=!verbose&&['begin','status','preview','annex'].includes(action);
 const wantCandidates=args?.includeCandidates===true||(args?.includeCandidates!==false&&(action==='begin'||action==='status'));
 const wantLevel=String(args?.level||'1');
 const fromFilter=args?.from?String(args.from):undefined;
 const out:Record<string,any>={...raw};
 if(out.preview){
  if(compactMode){
   const p=out.preview;
   out.preview={
    claimsCount:Array.isArray(p.claims)?p.claims.length:0,
    ...(Array.isArray(p.claims)&&p.claims.length?{claims:p.claims.map((c:any)=>({point:c.point,level:c.level,name:c.name,from:c.from,to:c.to}))}:{}),
    ...(p.annex?{annex:p.annex}:{})
   };
  }else{
   out.preview=summarizeSettlementPreview(out.preview);
  }
 }
 if(compactMode&&out.phase!=='confirmed'){
  delete out.telemetry;
 }else if(out.telemetry&&typeof out.telemetry==='object'&&Array.isArray(out.telemetry.cities)){
  out.telemetry=summarizeTelemetry(out.telemetry);
 }
 if(out.transition)out.transition=summarizeTransition(out.transition);
 if(out.deferredCandidates){
  delete out.candidates;
  out.candidatesOmitted=true;
 }else if(Array.isArray(out.candidates)){
  const all=out.candidates as any[];
  const limit=Math.max(1,Math.min(200,Number(args?.candidateLimit||120)));
  const eligible:any[]=[];
  let adm1=0,adm2=0;
  for(const candidate of all){
   if(fromFilter&&candidate.from!==fromFilter)continue;
   const level=candidate.level;
   if(level===1)adm1++;
   if(level===2)adm2++;
   if(wantCandidates&&(wantLevel==='all'||level===(wantLevel==='2'?2:1))){
    if(!verbose&&!inSettlementTheater(candidate,args.frontBounds))continue;
    eligible.push(candidate);
   }
  }
  out.candidateCounts={total:all.length,adm1,adm2};
  if(!wantCandidates){
   delete out.candidates;
   out.candidatesOmitted=true;
  }else{
   const border=(c:any)=>Number(Boolean(c.bordersRecipients?.length||c.bordersRecipient));
   eligible.sort((a,b)=>border(b)-border(a)||Number(Boolean(b.occupied))-Number(Boolean(a.occupied))||(b.area??0)-(a.area??0));
   const chosen=eligible.slice(0,limit);
   if(eligible.length>chosen.length)out.candidatesTruncated=eligible.length;
   out.candidateCounts.returned=chosen.length;
   out.candidates=chosen.map(c=>verbose?c:{
    level:c.level,point:c.point,...(c.id?{id:c.id}:{}),
    ...(c.bordersRecipients?.length?{to:c.bordersRecipients}:{}),
    ...(c.awards?.length?{awards:c.awards}:{})
   });
  }
 }
 return out;
}

function compactBattleScriptCode(code:string){
 const out:string[]=[];
 const lines=code.split(/\r?\n/);
 // Only collapse a generated card if every serialized field except its ID matches an authored card.
 const event=/^(@[\d.]+ event) id="((?:\\.|[^"\\])*)" (.*)$/;
 const authored=new Set<string>();
 for(const line of lines){
  const match=event.exec(line);
  if(match?.[2].startsWith('evt-'))authored.add(match[1]+' '+match[3]);
 }
 for(const line of lines){
  const card=event.exec(line);
  if(card?.[2].startsWith('auto-tr-')&&authored.has(card[1]+' '+card[3]))continue;
  const m=line.match(/^(@\d+(?:\.\d+)?\s+transition\s+|settlement\s+)(\{.*\})$/);
  if(!m){out.push(line);continue;}
  try{
   const obj=JSON.parse(m[2]);
   if(obj&&typeof obj==='object'){
    if(Array.isArray(obj.split?.regions)){
     const {regions,...split}=obj.split;
     obj.split={...split,regionCount:regions.length};
    }
    if('settlement' in obj&&obj.settlement)obj.settlement=summarizeSettlementPreview(obj.settlement);
    else if('borders' in obj||'countryBorders' in obj||'sequence' in obj){
     const compact=summarizeSettlementPreview(obj);
     Object.keys(obj).forEach(k=>delete obj[k]);
     Object.assign(obj,compact);
    }
    out.push(m[1]+JSON.stringify(obj));
    continue;
   }
  }catch{}
  out.push(line);
 }
 return out.join('\n');
}

function previewWidth(value:unknown){
 if(value===undefined)return 960;
 if(typeof value!=='number'||!Number.isInteger(value)||value<0||value>4096)throw Error('previewWidth 须为 0..4096 的整数');
 return value;
}
type BattleCommand=Exclude<(typeof battleDiplomacyTools|typeof battleDirectingTools)[number]['name'],'nomos_validate_script'>|'nomos_arbitrate';
export const battleToolHandlers:Record<BattleCommand,(args:any,context:BattleToolContext)=>Promise<{content:any[]}>>={
 async nomos_settlement_status(args,{director}){
  const snapshot=director.getSettlementStatus();
  const result=sanitizeArbitrationPayload(snapshot,{
   ...args,action:'status',includeCandidates:args?.includeCandidates===true,frontBounds:director.currentTelemetry?.frontBounds??director.currentTelemetry?.sceneBounds
  });
  return{content:[{type:'text',text:JSON.stringify(result)}]};
 },
 async [battleMcpCommands.finish](args,{director}){
  const wantImage=args?.includeImage===true;
  const {summary,imageBase64}=await director.finishSettlement({...args,includeImage:wantImage});
  const img=imageBlock(imageBase64,wantImage);
  return{content:[{type:'text',text:JSON.stringify(args?.action==='confirm'&&!args.verbose?politicalReceipt(summary):summary)},...(img?[img]:[])]};
 },
 async [battleMcpCommands.provinces](args,{director}){
  const wantImage=args?.confirm?args.includeImage===true:args?.includeImage!==false;
  const res=await director.redrawProvinces({...args,confirm:args?.confirm??false,includeImage:wantImage});
  const {imageBase64,provinces=[],claims,subject,session,revision,view}=res as any;
  const modified=args?.provinces!==undefined||Boolean(args?.annex);
  const items=()=>provinces.filter((p:any)=>view||args?.verbose===true||p.selected||
   ((!subject||subject===p.originalOwner)&&(p.occupied||p.bordersEnemy)))
   .sort((a:any,b:any)=>Number(Boolean(b.bordersEnemy))-Number(Boolean(a.bordersEnemy)))
   .map((p:any)=>args?.verbose?p:{point:p.point,level:p.level,...(p.to?{to:p.to}:{}),...(p.label?{label:p.label}:{}),
    ...(p.recipients?.length?{recipients:p.recipients}:{}),...(p.selected?{selected:true}:{})});
  const compact=res.phase==='confirmed'
   ?politicalReceipt({...res,factions:director.currentTelemetry?.factions})
   :res.phase==='cancelled'
    ?{phase:res.phase,t:res.time}
    :{phase:res.phase,session,revision,claimsCount:claims?.length??0,...(modified&&claims?.length?{claims}:{}),...(view?{view}:{}),...(!modified||view||args?.verbose?{items:items()}:{})};
  const img=imageBlock(imageBase64,wantImage);
  return{content:[{type:'text',text:JSON.stringify(compact)},...(img?[img]:[])]};
 },
 async [battleMcpCommands.counties](args,{director}){
  const res=await director.redrawCounties(args||{});
  const {imageBase64,counties,province,claims,pair,...rest}=res as any;
  const compact=res.phase==='confirmed'
   ?{phase:res.phase,t:res.time,claimsCount:claims?.length??0,videoDuration:(res as any).videoDuration,settlementDuration:(res as any).settlementDuration}
   :{...rest,province,claimsCount:claims?.length??0,claims,items:counties??[]};
  const img=imageBlock(imageBase64,args?.includeImage!==false);
  return{content:[{type:'text',text:JSON.stringify(compact)},...(img?[img]:[])]};
 },
 async [battleMcpCommands.cut](args,{director}){
  const res=await director.cutCounty(args||{});
  const {imageBase64,bounds:_,claims,pair,...rest}=res as any;
  const compact={...rest,claimsCount:claims?.length??0,claims};
  const img=imageBlock(imageBase64,args?.includeImage!==false);
  return{content:[{type:'text',text:JSON.stringify(compact)},...(img?[img]:[])]};
 },
 async nomos_arbitrate(args,{director,hostUrl}){
  let s;
  if(args.session&&args.session!==director.activeArbitration){
   const url=await hostUrl();
   const r=await fetch(url+'/arbitration',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args)});
   s=await r.json();if(!r.ok)throw Error(s.error);
  }else s=await director.arbitrate(args);
  const compact=sanitizeArbitrationPayload(s,args);
  return{content:[{type:'text',text:JSON.stringify({...compact,webUrl:(await hostUrl())+'/?arbitration='+encodeURIComponent(s.session)})}]};
 },
 async [battleMcpCommands.faction](args,{director}){
  const action=String(args?.action||'');
  const wantImage=args?.includeImage===true||args?.includeImage!==false&&['begin','preview','annex'].includes(action)&&!args?.noCession;
  const res=action==='assign'
   ?await director.setAlliance({...args,includeImage:wantImage})
   :await director.switchFaction({...(args||{}),includeImage:wantImage});
  if(res.summary.transition||res.summary.phase==='confirmed')return politicalResult(res,args?.verbose===true);
  const compact=res.summary.changed===false?{changed:false,factions:res.summary.factions}:sanitizeArbitrationPayload(res.summary,{...args,frontBounds:director.currentTelemetry?.frontBounds??director.currentTelemetry?.sceneBounds});
  const content:any[]=[{type:'text',text:JSON.stringify(compact)}];
  const img=imageBlock(res.imageBase64,wantImage);
  if(img)content.push(img);
  return{content};
 },
 async [battleMcpCommands.peace](args,{director}){
  const state=await director.separatePeace({country:args?.country,reason:args?.reason});
  const compact=sanitizeArbitrationPayload(state,{action:'status',includeCandidates:false});
  return{content:[{type:'text',text:JSON.stringify(compact)}]};
 },
 async nomos_direct_annex(args,{director}){
  const res=await director.directAnnex({...args,includeImage:args?.includeImage===true});
  return politicalResult(res,args?.verbose===true);
 },
 async nomos_continue_battle(args,{director}){
  const wantImage=args?.includeImage!==false;
  const res=await director.continueAfterSettlement(wantImage);
  const compact={...res.summary,transition:res.summary.transition?summarizeTransition(res.summary.transition):null,telemetry:summarizeTelemetry(res.summary.telemetry)};
  const content:any[]=[{type:'text',text:JSON.stringify(compact)}];
  const img=imageBlock(res.imageBase64,wantImage);
  if(img)content.push(img);
  return{content};
 },
 async nomos_split_country(args,{director}){
  const res=await director.splitCountry({...args,includeImage:args?.includeImage===true});
  return politicalResult(res,args?.verbose===true);
 },
 async nomos_set_capital(args,{director}){
  const res=await director.setCapital({...args,includeImage:args?.includeImage===true});
  return politicalResult(res,args?.verbose===true);
 },
 async nomos_merge_countries(args,{director}){
  const res=await director.mergeCountries({...args,includeImage:args?.includeImage===true});
  return politicalResult(res,args?.verbose===true);
 },
 async nomos_write_chronicle(args,{director}){
  const wantImage=args?.includeImage===true;
  const res=await director.writeChronicle({...(args||{}),includeImage:wantImage});
  const content:any[]=[{type:'text',text:JSON.stringify({ok:true,id:res.id,t:res.time})}];
  const img=imageBlock(res.imageBase64,wantImage);
  if(img)content.push(img);
  return{content};
 },
 async nomos_set_country_color(args,{director}){
  const a=args||{};
  const wantImage=a.includeImage===true;
  const res=await director.writeChronicle({...countryColorChronicle(a),includeImage:wantImage});
  const content:any[]=[{type:'text',text:JSON.stringify({ok:true,id:res.id,t:res.time})}];
  const img=imageBlock(res.imageBase64,wantImage);
  if(img)content.push(img);
  return{content};
 },
 async nomos_list_countries(args,{director}){
  let list=await director.listCountries();
  if(args?.filters!==undefined&&(!Array.isArray(args.filters)||args.filters.some((term:unknown)=>typeof term!=='string')))throw Error('filters 须为字符串数组');
  const filters=[args?.filter??args?.query??'',...(args?.filters??[])]
   .flatMap(term=>String(term).split('|')).map(term=>term.trim().toLowerCase()).filter(Boolean);
  if(filters.length)list=list.filter(c=>filters.some(term=>[c.id,c.name,c.zhName].some(name=>name.toLowerCase().includes(term))));
  const {rows,...page}=pageOf(list,args,35,300);
  return{content:[{type:'text',text:JSON.stringify({...page,countries:rows.map(c=>({id:c.id,zh:c.zhName,nb:c.neighbors}))})}]};
 },
 async nomos_start_battle(args,{director}){
  const {fieldStrength:_fs,temperature:_t,temperatureMin:_tmin,surgeKm:_sk,camera:_cam,...safeArgs}=args??{};
  const res=await director.startBattle({...safeArgs,previewWidth:previewWidth(args?.previewWidth),showArrows:false});
  const img=imageBlock(res.imageBase64,true);
  return{
   content:[
    {type:'text',text:JSON.stringify({...battleOpening(res.telemetry,res.guidance,args?.verbose===true),...(res.music?.length?{musicCues:res.music.length}:{})})},
    ...(img?[img]:[])
   ]
  };
 },
 async nomos_resume_battle(args,{director}){
  const res=await director.resumeBattle({...args,previewWidth:previewWidth(args?.previewWidth),showArrows:false,includeScriptCode:false});
  const img=imageBlock(res.imageBase64,args?.includeImage!==false);
  return{
   content:[
    {type:'text',text:JSON.stringify({...battleOpening(res.telemetry,res.guidance,args?.verbose===true),scriptBytes:res.scriptBytes})},
    ...(img?[img]:[])
   ]
  };
 },
 async [battleMcpCommands.orders](args,{director}){
  const wantImage=args?.includeImage!==false;
  const {dynamics:_dyn,camera:_cam,...safeArgs}=args??{};
  const res=await director.issueCommands({...safeArgs,previewWidth:previewWidth(args?.previewWidth),showArrows:false,includeImage:wantImage});
  const img=imageBlock(res.imageBase64,wantImage);
  return{
   content:[
    {type:'text',text:JSON.stringify({...(args?.verbose&&res.resolvedOrders>0?{orders:res.resolvedOrders}:{}),...(args?.verbose&&args?.music?{musicCues:res.music?.length??0}:{}),...summarizeTelemetry(res.telemetry,{orderReceipt:true,compactCommands:args?.verbose!==true})})},
    ...(img?[img]:[])
   ]
  };
 },
 async nomos_write_situation(args,{director}){
  const res=await director.writeSituation(args);
  const content:any[]=[{type:'text',text:JSON.stringify(summarizeTelemetry(res.telemetry))}];
  const img=imageBlock(res.imageBase64,args?.includeImage!==false);
  if(img)content.push(img);
  return{content};
 },
 async nomos_undo_round(args,{director}){
  const tel=await director.undoRound();
  return {content:[{type:'text',text:JSON.stringify(summarizeTelemetry(tel,{compactStep:true}))}]};
 },
 async [battleMcpCommands.timeline](args,{director}){
  const wantImage=args?.includeImage!==false;
  const res=await director.stepOrSeek({...args,previewWidth:previewWidth(args?.previewWidth),showArrows:false,includeImage:wantImage});
  const img=imageBlock(res.imageBase64,wantImage);
  return{
   content:[
    {type:'text',text:JSON.stringify(summarizeTelemetry(res.telemetry,{compactStep:args?.verbose!==true,includeAnchorLocations:!wantImage}))},
    ...(img?[img]:[])
   ]
  };
 },
 async nomos_get_script(args,{director}){
  if(args?.fromTime!==undefined&&(!Number.isFinite(args.fromTime)||args.fromTime<0))throw Error('fromTime 须为非负秒数');
  if(args?.tailLines!==undefined&&(!Number.isSafeInteger(args.tailLines)||args.tailLines<1))throw Error('tailLines 须为正整数');
  const res=await director.getScript(args?.savePath,args?.summaryOnly===true);
  if(args?.summaryOnly===true){
   const {meta,orders,transitions=[],music=[],settlement}=res.script;
   const {view:_view,...header}=meta;
   return {content:[{type:'text',text:JSON.stringify({
    meta:header,orders:orders.length,
    transitions:{count:transitions.length,recent:transitions.slice(-5).map(t=>({t:t.time,kind:t.kind??'switch',country:t.country,treaty:Boolean(t.settlement)}))},
    music:{cues:music.length,tracks:[...new Set(music.flatMap(c=>c.track?[c.track]:[]))].slice(0,5)},
    settlement:settlement?{t:settlement.time,claims:settlement.claims.length}:null,
    ...(args.savePath?{savedPath:args.savePath}:{})
   })}]};
  }
  if(args?.includeCode===false||(args?.savePath&&args?.includeCode!==true)){
   const lines=res.code.split(/\r?\n/);
   return{content:[{type:'text',text:JSON.stringify({
    ...(args?.savePath?{savedPath:args.savePath}:{}),
    bytes:Buffer.byteLength(res.code,'utf8'),
    lines:lines.length,
    duration:res.script.meta.duration,
    transitions:res.script.transitions?.length??0,
    chronicles:res.script.chronicles?.length??0
   })}]};
  }
  let code=res.code;
  if(args?.fromTime!==undefined||args?.tailLines!==undefined){
   let lines=code.trimEnd().split(/\r?\n/);
   if(args.fromTime!==undefined)lines=lines.filter(line=>{
    const match=/^@([\d.]+)\s/.exec(line);
    const time=match?Number(match[1]):line.startsWith('settlement ')?res.script.settlement?.time:undefined;
    return time!==undefined&&time>=args.fromTime;
   });
   if(args.tailLines!==undefined)lines=lines.slice(-args.tailLines);
   code=lines.join('\n');
  }
  return{content:[{type:'text',text:args?.includePolygons===true?code:compactBattleScriptCode(code)}]};
 },
 async nomos_list_bgm(args,{director}){
  const category=typeof args?.category==='string'?args.category.trim().toLowerCase()||undefined:args?.category;
  if(category!==undefined&&!BGM_CATEGORIES.some(value=>value===category))throw Error(`category 须为 ${BGM_CATEGORIES.join('、')}`);
  const tracks=await director.listBgm({...args,category,compact:args?.compact!==false});
  const {rows,...page}=pageOf(tracks,args,25,300);
  return{content:[{type:'text',text:JSON.stringify({
   ...page,
   tracks:rows.map(t=>args?.compact!==false?`${t.shortRef??t.relPath}|${t.durationSec===undefined?'':Math.round(t.durationSec)}`:({
    track:t.relPath,
    title:t.titleZh||t.file,
    ...(t.countryZh||t.iso3?{country:t.countryZh||t.iso3}:{}),
    ...(t.category?{cat:t.category}:{}),
    ...(t.durationSec!==undefined?{dur:Math.round(t.durationSec)}:{}),
    ...(t.auditionedRanges?.length?{heard:t.auditionedRanges}:{})
   }))
  })}]};
 },
 async nomos_listen_bgm(args,{director}){
  const batch=args?.tracks!==undefined;
  const inputs=batch?args.tracks:[args?.track];
  if(batch&&args.track!==undefined||!Array.isArray(inputs)||!inputs.length)
   throw Error('请传入 track 或非空曲目列表 tracks');
  const tracks=inputs.map(item=>typeof item==='string'?{track:item}:item);
  if(tracks.some(item=>typeof item?.track!=='string'||!item.track.trim()))
   throw Error('请传入 track 或非空曲目列表 tracks');
  const results=[],audio=[];
  for(const item of tracks){
   const {track,startSec=args.startSec,durationSec=args.durationSec,mode=args.mode,full=args.full}=item;
   try{
    const {audioBase64,sourcePath:_,previewPath:__,info:___,...meta}=await director.listenBgm({track,startSec,durationSec,mode,full,includeAudio:args.includeAudio});
    results.push(args.verbose===true?meta:{track:meta.track,dur:meta.sourceDurationSec,
     clips:meta.recommendedClips.map(clip=>[clip.startSec,clip.endSec,clip.avgRmsDb]),unlocked:meta.allAuditionedRanges});
    if(audioBase64)audio.push({type:'audio',data:audioBase64,mimeType:'audio/mpeg'});
   }catch(error){
    if(!batch)throw error;
    results.push({track,error:error instanceof Error?error.message:String(error)});
   }
  }
  const content=[{type:'text',text:JSON.stringify(batch?{tracks:results}:results[0])},...audio];
  return{content};
 },
 async nomos_set_bgm(args,{director}){
  const res=await director.setBgm(args||{});
  if(res.action==='preview'){
   const previewRes=res as {action:'preview';previewPath:string;window:[number,number];segments:unknown[];audioBase64?:string};
   const {audioBase64,previewPath:_,...meta}=previewRes;
   const content:any[]=[{type:'text',text:JSON.stringify(meta)}];
   if(audioBase64)content.push({type:'audio',data:audioBase64,mimeType:'audio/mpeg'});
   return{content};
  }
  return{content:[{type:'text',text:JSON.stringify(res)}]};
 },
};
