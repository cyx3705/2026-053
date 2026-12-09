import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import type {BattleScript} from '../contracts/battle-script.js';
import type {Point} from '../../b-code-对战宿主/contracts/index.js';
import {ROOT} from '../../b-code-对战宿主/src/paths.js';
import type {AreaSelection,ArbitrationState,ArbitrationCommand,FactionSide,Settlement,WarFactions} from '../contracts/settlement.js';
import {validateFrozenOccupation,type FrozenOccupationField} from '../contracts/frozen-control.js';
import {statusQuoPreview} from '../contracts/settlement.js';
import {hydrateFrozenSettlement,replayTerritories,type LoadTopology} from '../contracts/territory-replay.js';

const DEFAULT_ARBITRATION_TIMEOUT_MS=Math.max(1000,Number(process.env.NOMOS_ARBITRATION_TIMEOUT_MS||120000));
function validSelection(value:AreaSelection|undefined,level?:1|2):value is AreaSelection{
 return Boolean(value&&(value.level===1||value.level===2)&&(level===undefined||level===value.level)&&
  Array.isArray(value.point)&&value.point.length===2&&value.point.every(Number.isFinite));
}
type FrozenBorders=NonNullable<Settlement['countryBorders']>;
const frozenDrafts=new Map<string,{time:number;borders:FrozenBorders}>();
/** Share the director's existing immutable snapshot with the HTTP handler for this one begin call. */
export async function withFrozenDraft<T>(time:number,borders:FrozenBorders,run:(token:string)=>Promise<T>):Promise<T>{
 const token=randomUUID();frozenDrafts.set(token,{time,borders});
 try{return await run(token);}finally{frozenDrafts.delete(token);}
}

class GeometryWorker {
 private child;
 private pending?:{resolve:(s:any)=>void;reject:(e:Error)=>void;cleanup:()=>void};
 private killed=false;
 get isClosed(){return this.killed;}
 constructor(origin:string,private defaultTimeoutMs=DEFAULT_ARBITRATION_TIMEOUT_MS){
  this.child=spawn('python',['-X','utf8','-u',join(ROOT,'b-code-对战视频','host','Settlement.py'),origin],{windowsHide:true,stdio:['pipe','pipe','inherit']});
  createInterface({input:this.child.stdout}).on('line',line=>{
   const sink=this.pending;this.pending=undefined;
   sink?.cleanup();
   try{const result=JSON.parse(line);if(result.error)throw Error(result.error);sink?.resolve(result);}
   catch(e){sink?.reject(e as Error);}
  });
  const fail=(e:Error)=>{
   this.killed=true;
   const sink=this.pending;this.pending=undefined;
   sink?.cleanup();
   sink?.reject(e);
  };
  this.child.on('error',fail);this.child.stdin.on('error',fail);
  this.child.on('close',()=>fail(Error('仲裁计算进程已结束')));
 }
 query(cmd:unknown,opts?:{timeoutMs?:number;signal?:AbortSignal}){return new Promise<any>((resolve,reject)=>{
  if(this.killed){reject(Error('仲裁计算进程已结束'));return;}
  if(opts?.signal?.aborted){reject(Error('仲裁计算已取消'));return;}
  const timeoutMs=Math.max(100,opts?.timeoutMs??this.defaultTimeoutMs);
  let timer:ReturnType<typeof setTimeout>|undefined;
  const onAbort=()=>{
   const sink=this.pending;
   if(sink){this.pending=undefined;sink.cleanup();}
   this.close();
   reject(Error('仲裁计算超时或已取消，已中止子进程并释放锁'));
  };
  const cleanup=()=>{
   if(timer){clearTimeout(timer);timer=undefined;}
   opts?.signal?.removeEventListener('abort',onAbort);
  };
  timer=setTimeout(()=>{
   const sink=this.pending;
   if(sink){this.pending=undefined;sink.cleanup();}
   this.close();
   reject(Error(`仲裁计算超时 (${timeoutMs}ms)，已中止子进程并释放锁`));
  },timeoutMs);
  opts?.signal?.addEventListener('abort',onAbort,{once:true});
  this.pending={resolve,reject,cleanup};
  try{
   this.child.stdin.write(JSON.stringify(cmd)+'\n');
  }catch(e){
   const sink=this.pending;this.pending=undefined;sink?.cleanup();
   this.close();
   reject(e as Error);
  }
 });}
 close(){
  if(this.killed)return;
  this.killed=true;
  const sink=this.pending;this.pending=undefined;
  sink?.cleanup();
  sink?.reject(Error('仲裁计算已中止'));
  try{this.child.stdin.destroy();}catch{}
  try{this.child.stdout.destroy();}catch{}
  try{this.child.kill('SIGKILL');}catch{try{this.child.kill();}catch{}}
 }
}

type Draft={
 script:BattleScript;
 state:ArbitrationState;
 worker?:GeometryWorker;
 startWorker:(opts?:{timeoutMs?:number;signal?:AbortSignal},front?:{frontline:Point[];occupation?:FrozenOccupationField})=>Promise<{worker:GeometryWorker;result:ArbitrationState}>;
 busy:boolean;
 hydrate:(s:Settlement)=>Promise<void>;
};

export class ArbitrationSessions {
 private sessions=new Map<string,Draft>();
 private lastClosed?:Pick<Draft,'script'|'state'>;
 private politicalWorker?:GeometryWorker;
 private politicalQueue=Promise.resolve();
 constructor(private origin:string,private timeoutMs=DEFAULT_ARBITRATION_TIMEOUT_MS,private topology?:LoadTopology){}
 cancel(sessionId?:string){
  if(sessionId){
   const entry=this.sessions.get(sessionId);
   if(entry){entry.worker?.close();this.sessions.delete(sessionId);}
   if(this.lastClosed?.state.session===sessionId)this.lastClosed=undefined;
   return;
  }
  this.close();
 }
 close(){
  for(const s of this.sessions.values())s.worker?.close();
  this.sessions.clear();
  this.lastClosed=undefined;
  this.politicalWorker?.close();
  this.politicalWorker=undefined;
 }
 async executePoliticalEvent(cmd:Record<string,unknown>,opts?:{timeoutMs?:number;signal?:AbortSignal}){
  const run=async()=>{
   if(opts?.signal?.aborted)throw Error('政治事件请求已取消');
   if(!this.politicalWorker||this.politicalWorker.isClosed)this.politicalWorker=new GeometryWorker(this.origin,this.timeoutMs);
   try{
    return await this.politicalWorker.query(cmd,opts);
   }catch(e){
    const msg=(e as Error)?.message||'';
    if(this.politicalWorker?.isClosed||msg.includes('仲裁计算进程已结束')||msg.includes('超时')||msg.includes('取消')){
     this.politicalWorker?.close();
     this.politicalWorker=undefined;
    }
    throw e;
   }
  };
  const next=this.politicalQueue.then(run,run);
  this.politicalQueue=next.then(()=>{},()=>{});
  return next;
 }
 async execute(cmd:(Omit<ArbitrationCommand,'action'> & {
  action:ArbitrationCommand['action']|'open';
  closeReceipt?:boolean;
  script?:BattleScript;
  time?:number;
  pair?:[string,string];
  factions?:WarFactions;
  codes?:string[]|Record<string,string>;
  territoryCodes?:Record<string,string>;
  baseBorders?:Record<string,Point[][][]>;
  frontline?:Point[];
  candidateCodes?:string[];
  occupation?:FrozenOccupationField;
  since?:number;
  mode?:'terminal'|'switch';
  subject?:string;
  fromSide?:'red'|'blue';
  toSide?:FactionSide;
 }),opts?:{timeoutMs?:number;signal?:AbortSignal}){
  if(cmd.action==='begin'){
   const shared=cmd.frozenRef&&frozenDrafts.get(cmd.frozenRef);
   if(cmd.frozenRef&&(!shared||!Number.isFinite(cmd.time)||Math.abs(cmd.time!-shared.time)>1e-6||
     ![...(cmd.factions?.red??[]),...(cmd.factions?.blue??[])].every(id=>Object.hasOwn(shared.borders,id))))throw Error('FROZEN_REF_UNAVAILABLE');
   if(shared)cmd={...cmd,baseBorders:shared.borders};
   const factions:WarFactions|undefined=cmd.factions?.red?.length&&cmd.factions?.blue?.length
    ? cmd.factions
    : (Array.isArray(cmd.pair)&&cmd.pair.length===2?{red:[cmd.pair[0]],blue:[cmd.pair[1]]}:undefined);
   const pair:[string,string]|undefined=factions?[factions.red[0],factions.blue[0]]:cmd.pair;
   const validCodes=Array.isArray(cmd.codes)
    ? (cmd.codes.length>=2&&cmd.codes.every(c=>(/^[A-Z]{3}$/).test(c))&&new Set(cmd.codes).size===cmd.codes.length)
    : (Boolean(cmd.codes)&&typeof cmd.codes==='object'&&Object.values(cmd.codes).some(c=>(/^[A-Z]{3}$/).test(c)));
   const frozenCountries=factions&&[...factions.red,...factions.blue].every(id=>Object.hasOwn(cmd.baseBorders??{},id));
   if(!factions||!pair||(!validCodes&&!frozenCountries)||!Number.isFinite(cmd.time)||cmd.time!<0){
    throw Error('需要交战各国的行政区数据和冻结时刻');
   }
   validateFrozenOccupation(cmd.occupation,cmd.time!);
   const mode=cmd.mode||'terminal';
   if(mode==='switch'){
    if(!cmd.fromSide||!cmd.subject||!factions[cmd.fromSide].includes(cmd.subject))throw Error('阵营转换须指定所属阵营与有效参战国');
    if(factions[cmd.fromSide].length<2)throw Error('该阵营仅剩 1 个国家，不允许转换阵营，只能使用停战仲裁/投降');
   }
   if(cmd.exitReason&&(!cmd.subject||!cmd.fromSide||!factions[cmd.fromSide]?.includes(cmd.subject)||
    !['surrender','peace'].includes(cmd.exitReason)||cmd.toSide!=='neutral'||(factions[cmd.fromSide].length===1)!==(mode==='terminal')))throw Error('退场国家或仲裁模式已变化');
   if(!cmd.script?.meta)throw Error('缺少战局剧本');
   const {script,territoryCodes,...snapshot}=cmd;
   const sourceCodes=cmd.codes;
   const codes=territoryCodes??(Array.isArray(sourceCodes)?Object.fromEntries(pair.map((id,i)=>[id,sourceCodes[i]])):sourceCodes);
   const hydrate=async(preview:Settlement)=>{
    if(!this.topology||!preview.topology)return;
    if(snapshot.baseBorders){
     await hydrateFrozenSettlement(preview,snapshot.baseBorders,id=>codes?.[id],this.topology);
     return;
    }
    const prior=(script.transitions??[]).filter(t=>t.time+t.duration<=preview.time+1e-6)
     .map(t=>({...t,settlement:t.settlement&&{...t.settlement}}));
    await replayTerritories(prior,preview,id=>codes?.[id],this.topology);
   };
   const startWorker=async(queryOptions?:typeof opts,front?:{frontline:Point[];occupation?:FrozenOccupationField})=>{
    const worker=new GeometryWorker(this.origin,this.timeoutMs);
    try{
     const result=await worker.query({...snapshot,...front,occupation:snapshot.occupation??front?.occupation,territoryCodes,statusQuoOnly:false,mode,factions,pair},queryOptions);
     return {worker,result};
    }catch(e){worker.close();throw e;}
   };
   const fast=cmd.statusQuoOnly&&this.topology&&mode==='terminal'&&!cmd.exitReason;
   const started=fast?undefined:await startWorker(opts);
   const result=started?.result??{candidates:[],recipients:[],preview:statusQuoPreview(cmd.time!,pair,factions)};
   try{await hydrate(result.preview);}
   catch(e){started?.worker.close();throw e;}
   const immediatelyConfirmed=Boolean(fast&&cmd.confirmOnBegin);
   const state:ArbitrationState={
    ...result,
    mode,
    ...(cmd.exitReason?{exitReason:cmd.exitReason}:{}),
    factions,
    ...(cmd.subject?{subject:cmd.subject}:{}),
    ...(cmd.fromSide?{fromSide:cmd.fromSide}:{}),
    ...(cmd.toSide?{toSide:cmd.toSide}:{}),
    session:randomUUID(),
    revision:0,
    ...(fast&&!immediatelyConfirmed?{deferredCandidates:true}:{}),
    phase:immediatelyConfirmed?'confirmed':'draft',
    pair,
    time:cmd.time
   };
   if(immediatelyConfirmed)this.lastClosed={script,state};
   else this.sessions.set(state.session,{script,state,worker:started?.worker,startWorker,busy:false,hydrate});
   return shared?{...state,preview:statusQuoPreview(state.time,pair,factions),frozenRef:cmd.frozenRef}:state;
  }
  const entry=this.sessions.get(cmd.session||'');
  if(!entry){
   const closed=this.lastClosed;
   if(closed&&closed.state.session===cmd.session){
    if(cmd.action==='open')return closed;
    if(cmd.action==='status')return cmd.since===closed.state.revision?{revision:closed.state.revision}:closed.state;
    if(cmd.action==='confirm'&&closed.state.phase==='confirmed'&&!cmd.closeReceipt)return closed.state;
   }
   throw Error('找不到仲裁草案，请使用开始仲裁返回的 session');
  }
  const s=entry.state;
  const getWorker=async()=>{
   if(!entry.worker){
    validateFrozenOccupation(cmd.occupation,s.time);
    const front=Array.isArray(cmd.frontline)?{frontline:cmd.frontline,occupation:cmd.occupation}:undefined;
    const {worker,result}=await entry.startWorker(opts,front);
    entry.worker=worker;s.candidates=result.candidates;s.recipients=result.recipients;
    delete s.deferredCandidates;
   }
   return entry.worker;
  };
  if(cmd.action==='open')return {state:s,script:entry.script};
  if(cmd.action==='status')return cmd.since===s.revision?{revision:s.revision}:s;
  if(cmd.action==='hit'){
   if(entry.busy||s.phase!=='draft'||cmd.revision!==s.revision)throw Error('草案已更新，请重新点选');
   if(!validSelection(cmd.selection))throw Error('点选需要世界坐标和行政层级');
   entry.busy=true;
   try{return await (await getWorker()).query({action:'hit',...cmd.selection,currentClaims:s.preview.claims},opts);}
   finally{entry.busy=false;}
  }
  if(cmd.action==='counties'){
   if(entry.busy||s.phase!=='draft'||cmd.revision!==undefined&&cmd.revision!==s.revision)throw Error('草案已更新，请重新查看');
   if(!validSelection(cmd.province,1))throw Error('请用世界坐标和层级 1 指定目标省份');
   entry.busy=true;
   try{
    return await (await getWorker()).query({action:'counties',province:cmd.province,currentClaims:s.preview.claims},opts);
   }catch(e){
    if(entry.worker?.isClosed)this.sessions.delete(s.session);
    throw e;
   }finally{entry.busy=false;}
  }
  if(entry.busy||s.phase!=='draft'||(cmd.revision!==undefined&&cmd.revision!==s.revision))throw Error('草案已更新，请重新查看');
  entry.busy=true;
  try{
   if(cmd.action==='cancel'||cmd.action==='confirm'){
    if(cmd.action==='confirm'&&cmd.statusQuoOnly&&this.topology&&s.mode==='terminal'&&!s.exitReason&&
     (s.preview.annex||s.preview.claims.length)){
     const preview=statusQuoPreview(s.time,s.pair,s.factions!);
     await entry.hydrate(preview);
     s.preview=preview;
    }
    s.phase=cmd.action==='cancel'?'cancelled':'confirmed';entry.worker?.close();
    if(s.phase==='cancelled'){
     s.candidates=[];
     s.preview={time:s.time,pair:s.pair,borders:[[],[]],claims:[]};
    }
    this.sessions.delete(s.session);
    this.lastClosed={script:entry.script,state:s};
   }else if(cmd.action==='candidates'){
    await getWorker();
   }else if(cmd.action==='preview'||cmd.action==='annex'||cmd.action==='fill_enclaves'){
    if(Object.hasOwn(cmd,'claims'))throw Error('割地编辑需要世界坐标和行政层级');
    if(cmd.action==='preview'&&cmd.statusQuoOnly&&!cmd.edits?.length&&!cmd.editParcel&&this.topology&&s.mode==='terminal'&&!s.exitReason){
     const preview=statusQuoPreview(s.time,s.pair,s.factions!);
     await entry.hydrate(preview);s.preview=preview;
     s.candidates=s.candidates.map(({awards:_,...candidate})=>candidate);
    }else{
     const validEdit=(edit:ArbitrationCommand['editParcel'])=>edit&&validSelection(edit)&&
      (!edit.removeCut||edit.level===2&&edit.remove===true)&&(!edit.cut||edit.level===2&&[edit.cut.start,edit.cut.end,edit.cut.inside].every(point=>
       Array.isArray(point)&&point.length===2&&point.every(Number.isFinite)));
     if(cmd.editParcel!==undefined&&!validEdit(cmd.editParcel)||
        cmd.edits!==undefined&&(!Array.isArray(cmd.edits)||!cmd.edits.every(validEdit))||
        cmd.province!==undefined&&!validSelection(cmd.province,1))throw Error('割地编辑需要世界坐标和行政层级');
     const {action,editParcel,edits,editMode,province,from,to}=cmd;
     const reply=await (await getWorker()).query({action,editParcel,edits,editMode,province,from,to,currentClaims:s.preview.claims},opts);
     await entry.hydrate(reply.preview);s.preview=reply.preview;
     if(reply.candidates)s.candidates=reply.candidates;
    }
   }else throw Error('未知仲裁操作');
   s.revision++;
   if(cmd.closeReceipt&&!cmd.statusQuoOnly&&(s.phase==='confirmed'||s.phase==='cancelled')){
    return {session:s.session,revision:s.revision,phase:s.phase};
   }
   return s;
  }catch(e){
   if(entry.worker?.isClosed)this.sessions.delete(s.session);
   throw e;
  }finally{entry.busy=false;}
 }
}
