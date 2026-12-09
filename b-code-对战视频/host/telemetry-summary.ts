import {AUTO_EVENT_FILLERS,type BattleTelemetry} from '../contracts/battle-script.js';

const MAX_CAPTURED_SUMMARY=12;

function nearestAnchorCity(anchor:{world?:[number,number];norm?:[number,number]},cities:BattleTelemetry['cities']){
 if(!cities?.length)return '';
 const ax=anchor.world?.[0],ay=anchor.world?.[1];
 if(typeof ax==='number'&&typeof ay==='number'){
  let best='';let bestD2=Infinity;
  for(const c of cities){
   const dx=c.world[0]-ax,dy=c.world[1]-ay,d2=dx*dx+dy*dy;
   if(d2<bestD2){bestD2=d2;best=c.zhName||c.name;}
  }
  return best;
 }
 return '';
}

export function summarizeTelemetry(t:BattleTelemetry,opts?:{includeCities?:number;includeAnchorLocations?:boolean;compactStep?:boolean;compactCommands?:boolean;orderReceipt?:boolean}){
 const fmtAnchor=(a:BattleTelemetry['anchors'][number],tag?:string)=>{
  const base=tag?`${a.id}(${tag})`:a.id;
  if(!opts?.orderReceipt&&!opts?.includeAnchorLocations)return base;
  const city=nearestAnchorCity(a,t.cities);
  const xy=Array.isArray(a.norm)?`[${a.norm[0]},${a.norm[1]}]`:'';
  return `${base}${city?`@${city}`:''}${xy}`;
 };
 const anchorIds=(side:'red'|'blue',prefix:'R'|'B')=>
  t.anchors
   .filter(a=>(a.side===side||a.id.startsWith(prefix))&&a.role!=='encircle'&&!a.id.startsWith('E'))
   .map(a=>fmtAnchor(a));
 const encTag=(k?:string)=>k==='closed_pocket'?'closed':k==='edge_pinch'?'edge':'jaw';
 const encList=(side:'red'|'blue',prefix:'ER'|'EB')=>
  t.anchors
   .filter(a=>(a.role==='encircle'||a.id.startsWith(prefix))&&(a.side===side||a.id.startsWith(prefix)))
   .map(a=>fmtAnchor(a,`${encTag(a.pocketKind)}${a.pinchDistanceKm!==undefined?`,${a.pinchDistanceKm}km`:''}`));
 const dRed=t.momentum&&t.momentum.elapsedStepSeconds>0?{dRed:t.momentum.redDeltaPct}:{};
 const active=()=>t.activeEvents.map(e=>({id:e.id,text:e.text,rem:Number(e.remainingSeconds.toFixed(1))}));
 const siegeEvents=t.newSiegeEvents?.length?t.newSiegeEvents:undefined;
 if(opts?.orderReceipt&&opts.compactCommands)return {
  t:t.time,red:t.shares.red,blue:t.shares.blue,...dRed,anchors:{R:anchorIds('red','R'),B:anchorIds('blue','B')},
  encircle:{ER:encList('red','ER'),EB:encList('blue','EB')},
  ...(siegeEvents?{siegeEvents}:{}),
  active:active()
 };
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
 if(opts?.compactStep)return {
  t:t.time,red:t.shares.red,blue:t.shares.blue,activeCount:t.activeEvents.length,
  ...(done?{done:done.slice(0,limit)}:{}),
  ...(done&&done.length>limit?{doneMore:done.length-limit}:{}),
  ...changes
 };
 if(opts?.compactCommands&&!opts.orderReceipt)return {t:t.time,red:t.shares.red,blue:t.shares.blue,...dRed,active:active(),...changes};
 const R=anchorIds('red','R'),B=anchorIds('blue','B');
 const ER=encList('red','ER'),EB=encList('blue','EB');
 let cities:string[]|undefined;
 if(opts?.includeCities&&opts.includeCities>0){
  const fb=t.frontBounds??t.sceneBounds;
  const fx=(fb[0]+fb[2])*0.5,fy=(fb[1]+fb[3])*0.5;
  const pSet=new Set([t.participants[0],t.participants[1],t.names[0],t.names[1]].map(s=>s.toLowerCase()));
  const inView=t.cities.filter(c=>c.inView).sort((a,b)=>{
   const ab=pSet.has(a.owner.toLowerCase())?0:1;
   const bb=pSet.has(b.owner.toLowerCase())?0:1;
   if(ab!==bb)return ab-bb;
   const ar=a.reachable?0:1,br=b.reachable?0:1;
   if(ar!==br)return ar-br;
   if((a.frontDistanceKm??1e6)!==(b.frontDistanceKm??1e6))return (a.frontDistanceKm??1e6)-(b.frontDistanceKm??1e6);
   if((a.capital?1:0)!==(b.capital?1:0))return (b.capital?1:0)-(a.capital?1:0);
   return Math.hypot(a.world[0]-fx,a.world[1]-fy)-Math.hypot(b.world[0]-fx,b.world[1]-fy);
  });
  cities=inView.slice(0,opts.includeCities).map(c=>{
   const sideTag=c.owner===t.participants[0]?'红':c.owner===t.participants[1]?'蓝':c.owner;
   const distTag=c.frontDistanceKm!==undefined?`,${c.frontDistanceKm}km${c.reachable?'✓':''}`:'';
   return `${c.zhName||c.name}${c.capital?'★':''}(${sideTag}${distTag})`;
  });
 }
 return{
  t:t.time,
  dur:t.duration,
  red:t.shares.red,
  blue:t.shares.blue,
  ...dRed,
  ...(t.pockets.red>0||t.pockets.blue>0?{pockets:{r:t.pockets.red,b:t.pockets.blue}}:{}),
  ...(R.length||B.length?{anchors:{...(R.length?{R}:{}),...(B.length?{B}:{})}}:{}),
  ...(ER.length||EB.length?{encircle:{...(ER.length?{ER}:{}),...(EB.length?{EB}:{})}}:{}),
  ...(siegeEvents?{siegeEvents}:{}),
  active:active(),
  ...(done?{done}:{}),
  ...changes,
  ...(cities?.length?{cities}:{})
 };
}
