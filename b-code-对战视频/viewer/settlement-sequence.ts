import {settlementSubject,type FactionTransition,type Settlement} from '../contracts/settlement.js';
import type {Camera,MapState,Point} from '../contracts/battle-types.js';
import {COMBAT_SIDE_TIERS,countryRGB} from './combat-colors.js';

function blueCedes(settlement:Settlement){
 const country=settlementSubject(settlement);
 return settlement.factions?.blue.includes(country)??(settlement.pair[1]===country);
}

const smooth=(v:number)=>{const t=Math.max(0,Math.min(1,v));return t*t*(3-2*t);};
const lerp=(a:number,b:number,t:number)=>a+(b-a)*t;
const mixRgb=(c0:[number,number,number],c1:[number,number,number],t:number,a:number)=>
 `rgba(${Math.round(lerp(c0[0],c1[0],t))},${Math.round(lerp(c0[1],c1[1],t))},${Math.round(lerp(c0[2],c1[2],t))},${a.toFixed(3)})`;

export function settlementWarFade(settlement:Pick<Settlement,'time'|'sequence'>|undefined,time:number):number{
 if(!settlement)return 1;
 const elapsed=Math.max(0,time-settlement.time);
 const seqDur=settlement.sequence?.duration??6.0;
 const ratify=settlement.sequence?.ratify??4.2;
 const fadeStart=ratify+Math.min(0.25,Math.max(0.08,(seqDur-ratify)*0.15));
 if(elapsed<fadeStart)return 1;
 const fadeDur=Math.max(0.4,Math.min(1.1,seqDur-fadeStart));
 return 1-smooth((elapsed-fadeStart)/fadeDur);
}

function resolveSeqTargetRgb(settlement:Settlement,fromSideHint?:0|1,toSideHint?:0|1):[number,number,number]{
 if(toSideHint===0||toSideHint===1){
  const tier=COMBAT_SIDE_TIERS[toSideHint][0];
  return [tier[0],tier[1],tier[2]];
 }
 const surrenderIsBlue=fromSideHint!==undefined?fromSideHint===1:blueCedes(settlement);
 const tierRgb=surrenderIsBlue?COMBAT_SIDE_TIERS[0][0]:COMBAT_SIDE_TIERS[1][0];
 return [tierRgb[0],tierRgb[1],tierRgb[2]];
}

export function drawSettlementSequence(ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,
 camera:Camera,state:MapState,settlement:Settlement,time:number,
 options?:{fromSide?:0|1;toSide?:0|1;shapesOverride?:Record<string,Point[][]>;targetRgb?:[number,number,number];sourceRgb?:[number,number,number];holdThroughEnd?:boolean}){
 const sequence=settlement.sequence;
 if(!sequence)return;
 const elapsed=time-settlement.time;
 if(elapsed<0||elapsed>(sequence.duration??6.0)+0.2)return;
 const shapes=options?.shapesOverride??sequence.shapes;
 const seqDur=sequence.duration??6.0;
 const ratify=sequence.ratify??4.2;
 const {width:w,height:h,globeFrame:frame}=state;
 const unit=Math.min(w/1280,h/720);
 function project([x,y]:Point):Point|null{
  if(frame){
   const p=state.globe.projectMercator(x,y,frame);
   return p.visible?[p.x,p.y]:null;
  }
  return [(x-camera.x)/camera.scale+w/2,(camera.y-y)/camera.scale+h/2];
 }
 const buildPath=(rings:Point[][])=>{
  const path=new Path2D();
  for(const ring of rings){
   const points=ring.map(project);
   if(!points.length||points.some(p=>!p))continue;
   const xy=points as Point[];path.moveTo(...xy[0]);
   for(let i=1;i<xy.length;i++)path.lineTo(...xy[i]);
   path.closePath();
  }
  return path;
 };

 const allKeys=Object.keys(shapes);
 const cutKeys=allKeys.filter(k=>k.endsWith('-cut'));
 const cutParents=new Set(cutKeys.map(k=>k.slice(0,-4)));
 const wholeAwardKeys=allKeys.filter(k=>!k.endsWith('-cut')&&!k.endsWith('-award')&&!cutParents.has(k));
 const cutAwardKeys=allKeys.filter(k=>k.endsWith('-award')&&cutParents.has(k.slice(0,-6)));
 if(!wholeAwardKeys.length&&!cutKeys.length&&!cutAwardKeys.length)return;

 const surrenderIsBlue=options?.fromSide!==undefined?options.fromSide===1:blueCedes(settlement);
 const paleSrc:[number,number,number]=options?.sourceRgb??(surrenderIsBlue?[148,178,222]:[224,154,154]);
 const whiteRgb:[number,number,number]=[255,255,255];
 const victorRgb:[number,number,number]=options?.targetRgb??resolveSeqTargetRgb(settlement,options?.fromSide,options?.toSide);
 const settleFade=settlementWarFade(settlement,time);
 if(!options?.holdThroughEnd&&settleFade<=0.004)return;

 ctx.save();
 ctx.lineJoin='round';ctx.lineCap='round';

 // Terrain-preserving blinking recolor: pulses white ('screen') + shifts base-map hue ('color')
 // without painting an opaque flat sticker over terrain relief and borders.
 // Pure single white flash ('screen') peaking at ratify, while the real base map swaps epoch at ratify.
 // Zero color-tint overlay — the post-ratify color comes 100% from the actual base map.
 const paintSingleFlash=(keys:string[],peakAt:number,leadIn:number,fadeOut:number)=>{
  const startAt=peakAt-leadIn,endAt=peakAt+fadeOut;
  if(elapsed<startAt||elapsed>endAt)return;
  const intensity=elapsed<=peakAt
   ?smooth((elapsed-startAt)/Math.max(0.15,leadIn))
   :1-smooth((elapsed-peakAt)/Math.max(0.15,fadeOut));
  if(intensity<=0.01)return;
  ctx.save();
  ctx.globalCompositeOperation='screen';
  ctx.fillStyle=`rgba(255,255,255,${(0.82*intensity).toFixed(3)})`;
  for(const k of keys)ctx.fill(buildPath(shapes[k]),'evenodd');
  ctx.restore();
 };

 // 2s streamlined single white flash for zero-cession / annex / neutral entry.
 if(!cutKeys.length&&(seqDur<=2.5||settlement.annex||!settlement.claims.length)){
  paintSingleFlash(wholeAwardKeys,ratify,Math.min(0.9,ratify*0.65),Math.max(0.35,seqDur-ratify));
  ctx.restore();
  return;
 }

 // 6s whole-region cession (no cut): one crisp white flash peaking at ratify, revealing true base-map color.
 if(!cutKeys.length){
  paintSingleFlash(wholeAwardKeys,ratify,1.4,0.8);
  ctx.restore();
  return;
 }

 // 8s split-county cession (has cut): whole flash -> redraw line (2.6..4.4) -> cut award flash at ratify.
 if(wholeAwardKeys.length){
  paintSingleFlash(wholeAwardKeys,2.1,0.9,0.5);
 }

 if(elapsed>=2.6){
  const lineProg=smooth((elapsed-2.6)/1.8);
  ctx.strokeStyle='#664c6e';
  ctx.lineWidth=1.45*unit;
  ctx.globalAlpha=0.9*settleFade;
  for(const k of cutKeys){
   const p=new Path2D();
   for(const ring of shapes[k]){
    const points=ring.map(project);
    if(!points.length||points.some(pt=>!pt))continue;
    const xy=points as Point[];p.moveTo(...xy[0]);
    const end=(xy.length-1)*lineProg;
    for(let i=1;i<=Math.floor(end);i++)p.lineTo(...xy[i]);
    if(end%1){const i=Math.floor(end),t=end-i;p.lineTo(xy[i][0]+(xy[i+1][0]-xy[i][0])*t,xy[i][1]+(xy[i+1][1]-xy[i][1])*t);}
   }
   ctx.stroke(p);
  }
 }

 if(cutAwardKeys.length){
  paintSingleFlash(cutAwardKeys,ratify,0.9,0.6);
 }

 ctx.restore();
}

/** Draw awarded region highlights, redrawn border contours, and cut lines for draft previews. */
export function drawSettlementDraftBorders(
 ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,
 camera:Camera,state:MapState,settlement:Settlement){
 const shapes=settlement.sequence?.shapes;
 if(!shapes)return;
 const keys=Object.keys(shapes);
 if(!keys.length)return;
 const {width:w,height:h,globeFrame:frame}=state;
 const unit=Math.min(w/1280,h/720);
 const project=([x,y]:Point):Point|null=>{
  if(frame){
   const p=state.globe.projectMercator(x,y,frame);
   return p.visible?[p.x,p.y]:null;
  }
  return [(x-camera.x)/camera.scale+w/2,(camera.y-y)/camera.scale+h/2];
 };
 const buildVisiblePath=(rings:Point[][],close:boolean)=>{
  const path=new Path2D();
  for(const ring of rings){
   let drawing=false;
   for(const pt of ring){
    const s=project(pt);
    if(!s){drawing=false;continue;}
    if(!drawing){path.moveTo(s[0],s[1]);drawing=true;}
    else path.lineTo(s[0],s[1]);
   }
   if(close&&drawing)path.closePath();
  }
  return path;
 };
 const claimSides=new Map<string,0|1>();
 const redSet=new Set(settlement.factions?.red??[settlement.pair[0]]);
 for(const c of settlement.claims){
  claimSides.set(c.region,redSet.has(c.to)?0:1);
 }
 const cutKeys=keys.filter(k=>k.endsWith('-cut'));
 const cutParents=new Set(cutKeys.map(k=>k.slice(0,-4)));
 const awardKeys=keys.filter(k=>k.endsWith('-award')||(!k.endsWith('-cut')&&!cutParents.has(k)));
 ctx.save();
 ctx.lineJoin='round';ctx.lineCap='round';
 for(const k of awardKeys){
  const baseKey=k.endsWith('-award')?k.slice(0,-6).replace(/-\d+$/,''):k;
  const side=claimSides.get(baseKey)??0;
  const path=buildVisiblePath(shapes[k],true);
  ctx.fillStyle=side===0?'rgba(220,38,38,0.16)':'rgba(37,99,235,0.16)';
  ctx.fill(path,'evenodd');
  ctx.strokeStyle='rgba(255,255,255,0.5)';
  ctx.lineWidth=3.4*unit;
  ctx.stroke(path);
  ctx.strokeStyle=side===0?'rgba(220,38,38,0.92)':'rgba(37,99,235,0.92)';
  ctx.lineWidth=1.8*unit;
  ctx.stroke(path);
 }
 for(const k of cutKeys){
  const path=buildVisiblePath(shapes[k],false);
  ctx.strokeStyle='rgba(255,255,255,0.88)';
  ctx.lineWidth=4.6*unit;
  ctx.stroke(path);
  ctx.strokeStyle='#ea580c';
  ctx.lineWidth=2.4*unit;
  ctx.stroke(path);
 }
 ctx.restore();
}

export interface TransitionDrawDetail {
 perCountry:Record<string,Point[][][]>;
 joinedRed:string[];
 joinedBlue:string[];
 attackers:string[];
 defenders:string[];
}

export function drawTransitionSequence(ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,
 camera:Camera,state:MapState,transition:FactionTransition,time:number,subjectPolygons?:Point[][][],detail?:TransitionDrawDetail){
 const kind=transition.kind??(transition.fromSide==='neutral'?'join':'switch');
 if(kind==='war_decl'||kind==='alliance'){
  const seqDur=transition.duration||3.0;
  const ratify=transition.settlement?.sequence?.ratify??seqDur*0.7;
  const elapsed=time-transition.time;
  if(elapsed<0||elapsed>seqDur+0.2)return;
  const {width:w,height:h,globeFrame:frame}=state;
  const unit=Math.min(w/1280,h/720);
  const project=([x,y]:Point):Point|null=>{
   if(frame){const p=state.globe.projectMercator(x,y,frame);return p.visible?[p.x,p.y]:null;}
   return [(x-camera.x)/camera.scale+w/2,(camera.y-y)/camera.scale+h/2];
  };
  const buildRingsPath=(rings:Point[][])=>{
   const path=new Path2D();
   for(const ring of rings){
    let drawing=false;
    for(const pt of ring){
     const p=project(pt);
     if(!p){drawing=false;continue;}
     if(!drawing){path.moveTo(p[0],p[1]);drawing=true;}
     else path.lineTo(p[0],p[1]);
    }
    if(drawing)path.closePath();
   }
   return path;
  };
  const perCountry=detail?.perCountry??(subjectPolygons?.length?{[transition.country]:subjectPolygons}:{});
  const attackers=detail?.attackers?.length?detail.attackers:(transition.attackers?.length?transition.attackers:[transition.country]);
  const defenders=detail?.defenders?.length?detail.defenders:(transition.defenders?.length?transition.defenders:(transition.targetCountry?[transition.targetCountry]:[]));
  const joinedIds=[...(detail?.joinedRed??transition.joinedRed??[]),...(detail?.joinedBlue??transition.joinedBlue??[])];
  const atkSide:0|1=(transition.declaration??transition.toSide)==='red'?0:1;
  const defSide:0|1=(1-atkSide) as 0|1;
  const fadeIn=smooth(elapsed/0.32);
  const preFadeOut=elapsed<=ratify?1:1-smooth((elapsed-ratify)/Math.max(0.35,seqDur-ratify));
  const pulse=0.72+0.28*Math.sin(elapsed*10.5);
  const atkRgb=atkSide===0?'222,42,54':'38,104,232';
  const atkRimRgb=atkSide===0?'248,96,92':'96,168,255';
  const defRimRgb=defSide===0?'238,76,76':'78,150,255';

  ctx.save();
  ctx.lineJoin='round';ctx.lineCap='round';
  if(preFadeOut>0.004){
   for(const id of attackers){
    const polys=perCountry[id];
    if(!polys?.length)continue;
    const p=buildRingsPath(polys.flat());
    if(elapsed<ratify){
     ctx.fillStyle=`rgba(${atkRgb},${(0.18*fadeIn*pulse).toFixed(3)})`;
     ctx.fill(p,'evenodd');
    }
    ctx.strokeStyle=`rgba(${atkRimRgb},${(0.42*fadeIn*preFadeOut*pulse).toFixed(3)})`;
    ctx.lineWidth=4.2*unit;
    ctx.stroke(p);
    ctx.strokeStyle=`rgba(${atkRimRgb},${(0.92*fadeIn*preFadeOut).toFixed(3)})`;
    ctx.lineWidth=1.7*unit;
    ctx.stroke(p);
   }
   for(const id of defenders){
    const polys=perCountry[id];
    if(!polys?.length)continue;
    const p=buildRingsPath(polys.flat());
    ctx.strokeStyle=`rgba(218,158,52,${(0.45*fadeIn*preFadeOut*pulse).toFixed(3)})`;
    ctx.lineWidth=3.6*unit;
    ctx.stroke(p);
    ctx.strokeStyle=`rgba(${defRimRgb},${(0.86*fadeIn*preFadeOut).toFixed(3)})`;
    ctx.lineWidth=1.5*unit;
    ctx.stroke(p);
   }
  }
  const leadIn=Math.min(0.85,ratify*0.55);
  const fadeOut=Math.max(0.35,seqDur-ratify);
  if(elapsed>=ratify-leadIn&&elapsed<=ratify+fadeOut){
   const flash=elapsed<=ratify
    ?smooth((elapsed-(ratify-leadIn))/Math.max(0.15,leadIn))
    :1-smooth((elapsed-ratify)/Math.max(0.15,fadeOut));
   if(flash>0.008){
    const flashRings=(joinedIds.length
     ?joinedIds.flatMap(id=>perCountry[id]?.flat()??[])
     :subjectPolygons?.flat()??[]);
    if(flashRings.length){
     ctx.save();
     ctx.globalCompositeOperation='screen';
     ctx.fillStyle=`rgba(255,255,255,${(0.82*flash).toFixed(3)})`;
     ctx.fill(buildRingsPath(flashRings),'evenodd');
     ctx.restore();
    }
   }
  }
  ctx.restore();
  return;
 }
 if(kind==='annex'){
  const shapes=transition.settlement?.sequence?.shapes??(subjectPolygons?.length?{[transition.country]:subjectPolygons.flat()}:undefined);
  if(!shapes||!Object.keys(shapes).length)return;
  const seqDur=transition.duration||2.0;
  const ratify=transition.settlement?.sequence?.ratify??seqDur*0.7;
  const toSide=transition.toSide==='red'?0:transition.toSide==='blue'?1:undefined;
  const targetId=transition.targetCountry||transition.settlement?.annex?.to||transition.country;
  const rgbRaw=toSide!==undefined?COMBAT_SIDE_TIERS[toSide][2]:countryRGB(targetId);
  const targetRgb:[number,number,number]=[rgbRaw[0],rgbRaw[1],rgbRaw[2]];
  const srcSide=transition.fromSide==='red'?0:transition.fromSide==='blue'?1:undefined;
  const srcRaw=srcSide!==undefined?COMBAT_SIDE_TIERS[srcSide][2]:countryRGB(transition.country);
  const synthetic:Settlement={
   time:transition.time,
   pair:[transition.country,targetId],
   claims:[],
   borders:[[],[]],
   annex:{from:transition.country,to:targetId},
   sequence:{duration:seqDur,ratify,shapes,steps:[]}
  };
  drawSettlementSequence(ctx,camera,state,synthetic,time,{
   fromSide:srcSide,
   toSide,
   sourceRgb:[srcRaw[0],srcRaw[1],srcRaw[2]],
   targetRgb
  });
  return;
 }
 if(kind==='merge'&&transition.merge){
  const m=transition.merge;
  const seq=transition.settlement?.sequence;
  const seqDur=transition.duration||seq?.duration||2.6;
  const ratify=seq?.ratify??1.6;
  const elapsed=time-transition.time;
  if(elapsed<0||elapsed>seqDur+0.2)return;
  const shapes=seq?.shapes??(subjectPolygons?.length?{[m.id]:subjectPolygons.flat()}:{});
  const fade=settlementWarFade({time:transition.time,sequence:{duration:seqDur,ratify,shapes:{},steps:[]}},time);
  if(fade<=0.004)return;
  const {width:w,height:h,globeFrame:frame}=state;
  const project=([x,y]:Point):Point|null=>{
   if(frame){const p=state.globe.projectMercator(x,y,frame);return p.visible?[p.x,p.y]:null;}
   return [(x-camera.x)/camera.scale+w/2,(camera.y-y)/camera.scale+h/2];
  };
  const buildPath=(rings:Point[][])=>{
   const path=new Path2D();
   for(const ring of rings){
    const pts=ring.map(project);
    if(!pts.length||pts.some(p=>!p))continue;
    const xy=pts as Point[];path.moveTo(...xy[0]);
    for(let i=1;i<xy.length;i++)path.lineTo(...xy[i]);
    path.closePath();
   }
   return path;
  };
  const toSide=m.side==='red'?0:m.side==='blue'?1:undefined;
  const targetRaw=m.rgb||(toSide!==undefined?COMBAT_SIDE_TIERS[toSide][2]:countryRGB(m.id));
  const targetRgb:[number,number,number]=[targetRaw[0],targetRaw[1],targetRaw[2]];
  const whiteRgb:[number,number,number]=[255,255,255];
  ctx.save();ctx.lineJoin='round';ctx.lineCap='round';
  if(elapsed<0.9){
   const pulse=smooth(elapsed/0.55);
   ctx.save();
   ctx.globalCompositeOperation='screen';
   ctx.fillStyle=`rgba(255,255,255,${(0.84*pulse).toFixed(3)})`;
   for(const cid of m.countries){
    const rings=shapes[cid]??detail?.perCountry?.[cid]?.flat();
    if(rings?.length)ctx.fill(buildPath(rings),'evenodd');
   }
   ctx.restore();
  }else{
   const unified=shapes[m.id]??subjectPolygons?.flat();
   if(unified?.length){
    const blend=smooth((elapsed-0.9)/(ratify-0.9));
    ctx.fillStyle=mixRgb(whiteRgb,targetRgb,blend,0.88*fade);
    ctx.fill(buildPath(unified),'evenodd');
   }
  }
  ctx.restore();
  return;
 }
 if(kind==='split'&&transition.split){
  const sp=transition.split;
  const seq=transition.settlement?.sequence;
  const seqDur=transition.duration||seq?.duration||2.6;
  const ratify=seq?.ratify??seqDur*0.7;
  const elapsed=time-transition.time;
  if(elapsed<0||elapsed>seqDur+0.2)return;
  const shapes=seq?.shapes??(subjectPolygons?.length?{[sp.id]:subjectPolygons.flat()}:{});
  const body=shapes[sp.id];
  const cut=shapes[sp.id+'-cut'];
  const toSide=sp.side==='red'?0:sp.side==='blue'?1:undefined;
  const targetRaw=sp.rgb||(toSide!==undefined?COMBAT_SIDE_TIERS[toSide][2]:countryRGB(sp.id));
  const parentSide=transition.fromSide==='red'?0:transition.fromSide==='blue'?1:undefined;
  const parentRaw=parentSide!==undefined?COMBAT_SIDE_TIERS[parentSide][2]:countryRGB(sp.parentCountry);
  const whiteRgb:[number,number,number]=[255,255,255];
  const fade=settlementWarFade({time:transition.time,sequence:{duration:seqDur,ratify,shapes:{},steps:[]}},time);
  if(fade<=0.004)return;
  const {width:w,height:h,globeFrame:frame}=state;
  const unit=Math.min(w/1280,h/720);
  const project=([x,y]:Point):Point|null=>{
   if(frame){const p=state.globe.projectMercator(x,y,frame);return p.visible?[p.x,p.y]:null;}
   return [(x-camera.x)/camera.scale+w/2,(camera.y-y)/camera.scale+h/2];
  };
  ctx.save();ctx.lineJoin='round';ctx.lineCap='round';
  if(body?.length&&elapsed>=0.45){
   const flashIn=smooth((elapsed-0.45)/0.65);
   const toNew=smooth((elapsed-1.1)/0.7);
   ctx.fillStyle=elapsed<1.1
    ?mixRgb([parentRaw[0],parentRaw[1],parentRaw[2]],whiteRgb,flashIn,0.82*flashIn*fade)
    :mixRgb(whiteRgb,[targetRaw[0],targetRaw[1],targetRaw[2]],toNew,0.84*fade);
   const path=new Path2D();
   for(const ring of body){
    const pts=ring.map(project);
    if(!pts.length||pts.some(p=>!p))continue;
    const xy=pts as Point[];path.moveTo(...xy[0]);
    for(let i=1;i<xy.length;i++)path.lineTo(...xy[i]);
    path.closePath();
   }
   ctx.fill(path,'evenodd');
  }
  if(cut?.length){
   const lineProg=smooth(elapsed/1.05);
   ctx.strokeStyle='#8b2e2e';
   ctx.lineWidth=2.1*unit;
   ctx.globalAlpha=0.92*fade;
   const p=new Path2D();
   for(const ring of cut){
    const pts=ring.map(project);
    if(!pts.length||pts.some(pt=>!pt))continue;
    const xy=pts as Point[];p.moveTo(...xy[0]);
    const end=(xy.length-1)*lineProg;
    for(let i=1;i<=Math.floor(end);i++)p.lineTo(...xy[i]);
    if(end%1){const i=Math.floor(end),t=end-i;p.lineTo(xy[i][0]+(xy[i+1][0]-xy[i][0])*t,xy[i][1]+(xy[i+1][1]-xy[i][1])*t);}
   }
   ctx.stroke(p);
  }
  ctx.restore();
  return;
 }
 if(transition.settlement){
  const fromSide=transition.fromSide==='red'?0:transition.fromSide==='blue'?1:undefined;
  const toSide=transition.toSide==='red'?0:transition.toSide==='blue'?1:undefined;
  drawSettlementSequence(ctx,camera,state,{...transition.settlement,time:transition.time},time,{fromSide,toSide,holdThroughEnd:true});
  return;
 }
 if(!subjectPolygons?.length)return;
 const seqDur=transition.duration||2.0;
 const ratify=seqDur*0.7;
 const toSide=transition.toSide==='red'?0:transition.toSide==='blue'?1:undefined;
 const fromSide=transition.fromSide==='red'?0:transition.fromSide==='blue'?1:undefined;
 const srcRgb:[number,number,number]=fromSide!==undefined
  ?[COMBAT_SIDE_TIERS[fromSide][2][0],COMBAT_SIDE_TIERS[fromSide][2][1],COMBAT_SIDE_TIERS[fromSide][2][2]]
  :[210,206,196];
 const targetRgb:[number,number,number]=toSide!==undefined
  ?[COMBAT_SIDE_TIERS[toSide][2][0],COMBAT_SIDE_TIERS[toSide][2][1],COMBAT_SIDE_TIERS[toSide][2][2]]
  :[210,206,196];
 const synthetic:Settlement={
  time:transition.time,
  pair:[transition.country,transition.country],
  claims:[],
  borders:[[],[]],
  sequence:{duration:seqDur,ratify,shapes:{[transition.country]:subjectPolygons.flat()},steps:[]}
 };
 drawSettlementSequence(ctx,camera,state,synthetic,time,{
  fromSide,
  toSide,
  sourceRgb:srcRgb,
  targetRgb
 });
}
