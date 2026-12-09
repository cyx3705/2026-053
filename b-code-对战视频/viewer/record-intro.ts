/* Cinematic 2K recording intro, one continuous take (no holds, no cuts):
 * 3D spherical Earth floating in deep space + centered Nomos wordmark -> wordmark glides into the top-left card
 * while the camera dives through the atmosphere into Europe -> warring-country showcase passed in flight ->
 * lands C2-continuously on the exact battle follow camera at pitch=0, bearing=0 for a seamless handoff. */
import type {Bounds,Camera,MapState,Scene} from '../contracts/battle-types.js';
import {BATTLE_INTRO_DURATION} from '../contracts/video-timing.js';
import {drawMapHud} from '../../../2026-052-NomosCore/b-code-图引擎/src/map-hud.js';
import {DEG,clamp,lonLatToMercator,mercatorToLonLat,wrapLon,type GlobeFrame} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';

export interface IntroGlobePose extends Camera {
 lon:number;
 lat:number;
 pitch:number;
 bearing:number;
}

export {createCornerHud,createSettledHud,hudGroundScale} from '../../../2026-052-NomosCore/b-code-图引擎/src/map-hud.js';

export const INTRO_DURATION=BATTLE_INTRO_DURATION;
/** Duration of the post-war ending showcase appended to every exported battle video. */
export const OUTRO_DURATION=4;
const OUTRO_MOVE_DURATION=2.0;
/** Moment the camera frames both warring countries under the full white backdrop (cover snapshots use ~4.55s). */
export const INTRO_SHOWCASE_TIME=4.3;

const clamp01=(x:number)=>Math.max(0,Math.min(1,x));
// Quintic smootherstep (C2 continuous): zero velocity & acceleration at phase ends for calm, steady motion.
const ease=(x:number)=>{const t=clamp01(x);return t*t*t*(t*(t*6-15)+10);};
const lerp=(a:number,b:number,t:number)=>a+(b-a)*t;
const ramp=(t:number,a:number,b:number)=>t<=a?0:t>=b?1:ease((t-a)/(b-a));

export function computeIntroVisuals(introT:number,peacetime=false){
 // Overlapping cross-fades: no layer is ever held static while another waits.
 const whiteBgAlpha=0;
 const combatAlpha=peacetime?0:ramp(introT,2.45,3.8);
 const warringCitiesAlpha=peacetime?ramp(introT,2.9,5.2):ramp(introT,2.9,4.2);
 const otherCitiesAlpha=peacetime?warringCitiesAlpha:ramp(introT,4.9,6.5);
 return{whiteBgAlpha,combatAlpha,warringCitiesAlpha,otherCitiesAlpha};
}

interface IndexedRing{
 coords:number[][];
 bounds:Bounds;
 span:number;
}
interface IndexedPoly{
 rings:IndexedRing[];
 bounds:Bounds;
 span:number;
}
interface DomainPolyIndex{
 polys:IndexedPoly[];
 bounds:Bounds|null;
 pointCache:Map<string,boolean>;
}

const domainIndexCache=new WeakMap<object,DomainPolyIndex>();

function getDomainIndex(geom:any):DomainPolyIndex|null{
 if(!geom)return null;
 const cached=domainIndexCache.get(geom);
 if(cached)return cached;
 const rawPolys=geom.type==='Polygon'?[geom.coordinates]:geom.coordinates;
 const polys:IndexedPoly[]=[];
 let gx0=Infinity,gy0=Infinity,gx1=-Infinity,gy1=-Infinity;
 for(const rawPoly of rawPolys){
  const rings:IndexedRing[]=[];
  let px0=Infinity,py0=Infinity,px1=-Infinity,py1=-Infinity;
  for(const rawRing of rawPoly){
   if(!rawRing||rawRing.length<2)continue;
   let rx0=Infinity,ry0=Infinity,rx1=-Infinity,ry1=-Infinity;
   for(const pt of rawRing){
    if(pt[0]<rx0)rx0=pt[0];if(pt[1]<ry0)ry0=pt[1];
    if(pt[0]>rx1)rx1=pt[0];if(pt[1]>ry1)ry1=pt[1];
   }
   if(!Number.isFinite(rx0))continue;
   const rBounds:Bounds=[rx0,ry0,rx1,ry1];
   rings.push({coords:rawRing,bounds:rBounds,span:Math.max(rx1-rx0,ry1-ry0)});
   if(rx0<px0)px0=rx0;if(ry0<py0)py0=ry0;
   if(rx1>px1)px1=rx1;if(ry1>py1)py1=ry1;
  }
  if(!rings.length)continue;
  const pBounds:Bounds=[px0,py0,px1,py1];
  polys.push({rings,bounds:pBounds,span:Math.max(px1-px0,py1-py0)});
  if(px0<gx0)gx0=px0;if(py0<gy0)gy0=py0;
  if(px1>gx1)gx1=px1;if(py1>gy1)gy1=py1;
 }
 const index:DomainPolyIndex={
  polys,
  bounds:Number.isFinite(gx0)?[gx0,gy0,gx1,gy1]:null,
  pointCache:new Map()
 };
 domainIndexCache.set(geom,index);
 return index;
}

export function pointInSceneDomain(x:number,y:number,scene:Scene|null):boolean{
 const idx=getDomainIndex(scene?.political?.domain);
 if(!idx||!idx.bounds)return false;
 const gb=idx.bounds;
 if(x<gb[0]||x>gb[2]||y<gb[1]||y>gb[3])return false;
 const key=`${x},${y}`;
 const hit=idx.pointCache.get(key);
 if(hit!==undefined)return hit;
 let insideAny=false;
 for(const poly of idx.polys){
  const pb=poly.bounds;
  if(x<pb[0]||x>pb[2]||y<pb[1]||y>pb[3])continue;
  let inside=false;
  for(const ring of poly.rings){
   const rb=ring.bounds;
   if(y<rb[1]||y>rb[3]||x>rb[2])continue;
   const pts=ring.coords;
   for(let i=1;i<pts.length;i++){
    const a=pts[i-1],b=pts[i];
    if((a[1]>y)!==(b[1]>y)&&x<a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1]))inside=!inside;
   }
  }
  if(inside){insideAny=true;break;}
 }
 if(idx.pointCache.size<16384)idx.pointCache.set(key,insideAny);
 return insideAny;
}

export function sceneDomainBounds(scene:Scene|null,fallback:Bounds|null=null,globe=false):Bounds|null{
 if(globe&&scene?.political?.globeOverviewBounds)return [...scene.political.globeOverviewBounds];
 if(scene?.political?.overviewBounds)return [...scene.political.overviewBounds];
 const idx=getDomainIndex(scene?.political?.domain);
 if(!idx||!idx.bounds)return fallback;
 if(fallback){
  const ib=idx.bounds;
  const iSpan=Math.max(ib[2]-ib[0],ib[3]-ib[1]);
  const fSpan=Math.max(fallback[2]-fallback[0],fallback[3]-fallback[1]);
  if(fSpan>0&&iSpan>fSpan*1.45)return[...fallback];
 }
 return[...idx.bounds];
}

function buildDomainPath2D(
 geom:any,
 camera:Camera,
 state:MapState,
 rw:number,
 rh:number,
 gFrame:GlobeFrame|null=null
):Path2D{
 const path=new Path2D();
 const idx=getDomainIndex(geom);
 if(!idx)return path;
 const minRingSpan=(gFrame?gFrame.scale:camera.scale)*1.2;
 const useGlobe=!!(gFrame&&state.globe);
 const invScale=1/camera.scale,halfW=rw/2,halfH=rh/2;
 for(const poly of idx.polys){
  if(poly.span<minRingSpan)continue;
  for(const ring of poly.rings){
   if(ring.span<minRingSpan)continue;
   const pts=ring.coords;
   let prevX=NaN,prevY=NaN,started=false;
   for(let i=0;i<pts.length;i++){
    const pt=pts[i];
    let sx:number,sy:number;
    if(useGlobe){
     const pr=state.globe!.projectMercator(pt[0],pt[1],gFrame!);
     sx=pr.x;sy=pr.y;
    }else{
     sx=(pt[0]-camera.x)*invScale+halfW;
     sy=(camera.y-pt[1])*invScale+halfH;
    }
    if(!started){
     path.moveTo(sx,sy);
     prevX=sx;prevY=sy;started=true;
    }else if(i===pts.length-1||Math.abs(sx-prevX)+Math.abs(sy-prevY)>=1.25){
     path.lineTo(sx,sy);
     prevX=sx;prevY=sy;
    }
   }
   if(started)path.closePath();
  }
 }
 return path;
}

export function drawIntroBackdropMask(
 ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,
 camera:Camera,
 state:MapState,
 rw:number,
 rh:number,
 scene:Scene|null,
 whiteBgAlpha:number,
 gFrame:GlobeFrame|null=null
){
 const g=scene?.political?.domain;
 if(whiteBgAlpha<=0.005)return;
 if(!g){
  ctx.save();
  ctx.fillStyle=`rgba(255,255,255,${whiteBgAlpha.toFixed(3)})`;
  ctx.fillRect(0,0,rw,rh);
  ctx.restore();
  return;
 }
 const domainPath=buildDomainPath2D(g,camera,state,rw,rh,gFrame);
 const outerPath=new Path2D();
 outerPath.rect(0,0,rw,rh);
 outerPath.addPath(domainPath);
 ctx.save();
 // Outside warring countries: smooth transition to pure white background
 ctx.fillStyle=`rgba(255,255,255,${whiteBgAlpha.toFixed(3)})`;
 ctx.fill(outerPath,'evenodd');
 // Subtle light wash inside warring countries so relief adds texture beneath combat gradients
 ctx.fillStyle=`rgba(250,250,248,${(whiteBgAlpha*0.32).toFixed(3)})`;
 ctx.fill(domainPath,'evenodd');
 ctx.restore();
}

export function fitBoundsCamera(b:Bounds,rw:number,rh:number,pad=1.12,minSpan=120000):Camera{
 const spanX=Math.max(minSpan,(b[2]-b[0])*pad),spanY=Math.max(minSpan*rh/rw,(b[3]-b[1])*pad);
 return{x:(b[0]+b[2])/2,y:(b[1]+b[3])/2,scale:Math.max(spanX/rw,spanY/rh)};
}

/** Battle follow framing shared by the intro landing and DeterministicCameraTracker (must stay identical for a seamless handoff). */
export function followCamera(sceneBounds:Bounds,frontBounds:Bounds|null,rw:number,rh:number):Camera{
 const fb=frontBounds||sceneBounds;
 const sceneSpan=Math.max(sceneBounds[2]-sceneBounds[0],sceneBounds[3]-sceneBounds[1]);
 const minSpan=Math.max(90000,Math.min(320000,sceneSpan*0.22));
 const maxSpan=sceneSpan*1.08;
 const spanX=Math.max(minSpan,(fb[2]-fb[0])*1.22),spanY=Math.max(minSpan*rh/rw,(fb[3]-fb[1])*1.22);
 const scale=Math.min(maxSpan/Math.min(rw,rh),Math.max(spanX/rw,spanY/rh));
 return{x:(fb[0]+fb[2])/2,y:(fb[1]+fb[3])/2,scale};
}

// Global progress profile Q(u): velocity w(u)=(c+u^2)(1-u)^3 -> gentle non-zero opening drift, single speed peak (~u=0.4),
// then one long uninterrupted deceleration ending with zero velocity, acceleration and jerk (soft C2 landing).
const DRIFT=0.006;
const W1=DRIFT/4+1/60;
function progress(u:number){
 const x=clamp01(u),c=DRIFT,x2=x*x,x3=x2*x,x4=x3*x;
 return(c*x-1.5*c*x2+c*x3-c*x4/4+x3/3-0.75*x4+0.6*x4*x-x4*x2/6)/W1;
}

// Fixed-point zoom: position moves linearly in (non-log) scale so one world point stays put on screen -> pure "dolly", no sideways slide.
function fixedPointAt(a:Camera,b:Camera,s:number){
 const ds=b.scale-a.scale;
 if(Math.abs(ds)<a.scale*1e-6)return{x:b.x,y:b.y};
 const k=(s-a.scale)/ds;
 return{x:lerp(a.x,b.x,k),y:lerp(a.y,b.y,k)};
}

/** Smoothly glides from the final battle/treaty camera to the full-theater overview during [0, OUTRO_MOVE_DURATION], then holds for the remaining outro to showcase the post-war borders. */
export function computeOutroCamera(outroT:number,startCam:Camera,overviewCam:Camera):Camera{
 const m=ease(clamp01(outroT/OUTRO_MOVE_DURATION));
 if(m<=0)return{...startCam};
 if(m>=1)return{...overviewCam};
 const ln0=Math.log(Math.max(1e-6,startCam.scale)),ln1=Math.log(Math.max(1e-6,overviewCam.scale));
 const span=ln1-ln0,s=Math.exp(ln0+span*m);
 const p=Math.abs(span)>1e-6?fixedPointAt(startCam,overviewCam,s):{x:lerp(startCam.x,overviewCam.x,m),y:lerp(startCam.y,overviewCam.y,m)};
 return{x:p.x,y:p.y,scale:s};
}

export function computeIntroCamera(
 introT:number,
 europeBounds:Bounds,
 sceneBounds:Bounds,
 frontBounds:Bounds,
 rw:number,
 rh:number,
 endCamera?:Camera|null,
 peacetime=false,
 openingBounds?:Bounds|null
):Camera{
 const euSpanX=(europeBounds[2]-europeBounds[0])*0.88;
 const camE=openingBounds?fitBoundsCamera(openingBounds,rw,rh,1.65,140000):
  {x:(europeBounds[0]+europeBounds[2])/2,y:europeBounds[1]+(europeBounds[3]-europeBounds[1])*0.46,scale:euSpanX/rw};
 const camC=fitBoundsCamera(openingBounds??sceneBounds,rw,rh,1.24,220000);
 const camF:Camera=endCamera?{...endCamera}:followCamera(sceneBounds,frontBounds,rw,rh);
 if(introT>=INTRO_DURATION)return camF;
 const lnE=Math.log(Math.max(1e-6,camE.scale)),lnC=Math.log(Math.max(1e-6,camC.scale)),lnF=Math.log(Math.max(1e-6,camF.scale));
 const span=lnF-lnE;
 const q=progress(introT/INTRO_DURATION);
 const hasMid=!peacetime&&span<-0.3&&lnC<lnE-0.15&&lnC>lnF+0.1;
 if(!hasMid){
  const ln=lnE+span*q,s=Math.exp(ln);
  const p=Math.abs(span)>0.05?fixedPointAt(camE,camF,s):{x:lerp(camE.x,camF.x,q),y:lerp(camE.y,camF.y,q)};
  return{x:p.x,y:p.y,scale:s};
 }
 // Two-phase C1 spline on q in [0,1] passing right through camC at q1 = progress(INTRO_SHOWCASE_TIME / INTRO_DURATION):
 // Leg 1 [0..q1]: fixed-point dolly from camE -> camC; Leg 2 [q1..1]: fixed-point dolly from camC -> camF.
 // Because q(t) already has zero velocity & acceleration at t=INTRO_DURATION, landing on camF is C2-continuous with zero stall.
 const q1=progress(INTRO_SHOWCASE_TIME/INTRO_DURATION);
 const r1=(lnC-lnE)/span;
 // Tangent dr/dq at q1 chosen so log-scale rate is continuous across the showcase midpoint.
 const m1=Math.max(0.25,Math.min(2.2,Math.min(r1/Math.max(1e-6,q1),(1-r1)/Math.max(1e-6,1-q1))));
 const hermite=(u:number,p0:number,p1:number,v0:number,v1:number)=>{
  const u2=u*u,u3=u2*u;
  return(2*u3-3*u2+1)*p0+(u3-2*u2+u)*v0+(-2*u3+3*u2)*p1+(u3-u2)*v1;
 };
 let r:number;
 if(q<=q1){
  const u=q/Math.max(1e-6,q1);
  r=hermite(u,0,r1,r1,m1*q1);
 }else{
  const u=(q-q1)/Math.max(1e-6,1-q1);
  r=hermite(u,r1,1,m1*(1-q1),1-r1);
 }
 const ln=lnE+span*r,s=Math.exp(ln);
 // Smoothly hand over fixed-point anchor around q1 so both countries are centered at INTRO_SHOWCASE_TIME (4.3s..4.55s).
 const b=ease((q-(q1-0.14))/0.28);
 const a1=fixedPointAt(camE,camC,s),a2=fixedPointAt(camC,camF,s);
 return{x:lerp(a1.x,a2.x,b),y:lerp(a1.y,a2.y,b),scale:s};
}

function fixedLonLatAt(lonA:number,latA:number,sA:number,lonB:number,latB:number,sB:number,s:number){
 const ds=sB-sA;
 if(Math.abs(ds)<sA*1e-6)return{lon:lonB,lat:latB};
 const k=clamp01((s-sA)/ds);
 return{lon:wrapLon(lonA+wrapLon(lonB-lonA)*k),lat:lerp(latA,latB,k)};
}

/** Globe intro centered on the opening subject when available, leveling before it lands on the first scene camera. */
export function computeIntroGlobePose(
 introT:number,
 europeBounds:Bounds,
 sceneBounds:Bounds,
 frontBounds:Bounds,
 rw:number,
 rh:number,
 endCamera?:Camera|null,
 peacetime=false,
 openingBounds?:Bounds|null
):IntroGlobePose{
 const camC=fitBoundsCamera(openingBounds??sceneBounds,rw,rh,1.24,220000);
 const camF:Camera=endCamera?{...endCamera}:followCamera(sceneBounds,frontBounds,rw,rh);
 const llC=mercatorToLonLat(camC.x,camC.y);
 const llF=mercatorToLonLat(camF.x,camF.y);
 if(introT>=INTRO_DURATION)return{x:camF.x,y:camF.y,scale:camF.scale,lon:llF.lon,lat:llF.lat,pitch:0,bearing:0};

 const euSpanX=(europeBounds[2]-europeBounds[0])*0.88;
 const startScale=openingBounds?fitBoundsCamera(openingBounds,rw,rh,1.65,140000).scale:Math.max(euSpanX/rw,19000000/Math.max(1,rh));
 const startPitch=(openingBounds?9:22)*DEG;
 const startBearing=(openingBounds?-6:-14)*DEG;

 const lnG=Math.log(Math.max(1e-6,startScale));
 const lnC=Math.log(Math.max(1e-6,camC.scale));
 const lnF=Math.log(Math.max(1e-6,camF.scale));
 const span=lnF-lnG;
 const q=progress(introT/INTRO_DURATION);
 const hasMid=!peacetime&&span<-0.3&&lnC<lnG-0.15&&lnC>lnF+0.1;
 const anchorLL=hasMid?llC:llF;
 const startLon=openingBounds?llC.lon:wrapLon(anchorLL.lon-16*DEG);
 const startLat=openingBounds?llC.lat:clamp(anchorLL.lat-18*DEG,-24*DEG,32*DEG);

 let s:number,lon:number,lat:number;
 if(!hasMid){
  s=Math.exp(lnG+span*q);
  const ll=Math.abs(camF.scale-startScale)>Math.max(startScale,camF.scale)*1e-3
   ?fixedLonLatAt(startLon,startLat,startScale,llF.lon,llF.lat,camF.scale,s)
   :{lon:wrapLon(startLon+wrapLon(llF.lon-startLon)*q),lat:lerp(startLat,llF.lat,q)};
  lon=ll.lon;lat=ll.lat;
 }else{
  const q1=progress(INTRO_SHOWCASE_TIME/INTRO_DURATION);
  const r1=(lnC-lnG)/span;
  const m1=Math.max(0.25,Math.min(2.2,Math.min(r1/Math.max(1e-6,q1),(1-r1)/Math.max(1e-6,1-q1))));
  const hermite=(u:number,p0:number,p1:number,v0:number,v1:number)=>{
   const u2=u*u,u3=u2*u;
   return(2*u3-3*u2+1)*p0+(u3-2*u2+u)*v0+(-2*u3+3*u2)*p1+(u3-u2)*v1;
  };
  let r:number;
  if(q<=q1){
   const u=q/Math.max(1e-6,q1);
   r=hermite(u,0,r1,r1,m1*q1);
  }else{
   const u=(q-q1)/Math.max(1e-6,1-q1);
   r=hermite(u,r1,1,m1*(1-q1),1-r1);
  }
  s=Math.exp(lnG+span*r);
  const b=ease((q-(q1-0.14))/0.28);
  const a1=fixedLonLatAt(startLon,startLat,startScale,llC.lon,llC.lat,camC.scale,s);
  const a2=fixedLonLatAt(llC.lon,llC.lat,camC.scale,llF.lon,llF.lat,camF.scale,s);
  lon=wrapLon(a1.lon+wrapLon(a2.lon-a1.lon)*b);
  lat=lerp(a1.lat,a2.lat,b);
 }

 const tiltU=1-ramp(introT,0.2,3.55);
 const merc=lonLatToMercator(lon,lat);
 return{
  x:merc.x,
  y:merc.y,
  scale:s,
  lon,
  lat,
  pitch:startPitch*tiltU,
  bearing:startBearing*tiltU
 };
}

export function drawIntroHUD(
 ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,
 rcam:Camera,
 rw:number,
 rh:number,
 introT:number,
 simTime:number,
 subtitle='',
 groundScaleOverride?:number,
 clockLabel?:string
){
 return drawMapHud(ctx,rcam,rw,rh,introT>=INTRO_DURATION?undefined:introT,simTime,subtitle,groundScaleOverride,clockLabel);
}
