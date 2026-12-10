/* Camera motion for the recorded opening and ending. */
import type {Bounds,Camera,MapState,Scene} from '../contracts/battle-types.js';
import {BATTLE_INTRO_DURATION} from '../contracts/video-timing.js';
import {DEG,mercatorToLonLat,type GlobeFrame} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';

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

const INTRO_START_PITCH = 20 * DEG;
const INTRO_START_SCALE = 1.16;

export function computeIntroCamera(introTime:number,endCamera:Camera):Camera{
 const settle=ease(introTime/INTRO_DURATION);
 return {...endCamera,scale:endCamera.scale*lerp(INTRO_START_SCALE,1,settle)};
}

/** Keep the same ground target while the viewing angle rises from 70° to nadir. */
export function computeIntroGlobePose(introTime:number,endCamera:Camera):IntroGlobePose{
 const cam=computeIntroCamera(introTime,endCamera);
 const pitch=INTRO_START_PITCH*(1-ease(introTime/INTRO_DURATION));
 return {...cam,...mercatorToLonLat(cam.x,cam.y),pitch,bearing:0};
}
