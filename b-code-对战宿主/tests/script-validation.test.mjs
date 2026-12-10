import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const root=new URL('../',import.meta.url);
const result=await build({
 stdin:{
  contents:`export {validateBattleScript} from '../b-code-对战视频/contracts/script-validation.ts';
    export {parseBattleScript,formatBattleScript,createEmptyBattleScript,scheduleBattleEventDisplays,resolveMapMarkerOption,MAX_VISIBLE_BATTLE_EVENTS,MIN_EVENT_GAP_SECONDS,SITUATION_DISPLAY_SECONDS} from '../b-code-对战视频/contracts/battle-script.ts';
    export {computeIntroVisuals,computeIntroCamera,computeIntroGlobePose,INTRO_DURATION} from '../b-code-对战视频/viewer/record-intro.ts';`,
  resolveDir:fileURLToPath(root)
 },bundle:true,platform:'node',format:'esm',write:false
});
const {validateBattleScript,parseBattleScript,formatBattleScript,createEmptyBattleScript,scheduleBattleEventDisplays,resolveMapMarkerOption,MAX_VISIBLE_BATTLE_EVENTS,MIN_EVENT_GAP_SECONDS,SITUATION_DISPLAY_SECONDS,computeIntroVisuals,computeIntroCamera,computeIntroGlobePose,INTRO_DURATION}
 =await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));

test('validation and playback diagnose the same directive line',()=>{
 const script='# Header comment\nbattle Austria vs Hungary intro=false\n@0 camera mdoe=overview';
 const result=validateBattleScript(script);
 assert.equal(result.ok,false);
 assert.equal(result.errors[0].line,3);
 assert.match(result.errors[0].message,/mdoe/);
 assert.throws(()=>parseBattleScript(script),/Line 3.*mdoe/);
 assert.throws(()=>parseBattleScript('@0 camera mode=overview'),/Expected battle header/);
 assert.equal(validateBattleScript('# Header comment\n@0 camera mode=overview').errors[0].line,2);
 assert.equal(validateBattleScript('battle Austria vs Hungary intro=no').ok,false);
 assert.equal(validateBattleScript('battle scenario=austria-hungary').ok,false);
 assert.equal(validateBattleScript('battle').ok,false);
 assert.equal(validateBattleScript('battle Austria vs Hungary\n@0 pressure point=[4]').errors[0].line,2);
 assert.equal(validateBattleScript('battle Austria vs Hungary\n@0 situation text="broken').errors[0].line,2);
});

test('timeline tracks, actual video frames, coverage gaps, and ending survive DSL and JSON round trips',()=>{
 const source=`battle Austria vs Hungary duration=11 fps=30 intro=0
@0 situation text="开始"
@9 situation text="继续"
@10 event kind=treaty title="终局"`;
 const parsed=parseBattleScript(source);
 const result=validateBattleScript(source);
 assert.equal(result.ok,true);
 assert.equal(result.duration,11);
 assert.equal(result.videoDuration,11);
 assert.equal(result.frames,330);
 assert.equal(result.tracks.situations,2);
 assert.equal(result.tracks.chronicles,1);
 assert.deepEqual(result.gaps,[{from:4,to:9}]);
 assert.equal(result.warnings.length,1);
 assert.deepEqual(result.ending,{kind:'treaty',time:10});
 assert.deepEqual(validateBattleScript(formatBattleScript(parsed)),{
  ...result,warnings:result.warnings.map(warning=>({...warning,line:2}))
 });
 assert.deepEqual(validateBattleScript(JSON.stringify(parsed)),result);
 const legacyJson=JSON.stringify({...parsed,situations:parsed.situations.map(s=>({...s,duration:0.5}))});
 assert.throws(()=>parseBattleScript(legacyJson),/situations\[0\]\.duration/);
 assert.equal(validateBattleScript(legacyJson).ok,false);
 assert.ok(formatBattleScript(parsed).split('\n').filter(line=>line.includes(' situation ')).every(line=>!line.includes(' duration=')));
 const invalidJson=validateBattleScript(JSON.stringify({...parsed,meta:{...parsed.meta,fsp:30}}));
 assert.equal(invalidJson.ok,false);
 assert.match(invalidJson.errors[0].message,/meta\.fsp/);
 assert.equal(validateBattleScript(source.replace('intro=0','intro=true')).frames,534);
});

test('arrows require a faction and faction colors survive script round trips',()=>{
 const source=`battle Austria vs Hungary
@2 attack side=red from=[1,2] to=[3,4]
@3 fortify side=blue path=[[3,4],[5,6]]
@4 defend actor=Hungary from=[3,4] to=[5,6]
@5 pressure point=[1,2] pressure=30`;
 const parse=value=>parseBattleScript(value);
 const affiliations=script=>script.orders.map(({kind,side,actor})=>[kind,side,actor]);
 const script=parse(source);
 assert.deepEqual(affiliations(script),[
  ['attack','red',undefined],['fortify','blue',undefined],['defend',undefined,'Hungary'],['pressure',undefined,undefined]
 ]);
 assert.deepEqual(affiliations(parse(formatBattleScript(script))),affiliations(script));
 const legacy={...script,orders:[{...script.orders[0],side:undefined},...script.orders]};
 assert.throws(()=>parse(JSON.stringify(legacy)),/Expected side or actor/);
 assert.throws(()=>parse(`battle Austria vs Hungary\n@1 attack from=[1,2] to=[3,4]`),/requires side or actor/);
});

test('a confirmed settlement sets actual duration and ends the live coverage requirement',()=>{
 const source=`battle Austria vs Hungary duration=120 intro=false
@0 situation text="开局到签约"
settlement {"time":4,"pair":["Austria","Hungary"],"budget":[0,0],"spent":[0,0],"claims":[],"borders":[[],[]]}`;
 const result=validateBattleScript(source);
 assert.equal(result.ok,true);
 assert.equal(result.duration,7);
 assert.deepEqual(result.ending,{kind:'settlement',time:4,claims:0});
 assert.deepEqual(result.gaps,[]);
});

test('peacetime opening script parses, round-trips, and configures pure political intro without combat fade-in',()=>{
 const tr={
  id:'tr-war-1',kind:'alliance',time:4,duration:2,country:'Germany',fromSide:'neutral',toSide:'red',declaration:'red',
  changes:[{country:'Germany',fromSide:'neutral',toSide:'red'},{country:'Poland',fromSide:'neutral',toSide:'blue'}],
  attackers:['Germany'],defenders:['Poland']
 };
 const source=`battle scenario=peacetime title="战云密布" duration=12 fps=30 intro=true
@0 camera mode=focus center=[2100000,6800000] scale=950
@0 situation text="外交斡旋陷入僵局"
@4 transition ${JSON.stringify(tr)}
@5 situation text="冲突全面爆发"`;
 const parsed=parseBattleScript(source);
 assert.equal(parsed.meta.scenario,'peacetime');
 assert.equal(parsed.meta.factions,undefined);
 assert.equal(parsed.meta.pair,undefined);
 assert.equal(parsed.transitions?.length,1);
 const val=validateBattleScript(source);
 assert.equal(val.ok,true);
 const roundTrip=parseBattleScript(formatBattleScript(parsed));
 assert.equal(roundTrip.meta.scenario,'peacetime');
 assert.equal(roundTrip.transitions?.[0].declaration,'red');

 // Peacetime intro keeps political map coloring: zero combat zone fade-in and uniform city fade-in
 const midIntro=computeIntroVisuals(3.4,true);
 assert.equal(midIntro.combatAlpha,0);
 assert.equal(midIntro.warringCitiesAlpha,midIntro.otherCitiesAlpha);
 const endPose={x:2100000,y:6800000,scale:950};
 const cam=computeIntroCamera(INTRO_DURATION,endPose);
 assert.deepEqual(cam,endPose);
 const gPose=computeIntroGlobePose(INTRO_DURATION,endPose);
 assert.equal(gPose.scale,950);
 assert.equal(gPose.pitch,0);
 assert.equal(gPose.bearing,0);
});

test('events never overlap and keep >=1s gap, default fps is 60, and mapMarker rejects kind',()=>{
 assert.equal(MAX_VISIBLE_BATTLE_EVENTS,1);
 assert.equal(MIN_EVENT_GAP_SECONDS,1);
 assert.equal(createEmptyBattleScript({pair:['Greece','Turkey']}).meta.fps,60);
 assert.equal(parseBattleScript('battle Greece vs Turkey').meta.fps,60);

 const e1={id:'e1',time:1,duration:SITUATION_DISPLAY_SECONDS};
 const e2={id:'e2',time:2,duration:SITUATION_DISPLAY_SECONDS};
 const e3={id:'e3',time:2,duration:2.5};
 const starts=scheduleBattleEventDisplays([e1,e2,e3]);
 const ordered=[e1,e2,e3].map(e=>({start:starts.get(e),end:starts.get(e)+e.duration})).sort((a,b)=>a.start-b.start);
 for(let i=1;i<ordered.length;i++){
  assert.ok(ordered[i].start>=ordered[i-1].end+1-1e-6,'consecutive events must keep >=1s separation');
 }

 assert.throws(()=>resolveMapMarkerOption({kind:'twist',country:'Italy'},'mobilize'),/use "marker"/);
 assert.deepEqual(resolveMapMarkerOption({marker:'twist',country:'Italy'},'mobilize'),{marker:'twist',country:'Italy'});
});
