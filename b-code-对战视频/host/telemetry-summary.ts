import {AUTO_EVENT_FILLERS,computeGeographicDistanceMetres,type BattleCityTelemetry,type BattleTelemetry} from '../contracts/battle-script.js';

const MAX_CAPTURED_SUMMARY=12;
const FAR_MAJOR_TOTAL=12;

function cityImportanceScore(c:BattleCityTelemetry){
 return (c.capital?1e9:0)+(c.provincial?1e7:0)+(!c.minor?1e5:0)+(c.pop??0);
}

function summarizeCitiesByFrontDistance(t:BattleTelemetry){
 const raw=t.cities??[];
 if(!raw.length)return undefined;
 if(t.participants.length<2){
  const seen=new Set<string>();
  return raw
   .filter(c=>!c.minor)
   .sort((a,b)=>cityImportanceScore(b)-cityImportanceScore(a))
   .filter(c=>{const k=c.name.toLowerCase();if(seen.has(k))return false;seen.add(k);return true;})
   .slice(0,15)
   .map(c=>({city:c.name,...(c.zhName?{zh:c.zhName}:{}),...(c.capital?{tier:'capital' as const}:c.provincial?{tier:'provincial' as const}:{tier:'major' as const})}));
 }
 const b=t.sceneBounds;
 const theaterKm=computeGeographicDistanceMetres([b[0],b[1]],[b[2],b[3]])/1000;
 const nearKm=Math.round(Math.max(60,Math.min(180,theaterKm*0.16)));
 const redId=t.participants[0],blueId=t.participants[1];
 const eligible=raw
  .filter(c=>c.owner!=='Neutral'&&c.frontDistanceKm!==undefined)
  .sort((a,b0)=>{
   const da=a.frontDistanceKm!,db=b0.frontDistanceKm!;
   if(Math.abs(da-db)>5)return da-db;
   return cityImportanceScore(b0)-cityImportanceScore(a);
  });
 // Dedupe overlapping entries within 6 km (keeping higher tier / closer city first).
 const deduped:BattleCityTelemetry[]=[];
 const seenNames=new Set<string>();
 for(const c of eligible){
  const key=c.name.trim().toLowerCase();
  if(seenNames.has(key))continue;
  if(deduped.some(d=>Math.hypot(d.world[0]-c.world[0],d.world[1]-c.world[1])<6000&&cityImportanceScore(d)>=cityImportanceScore(c)))continue;
  seenNames.add(key);
  deduped.push(c);
 }
 const nearMajorRed:BattleCityTelemetry[]=[];
 const nearMajorBlue:BattleCityTelemetry[]=[];
 const nearMinorRed:BattleCityTelemetry[]=[];
 const nearMinorBlue:BattleCityTelemetry[]=[];
 for(const c of deduped){
  if(c.frontDistanceKm!>nearKm)continue;
  if(!c.minor){
   if(c.owner===redId&&nearMajorRed.length<8)nearMajorRed.push(c);
   else if(c.owner===blueId&&nearMajorBlue.length<8)nearMajorBlue.push(c);
  }else{
   if(c.owner===redId&&nearMinorRed.length<6)nearMinorRed.push(c);
   else if(c.owner===blueId&&nearMinorBlue.length<6)nearMinorBlue.push(c);
  }
 }
 const near=[...nearMajorRed,...nearMajorBlue,...nearMinorRed,...nearMinorBlue].sort((a,b0)=>a.frontDistanceKm!-b0.frontDistanceKm!);
 const picked=new Set(near);
 const farMajor=deduped
  .filter(c=>!picked.has(c)&&c.frontDistanceKm!>nearKm&&!c.minor)
  .sort((a,b0)=>{
   const tierDiff=(b0.capital?3:b0.provincial?2:1)-(a.capital?3:a.provincial?2:1);
   if(tierDiff!==0)return tierDiff;
   return a.frontDistanceKm!-b0.frontDistanceKm!;
  })
  .slice(0,FAR_MAJOR_TOTAL);
 const combined=[...near,...farMajor].sort((a,b0)=>a.frontDistanceKm!-b0.frontDistanceKm!);
 return combined.map(c=>({
  city:c.name,
  ...(c.zhName?{zh:c.zhName}:{}),
  side:(c.owner===redId?'red':'blue') as 'red'|'blue',
  km:c.frontDistanceKm!,
  tier:(c.capital?'capital':c.provincial?'provincial':c.minor?'minor':'major') as 'capital'|'provincial'|'major'|'minor'
 }));
}

export function summarizeTelemetry(t:BattleTelemetry,opts?:{includeCities?:number;includeAnchorLocations?:boolean;compactStep?:boolean;compactCommands?:boolean;orderReceipt?:boolean}){
 const dRed=t.momentum&&t.momentum.elapsedStepSeconds>0?{dRed:t.momentum.redDeltaPct}:{};
 const active=()=>t.activeEvents.map(e=>({id:e.id,text:e.text,rem:Number(e.remainingSeconds.toFixed(1))}));
 const doneList=t.recentlyCompletedEvents
  ?.map(e=>e.text||e.title||e.id)
  .filter(s=>s&&!AUTO_EVENT_FILLERS.has(s));
 const done=doneList?.length?doneList:undefined;
 const allCaptured=t.capturedCities?.length
  ?t.capturedCities.map(c=>`${c.zhName||c.name}:${c.from}->${c.to}`)
  :undefined;
 const limit=opts?.orderReceipt&&!opts.compactCommands?Infinity:opts?.compactStep||opts?.compactCommands?3:MAX_CAPTURED_SUMMARY;
 const captured=allCaptured?.slice(0,limit);
 const capturedMore=allCaptured&&allCaptured.length>limit?allCaptured.length-limit:undefined;
 const warn=t.concurrency.status==='zero_gap'
  ?'需>=1活跃事件'
  :t.concurrency.status==='over_crowded'
   ?`活跃事件偏多(${t.concurrency.activeCount})`
   :undefined;
 const changes={
  ...(captured?{captured}:{}),
  ...(capturedMore?{capturedMore}:{}),
  ...(warn?{warn}:{})
 };
 const cities=opts?.includeCities===0?undefined:summarizeCitiesByFrontDistance(t);
 if(opts?.orderReceipt&&opts.compactCommands)return {
  t:t.time,red:t.shares.red,blue:t.shares.blue,...dRed,
  ...(done?{done}:{}),
  ...changes,
  ...(cities?.length?{cities}:{}),
  active:active()
 };
 if(opts?.compactStep)return {
  t:t.time,red:t.shares.red,blue:t.shares.blue,activeCount:t.activeEvents.length,
  ...(done?{done:done.slice(0,limit)}:{}),
  ...(done&&done.length>limit?{doneMore:done.length-limit}:{}),
  ...changes,
  ...(cities?.length?{cities}:{})
 };
 if(opts?.compactCommands&&!opts.orderReceipt)return {
  t:t.time,red:t.shares.red,blue:t.shares.blue,...dRed,active:active(),...changes,
  ...(cities?.length?{cities}:{})
 };
 return{
  t:t.time,
  dur:t.duration,
  red:t.shares.red,
  blue:t.shares.blue,
  ...dRed,
  active:active(),
  ...(done?{done}:{}),
  ...changes,
  ...(cities?.length?{cities}:{})
 };
}
