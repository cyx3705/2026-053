import {battleMcpCommands} from '../contracts/command-bindings.js';
import {randomUUID} from 'node:crypto';
import type {ServerResponse} from 'node:http';
import type {NomosDirector} from './director.js';
import type {BattleTelemetry} from '../contracts/battle-script.js';
import type {Point,SharedMapFrame} from '../../b-code-对战宿主/contracts/index.js';

type Result={content:any[]};
type Call=(tool:string,args:any)=>Promise<Result>;
type Receipt={id:string;action:string;time:number;revision:number;description:string};
type Pending={apply:()=>Promise<void>};
type Camera=BattleTelemetry['camera'];
const political=new Map([['faction',battleMcpCommands.faction],['peace',battleMcpCommands.peace],['provinces',battleMcpCommands.provinces],['counties',battleMcpCommands.counties],['cut',battleMcpCommands.cut],['finish_settlement',battleMcpCommands.finish]]);
const replacement=new Set(['nomos_start_battle','nomos_resume_battle']);
const rounds=new Set<string>([battleMcpCommands.orders,battleMcpCommands.timeline]);
const simulationTextOnly=new Set<string>([...replacement,...rounds]);
const sceneTools=new Set([...replacement,...rounds,...political.values(),'nomos_direct_annex','nomos_split_country','nomos_set_capital','nomos_merge_countries','nomos_arbitrate','nomos_continue_battle','nomos_set_bgm','nomos_write_chronicle','nomos_set_country_color','nomos_undo_round']);
const politicalTools=new Set([...political.values(),'nomos_direct_annex','nomos_split_country','nomos_set_capital','nomos_merge_countries','nomos_arbitrate','nomos_continue_battle']);

export class LiveSession {
 handlesTool(name:string){
  return sceneTools.has(name)||name==='nomos_get_script'||name==='nomos_settlement_status'||name==='nomos_system_status';
 }
 private session='';
 private revision=0;
 private frame=0;
 private time=0;
 private phase:'empty'|'waiting'|'advancing'='empty';
 private field='';
 private geometry:Buffer<ArrayBufferLike>=Buffer.alloc(0);
 private geometryId=0;
 get terrain(){return this.geometry;}
 get currentGeometryId(){return this.geometryId;}
 private history?:string;
 private historyId=0;
 private fieldBytes?:Buffer;
 private historyBytes?:Buffer;
 // Embed the packed JSON directly. A frame can serve many viewers without escaping
 // and encoding the same multi-megabyte strings for every HTTP response.
 sendMap(res:ServerResponse,knownHistory:string|null,session:string|null){
  const header=Buffer.from(JSON.stringify({...this.state,geometryId:this.geometryId,historyId:this.historyId}).slice(0,-1)+',"field":');
  const field=this.fieldBytes??=Buffer.from(this.field||'null');
  const needsHistory=this.history!==undefined&&(session!==this.session||knownHistory!==String(this.historyId));
  const history=needsHistory?(this.historyBytes??=Buffer.from(this.history!)):undefined;
  const historyKey=',"history":';
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':header.length+field.length+(history?historyKey.length+history.length:0)+1,
   'X-Nomos-Session':this.session,'X-Nomos-Geometry':this.geometryId});
  res.write(header);res.write(field);
  if(history){res.write(historyKey);res.write(history);}
  res.end('}');
 }
 mapFor(knownHistory:string|null,session:string|null){
  const map={...this.state,geometryId:this.geometryId,field:this.field};
  if(this.history===undefined)return map;
  if(knownHistory===null){
   // Older viewers read one self-contained JSON object from field.
   if(this.history!=='{}')map.field=this.field.slice(0,-1)+','+this.history.slice(1);
   return map;
  }
  const cached=session===this.session&&knownHistory===String(this.historyId);
  return {...map,historyId:this.historyId,history:cached?undefined:this.history};
 }
 private cameras=new Map<number,Camera>();
 private viewers=new Map<ServerResponse,{frames:boolean;lastEvent:number;lastSession?:string}>();
 private eventId=0;
 private work=Promise.resolve();
 private pending:Pending[]=[];
 private receipts=new Map<string,Promise<Receipt>>();
 private edits:Receipt[]=[];
 private invalidated=false;
 private geometryVersion=0;
 private replacing=false;
 private interrupted=false;
 private playbackRate:number|undefined;
 private clockTime=0;
 private clockWall=0;
 private paceRound=false;
 private undoFrame?:{time:number;field:string;history?:string;geometry:Buffer<ArrayBufferLike>;revision:number};
 private lastUndoRevision=0;

 private clockAt(now:number){return this.clockTime+(now-this.clockWall)*(this.playbackRate??1)/1000;}
 private async waitForTime(target:number){
  while(this.paceRound&&!this.pending.length){
   const ms=(target-this.clockAt(performance.now()))*1000/(this.playbackRate??1);
   if(ms<=0)return;
   await new Promise(resolve=>setTimeout(resolve,Math.min(40,ms)));
  }
 }

 constructor(private url:string,private director:NomosDirector,private call:Call,private summarize:(t:BattleTelemetry,mode?:'step'|'commands'|'verboseCommands')=>object){
  director.onLiveFrame=async(time,camera,map)=>{
   if(this.phase!=='advancing')return false;
   await this.waitForTime(time);
   this.publish(time,camera,map);
   this.interrupted=this.pending.length>0;
   return this.interrupted;
  };
 }
 get state(){
  return {session:this.session,revision:this.revision,frame:this.frame,time:this.time,phase:this.phase,playbackRate:this.playbackRate,
   ...(this.undoFrame?.revision===this.revision?{undoTo:this.undoFrame.time}:{}),
   webUrl:this.session?this.url+'/?live='+encodeURIComponent(this.session):null};
 }
 private serial<T>(fn:()=>Promise<T>){
  const next=this.work.then(fn);
  this.work=next.then(()=>{},()=>{});
  return next;
 }
 private publish(time:number,camera:Camera,map:Omit<SharedMapFrame,'geometry'>&{geometry?:string|Buffer}){
  this.time=time;
  this.field=map.field;
  this.fieldBytes=undefined;
  if(map.history!==undefined&&map.history!==this.history){this.history=map.history;this.historyBytes=undefined;this.historyId++;}
  if(map.geometry){this.geometry=typeof map.geometry==='string'?Buffer.from(map.geometry):map.geometry;this.geometryId++;}
  this.cameras.set(++this.frame,{...camera});
  if(this.cameras.size>256)this.cameras.delete(this.frame-256);
  this.broadcast();
 }
 private send(viewer:ServerResponse){
  const sub=this.viewers.get(viewer);
  if(!sub||viewer.destroyed||viewer.writableNeedDrain||sub.lastEvent===this.eventId)return;
  if(!sub.frames&&sub.lastSession===this.session)return;
  sub.lastEvent=this.eventId;sub.lastSession=this.session;
  viewer.write('data: '+JSON.stringify(this.state)+'\n\n');
 }
 private broadcast(){this.eventId++;for(const viewer of this.viewers.keys())this.send(viewer);}
 subscribe(viewer:ServerResponse,frames=true){
  viewer.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
  this.viewers.set(viewer,{frames,lastEvent:-1});
  // Slow viewers skip obsolete frames. Always deliver the final frame after a drain.
  viewer.on('drain',()=>this.send(viewer));
  viewer.on('close',()=>this.viewers.delete(viewer));
  this.send(viewer);
 }
 close(){this.paceRound=false;for(const viewer of this.viewers.keys())viewer.end();this.viewers.clear();}
 private async drain(){
  const cutoff=this.pending.splice(0);
  for(const edit of cutoff)await edit.apply();
 }
 private async capture(resume=false){
  const tel=this.director.currentTelemetry;
  if(tel)this.publish(this.director.currentDisplayTime??tel.time,tel.camera,await this.director.currentMap(resume));
 }
 private async callScene(name:string,args:any){
  if(name!==battleMcpCommands.finish)return this.call(name,args);
  const session=this.director.activeArbitration;
  try{return await this.call(name,args);}
  catch(error){
   if(!session||this.director.activeArbitration)throw error;
   // The draft closed before rendering or persistence reported a failure.
   this.revision++;this.geometryVersion++;this.cameras.clear();this.invalidated=true;
   this.undoFrame=undefined;this.director.forgetRound?.();
   try{
    if(this.director.currentTelemetry)await this.capture();
    else this.broadcast();
   }catch{this.broadcast();}
   throw Error('草案已关闭，请检查当前战局。'+(error instanceof Error?error.message:String(error)),{cause:error});
  }
 }

 async tool(name:string,args:any={},viewerPlayback=false):Promise<Result>{
  const listsMusic=name==='nomos_set_bgm'&&(args?.action==='list'||(args?.action==null&&!args?.cues&&!args?.cue&&!args?.track&&!args?.kind));
  if(!sceneTools.has(name)||listsMusic){
   const run=()=>this.call(name,args);
   const result=name==='nomos_get_script'||name==='nomos_settlement_status'||listsMusic?await this.serial(run):await run();
   if(name==='nomos_system_status'){
    const item=result.content[0];
    item.text=JSON.stringify({...JSON.parse(item.text),live:this.session?this.state:{phase:'empty'}});
   }
   return result;
  }
  return this.serial(async()=>{
   const isNew=replacement.has(name),round=rounds.has(name);
   await this.drain();
   if(name==='nomos_undo_round'){
    const saved=this.undoFrame;
    if(!saved||saved.revision!==this.revision||args.expectedRevision!==undefined&&args.expectedRevision!==this.revision)throw Error('没有与当前版本匹配的上一轮快照');
    const result=await this.call(name,args);
    const tel=this.director.currentTelemetry!;
    this.undoFrame=undefined;this.director.forgetRound();this.revision++;this.geometryVersion++;
    this.lastUndoRevision=this.revision;
    this.cameras.clear();this.edits=[];this.invalidated=false;
    if(saved.history===undefined&&this.history!==undefined){this.history=undefined;this.historyBytes=undefined;this.historyId++;}
    this.publish(saved.time,tel.camera,{field:saved.field,history:saved.history,geometry:saved.geometry===this.geometry?undefined:saved.geometry});
    const item=result.content[0];item.text=JSON.stringify({...JSON.parse(item.text),live:{revision:this.revision,frame:this.frame}});
    return result;
   }
   const revMismatch=args.expectedRevision!==undefined&&args.expectedRevision!==this.revision;
   if(revMismatch&&(name===battleMcpCommands.faction||name===battleMcpCommands.peace||name===battleMcpCommands.finish))throw Error('共享战局版本已变化，请读取当前状态后重试');
   const canRebase=name===battleMcpCommands.orders&&args.autoRebase!==false&&!this.invalidated&&
    (args.expectedRevision===undefined||args.expectedRevision>=this.lastUndoRevision);
   const rebased=Boolean(round&&this.session&&revMismatch&&canRebase);
   const stale=Boolean(round&&this.session&&((this.invalidated&&!viewerPlayback)||(revMismatch&&!canRebase)));
   const previousSnapshot=this.director.roundSnapshot;
   const beforeRound=round&&!stale?{time:this.time,field:this.field,history:this.history,geometry:this.geometry,revision:this.revision}:undefined;
   this.replacing=isNew;
   this.interrupted=false;
   if(round&&!stale){
    this.clockTime=this.time;this.clockWall=performance.now();
    this.paceRound=args.seekTo===undefined&&args.rewindTo===undefined&&(viewerPlayback||Array.from(this.viewers.values()).some(v=>v.frames));
    this.phase='advancing';this.broadcast();
   }
   try{
    const result:Result=stale?{content:[{type:'text',text:'{}'}]}:await this.callScene(name,args);
    const item=result.content[0],original=JSON.parse(item.text);
    if(name===battleMcpCommands.faction&&args.action==='assign'&&original.changed===false){
     item.text=JSON.stringify({...original,live:{revision:this.revision,frame:this.frame}});
     return result;
    }
    if(this.paceRound&&this.director.currentTelemetry)await this.waitForTime(this.director.currentTelemetry.time);
    if(isNew){
     this.lastUndoRevision=0;
     this.playbackRate=undefined;
     this.session=randomUUID();this.edits=[];this.receipts.clear();this.cameras.clear();this.history=undefined;
     this.historyBytes=undefined;this.geometryVersion++;this.invalidated=false;
    }else if(!stale&&(politicalTools.has(name)||name===battleMcpCommands.timeline&&(args.rewindTo!==undefined||args.seekTo<this.time))){
     this.geometryVersion++;this.cameras.clear();
    }
    if(!stale)this.revision++;
    const before=this.edits.length;
    await this.drain();
    const edited=this.edits.length!==before;
    const contentEdited=edited&&this.edits.slice(before).some(edit=>edit.action!=='pause');
    if(!stale){
     if(beforeRound&&!contentEdited&&this.director.roundSnapshot!==previousSnapshot)this.undoFrame={...beforeRound,revision:this.revision};
     else if(!edited&&args.action==='status'&&[battleMcpCommands.faction,'nomos_arbitrate'].includes(name)&&this.undoFrame)this.undoFrame.revision=this.revision;
     else{this.undoFrame=undefined;this.director.forgetRound?.();}
    }
    this.phase='waiting';
    const image=result.content.find(item=>item.type==='image');
    await this.capture(name==='nomos_resume_battle'&&!edited);
    const tel=this.director.currentTelemetry;
    const reason=stale?'state_changed':edited?'human_edit':this.interrupted?'edit_rejected':name===battleMcpCommands.timeline&&args.rewindTo!==undefined?'rewind':'decision_point';
    const step=name===battleMcpCommands.timeline;
    let summary=original;
    if((stale||edited)&&tel&&(round||!original.ok)){
     summary={...(round?{}:original),...this.summarize(tel,round&&!step?(args.verbose?'verboseCommands':'commands'):step&&!args.verbose?'step':undefined)};
     if(round&&!stale){
      for(const key of ['orders','musicCues'])if(original[key]!==undefined)summary[key]=original[key];
      if(original.t===tel.time&&original.red===tel.shares.red&&original.blue===tel.shares.blue){
       for(const key of ['dRed','captured','capturedMore','done','doneMore'])if(original[key]!==undefined)summary[key]=original[key];
      }
     }
    }
    const textOnlyDefault=original.ok===true||name==='nomos_write_chronicle'||name==='nomos_set_country_color'||
     name===battleMcpCommands.finish||name===battleMcpCommands.faction&&args.action==='status';
    const wantAutoImage=!simulationTextOnly.has(name)&&(textOnlyDefault?args.includeImage===true:args.includeImage!==false);
    const opening=name==='nomos_start_battle';
    const humanEdits=this.edits.length?(args.verbose===true?this.edits:{count:this.edits.length,latestTime:this.edits.at(-1)!.time}):undefined;
    const shortReceipt=name===battleMcpCommands.orders||original.ok===true;
    const liveDetails={
     ...(opening?{session:this.session,frame:this.frame}:{}),
     ...(this.undoFrame?.revision===this.revision?{undoTo:this.undoFrame.time}:{}),
     ...(reason!=='decision_point'?{stopReason:reason}:{}),...(rebased?{rebased:true}:{}),
     ...(humanEdits?{humanEdits}:{})
    };
    const includeLive=!shortReceipt||args.verbose||Object.keys(liveDetails).length>0;
    item.text=JSON.stringify({...summary,...(shortReceipt?{rev:this.revision}:{}),...(opening?{webUrl:this.state.webUrl}:{}),
     ...(includeLive?{live:{revision:this.revision,...liveDetails}}:{})});
    if((edited||stale)&&wantAutoImage){const data=await this.director.currentImage(round?(args.previewWidth??960):undefined);result.content=[item,{type:'image',data,mimeType:data.startsWith('iVBOR')?'image/png':'image/jpeg'}];}
    if(image||round||stale||edited){this.edits=[];this.invalidated=false;}
    return result;
   }catch(error){
    if(beforeRound&&beforeRound.revision===this.revision&&this.director.roundSnapshot!==previousSnapshot)this.undoFrame=beforeRound;
    throw error;
   }finally{
    this.paceRound=false;
    this.replacing=false;
    const phase=this.session?'waiting':'empty';
    if(this.phase!==phase){this.phase=phase;this.broadcast();}
   }
  });
 }

 edit(input:any):Promise<Receipt>{
  if(!this.session||this.replacing||input?.session!==this.session)throw Error('该共享局已结束，请打开当前局');
  const {id,action,args={}}=input;
  if(typeof id!=='string'||id.length>100||!id)throw Error('缺少编辑编号');
  const existing=this.receipts.get(id);
  if(existing)return existing;
  if(action==='playback_rate'){
   const rate=args.rate;
   if(typeof rate!=='number'||!Number.isFinite(rate)||rate<.5||rate>2)throw Error('播放速度范围为 0.5× 至 2×');
   if(!args.initial||this.playbackRate===undefined){
    const now=performance.now();
    this.clockTime=this.clockAt(now);this.clockWall=now;this.playbackRate=rate;this.broadcast();
   }
   const result=Promise.resolve({id,action,time:this.time,revision:this.revision,description:'播放速度 '+this.playbackRate+'×'});
   this.receipts.set(id,result);return result;
  }
  if(action==='play'){
   const result=this.tool(battleMcpCommands.timeline,{stepMode:'next_event',allowZeroEvents:true,includeImage:false,expectedRevision:this.revision},true).then(()=>({id,action,time:this.time,revision:this.revision,description:'播放至决策点'}));
   this.receipts.set(id,result);return result;
  }
  const draftCoordinates=action==='arbitration'&&['hit','counties','preview'].includes(args.action)&&
   typeof args.session==='string'&&Number.isSafeInteger(args.revision);
  const camera=this.cameras.get(input.frame);
  if(!camera&&!draftCoordinates)throw Error('画面已过期，请在当前帧重试');
  const world=(point:Point)=>{
   if(!Array.isArray(point)||point.length!==2||!point.every(n=>Number.isFinite(n)&&n>=0&&n<=1000))throw Error('落点超出画面');
   return this.director.pointOnFrame(point[0],point[1],camera!,true);
  };
  let apply:()=>Promise<unknown>;
  let description='',detail='',value:unknown,unchanged=false;
  if(action==='pause'){description='暂停';apply=async()=>{};}else if(action==='orders'){
   if(!Array.isArray(args.items)||!args.items.length||args.items.length>128)throw Error('无效地图指令');
   const orders=args.items.map((item:any)=>{
    if(!['attack','defend','pressure','encircle'].includes(item.kind))throw Error('未知地图指令');
    const out:any={kind:item.kind};
    for(const key of ['point','target','from','to'])if(item[key]!==undefined){
     const xy=item[key];
     if(!Array.isArray(xy)||xy.length!==2||!xy.every((n:any)=>Number.isFinite(n)&&Math.abs(n)<=2.1e7))throw Error('无效地图坐标');
     out[key]=xy;
    }
    for(const key of ['pressure','duration','sectorMetres','pressureGroundMetresPerSecond','startOffset']){
     if(item[key]!==undefined&&!Number.isFinite(item[key]))throw Error('无效参数');
     if(key!=='startOffset'&&item[key]!==undefined)out[key]=item[key];
    }
    for(const key of ['caption','actor','side'])if(typeof item[key]==='string')out[key]=item[key];
    return out;
   });
   description='地图工具 · '+orders.length+' 条指令';
   apply=()=>this.director.drawOrders(orders,args.items.map((i:any)=>Math.max(0,i.startOffset||0)));
  }else if(action==='arbitration'){
   description='仲裁 · '+args.action;
   unchanged=args.action==='hit'||args.action==='counties'||args.action==='status';
   apply=async()=>{value=await this.director.arbitrate(args);};
  }else if(action==='annex'||action==='split'||action==='merge'||action==='chronicle'){
   description=args.title||action;
   apply=()=>action==='annex'?this.director.directAnnex(args):action==='split'?this.director.splitCountry(args):action==='merge'?this.director.mergeCountries(args):this.director.writeChronicle(args);
  }else if(action==='seek'){
   if(!Number.isFinite(args.time)||args.time<0)throw Error('无效时间');
   description='跳至 '+args.time+' 秒';
   apply=()=>this.director.stepOrSeek({seekTo:args.time,allowZeroEvents:true,includeImage:false});
  }else if(action==='draw'){
   if(!['attack','defend'].includes(args.kind))throw Error('请选择手绘指令');
   const from=world(args.from),to=world(args.to);
   description=args.kind==='attack'?'手绘推进箭头':'手绘防线';
   const side=args.side==='red'||args.side==='blue'?args.side:undefined;
   const actor=typeof args.actor==='string'?args.actor:undefined;
   apply=()=>this.director.drawOrders([{kind:args.kind,from,to,side,actor}]);
  }else if(action==='city_advance'){
   if(typeof args.city!=='string'||!args.city.trim())throw Error('请输入目标城市名，例如：推进到波兹南');
   if(args.pickedWorld!==undefined&&(!Array.isArray(args.pickedWorld)||args.pickedWorld.length!==2||
    !args.pickedWorld.every((n:unknown)=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=2.1e7)))throw Error('无效的城市位置');
   description='城市周围施压 → '+args.city.trim();
   apply=async()=>{
    const r=await this.director.advanceCityOrder({
     city:args.city,
     pickedWorld:args.pickedWorld,
     ...(args.side==='red'||args.side==='blue'?{side:args.side}:{}),
     ...(typeof args.duration==='number'&&Number.isFinite(args.duration)?{duration:args.duration}:{}),
     ...(typeof args.pressure==='number'&&Number.isFinite(args.pressure)?{pressure:args.pressure}:{})
    });
    value=r;
    description=`城市周围施压 → ${r.cityLabel} (${r.frontDistanceKm}km)`;
    detail=`已向「${r.cityLabel}」施加周围向心压力（距战线 ${r.frontDistanceKm} km）`;
   };
  }else if(action==='situation'){
   const hasTitle=typeof args.title==='string'&&args.title.trim();
   const hasText=typeof args.text==='string'&&args.text.trim();
   if(!hasTitle&&!hasText)throw Error('请填写事件标题或说明');
   const point=args.point?{world:world(args.point)}:undefined;
   description=hasTitle?args.title:args.text;
   apply=()=>this.director.writeSituation({text:args.text,title:args.title,atTime:args.time,point});
  }else if(action==='dynamics'){
   const ranges:Record<string,number>={fieldStrength:2.5,temperature:5,temperatureMin:5,surgeKm:101};
   if(!Object.keys(args).length||Object.entries(args).some(([key,v])=>!Object.hasOwn(ranges,key)||typeof v!=='number'||!Number.isFinite(v)||v<0||v>ranges[key]))throw Error('动力参数不在范围内');
   description=JSON.stringify(args);
   apply=()=>this.director.issueCommands({dynamics:args,stepMode:'none',includeImage:false});
  }else if(action==='rewind'){
   if(!Number.isFinite(args.time)||args.time<0||args.time>this.time)throw Error('回退时刻超出范围');
   description='回退至 '+args.time+' 秒';
   apply=()=>this.director.stepOrSeek({rewindTo:args.time,includeImage:false});
  }else if(political.has(action)){
   description=action==='finish_settlement'?(args.action==='confirm'?'确认草案':'取消草案'):JSON.stringify(args);
   apply=async()=>{
    if(action==='finish_settlement'&&args.expectedRevision!==undefined&&args.expectedRevision!==this.revision)throw Error('共享战局版本已变化，请读取当前状态后重试');
    const result=await this.callScene(political.get(action)!,{...args,verbose:true});
    const info=JSON.parse(result.content[0].text);
    unchanged=action==='faction'&&args.action==='assign'&&info.changed===false;
    if(action==='finish_settlement')value=info;
    else detail=Array.isArray(info.items)?info.items.map((item:unknown)=>
     typeof item==='string'?item:JSON.stringify(item)).join('\\n'):JSON.stringify(info,null,2);
   };
  }else throw Error('未知的共享编辑');

  const session=this.session,epoch=this.geometryVersion;
  const result=new Promise<Receipt>((resolve,reject)=>{
   this.pending.push({apply:async()=>{
    try{
     if(session!==this.session||!draftCoordinates&&(epoch!==this.geometryVersion||!this.cameras.has(input.frame)))throw Error('编辑所用画面已失效');
     const anchors=this.director.currentTelemetry?.anchors;
     await apply();
     if(unchanged){
      resolve({id,action,time:this.time,revision:this.revision,description,...(value!==undefined?{value}:{})});
      return;
     }
     if(action!=='pause'){this.undoFrame=undefined;this.director.forgetRound?.();}
     const nextAnchors=this.director.currentTelemetry?.anchors;
     if(anchors&&nextAnchors&&(anchors.length!==nextAnchors.length||anchors.some((a,i)=>a.id!==nextAnchors[i].id||a.world[0]!==nextAnchors[i].world[0]||a.world[1]!==nextAnchors[i].world[1])))this.invalidated=true;
     if(['rewind','seek','annex','split','merge'].includes(action)||action==='arbitration'&&args.action==='confirm'||political.has(action)){this.invalidated=true;this.geometryVersion++;this.cameras.clear();}
     this.revision++;
     if(action==='pause'&&this.undoFrame)this.undoFrame.revision=this.revision;
     await this.capture();
     const receipt={id,action,time:this.time,frame:this.frame,revision:this.revision,description};
     this.edits.push(receipt);resolve({...receipt,...(value?{value}:{}),...(detail?{detail}:{})});
    }catch(e){reject(e);}
   }});
  });
  this.receipts.set(id,result);
  void this.serial(()=>this.drain());
  return result;
 }
}
