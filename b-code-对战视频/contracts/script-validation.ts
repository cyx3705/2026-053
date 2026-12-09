/** Read-only syntax, duration, and timeline checks for a Nomos script. */
import {
 BATTLE_INTRO_DURATION,applyFactionTransition,parseBattleScript,resolveTimelineClock,scriptFactions,situationEndTime,type BattleScript
} from './battle-script.js';
import {transitionEnd,type SplitEntitySpec} from './settlement.js';

interface Diagnostic {
 line:number;
 message:string;
}

interface TimeGap {
 from:number;
 to:number;
}

interface ValidationSummary {
 duration:number;
 videoDuration:number;
 frames:number;
 tracks:{orders:number;dynamics:number;situations:number;chronicles:number;cameras:number;music:number;transitions:number};
 gaps:TimeGap[];
 ending:{kind:'duration'|'treaty'|'settlement'|'annexation';time:number;claims?:number};
}

export type ScriptValidation =
 | {ok:false;errors:Diagnostic[];warnings:Diagnostic[]}
 | {ok:true;errors:Diagnostic[];warnings:Diagnostic[]} & ValidationSummary;

function uncoveredSituations(script:BattleScript):TimeGap[]{
 const {duration}=script.meta;
 const end=Math.min(duration,script.settlement?.time??duration);
 const occupied=[
  ...script.situations.map(event=>({from:event.time,to:situationEndTime(event)})),
  ...(script.transitions??[]).map(tr=>({from:tr.time,to:transitionEnd(tr)}))
 ].sort((a,b)=>a.from-b.from);
 const gaps:TimeGap[]=[];
 let covered=0;
 for(const {from,to} of occupied){
  if(from>=end)break;
  if(from>covered+1e-6)gaps.push({from:covered,to:from});
  covered=Math.max(covered,Math.min(end,to));
 }
 if(covered<end-1e-6)gaps.push({from:covered,to:end});
 return gaps;
}

function endingOf(script:BattleScript):ValidationSummary['ending']{
 const {settlement,meta}=script;
 if(settlement){
  return {kind:settlement.annex?'annexation':'settlement',time:settlement.time,claims:settlement.claims.length};
 }
 const lastTransition=script.transitions?.at(-1);
 if(lastTransition&&(lastTransition.kind==='annex'||lastTransition.settlement?.annex)){
  const {activeFactions}=resolveTimelineClock(meta.duration,scriptFactions(meta),script.transitions);
  if(!activeFactions.red.length||!activeFactions.blue.length)return {kind:'annexation',time:lastTransition.time};
 }
 const lastChronicle=script.chronicles?.filter(event=>event.time<meta.duration).at(-1);
 if(lastChronicle?.kind==='treaty')return {kind:'treaty',time:lastChronicle.time};
 return {kind:'duration',time:meta.duration};
}

function diagnostic(error:unknown,firstLine:number):Diagnostic{
 const message=error instanceof Error?error.message:String(error);
 const explicit=/^Line (\d+): (.+)$/s.exec(message);
 if(explicit)return {line:Number(explicit[1]),message:explicit[2]};
 const jsonLine=/\(line (\d+) column \d+\)/.exec(message);
 return {line:jsonLine?firstLine+Number(jsonLine[1])-1:firstLine,message};
}

export function validateBattleScript(source:string):ScriptValidation{
 const firstLine=Math.max(1,source.split(/\r?\n/).findIndex(line=>line.trim()&&!line.trimStart().startsWith('#'))+1);
 let script:BattleScript;
 try{
  script=parseBattleScript(source,{strict:true});
 }catch(error){
  return {ok:false,errors:[diagnostic(error,firstLine)],warnings:[]};
 }
 if(script.transitions?.some(tr=>tr.kind==='alliance')){
  const factions=scriptFactions(script.meta),annexed=new Set<string>(),entities:Record<string,SplitEntitySpec>={};
  function invalidTransition(id:string,reason:string):ScriptValidation{
   const line=source.split(/\r?\n/).findIndex(s=>/^\s*@\S+\s+transition\s+/.test(s)&&s.includes(JSON.stringify(id)))+1;
   return {ok:false,errors:[{line:line||firstLine,message:id+'：'+reason}],warnings:[]};
  }
  for(const tr of script.transitions){
   if(tr.kind==='alliance'){
    const wrong=tr.changes?.find(c=>annexed.has(c.country)||c.fromSide!==(
     factions.red.includes(c.country)?'red':factions.blue.includes(c.country)?'blue':'neutral'));
    if(wrong)return invalidTransition(tr.id,wrong.country+' 原阵营与当前战局不一致，或该国已被吞并');
   }
   applyFactionTransition(factions,annexed,entities,tr);
   if(tr.kind==='alliance'&&tr.declaration){
    const other=tr.declaration==='red'?'blue':'red';
    if(tr.attackers?.some(id=>!factions[tr.declaration!].includes(id))||tr.defenders?.some(id=>!factions[other].includes(id))){
     return invalidTransition(tr.id,'宣战国或目标国与分配后的阵营不一致');
    }
   }
  }
 }
 const {duration,fps,includeIntro}=script.meta;
 const battleFrames=Math.round(duration*fps);
 const frames=battleFrames+(includeIntro?Math.round(BATTLE_INTRO_DURATION*fps):0);
 if(!Number.isSafeInteger(frames)||frames===0){
  return {ok:false,errors:[{line:firstLine,message:'Duration must produce a valid frame count'}],warnings:[]};
 }
 const gaps=uncoveredSituations(script);
 const warnings=gaps.length?[{line:firstLine,message:'Map situation timeline has uncovered intervals'}]:[];
 return {
  ok:true,errors:[],warnings,duration,videoDuration:frames/fps,frames,
  tracks:{
   orders:script.orders.length,dynamics:script.dynamicsChanges.length,
   situations:script.situations.length,chronicles:script.chronicles?.length??0,
   cameras:script.cameras.length,music:script.music?.length??0,transitions:script.transitions?.length??0
  },
  gaps,ending:endingOf(script)
 };
}
