import {computeAdaptiveSurgeKm,computeGeographicDistanceMetres,geographicLatitudeScale} from '../contracts/battle-script.js';
import type {CudaSubsteps,SubstepResult} from './frontline-cuda.js';
import {CITY_ATTACK_ARROW_FADE,CITY_ATTACK_ARROW_HOLD,type CityAttackArrow,type CityAttackBranchProgress,type CityAttackHold,type CityAttackPath,type GridModel,type GridSnapshot,type Drive,type SnapshotDrive} from '../contracts/battle-types.js';
import {createCityAttackPlanner} from './city-attack-layout.js';
import {protectedPocketComponents} from './pocket-geography.js';
import {analyzeFrontlineComponents,propagateFrontlineComponents} from './front-components.js';
/* Authoritative grid solver. Rendering is a pure read-only transform. */

const smooth=(x:number)=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x);};
function seededRand(seed:number){let s=seed>>>0||1;return()=>{s=(s+0x6D2B79F5)|0;let t=Math.imul(s^(s>>>15),1|s);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};}
// A seeded, continuous value field in projected world coordinates. Raising the
// interpolated quantile to the fourth power concentrates heat in sparse patches.
export function thermalWeight(x:number,y:number,seed:number){
 const ix=Math.floor(x),iy=Math.floor(y);
 const lattice=(a:number,b:number)=>{
  let h=Math.imul(a,0x1f1f1f1f)^Math.imul(b,0x5f356495)^seed;
  h=Math.imul(h^(h>>>16),0x7feb352d);
  h=Math.imul(h^(h>>>15),0x846ca68b);
  return ((h^(h>>>16))>>>0)/4294967296;
 };
 const u=smooth(x-ix),v=smooth(y-iy);
 const top=lattice(ix,iy)*(1-u)+lattice(ix+1,iy)*u;
 const bottom=lattice(ix,iy+1)*(1-u)+lattice(ix+1,iy+1)*u;
 return (top*(1-v)+bottom*v)**4;
}
export type LocalDrive = {actor:number;cos:number;sin:number;spatial:Float32Array;w:number;pressureResistance?:boolean};
type SeaLanding={idx:number;gx:number;gy:number;time:number};
type CityAttackRoute={path:CityAttackPath;corridor:{cos:number;sin:number;spatial:Float32Array};landing?:SeaLanding};
type CityAttackBranch=Omit<CityAttackBranchProgress,'active'>&{route?:CityAttackRoute};

// Spatial weights are immutable for the lifetime of each drive. Index only the
// nonempty 32-cell blocks; rebuild their ordered drive lists when membership changes.
class DriveBlocks {
 private blocksByField=new WeakMap<Float32Array,number[]>();
 private fields:Float32Array[]=[];
 readonly byBlock:number[][];

 constructor(cells:number){
  this.byBlock=Array.from({length:Math.ceil(cells/32)},()=>[]);
 }
 update(drives:LocalDrive[]){
  if(drives.length===this.fields.length&&drives.every((d,j)=>d.spatial===this.fields[j]))return;
  for(const list of this.byBlock)list.length=0;
  this.fields=drives.map(d=>d.spatial);
  this.fields.forEach((field,j)=>{
   let blocks=this.blocksByField.get(field);
   if(!blocks){
    blocks=[];
    for(let start=0;start<field.length;start+=32){
     const end=Math.min(start+32,field.length);
     for(let i=start;i<end;i++)if(field[i]!==0){blocks.push(start>>>5);break;}
    }
    this.blocksByField.set(field,blocks);
   }
   for(const block of blocks)this.byBlock[block].push(j);
  });
 }
}

class FrontModel{
 cuda?:CudaSubsteps;
 declare active: Int32Array;
 declare activeCount: number;
 declare outside: Int32Array;
 declare outsideNearest: Int32Array;
 declare outsideCount: number;
 declare leftIdx: Int32Array;
 declare rightIdx: Int32Array;
 declare upIdx: Int32Array;
 declare downIdx: Int32Array;
 declare bandK: Int32Array;
 declare bandCount: number;
 declare affected: Uint8Array;
 declare cell: number;
 declare changed: Float32Array;
 declare data: GridModel;
 declare domain: Uint8Array;
 declare sea: Uint8Array | null;
 declare dx: number;
 declare dy: number;
 declare h: number;
 private baseHeatS:Float32Array;
 private baseHeatC:Float32Array;
 heatVersion=0;
 nextSurgeTick=0;
 private adaptiveHeatActive=false;
 private theaterSpanKm=0;
 private surgeFrontCompId:Int32Array;
 private surgeCellCompId:Int32Array;
 declare heatWeight: Float32Array;
 declare heatC: Float32Array;
 declare heatS: Float32Array;
 declare initial: Float32Array;
 declare mobility: Float32Array;
 private curvatureMobility: Float64Array;
 declare arrowMobility: Float32Array;
 readonly pressureTransmission: Float32Array;
 private mobilityStrength?:number;
 declare n: number;
 declare next: Float32Array;
 declare phi: Float32Array;
 declare reinitDist: Float32Array;
 declare driveWeightsBuf: Float32Array;
 declare driveCos: Float32Array;
 declare driveSin: Float32Array;
 declare driveActor: Int8Array;
 declare driveDefend: Uint8Array;
 declare driveAttackIdx: Int32Array;
 private driveBlocks:DriveBlocks;
 declare driveDefendIdx: Int32Array;
 declare driveOriginIdx: Int32Array;
 declare driveSeaRays: ({idx:number;gx:number;gy:number;time:number}[]|null)[];
 declare hasAmphibious: boolean;
 declare msLink0: Int32Array;
 declare msLink1: Int32Array;
 declare msEdgeX: Float64Array;
 declare msEdgeY: Float64Array;
 declare msTouched: Int32Array;
 declare msSegA: Int32Array;
 declare msSegB: Int32Array;
 declare msSeen: Uint8Array;
 declare snapshots: Map<number,GridSnapshot>;
 declare spatial: Float32Array[];
 declare citySpatial: ({cos:number;sin:number;spatial:Float32Array}[]|null)[];
 private cityAttacks=new Map<number,{branches:CityAttackBranch[];retryAt:number;cityReached:boolean}>();
 private cityAttackScopes=new Map<number,Uint8Array>();
 private cityAttackHolds:{hold:CityAttackHold;corridor:CityAttackRoute['corridor']}[]=[];
 declare tick: number;
 declare time: number;
 declare w: number;
 declare outputVersion: number;
 declare cityMask: Uint8Array;
 declare pocketAge: Float32Array;
 declare nextPocketTick: number;
 declare compId: Int32Array;
 declare bfsQueue: Int32Array;
 declare macroNbrs: Int32Array;
 declare macroNbrCount: Uint8Array;
 declare arrowShield: Float32Array;
 declare counterDrives: {drive:Drive;actor:number;cos:number;sin:number;spatial:Float32Array;seedIdx:number;visualLen:number}[];
 declare counterBuilt: Uint8Array;
 declare pocketDrives: {drive:Drive;actor:number;cos:number;sin:number;spatial:Float32Array;seedIdx:number;visualLen:number}[];
 declare nextPocketDriveSeq: number;
 declare perimStamp: Int32Array;
 declare bfsCells: Int32Array;
 declare perimCells: Int32Array;
 private driveCompletedAt: Float64Array = new Float64Array(0);
 epochStartTick=0;
 initialChanged?:Float32Array;
 initialAffected?:Uint8Array;

 constructor(m:GridModel){this.data=m;this.w=m.width;this.h=m.height;this.n=this.w*this.h;this.dx=(m.bounds[2]-m.bounds[0])/(this.w-1)/m.metric;this.dy=(m.bounds[3]-m.bounds[1])/(this.h-1)/m.metric;this.cell=Math.min(this.dx,this.dy);this.domain=Uint8Array.from(m.domain);this.sea=m.sea?.length===this.n?Uint8Array.from(m.sea):null;this.initial=Float32Array.from(m.phi);this.mobility=new Float32Array(this.n);this.curvatureMobility=new Float64Array(this.n);this.arrowMobility=new Float32Array(this.n);
  this.pressureTransmission=new Float32Array(this.n);
  this.setFieldStrength(m.dynamics.fieldStrength??1);this.setTemperature(m.dynamics.temperatureStrength??1);
  this.driveBlocks=new DriveBlocks(this.n);
  let ac=0,oc=0;for(let i=0;i<this.n;i++){if(this.domain[i])ac++;else oc++;}
  this.active=new Int32Array(ac);this.outside=new Int32Array(oc);this.outsideNearest=new Int32Array(oc);
  let ai=0,oi=0;for(let i=0;i<this.n;i++){if(this.domain[i])this.active[ai++]=i;else{this.outside[oi]=i;this.outsideNearest[oi++]=m.nearest[i];}}
  this.activeCount=ac;this.outsideCount=oc;
  this.leftIdx=new Int32Array(ac);this.rightIdx=new Int32Array(ac);this.upIdx=new Int32Array(ac);this.downIdx=new Int32Array(ac);
  this.bandK=new Int32Array(ac);
  this.macroNbrs=new Int32Array(ac*8);this.macroNbrCount=new Uint8Array(ac);
  const mr=Math.max(3,Math.min(6,Math.round(4))),md=Math.max(2,Math.round(mr*0.707));
  const mOffs=[[mr,0],[-mr,0],[0,mr],[0,-mr],[md,md],[-md,md],[md,-md],[-md,-md]];
  for(let k=0;k<ac;k++){
   const i=this.active[k],x=i%this.w,y=(i-x)/this.w;
   this.leftIdx[k]=x&&this.domain[i-1]?i-1:i;
   this.rightIdx[k]=x<this.w-1&&this.domain[i+1]?i+1:i;
   this.upIdx[k]=y&&this.domain[i-this.w]?i-this.w:i;
   this.downIdx[k]=y<this.h-1&&this.domain[i+this.w]?i+this.w:i;
   let mc=0;const base=k*8;
   for(let r=0;r<8;r++){const nx=x+mOffs[r][0],ny=y+mOffs[r][1];if(nx>=0&&nx<this.w&&ny>=0&&ny<this.h){const ni=ny*this.w+nx;if(this.domain[ni])this.macroNbrs[base+mc++]=ni;}}
   this.macroNbrCount[k]=mc;
  }
  this.reinitDist=new Float32Array(this.n);this.arrowShield=new Float32Array(this.n);
  this.spatial=m.drives.map((c,idx)=>c.cityPush?new Float32Array(0):this.driveWeights(c,idx));
  this.citySpatial=m.drives.map(c=>c.cityPush&&!c.cityAttack?this.cityDriveSectors(c):null);
  this.syncDriveMeta();
  this.heatWeight=new Float32Array(this.n);this.heatS=new Float32Array(this.n);this.heatC=new Float32Array(this.n);
  this.cityMask=new Uint8Array(this.n);
  if(m.cities?.length){
   const b=m.bounds;
   for(const c of m.cities){
    const cx=Math.round((c.x-b[0])/(b[2]-b[0])*(this.w-1)),cy=Math.round((b[3]-c.y)/(b[3]-b[1])*(this.h-1));
    if(cx<0||cx>=this.w||cy<0||cy>=this.h)continue;
    const ni=cy*this.w+cx;if(this.domain[ni])this.cityMask[ni]=1;
   }
  }
  this.pocketAge=new Float32Array(this.n);this.compId=new Int32Array(this.n);this.bfsQueue=new Int32Array(ac);this.perimStamp=new Int32Array(this.n);this.bfsCells=new Int32Array(ac);this.perimCells=new Int32Array(ac);
  const patchSize=3*m.dynamics.correlationGroundMetres;
  const invCorr=1/m.dynamics.correlationGroundMetres,seed=m.dynamics.seed;
  for(let k=0;k<ac;k++){
   const i=this.active[k],x=(i%this.w)*this.dx*invCorr,y=Math.floor(i/this.w)*this.dy*invCorr;
   // Multi-octave isotropic fractal turbulence solved BEFORE mobility(river/divide), city, and domain coupling.
   const hs=Math.sin(x*1.3+y*.71+seed)+.52*Math.sin(x*2.71-y*2.13+seed*1.37)+.27*Math.sin(x*5.47+y*4.39-seed*.73)+.14*Math.sin(x*10.9-y*8.63+seed*2.11);
   const hc=Math.cos(x*.83-y*1.12+seed*.61)+.52*Math.cos(x*2.93+y*1.87-seed*1.19)+.27*Math.cos(x*5.83-y*4.71+seed*1.73)+.14*Math.cos(x*11.3+y*8.91-seed*.43);
   this.heatWeight[i]=thermalWeight((m.bounds[0]+(i%this.w)*this.dx*m.metric)/patchSize,
    (m.bounds[3]-Math.floor(i/this.w)*this.dy*m.metric)/patchSize,seed);
   const resistance=m.evidence[i];
   const seaDamp=this.sea?.[i]?.15:1;
   const amplitude=(resistance>=0&&resistance<.2?smooth((resistance-.16)/.04):1)*seaDamp;
   this.heatS[i]=hs*.86*amplitude;
   this.heatC[i]=hc*.86*amplitude;
  }
  this.baseHeatS=this.heatS;this.baseHeatC=this.heatC;
  this.theaterSpanKm=computeGeographicDistanceMetres([m.bounds[0],m.bounds[1]],[m.bounds[2],m.bounds[3]])/1000;
  this.surgeFrontCompId=new Int32Array(this.n);
  this.surgeCellCompId=new Int32Array(this.n);
  this.snapshots=new Map();this.reset();}
 setFieldStrength(strength:number){
  const s=Math.max(0,Math.min(2.5,Number.isFinite(strength)?strength:1));
  this.data.dynamics.fieldStrength=s;
  if(this.mobilityStrength===s)return false;
  this.mobilityStrength=s;
  const ev=this.data.evidence,mob=this.mobility,amob=this.arrowMobility,curvature=this.curvatureMobility,transmission=this.pressureTransmission;
  if(s===0){mob.fill(1);amob.fill(1);curvature.fill(1);transmission.fill(1);this.updateSurgeLimit();return true;}
  const saturatedMobility=.012+1.838*Math.exp(-6.8);
  const saturatedCurvature=Math.pow(Math.fround(saturatedMobility),1.35),openCurvature=Math.pow(1.85,1.35);
  for(let i=0;i<this.n;i++){
   const resistance=Math.max(0,ev[i])*s;
   if(resistance===0){mob[i]=1.85;amob[i]=1;curvature[i]=openCurvature;transmission[i]=1;continue;}
   if(resistance>=1){mob[i]=saturatedMobility;amob[i]=.14;curvature[i]=saturatedCurvature;}
   else{
    mob[i]=.012+1.838*Math.exp(-6.8*Math.pow(resistance,1.15));
    curvature[i]=Math.pow(Math.min(1.85,mob[i]),1.35);
    // Keep primary breakthrough arrows unchoked by high-contrast barriers.
    amob[i]=Math.max(0.14,.02+.98*Math.exp(-4.2*Math.pow(resistance,1.55)));
   }
   transmission[i]=.1+.9*Math.exp(-3*resistance);
  }
  this.updateSurgeLimit();return true;
 }
 setTemperature(strength:number,minimum=this.data.dynamics.temperatureMin){
  const s=Math.max(0,Math.min(5,Number.isFinite(strength)?strength:1));
  this.data.dynamics.temperatureStrength=s;
  this.data.dynamics.temperatureMin=minimum===undefined?undefined:Math.max(0,Math.min(s,minimum));
  this.updateSurgeLimit();
 }
 private updateSurgeLimit(){
  if(!this.baseHeatS||!this.phi)return; // Mobility and temperature are initialized before the seeded waves and initial phi.
  const {dynamics:d,metric,bounds}=this.data;
  const limit=d.surgeKm;
  if(limit===undefined||limit>=101){
   if(this.heatS!==this.baseHeatS||this.heatC!==this.baseHeatC){
    this.heatS=this.baseHeatS;this.heatC=this.baseHeatC;this.heatVersion++;
   }
   this.adaptiveHeatActive=false;return;
  }
  const cappedS=new Float32Array(this.n),cappedC=new Float32Array(this.n);
  const max=d.temperatureStrength??1,min=d.temperatureMin??max;
  let useAdaptive=false;
  let compSurge:Float64Array|undefined;
  if(limit>0&&this.theaterSpanKm>300){
   const phi=this.phi;
   const analysis=analyzeFrontlineComponents({width:this.w,height:this.h,bounds,domain:this.domain,phiAt:i=>phi[i]});
   if(analysis.components.length){
    compSurge=new Float64Array(analysis.components.length);
    for(let c=0;c<analysis.components.length;c++){
     const localSurge=computeAdaptiveSurgeKm(limit,analysis.components[c].spanKm);
     compSurge[c]=localSurge;
     if(Math.abs(localSurge-limit)>1e-6)useAdaptive=true;
    }
    if(useAdaptive){
     this.surgeFrontCompId.set(analysis.frontCompId);
     propagateFrontlineComponents(this.w,this.h,this.domain,this.surgeFrontCompId,this.surgeCellCompId,this.bfsQueue);
    }
   }
  }
  // Bound the thermal speed over any half-period, including a front moving between phases.
  const baseBudget=1000*limit/(Math.PI*d.correlationSeconds*metric);
  for(let row=0;row<this.h;row++){
   const latScale=geographicLatitudeScale(bounds[3]-row*this.dy*metric);
   const uniformLimit=baseBudget/latScale;
   for(let i=row*this.w,end=i+this.w;i<end;i++){
    const localKm=useAdaptive&&compSurge&&this.surgeCellCompId[i]>=0?compSurge[this.surgeCellCompId[i]]:limit;
    const speedLimit=localKm===limit?uniformLimit:(1000*localKm/(Math.PI*d.correlationSeconds*metric))/latScale;
    const speed=(min+(max-min)*this.heatWeight[i])*d.temperature*d.thermalSpeedGroundMetresPerSecond*1.35*this.mobility[i];
    const amplitude=speed*Math.hypot(this.baseHeatS[i],this.baseHeatC[i]);
    const scale=amplitude>speedLimit?speedLimit/amplitude:1;
    cappedS[i]=this.baseHeatS[i]*scale;cappedC[i]=this.baseHeatC[i]*scale;
   }
  }
  this.heatS=cappedS;this.heatC=cappedC;this.adaptiveHeatActive=useAdaptive;this.heatVersion++;
 }
 syncDriveMeta(){
  const m=this.data,drives=m.drives,len=drives.length,p0=m.participants?.[0]??'austria';
  const redSet=m.factions?.red?.length?new Set(m.factions.red):new Set([p0]);
  this.driveWeightsBuf=new Float32Array(len);this.driveCos=new Float32Array(len);this.driveSin=new Float32Array(len);
  this.driveActor=new Int8Array(len);this.driveDefend=new Uint8Array(len);
  this.driveAttackIdx=new Int32Array(len);this.driveDefendIdx=new Int32Array(len);
  this.driveOriginIdx=new Int32Array(len);this.driveSeaRays=new Array(len).fill(null);
  const prevBuilt=this.counterBuilt;
  this.counterBuilt=new Uint8Array(len);
  if(prevBuilt)this.counterBuilt.set(prevBuilt.subarray(0,Math.min(prevBuilt.length,len)));
  if(!this.counterDrives)this.counterDrives=[];
  this.hasAmphibious=false;
  const w=this.w,h=this.h,b=m.bounds,metric=m.metric,sx=this.dx*metric,sy=this.dy*metric,stepWorld=Math.min(sx,sy)*.5;
  for(let j=0;j<len;j++){
   const c=drives[j],rad=c.headingDegrees*Math.PI/180,ca=Math.cos(rad),sa=Math.sin(rad);
   this.driveCos[j]=ca;this.driveSin[j]=sa;this.driveActor[j]=redSet.has(c.actor)?1:-1;this.driveDefend[j]=c.kind==='defend'?1:0;
   this.driveOriginIdx[j]=-1;
   if(this.driveDefend[j]||c.cityAttack)continue;
   const isCityTarget=Boolean(c.cityPush&&c.targetX!==undefined&&c.targetY!==undefined);
   if(!c.lengthMetres&&!isCityTarget)continue;
   const ox=isCityTarget&&c.launchX!==undefined?c.launchX:c.x;
   const oy=isCityTarget&&c.launchY!==undefined?c.launchY:c.y;
   const fx=Math.round((ox-b[0])/sx),fy=Math.round((b[3]-oy)/sy);
   if(fx<0||fx>=w||fy<0||fy>=h)continue;
   const fi=fy*w+fx;if(!this.domain[fi])continue;
   this.driveOriginIdx[j]=fi;
   let totalWorld=c.lengthMetres*metric,rayCa=ca,raySa=sa;
   if(isCityTarget){
    const dtx=c.targetX!-ox,dty=c.targetY!-oy,distTarget=Math.hypot(dtx,dty);
    if(distTarget<=stepWorld)continue;
    totalWorld=distTarget;
    rayCa=dtx/distTarget;
    raySa=dty/distTarget;
   }
   const steps=Math.ceil(totalWorld/stepWorld);
   const crossSpeed=Math.max(2500,c.pressureGroundMetresPerSecond||4000)*metric*.65;
   let crossedSea=false,seaStartDist=0,lastIdx=-1;
   const ray:{idx:number;gx:number;gy:number;time:number}[]=[];
   for(let s=1;s<=steps;s++){
    const dist=Math.min(totalWorld,s*stepWorld),px=ox+rayCa*dist,py=oy+raySa*dist;
    const gx=Math.round((px-b[0])/sx),gy=Math.round((b[3]-py)/sy);
    if(gx<0||gx>=w||gy<0||gy>=h)break;
    const idx=gy*w+gx;if(idx===lastIdx)continue;lastIdx=idx;
    if(!this.domain[idx]||this.sea?.[idx]){if(!crossedSea){crossedSea=true;seaStartDist=dist;}continue;}
    if(crossedSea)ray.push({idx,gx,gy,time:c.start+(dist-seaStartDist)/crossSpeed});
   }
   if(ray.length){this.driveSeaRays[j]=ray;this.hasAmphibious=true;}
  }
 }
 driveWeights(c,driveIndex=0){
  const v=new Float32Array(this.n),angle=c.headingDegrees*Math.PI/180,ca=Math.cos(angle),sa=Math.sin(angle),w=this.w,h=this.h,metric=this.data.metric,b0=this.data.bounds[0],b3=this.data.bounds[3],invSec=1/c.sectorMetres,invSec2=invSec*invSec,len=c.lengthMetres||0;
  const sx=this.dx*metric,sy=this.dy*metric,dom=this.domain;
  const pad=(len?c.sectorMetres*3.6:c.sectorMetres*6.0)*metric;
  const endX=c.x+ca*len*metric,endY=c.y+sa*len*metric;
  const gx0=Math.max(0,Math.floor((Math.min(c.x,endX)-pad-b0)/sx)),gx1=Math.min(w-1,Math.ceil((Math.max(c.x,endX)+pad-b0)/sx));
  const gy0=Math.max(0,Math.floor((b3-(Math.max(c.y,endY)+pad))/sy)),gy1=Math.min(h-1,Math.ceil((b3-(Math.min(c.y,endY)-pad))/sy));
  if(c.kind==='defend'){
   for(let gy=gy0;gy<=gy1;gy++){const row=gy*w,wy=b3-gy*sy,dyw=(wy-c.y)/metric;for(let gx=gx0;gx<=gx1;gx++){const i=row+gx;if(!dom[i])continue;const x=(b0+gx*sx-c.x)/metric,along=x*ca+dyw*sa,cross=-x*sa+dyw*ca;
    v[i]=len?Math.exp(-.5*cross*cross*invSec2)*smooth((along+c.sectorMetres)*invSec)*smooth((len+c.sectorMetres-along)*invSec):Math.exp(-.5*(cross*cross+.04*along*along)*invSec2);}}
   return v;
  }
  if(c.pointPush){
   for(let gy=gy0;gy<=gy1;gy++){const row=gy*w,wy=b3-gy*sy,dyw=(wy-c.y)/metric;for(let gx=gx0;gx<=gx1;gx++){const i=row+gx;if(!dom[i])continue;const x=(b0+gx*sx-c.x)/metric,r2=x*x+dyw*dyw,w0=Math.exp(-.5*r2*invSec2);if(w0>=1e-4)v[i]=w0;}}
   return v;
  }
  const seed=((this.data.dynamics.seed|0)*73856093)^((driveIndex+1)*19349663)^(Math.round(c.x)*83492791)^(Math.round(c.y)*2971215073)^(Math.round(c.start*10)*49979687);
  const rand=seededRand(seed);
  const kCount=2+Math.floor(rand()*3);
  const lobes:{cross:number;invSig2:number;amp:number}[]=[];
  for(let b=0;b<kCount;b++){
   const baseFrac=kCount>1?-0.52+1.04*(b/(kCount-1)):0;
   const cross=(baseFrac+(rand()-0.5)*0.30)*c.sectorMetres;
   const sig=(0.12+0.08*rand())*c.sectorMetres;
   lobes.push({cross,invSig2:1/(sig*sig),amp:1.7+1.1*rand()});
  }
  const invCore=1/(0.34*c.sectorMetres);
  for(let gy=gy0;gy<=gy1;gy++){const row=gy*w,wy=b3-gy*sy,dyw=(wy-c.y)/metric;for(let gx=gx0;gx<=gx1;gx++){
   const i=row+gx;if(!dom[i])continue;
   const x=(b0+gx*sx-c.x)/metric,along=x*ca+dyw*sa,cross=-x*sa+dyw*ca;
   let env=0;
   if(len){
    const prog=Math.max(0,Math.min(1,along/len)),taper=1-0.55*prog,crossScaled=cross/taper;
    const tipEdge=len+c.sectorMetres*(1-1.1*Math.min(1.2,Math.abs(cross)*invSec));
    env=Math.exp(-.5*crossScaled*crossScaled*invSec2)*smooth((along+c.sectorMetres)*invSec)*smooth((tipEdge-along)*invSec);
   }else{
    env=Math.exp(-.5*(cross*cross+.04*along*along)*invSec2);
   }
   if(env<1e-4)continue;
   const core=Math.exp(-Math.abs(cross)*invCore);
   let brk=0;
   for(let b=0;b<kCount;b++){const dc=cross-lobes[b].cross,val=lobes[b].amp*Math.exp(-.5*dc*dc*lobes[b].invSig2);if(val>brk)brk=val;}
   v[i]=env*(0.10+0.65*core+1.10*brk);
  }}
  return v;
 }
 cityDriveSectors(c:Drive){
  if(c.cityAttack)return [this.cityAttackCorridor(c)];
  const w=this.w,h=this.h,metric=this.data.metric,b0=this.data.bounds[0],b3=this.data.bounds[3];
  const sx=this.dx*metric,sy=this.dy*metric,dom=this.domain;
  const R=Math.max(this.cell*3,c.sectorMetres),outerStart=R*0.78,outerEnd=R*1.32,pad=outerEnd*metric;
  const hasLaunch=c.launchX!==undefined&&c.launchY!==undefined;
  const lx=hasLaunch?c.launchX!:c.x,ly=hasLaunch?c.launchY!:c.y;
  const segDx=(c.x-lx)/metric,segDy=(c.y-ly)/metric,segLen=Math.hypot(segDx,segDy);
  const useCorridor=hasLaunch&&segLen>this.cell*1.2;
  const segUx=useCorridor?segDx/segLen:Math.cos(c.headingDegrees*Math.PI/180);
  const segUy=useCorridor?segDy/segLen:Math.sin(c.headingDegrees*Math.PI/180);
  const corridorR=Math.max(this.cell*4.2,Math.min(115000,c.sectorMetres));
  const corridorInner=corridorR*0.72,corridorOuter=corridorR*1.45,corridorPad=corridorOuter*metric;
  const mainRad=c.headingDegrees*Math.PI/180,mainCos=Math.cos(mainRad),mainSin=Math.sin(mainRad);
  const coreR=Math.max(this.cell*2.2,Math.min(18000,R*0.16));
  const boxPad=useCorridor?Math.max(pad,corridorPad):pad;
  const gx0=Math.max(0,Math.floor((Math.min(c.x,lx)-boxPad-b0)/sx)),gx1=Math.min(w-1,Math.ceil((Math.max(c.x,lx)+boxPad-b0)/sx));
  const gy0=Math.max(0,Math.floor((b3-(Math.max(c.y,ly)+boxPad))/sy)),gy1=Math.min(h-1,Math.ceil((b3-(Math.min(c.y,ly)-boxPad))/sy));
  const sectors=Array.from({length:8},()=>new Float32Array(this.n));
  const used=new Uint8Array(8);
  const radialSpan=Math.max(this.cell*2,outerEnd-outerStart);
  const corridorSpan=Math.max(this.cell*2,corridorOuter-corridorInner);
  for(let gy=gy0;gy<=gy1;gy++){
   const row=gy*w,wy=b3-gy*sy,wx0=b0,dyToCity=(c.y-wy)/metric,dyFromLaunch=(wy-ly)/metric;
   for(let gx=gx0;gx<=gx1;gx++){
    const i=row+gx;
    if(!dom[i])continue;
    const wx=wx0+gx*sx;
    const dxToCity=(c.x-wx)/metric;
    const dist=Math.hypot(dxToCity,dyToCity);
    const radial=dist<=outerEnd?1-smooth((dist-outerStart)/radialSpan):0;
    let corridorW=0;
    if(useCorridor){
     const relX=(wx-lx)/metric,relY=dyFromLaunch;
     const along=relX*segUx+relY*segUy;
     const clampedAlong=Math.max(0,Math.min(segLen,along));
     const perp=Math.hypot(relX-clampedAlong*segUx,relY-clampedAlong*segUy);
     if(perp<=corridorOuter){
      corridorW=(1-smooth((perp-corridorInner)/corridorSpan))*(along<0?1-smooth((-along)/(corridorOuter*0.65)):1);
     }
    }
    const wCell=Math.max(radial,corridorW);
    if(wCell<1e-4)continue;
    const coreBlend=Math.exp(-dist/coreR);
    const rvx=dxToCity+coreR*coreBlend*mainCos,rvy=dyToCity+coreR*coreBlend*mainSin;
    const rLen=Math.hypot(rvx,rvy);
    const rux=rLen>1e-6?rvx/rLen:mainCos,ruy=rLen>1e-6?rvy/rLen:mainSin;
    const vx=rux*radial+segUx*corridorW,vy=ruy*radial+segUy*corridorW;
    const vLen=Math.hypot(vx,vy);
    const ux=vLen>1e-6?vx/vLen:segUx,uy=vLen>1e-6?vy/vLen:segUy;
    let ang=Math.atan2(uy,ux);
    if(ang<0)ang+=Math.PI*2;
    const pos=ang/(Math.PI/4),base=Math.floor(pos),s0=base&7,s1=(s0+1)&7,frac=pos-base;
    const w0=wCell*(1-frac),w1=wCell*frac;
    if(w0>=1e-4){sectors[s0][i]=Math.max(sectors[s0][i],w0);used[s0]=1;}
    if(w1>=1e-4){sectors[s1][i]=Math.max(sectors[s1][i],w1);used[s1]=1;}
   }
  }
  const out:{cos:number;sin:number;spatial:Float32Array}[]=[];
  for(let m=0;m<8;m++){
   if(!used[m])continue;
   const a=m*Math.PI/4;
   out.push({cos:Math.cos(a),sin:Math.sin(a),spatial:sectors[m]});
  }
  return out;
 }
 private cityAttackCorridor(c:Drive,coverageMetres=0,scope?:Uint8Array){
  const {bounds,metric}=this.data;
  const sx=this.dx*metric,sy=this.dy*metric;
  const lx=c.launchX??c.x,ly=c.launchY??c.y;
  const vx=c.x-lx,vy=c.y-ly,len=Math.hypot(vx,vy);
  const heading=len?Math.atan2(vy,vx):c.headingDegrees*Math.PI/180;
  const cos=Math.cos(heading),sin=Math.sin(heading);
  const cell=Math.max(sx,sy),radius=Math.max(coverageMetres,Math.min(cell*3.2,Math.max(cell*1.6,c.sectorMetres*metric)));
  const widthScale=1.875*(c.cityAttack?.lateralScale??1);
  const padX=radius*Math.hypot(cos,sin*widthScale);
  const padY=radius*Math.hypot(sin,cos*widthScale);
  const gx0=Math.max(0,Math.floor((Math.min(lx,c.x)-padX-bounds[0])/sx));
  const gx1=Math.min(this.w-1,Math.ceil((Math.max(lx,c.x)+padX-bounds[0])/sx));
  const gy0=Math.max(0,Math.floor((bounds[3]-Math.max(ly,c.y)-padY)/sy));
  const gy1=Math.min(this.h-1,Math.ceil((bounds[3]-Math.min(ly,c.y)+padY)/sy));
  const spatial=new Float32Array(this.n);
  for(let gy=gy0;gy<=gy1;gy++){
   const y=bounds[3]-gy*sy-ly;
   for(let gx=gx0;gx<=gx1;gx++){
    const i=gy*this.w+gx;
    if(!this.domain[i]||(scope&&!scope[i]))continue;
    const x=bounds[0]+gx*sx-lx;
    const along=x*cos+y*sin,across=y*cos-x*sin;
    const lateral=Math.abs(across)/widthScale;
    const distance=Math.hypot(Math.max(0,-along,along-len),lateral);
    if(distance<radius){
     const weight=1-smooth((distance-cell*.7)/(radius-cell*.7));
     const flank=lateral/(distance||1);
     spatial[i]=weight+(Math.sqrt(weight)-weight)*.5*flank;
    }
   }
  }
  return {cos,sin,spatial};
 }
 addDrive(c:Drive){const idx=this.data.drives.length;this.data.drives.push(c);this.spatial.push(c.cityPush?new Float32Array(0):this.driveWeights(c,idx));this.citySpatial.push(c.cityPush&&!c.cityAttack?this.cityDriveSectors(c):null);this.syncDriveMeta();for(const tick of this.snapshots.keys())if(tick*this.data.dt>=c.start-1e-8)this.snapshots.delete(tick);}
 truncateDrivesAfter(t:number){
  this.data.drives=this.data.drives.filter(d=>d.start<t-1e-8);
  this.spatial=this.data.drives.map((c,idx)=>c.cityPush?new Float32Array(0):this.driveWeights(c,idx));
  this.citySpatial=this.data.drives.map(c=>c.cityPush&&!c.cityAttack?this.cityDriveSectors(c):null);
  for(const j of this.cityAttacks.keys())if(j>=this.data.drives.length)this.cityAttacks.delete(j);
  for(const j of this.cityAttackScopes.keys())if(j>=this.data.drives.length)this.cityAttackScopes.delete(j);
  this.cityAttackHolds=this.cityAttackHolds.filter(({hold})=>hold.driveIndex<this.data.drives.length);
  this.counterBuilt=new Uint8Array(this.data.drives.length);
  this.syncDriveMeta();
  const cutoffTick=Math.ceil(t/this.data.dt-1e-8);
  for(const tick of this.snapshots.keys())if(tick>=cutoffTick)this.snapshots.delete(tick);
 }
 invalidateSnapshotsFromCurrent(){
  for(const tick of this.snapshots.keys())if(tick>this.tick)this.snapshots.delete(tick);
 }
 rebuildBand(){
  this.cuda?.invalidate();
  const ac=this.activeCount,active=this.active,p=this.phi,band=this.bandK,lIdx=this.leftIdx,rIdx=this.rightIdx,uIdx=this.upIdx,dIdx=this.downIdx;
  let bc=0;for(let k=0;k<ac;k++){const v=p[active[k]],s=v<0;if((v<=20000&&v>=-20000)||s!==(p[lIdx[k]]<0)||s!==(p[rIdx[k]]<0)||s!==(p[uIdx[k]]<0)||s!==(p[dIdx[k]]<0))band[bc++]=k;}
  this.bandCount=bc;this.next.set(p);
 }
 setEpochInitialState(startTick:number,phi:Float32Array,changed?:Float32Array,affected?:Uint8Array){
  this.epochStartTick=startTick;
  this.initial=phi.slice();
  this.initialChanged=changed?.slice();
  this.initialAffected=affected?.slice();
  this.snapshots.clear();
  this.reset();
 }
 reset(){this.phi=this.initial.slice();this.next=new Float32Array(this.n);this.changed=this.initialChanged?this.initialChanged.slice():new Float32Array(this.n).fill(-100);this.affected=this.initialAffected?this.initialAffected.slice():new Uint8Array(this.n);this.tick=this.epochStartTick;this.time=this.tick*this.data.dt;this.counterDrives=[];this.counterBuilt?.fill(0);this.pocketAge?.fill(0);this.nextPocketTick=0;this.nextSurgeTick=this.epochStartTick;this.pocketDrives=[];this.nextPocketDriveSeq=0;this.driveCompletedAt=new Float64Array(this.data.drives.length).fill(NaN);this.cityAttacks.clear();this.cityAttackScopes.clear();this.cityAttackHolds=[];this.updateSurgeLimit();this.rebuildBand();}
 captureSnapshot():GridSnapshot{
  const copyDrives=(drives:SnapshotDrive[])=>drives.map(({drive,actor,seedIdx,visualLen})=>({drive:{...drive},actor,seedIdx,visualLen}));
  return {
   phi:this.phi.slice(),changed:this.changed.slice(),affected:this.affected.slice(),
   counterDrives:copyDrives(this.counterDrives),counterBuilt:this.counterBuilt.slice(),
   pocketAge:this.pocketAge.slice(),nextPocketTick:this.nextPocketTick,
   pocketDrives:copyDrives(this.pocketDrives),nextPocketDriveSeq:this.nextPocketDriveSeq,
   driveCompletedAt:Array.from(this.driveCompletedAt),
   cityAttacks:this.captureCityAttacks(),
   ...(this.cityAttackScopes.size?{cityAttackScopes:Array.from(this.cityAttackScopes)}:{}),
   cityAttackHolds:this.cityAttackHolds.map(({hold})=>hold),
   fieldStrength:this.data.dynamics.fieldStrength??1,
   temperatureStrength:this.data.dynamics.temperatureStrength??1,temperatureMin:this.data.dynamics.temperatureMin,surgeKm:this.data.dynamics.surgeKm,
   nextSurgeTick:this.nextSurgeTick,
   ...(this.adaptiveHeatActive?{heatS:this.heatS.slice(),heatC:this.heatC.slice()}:{})
  };
 }
 restoreSnapshot(tick:number,s:GridSnapshot,prepared?:Pick<FrontModel,'counterDrives'|'pocketDrives'>){
  this.phi=s.phi.slice();this.changed=s.changed.slice();this.affected=s.affected.slice();
  if(s.fieldStrength!==undefined&&s.fieldStrength!==this.data.dynamics.fieldStrength)this.setFieldStrength(s.fieldStrength);
  if(s.temperatureStrength!==undefined){this.data.dynamics.surgeKm=s.surgeKm;this.data.dynamics.temperatureMin=s.temperatureMin;this.setTemperature(s.temperatureStrength);}
  this.nextSurgeTick=s.nextSurgeTick??tick;
  if(s.heatS&&s.heatC){
   this.heatS=s.heatS.slice();this.heatC=s.heatC.slice();this.adaptiveHeatActive=true;this.heatVersion++;
  }else{
   this.updateSurgeLimit();
  }
  const restoreDrives=(drives:SnapshotDrive[]=[])=>drives.map(d=>{
   const rad=d.drive.headingDegrees*Math.PI/180;
   return {...d,drive:{...d.drive},cos:Math.cos(rad),sin:Math.sin(rad),
    spatial:this.driveWeights(d.drive,d.seedIdx),visualLen:d.visualLen??d.drive.lengthMetres};
  });
  this.counterDrives=prepared?prepared.counterDrives.slice():restoreDrives(s.counterDrives);
  if(s.counterBuilt&&this.counterBuilt){
   this.counterBuilt.fill(0);this.counterBuilt.set(s.counterBuilt.subarray(0,this.counterBuilt.length));
  }
  if(s.pocketAge)this.pocketAge.set(s.pocketAge);else this.pocketAge.fill(0);
  this.pocketDrives=prepared?prepared.pocketDrives.slice():restoreDrives(s.pocketDrives);this.nextPocketTick=s.nextPocketTick??0;
  this.nextPocketDriveSeq=s.nextPocketDriveSeq??0;
  this.driveCompletedAt=new Float64Array(this.data.drives.length).fill(NaN);
  if(Array.isArray(s.driveCompletedAt)){
   for(let i=0;i<Math.min(this.driveCompletedAt.length,s.driveCompletedAt.length);i++){
    const v=s.driveCompletedAt[i];
    this.driveCompletedAt[i]=typeof v==='number'&&Number.isFinite(v)?v:NaN;
   }
  }
  this.cityAttackScopes=new Map(s.cityAttackScopes);
  this.restoreCityAttacks(s.cityAttacks);
  this.restoreCityAttackHolds(s.cityAttackHolds);
  this.tick=tick;this.time=tick*this.data.dt;this.rebuildBand();
 }
 restore(t){
  const target=Math.floor(t/this.data.dt+1e-7);
  let best=0;
  for(const key of this.snapshots.keys())if(key<=target&&key>best)best=key;
  if(best)this.restoreSnapshot(best,this.snapshots.get(best)!);else this.reset();
 }
 extend(){const p=this.phi,out=this.outside,near=this.outsideNearest,oc=this.outsideCount;for(let k=0;k<oc;k++)p[out[k]]=p[near[k]];}
 reinitialize(){const p=this.phi,dom=this.domain,w=this.w,h=this.h,dx=this.dx,dy=this.dy,d=this.reinitDist;d.fill(1e8);
  const ac=this.activeCount,active=this.active,lIdx=this.leftIdx,rIdx=this.rightIdx,uIdx=this.upIdx,dIdx=this.downIdx;
  for(let k=0;k<ac;k++){
   const i=active[k],a=p[i],aa=Math.abs(a);let best=1e8;
   const bl=p[lIdx[k]];if((a<0)!==(bl<0)){const v=dx*aa/(aa+Math.abs(bl));if(v<best)best=v;}
   const br=p[rIdx[k]];if((a<0)!==(br<0)){const v=dx*aa/(aa+Math.abs(br));if(v<best)best=v;}
   const bu=p[uIdx[k]];if((a<0)!==(bu<0)){const v=dy*aa/(aa+Math.abs(bu));if(v<best)best=v;}
   const bd=p[dIdx[k]];if((a<0)!==(bd<0)){const v=dy*aa/(aa+Math.abs(bd));if(v<best)best=v;}
   d[i]=best;
  }
  const diag=Math.sqrt(dx*dx+dy*dy);for(let pass=0;pass<2;pass++){for(let y=0;y<h;y++){const row=y*w;for(let x=0;x<w;x++){const i=row+x;if(!dom[i])continue;let v=d[i];if(x&&dom[i-1])v=Math.min(v,d[i-1]+dx);if(y&&dom[i-w])v=Math.min(v,d[i-w]+dy);if(x&&y&&dom[i-w-1])v=Math.min(v,d[i-w-1]+diag);if(x<w-1&&y&&dom[i-w+1])v=Math.min(v,d[i-w+1]+diag);d[i]=v;}}for(let y=h-1;y>=0;y--){const row=y*w;for(let x=w-1;x>=0;x--){const i=row+x;if(!dom[i])continue;let v=d[i];if(x<w-1&&dom[i+1])v=Math.min(v,d[i+1]+dx);if(y<h-1&&dom[i+w])v=Math.min(v,d[i+w]+dy);if(x<w-1&&y<h-1&&dom[i+w+1])v=Math.min(v,d[i+w+1]+diag);if(x&&y<h-1&&dom[i+w-1])v=Math.min(v,d[i+w-1]+diag);d[i]=v;}}}
  for(let k=0;k<ac;k++){const i=active[k],v=d[i];p[i]=(p[i]<0?-1:1)*(v<30000?v:30000);}
  this.extend();this.rebuildBand();
 }
 updateCounterDrives(t:number){
  const m=this.data,drives=m.drives,dlen=drives.length,p0=m.participants?.[0]??'austria',p1=m.participants?.[1]??'hungary';
  const metric=m.metric,b=m.bounds,w=this.w,h=this.h,sx=this.dx*metric,sy=this.dy*metric,p=this.phi,dom=this.domain;
  const spanWorld=Math.hypot(b[2]-b[0],b[3]-b[1]),stepWorld=Math.max(sx,sy)*0.75,cellWorld=this.cell*metric;
  // Auto-cancel counter-arrows cleanly if expired, parent drive completed, or if the advancing front overruns them or leaves the territory.
  this.counterDrives=this.counterDrives.filter(d=>{
   const srcIdx=d.seedIdx-900000;
   if(srcIdx>=0&&srcIdx<dlen&&!Number.isNaN(this.driveCompletedAt[srcIdx])){
    const parentEnd=this.driveCompletedAt[srcIdx]+drives[srcIdx].rampSeconds;
    d.drive.duration=Math.min(d.drive.duration,Math.max(0,parentEnd-d.drive.start));
   }
   if(t>=d.drive.start+d.drive.duration)return false;
   const ogx=Math.round((d.drive.x-b[0])/sx),ogy=Math.round((b[3]-d.drive.y)/sy);
   if(ogx<0||ogx>=w||ogy<0||ogy>=h)return false;
   const oidx=ogy*w+ogx;
   if(!dom[oidx]||p[oidx]*(-d.actor)<=0)return false;
   const tx=d.drive.x+d.cos*(d.visualLen||0)*metric,ty=d.drive.y+d.sin*(d.visualLen||0)*metric;
   const tgx=Math.round((tx-b[0])/sx),tgy=Math.round((b[3]-ty)/sy);
   if(tgx<0||tgx>=w||tgy<0||tgy>=h)return false;
   const tidx=tgy*w+tgx;
   return !!dom[tidx]&&p[tidx]*(-d.actor)>0;
  });
  const inOppBorder=(px:number,py:number,aSign:number)=>{
   const gx=Math.round((px-b[0])/sx),gy=Math.round((b[3]-py)/sy);
   if(gx<0||gx>=w||gy<0||gy>=h)return false;
   const idx=gy*w+gx;
   return !!dom[idx]&&p[idx]*aSign>0;
  };
  for(let j=0;j<dlen;j++){
   if(this.counterBuilt[j]||this.driveDefend[j]||drives[j].cityPush)continue;
   const c=drives[j];
   if(c.untilTarget&&!Number.isNaN(this.driveCompletedAt[j]))continue;
   // Let the frontline keep advancing and breakthrough arrow punch cleanly for 1.0s, then spawn opposing counter-arrow based on the updated frontline.
   const spawnAt=c.start+1.0;
   if(t<spawnAt||t>=c.start+c.duration)continue;
   this.counterBuilt[j]=1;
   const rawRem=c.start+c.duration-t;
   const remDur=c.untilTarget?Math.min(12,rawRem):rawRem;
   if(remDur<1.0)continue;
   const ca=this.driveCos[j],sa=this.driveSin[j],aSign=this.driveActor[j];
   const tipOffset=Math.max(cellWorld*1.5,6500);
   const lenWorld=Math.max(cellWorld*2.0,Math.min(13000,Math.max(9000,(c.lengthMetres||0)*metric*0.2)));
   const maxDist=Math.max(spanWorld*0.5,(c.lengthMetres||0)*metric+tipOffset+lenWorld+cellWorld*4);
   let enterDist=-1;
   for(let dist=0;dist<=maxDist;dist+=stepWorld){
    const px=c.x+ca*dist,py=c.y+sa*dist;
    const gx=Math.round((px-b[0])/sx),gy=Math.round((b[3]-py)/sy);
    if(gx<0||gx>=w||gy<0||gy>=h){if(enterDist>=0)break;continue;}
    const idx=gy*w+gx;
    if(!dom[idx])continue;
    if(p[idx]*aSign>0){enterDist=dist;break;}
   }
   if(enterDist<0)continue;
   const tipDist=enterDist+tipOffset,anchorDist=tipDist+lenWorld;
   const ox=c.x+ca*anchorDist,oy=c.y+sa*anchorDist;
   let fits=true;
   for(let s=0;s<=4;s++){
    const d0=tipDist+(anchorDist-tipDist)*(s/4);
    if(!inOppBorder(c.x+ca*d0,c.y+sa*d0,aSign)){fits=false;break;}
   }
   if(!fits)continue;
   const oppHeading=((c.headingDegrees+180)%360+360)%360;
   const oppActor=c.actor===p0?p1:p0;
   const cd:Drive={kind:'attack',actor:oppActor,x:ox,y:oy,headingDegrees:oppHeading,start:t,duration:remDur,rampSeconds:Math.max(0.7,c.rampSeconds),lengthMetres:lenWorld/metric,sectorMetres:c.sectorMetres*0.8,pressureGroundMetresPerSecond:Math.max(500,c.pressureGroundMetresPerSecond*0.16)};
   const seedIdx=900000+j;
   this.counterDrives.push({drive:cd,actor:-aSign,cos:-ca,sin:-sa,spatial:this.driveWeights(cd,seedIdx),seedIdx,visualLen:lenWorld/metric});
  }
 }
 relaxEikonal(){
  // Smooth zero-crossing-preserving Rouy-Tourin Eikonal update over ALL active cells:
  // bidirectional sweeps outside |v| > 3500 let the +/-20000 narrow band glide across the entire map at any arrow speed with zero 1 Hz jump.
  const p=this.phi,next=this.next,ac=this.activeCount,active=this.active;
  next.set(p);
  const lIdx=this.leftIdx,rIdx=this.rightIdx,uIdx=this.upIdx,dIdx=this.downIdx;
  const invDx2=1/(this.dx*this.dx),invDy2=1/(this.dy*this.dy),dx=this.dx,dy=this.dy,cliffThresh=2*this.cell,cliffTarget=1.5*this.cell;
  for(let k=0;k<ac;k++){
   const i=active[k],v=p[i];
   const l=p[lIdx[k]],r=p[rIdx[k]],u=p[uIdx[k]],d=p[dIdx[k]];
   if((v<0)!==(l<0)||(v<0)!==(r<0)||(v<0)!==(u<0)||(v<0)!==(d<0)||v===0){
    if(v!==0&&Math.abs(v)>cliffThresh){const nv=v+0.5*((v>0?cliffTarget:-cliffTarget)-v);next[i]=v>0?Math.max(1e-3,nv):Math.min(-1e-3,nv);}
    else next[i]=v;
    continue;
   }
   const s=v>0?1:-1;
   const ax=Math.min(Math.abs(l),Math.abs(r)),ay=Math.min(Math.abs(u),Math.abs(d));
   if(ax>=29999&&ay>=29999)continue;
   let eik:number;
   if(ax+dx<=ay)eik=ax+dx;
   else if(ay+dy<=ax)eik=ay+dy;
   else{
    const aSum=invDx2+invDy2,diff=ax-ay,disc=Math.max(0,aSum-invDx2*invDy2*diff*diff);
    eik=(ax*invDx2+ay*invDy2+Math.sqrt(disc))/aSum;
   }
   const target=s*Math.min(30000,eik);
   const rate=Math.abs(v)>3500?0.75:0.15;
   const nv=v+rate*(target-v);
   next[i]=v>0?Math.max(1e-3,Math.min(30000,nv)):Math.min(-1e-3,Math.max(-30000,nv));
  }
  for(let k=ac-1;k>=0;k--){
   const i=active[k],v=next[i];
   if(Math.abs(v)<=3500)continue;
   const l=next[lIdx[k]],r=next[rIdx[k]],u=next[uIdx[k]],d=next[dIdx[k]];
   if((v<0)!==(l<0)||(v<0)!==(r<0)||(v<0)!==(u<0)||(v<0)!==(d<0)){
    if(Math.abs(v)>cliffThresh){const nv=v+0.5*((v>0?cliffTarget:-cliffTarget)-v);next[i]=v>0?Math.max(1e-3,nv):Math.min(-1e-3,nv);}
    continue;
   }
   const s=v>0?1:-1;
   const ax=Math.min(Math.abs(l),Math.abs(r)),ay=Math.min(Math.abs(u),Math.abs(d));
   if(ax>=29999&&ay>=29999)continue;
   let eik:number;
   if(ax+dx<=ay)eik=ax+dx;
   else if(ay+dy<=ax)eik=ay+dy;
   else{
    const aSum=invDx2+invDy2,diff=ax-ay,disc=Math.max(0,aSum-invDx2*invDy2*diff*diff);
    eik=(ax*invDx2+ay*invDy2+Math.sqrt(disc))/aSum;
   }
   const target=s*Math.min(30000,eik);
   const nv=v+0.75*(target-v);
   next[i]=v>0?Math.max(1e-3,Math.min(30000,nv)):Math.min(-1e-3,Math.max(-30000,nv));
  }
  this.phi=next;this.next=p;
 }
 updatePockets(t:number){
  if(this.tick<this.nextPocketTick){
   this.pocketDrives=this.pocketDrives.filter(d=>t<d.drive.start+d.drive.duration);
   return;
  }
  const m=this.data,interval=Math.max(1,Math.round(0.2/m.dt)),dtCheck=interval*m.dt;
  this.nextPocketTick=this.tick+interval;
  const ac=this.activeCount,active=this.active,p=this.phi,dom=this.domain,sea=this.sea,w=this.w,h=this.h,cidArr=this.compId,q=this.bfsQueue,cm=this.cityMask,age=this.pocketAge;
  const b0=m.bounds[0],b3=m.bounds[3],metric=m.metric,sx=this.dx*metric,sy=this.dy*metric;
  const stamp=this.perimStamp,cells=this.bfsCells,perim=this.perimCells;
  cidArr.fill(-1);
  stamp.fill(0);
  const compNeg:boolean[]=[],compEnemy:boolean[]=[],compEnemyLand:boolean[]=[],compCity:boolean[]=[],compSize:number[]=[],compLandCount:number[]=[];
  const compPStart:number[]=[],compPEnd:number[]=[],compCx:number[]=[],compCy:number[]=[],compRadM:number[]=[];
  let maxNegLand=0,maxNegSize=0,maxNegId=-1,maxPosLand=0,maxPosSize=0,maxPosId=-1,cellCursor=0,perimCursor=0,totalLandCells=0;
  for(let k=0;k<ac;k++){
   const root=active[k];if(cidArr[root]>=0)continue;
   const cid=compNeg.length,isNeg=p[root]<0,sMark=cid+1;
   let qh=0,qt=0,touchesEnemy=false,touchesEnemyLand=false,hasCity=false,landCount=0,sumX=0,sumY=0;
   let minGx=w,maxGx=0,minGy=h,maxGy=0,deepAbs=-1,deepX=0,deepY=0;
   const cStart=cellCursor,pStart=perimCursor;
   cidArr[root]=cid;q[qt++]=root;
   while(qh<qt){
    const cur=q[qh++],gx=cur%w,gy=(cur-gx)/w,curIsSea=Boolean(sea?.[cur]);
    cells[cellCursor++]=cur;
    if(!curIsSea)landCount++;
    const wx=b0+gx*sx,wy=b3-gy*sy,av=Math.abs(p[cur]);
    sumX+=wx;sumY+=wy;
    if(av>deepAbs){deepAbs=av;deepX=wx;deepY=wy;}
    if(gx<minGx)minGx=gx;if(gx>maxGx)maxGx=gx;
    if(gy<minGy)minGy=gy;if(gy>maxGy)maxGy=gy;
    if(cm[cur])hasCity=true;
    const checkNbr=(ni:number)=>{
     if(!dom[ni])return;
     if((p[ni]<0)!==isNeg){
      touchesEnemy=true;
      if(!curIsSea&&!sea?.[ni])touchesEnemyLand=true;
      if(stamp[ni]!==sMark){stamp[ni]=sMark;perim[perimCursor++]=ni;}
     }else if(cidArr[ni]<0){cidArr[ni]=cid;q[qt++]=ni;}
    };
    if(gx>0)checkNbr(cur-1);
    if(gx<w-1)checkNbr(cur+1);
    if(gy>0)checkNbr(cur-w);
    if(gy<h-1)checkNbr(cur+w);
   }
   let cx=sumX/qt,cy=sumY/qt;
   const cgx=Math.round((cx-b0)/sx),cgy=Math.round((b3-cy)/sy);
   if(cgx<0||cgx>=w||cgy<0||cgy>=h||cidArr[cgy*w+cgx]!==cid){cx=deepX;cy=deepY;}
   const radM=Math.max(this.cell*1.5,Math.hypot((maxGx-minGx+1)*this.dx,(maxGy-minGy+1)*this.dy)*0.5);
   compNeg.push(isNeg);compEnemy.push(touchesEnemy);compEnemyLand.push(touchesEnemyLand);compCity.push(hasCity);compSize.push(qt);compLandCount.push(landCount);
   compPStart.push(pStart);compPEnd.push(perimCursor);compCx.push(cx);compCy.push(cy);compRadM.push(radM);
   totalLandCells+=landCount;
   if(isNeg){if(landCount>maxNegLand||(landCount===maxNegLand&&qt>maxNegSize)){maxNegLand=landCount;maxNegSize=qt;maxNegId=cid;}}
   else{if(landCount>maxPosLand||(landCount===maxPosLand&&qt>maxPosSize)){maxPosLand=landCount;maxPosSize=qt;maxPosId=cid;}}
   void cStart;
  }
  const numComps=compNeg.length;
  const compIsPocket=new Uint8Array(numComps),compMaxAge=new Float32Array(numComps);
  const protectedIds=protectedPocketComponents(m,cidArr,compLandCount,maxNegId,maxPosId);
  const pocketSizeThresh=(totalLandCells||ac)*0.15;
  for(let cid=0;cid<numComps;cid++){
   const mainId=compNeg[cid]?maxNegId:maxPosId;
   if(!protectedIds[cid]&&compEnemy[cid]&&compLandCount[cid]>0&&compEnemyLand[cid]&&cid!==mainId&&(!compCity[cid]||compLandCount[cid]<pocketSizeThresh))compIsPocket[cid]=1;
  }
  for(let k=0;k<ac;k++){
   const i=active[k],cid=cidArr[i];
   if(compIsPocket[cid]){age[i]+=dtCheck;if(age[i]>compMaxAge[cid])compMaxAge[cid]=age[i];}
   else age[i]=Math.max(0,age[i]-dtCheck*1.5);
  }
  // Retain encircling arrows only while tail holds encircling ground and shaft still aims at an active pocket.
  const existingAngles:number[][]=Array.from({length:numComps},()=>[]);
  const kept:typeof this.pocketDrives=[];
  for(let di=0;di<this.pocketDrives.length;di++){
   const pd=this.pocketDrives[di];
   if(t>=pd.drive.start+pd.drive.duration)continue;
   const ogx=Math.round((pd.drive.x-b0)/sx),ogy=Math.round((b3-pd.drive.y)/sy);
   if(ogx<0||ogx>=w||ogy<0||ogy>=h)continue;
   const oidx=ogy*w+ogx;
   if(!dom[oidx]||p[oidx]*pd.actor>=0)continue;
   let hitCid=-1;
   for(const f of [0.45,0.68,0.88,1.0,1.12]){
    const tx=pd.drive.x+pd.cos*pd.visualLen*metric*f,ty=pd.drive.y+pd.sin*pd.visualLen*metric*f;
    const tgx=Math.round((tx-b0)/sx),tgy=Math.round((b3-ty)/sy);
    if(tgx<0||tgx>=w||tgy<0||tgy>=h)continue;
    const tidx=tgy*w+tgx;
    if(!dom[tidx])continue;
    const cid=cidArr[tidx];
    if(cid>=0&&compIsPocket[cid]&&(compNeg[cid]?-1:1)===pd.actor){hitCid=cid;break;}
   }
   if(hitCid<0)continue;
   kept.push(pd);
   existingAngles[hitCid].push(Math.atan2(pd.drive.y-compCy[hitCid],pd.drive.x-compCx[hitCid]));
  }
  this.pocketDrives=kept;
  const p0=m.participants?.[0]??'austria',p1=m.participants?.[1]??'hungary';
  const stepM=this.cell*0.5,stepW=stepM*metric;
  for(let cid=0;cid<numComps;cid++){
   if(!compIsPocket[cid]||compMaxAge[cid]<1.5)continue;
   const pStart=compPStart[cid],pEnd=compPEnd[cid];
   if(pEnd<=pStart)continue;
   const size=compSize[cid],desired=size<=14?1:size<=85?2:3;
   const curAngles=existingAngles[cid];
   if(curAngles.length>=desired)continue;
   const isNeg=compNeg[cid],encActor=isNeg?-1:1,actorName=encActor>0?p0:p1;
   const cx=compCx[cid],cy=compCy[cid],radM=compRadM[cid];
   const maxBackM=Math.min(Math.max(this.cell*2.2,radM*0.65),4.2*this.cell);
   const cands:{ox:number;oy:number;ang:number;backM:number}[]=[];
   const stride=Math.max(1,Math.floor((pEnd-pStart)/48));
   for(let pi=pStart;pi<pEnd;pi+=stride){
    const ni=perim[pi],nx=ni%w,ny=(ni-nx)/w;
    const ex=b0+nx*sx,ey=b3-ny*sy;
    const dxo=ex-cx,dyo=ey-cy,dLen=Math.hypot(dxo,dyo)||1;
    const oc=dxo/dLen,os=dyo/dLen;
    let backM=0,ox=ex,oy=ey;
    for(let bm=stepM;bm<=maxBackM+1e-4;bm+=stepM){
     const px=ex+oc*bm*metric,py=ey+os*bm*metric;
     const gx=Math.round((px-b0)/sx),gy=Math.round((b3-py)/sy);
     if(gx<0||gx>=w||gy<0||gy>=h)break;
     const idx=gy*w+gx;
     if(!dom[idx]||p[idx]*encActor>=0)break;
     backM=bm;ox=px;oy=py;
    }
    cands.push({ox,oy,ang:Math.atan2(oy-cy,ox-cx),backM});
   }
   if(!cands.length)continue;
   const chosenAngles=[...curAngles];
   const minSep=Math.PI*2/(desired+0.8);
   while(chosenAngles.length<desired){
    let bestIdx=-1,bestScore=-1e9;
    for(let ci=0;ci<cands.length;ci++){
     const cd=cands[ci];
     let minAng=Math.PI;
     for(let a0=0;a0<chosenAngles.length;a0++){
      let da=Math.abs(cd.ang-chosenAngles[a0]);
      if(da>Math.PI)da=Math.PI*2-da;
      if(da<minAng)minAng=da;
     }
     if(chosenAngles.length&&minAng<minSep*0.45)continue;
     const sepTerm=chosenAngles.length?minAng:Math.PI;
     const score=sepTerm+0.35*(cd.backM/(maxBackM||1));
     if(score>bestScore){bestScore=score;bestIdx=ci;}
    }
    if(bestIdx<0)break;
    const pick=cands[bestIdx];
    chosenAngles.push(pick.ang);
    const dxIn=cx-pick.ox,dyIn=cy-pick.oy,distCenterM=Math.hypot(dxIn,dyIn)/metric;
    const inAng=Math.atan2(dyIn,dxIn),inCos=Math.cos(inAng),inSin=Math.sin(inAng);
    const visualLen=Math.max(this.cell*1.8,distCenterM*0.92);
    const driveLen=distCenterM+Math.min(radM*0.85,3.5*this.cell);
    const secM=Math.max(this.cell*1.6,Math.min(radM*0.95,6.0*this.cell));
    const pressure=Math.min(11000,Math.max(5500,5000+radM*0.12));
    const pDrive:Drive={kind:'attack',actor:actorName,x:pick.ox,y:pick.oy,headingDegrees:inAng*180/Math.PI,start:t,duration:12,rampSeconds:1.0,lengthMetres:driveLen,sectorMetres:secM,pressureGroundMetresPerSecond:pressure};
    const seedIdx=1200000+(this.nextPocketDriveSeq++);
    this.pocketDrives.push({drive:pDrive,actor:encActor,cos:inCos,sin:inSin,spatial:this.driveWeights(pDrive,seedIdx),seedIdx,visualLen});
   }
  }
  void stepW;
 }
 private isTargetCaptured(tx:number,ty:number,actor:number):boolean{
  const m=this.data,b=m.bounds;
  const gx=Math.max(0,Math.min(this.w-1,Math.round((tx-b[0])/(this.dx*m.metric))));
  const gy=Math.max(0,Math.min(this.h-1,Math.round((b[3]-ty)/(this.dy*m.metric))));
  const idx=gy*this.w+gx;
  if(this.domain[idx]){
   return actor<0?this.phi[idx]>0.05:this.phi[idx]<-0.05;
  }
  // If target point sits slightly on coast/outside domain, check immediate 2-cell ring.
  for(let r=1;r<=2;r++){
   for(let oy=-r;oy<=r;oy++)for(let ox=-r;ox<=r;ox++){
    const nx=gx+ox,ny=gy+oy;
    if(nx<0||nx>=this.w||ny<0||ny>=this.h)continue;
    const ni=ny*this.w+nx;
    if(this.domain[ni])return actor<0?this.phi[ni]>0.05:this.phi[ni]<-0.05;
   }
  }
  return false;
 }
 private cityAttackSuperseded(index:number,t:number){
  const drives=this.data.drives,c=drives[index];
  const x=c.targetX??c.x,y=c.targetY??c.y;
  for(let i=index+1;i<drives.length;i++){
   const next=drives[i];
   if(!next.cityPush||next.targetX===undefined||next.targetY===undefined)continue;
   if(t<next.start)continue;
   if(this.driveActor[i]!==this.driveActor[index]||t>=next.start+next.duration)continue;
   if(Math.hypot(next.targetX-x,next.targetY-y)<6000)return true;
  }
  return false;
 }
 private cityRoute(c:Drive,path:CityAttackPath,scope?:Uint8Array):CityAttackRoute{
  const [launchX,launchY]=path.from,[x,y]=path.to;
  const corridor=this.cityAttackCorridor({...c,launchX,launchY,x,y},path.coverageMetres,scope);
  const route:CityAttackRoute={path,corridor};
  const {bounds:b,metric}=this.data,sx=this.dx*metric,sy=this.dy*metric;
  const length=Math.hypot(x-launchX,y-launchY),step=Math.min(sx,sy)*.5;
  let waterAt:number|undefined;
  for(let d=step;d<length+step;d+=step){
   const travel=Math.min(length,d);
   const gx=Math.round((launchX+corridor.cos*travel-b[0])/sx);
   const gy=Math.round((b[3]-launchY-corridor.sin*travel)/sy);
   if(gx<0||gx>=this.w||gy<0||gy>=this.h)break;
   const idx=gy*this.w+gx;
   if(scope&&!scope[idx])break;
   if(!this.domain[idx]||this.sea?.[idx])waterAt??=travel;
   else if(waterAt!==undefined){
    const speed=Math.max(2500,c.pressureGroundMetresPerSecond)*metric*.65;
    route.landing={idx,gx,gy,time:path.start+(travel-waterAt)/speed};
    break;
   }
  }
  return route;
 }
 private captureCityAttacks():NonNullable<GridSnapshot['cityAttacks']>{
  return Array.from(this.cityAttacks,([index,{branches,retryAt,cityReached}])=>[
   index,{retryAt,cityReached,branches:branches.map(({route,...branch})=>({...branch,active:!!route}))}
  ]);
 }
 private restoreCityAttacks(saved:GridSnapshot['cityAttacks']){
  this.cityAttacks.clear();
  for(const [index,{branches,retryAt,cityReached}] of saved??[]){
   const drive=this.data.drives[index];
   if(drive?.cityAttack)this.cityAttacks.set(index,{
    retryAt,cityReached,
    branches:branches.map(({active,...branch})=>active?{...branch,route:this.cityRoute(drive,branch.path,this.cityAttackScopes.get(index))}:branch)
   });
  }
 }
 private cityAttackArrow(index:number,{from,to}:CityAttackPath):CityAttackArrow{
  return {side:this.driveActor[index]>0?'red':'blue',from,to,width:this.data.drives[index].cityAttack!.arrowWidth};
 }
 private restoreCityAttackHolds(saved:GridSnapshot['cityAttackHolds']){
  this.cityAttackHolds=[];
  for(const hold of saved??[]){
   const drive=this.data.drives[hold.driveIndex];
   if(drive?.cityAttack)this.cityAttackHolds.push({hold,corridor:this.cityRoute(drive,hold.path,this.cityAttackScopes.get(hold.driveIndex)).corridor});
  }
 }
 private finishCityAttackArrows(){
  const time=this.time;
  if(this.cityAttackHolds.length){
   this.cityAttackHolds=this.cityAttackHolds.filter(({hold})=>time-hold.completedAt<CITY_ATTACK_ARROW_HOLD+CITY_ATTACK_ARROW_FADE);
  }
  for(const j of this.cityAttackScopes.keys()){
   if(!this.cityAttacks.has(j)&&!this.cityAttackHolds.some(({hold})=>hold.driveIndex===j))this.cityAttackScopes.delete(j);
  }
  for(const [j,state] of this.cityAttacks){
   const c=this.data.drives[j],actor=this.driveActor[j];
   const cityReached=state.cityReached||this.isTargetCaptured(c.x,c.y,actor);
   const branches:CityAttackBranch[]=[];
   for(const branch of state.branches){
    const {path,route}=branch;
    const goal=branch.goal??(cityReached?path.to:undefined);
    const atTip=this.isTargetCaptured(...path.to,actor);
    const atGoal=goal&&this.isTargetCaptured(...goal,actor);
    if(route&&time>=path.start&&(atTip||atGoal)){
     const pressure=this.driveWeightsBuf[j]||c.pressureGroundMetresPerSecond;
     this.cityAttackHolds.push({hold:{driveIndex:j,path,completedAt:time,pressure},corridor:route.corridor});
    }
    if(atGoal)continue;
    branches.push(atTip&&route
     ?{...branch,route:undefined,anchor:path.to,goal,retryAt:Math.max(time,path.start)}
     :{...branch,goal});
   }
   if(!branches.length&&cityReached){
    this.driveCompletedAt[j]=time;
    this.cityAttacks.delete(j);
   }else{
    this.cityAttacks.set(j,{...state,branches,cityReached});
   }
  }
 }
 private updateCityAttacks(t:number){
  for(const [j,c] of this.data.drives.entries()){
   if(!c.cityAttack||t<c.start||Number.isFinite(this.driveCompletedAt[j]))continue;
   if(t>=c.start+c.duration){this.cityAttacks.delete(j);continue;}
   const actor=this.driveActor[j];
   let previous=this.cityAttacks.get(j);
   if(this.cityAttackSuperseded(j,t)||(!previous&&this.isTargetCaptured(c.x,c.y,actor))){
    this.driveCompletedAt[j]=t;
    this.cityAttacks.delete(j);
    continue;
   }
   let planner:ReturnType<typeof createCityAttackPlanner>|undefined;
   if(!previous?.branches.length&&(!previous||t>=previous.retryAt)){
    planner=createCityAttackPlanner(this.data,this.phi,c,actor,this.cityAttackScopes.get(j));
    const branches=previous?.branches.slice()??[];
    const initialPaths=planner.initialPaths();
    if(planner.scope)this.cityAttackScopes.set(j,planner.scope);
    for(const {launchDelay=0,goal,...points} of initialPaths){
     const path={...points,start:t+launchDelay};
     branches.push({goal,path,retryAt:path.start+4,route:this.cityRoute(c,path,planner.scope)});
    }
    previous={branches,retryAt:t+1,cityReached:previous?.cityReached??false};
    this.cityAttacks.set(j,previous);
   }
   if(!previous?.branches.length)continue;
   const reserved=new Map(previous.branches.filter(branch=>branch.route&&this.isTargetCaptured(...branch.path.from,actor)).map(branch=>[branch,branch.path]));
   const branches=previous.branches.map(branch=>{
    if(t<branch.path.start)return branch;
    const usable=reserved.has(branch);
    const landing=branch.route?.landing;
    const crossing=landing&&t<=landing.time+this.data.dt&&this.phi[landing.idx]*actor>0;
    if((usable&&crossing)||(t<branch.retryAt&&(usable||!branch.route)))return branch;
    reserved.delete(branch);
    planner??=createCityAttackPlanner(this.data,this.phi,c,actor,this.cityAttackScopes.get(j));
    const retries=branch.retries??0;
    const goal=branch.goal??[c.x,c.y];
    const next=planner.nextPath(branch.path,branch.anchor??branch.path.from,goal,Array.from(reserved.values()),retries);
    if(next){
     const path={...next,start:t};
     reserved.set(branch,path);
     return {...branch,path,anchor:undefined,retryAt:t+4,retries:0,route:this.cityRoute(c,path,planner.scope)};
    }
    const canResume=!branch.route&&this.isTargetCaptured(...branch.path.from,actor)
     &&!this.isTargetCaptured(...branch.path.to,actor)
     &&!Array.from(reserved.values()).some(path=>path.from[0]===branch.path.from[0]&&path.from[1]===branch.path.from[1]);
    if(canResume){
     const path={...branch.path,start:t};
     reserved.set(branch,path);
     return {...branch,path,retryAt:t+4,route:this.cityRoute(c,path,planner.scope)};
    }
    if(usable)reserved.set(branch,branch.path);
    return {...branch,retryAt:t+1,retries:retries+1,route:usable?branch.route:undefined};
   });
   this.cityAttacks.set(j,{...previous,branches});
  }
 }
 cityAttackArrows():CityAttackArrow[]{
  const arrows:CityAttackArrow[]=this.cityAttackHolds.map(({hold})=>({
   ...this.cityAttackArrow(hold.driveIndex,hold.path),completedAt:hold.completedAt
  }));
  for(const [j,{branches}] of this.cityAttacks){
   const c=this.data.drives[j];
   if(this.time>=c.start+c.duration)continue;
   const actor=this.driveActor[j];
   if(this.cityAttackSuperseded(j,this.time))continue;
   for(const {route,path} of branches){
    if(!route||this.time<path.start||this.isTargetCaptured(...path.to,actor))continue;
    arrows.push(this.cityAttackArrow(j,path));
   }
  }
  return arrows;
 }
 carryCityAttackProgress(previous:FrontModel){
  for(const [j,c] of this.data.drives.entries())if(c.cityAttack&&Number.isFinite(previous.driveCompletedAt[j])){
   this.driveCompletedAt[j]=previous.driveCompletedAt[j];
  }
  const old=previous.data,grid=this.data;
  const sx=this.dx*grid.metric,sy=this.dy*grid.metric;
  const oldSx=previous.dx*old.metric,oldSy=previous.dy*old.metric;
  for(const [j,scope] of previous.cityAttackScopes){
   const projected=new Uint8Array(this.n);
   for(let y=0;y<this.h;y++){
    const py=Math.round((old.bounds[3]-grid.bounds[3]+y*sy)/oldSy);
    if(py<0||py>=previous.h)continue;
    for(let x=0;x<this.w;x++){
     const px=Math.round((grid.bounds[0]-old.bounds[0]+x*sx)/oldSx);
     if(px>=0&&px<previous.w)projected[y*this.w+x]=scope[py*previous.w+px];
    }
   }
   this.cityAttackScopes.set(j,projected);
  }
  this.restoreCityAttacks(previous.captureCityAttacks());
  const pressureScale=previous.data.metric/this.data.metric;
  this.restoreCityAttackHolds(previous.cityAttackHolds.map(({hold})=>({...hold,pressure:hold.pressure*pressureScale})));
  if(this.data.drives.some(c=>c.cityAttack))this.snapshots.set(this.tick,this.captureSnapshot());
 }
 step(){const m=this.data,t=(this.tick+.5)*m.dt,dyn=m.dynamics,drives=m.drives,dlen=drives.length,weights=this.driveWeightsBuf;
  if(this.driveCompletedAt.length<dlen){
   const next=new Float64Array(dlen).fill(NaN);
   next.set(this.driveCompletedAt);
   this.driveCompletedAt=next;
  }
  this.updateCityAttacks(t);
  const cityRoutes=new Map<number,CityAttackRoute[]>();
  for(const [j,{branches}] of this.cityAttacks)cityRoutes.set(j,branches.flatMap(({route,path})=>route&&t>=path.start?[route]:[]));
  this.seedAmphibious(t);
  this.updateCounterDrives(t);
  this.updatePockets(t);
  if(dyn.surgeKm!==undefined&&dyn.surgeKm>0&&dyn.surgeKm<101&&this.theaterSpanKm>300&&this.tick>=this.nextSurgeTick){
   this.updateSurgeLimit();
   this.nextSurgeTick=this.tick+Math.max(1,Math.round(0.5/m.dt));
  }
  const tempFactor=Math.max(0,Math.min(5,(dyn as any).temperatureStrength??1)),effTemp=dyn.temperature*tempFactor;
  let maxSpeed=effTemp*dyn.thermalSpeedGroundMetresPerSecond*1.35*3*1.85,attCount=0,defCount=0,maxAtt=0,sumAtt=0,sumCityAtt=0,maxCounter=0,sumCounter=0,maxPocket=0,sumPocket=0;
  const dDefend=this.driveDefend,attIdx=this.driveAttackIdx,defIdx=this.driveDefendIdx;
  for(let j=0;j<dlen;j++){
   const c=drives[j],z=t-c.start;
   if(!c.cityAttack&&c.untilTarget&&z>0&&Number.isNaN(this.driveCompletedAt[j])){
    const superseded=c.cityPush&&c.targetX!==undefined&&c.targetY!==undefined&&this.cityAttackSuperseded(j,t);
    if(superseded||this.isTargetCaptured(c.targetX??c.x,c.targetY??c.y,this.driveActor[j])){
     this.driveCompletedAt[j]=t;
     const parentEnd=t+c.rampSeconds;
     for(const cd of this.counterDrives){
      if(cd.seedIdx===900000+j)cd.drive.duration=Math.min(cd.drive.duration,Math.max(0,parentEnd-cd.drive.start));
     }
    }
   }
   const completedAt=this.driveCompletedAt[j];
   const remaining=c.cityAttack
    ?(cityRoutes.get(j)?.length&&!Number.isFinite(completedAt)?c.start+c.duration-t:0)
    :(c.untilTarget&&Number.isFinite(completedAt)?Math.min(c.duration,(completedAt-c.start)+c.rampSeconds):c.duration)-z;
   const w=z>0&&remaining>0?(dDefend[j]?1:c.pressureGroundMetresPerSecond)*smooth(z/c.rampSeconds)*smooth(remaining/c.rampSeconds):0;
   weights[j]=w;
   if(!w)continue;
   if(dDefend[j]){defIdx[defCount++]=j;continue;}
   attIdx[attCount++]=j;
   const speed=w*2.4;
   if(c.cityAttack)sumCityAtt+=speed*(cityRoutes.get(j)?.length??0);
   else{sumAtt+=speed;maxAtt=Math.max(maxAtt,speed);}
  }
  const counterActive:{actor:number;cos:number;sin:number;spatial:Float32Array;w:number}[]=[];
  for(let tj=0;tj<this.counterDrives.length;tj++){const td=this.counterDrives[tj],c=td.drive,z=t-c.start,tw=z>0&&z<c.duration?c.pressureGroundMetresPerSecond*smooth(z/c.rampSeconds)*smooth((c.duration-z)/c.rampSeconds):0;if(tw>0){counterActive.push({actor:td.actor,cos:td.cos,sin:td.sin,spatial:td.spatial,w:tw});const aw=tw*2.4;sumCounter+=aw;if(aw>maxCounter)maxCounter=aw;}}
  const pocketActive:{actor:number;cos:number;sin:number;spatial:Float32Array;w:number}[]=[];
  for(let pj=0;pj<this.pocketDrives.length;pj++){const pd=this.pocketDrives[pj],c=pd.drive,z=t-c.start,pw=z>0&&z<c.duration?c.pressureGroundMetresPerSecond*smooth(z/c.rampSeconds)*smooth((c.duration-z)/c.rampSeconds):0;if(pw>0){pocketActive.push({actor:pd.actor,cos:pd.cos,sin:pd.sin,spatial:pd.spatial,w:pw});const aw=pw*2.4;sumPocket+=aw;if(aw>maxPocket)maxPocket=aw;}}
  const holding=this.cityAttackHolds.filter(({hold})=>t<hold.completedAt+CITY_ATTACK_ARROW_HOLD&&!this.cityAttackSuperseded(hold.driveIndex,t));
  for(const {hold} of holding)sumCityAtt+=hold.pressure*2.4;
  maxSpeed+=(sumCityAtt+Math.min(sumAtt,maxAtt*2.2)+Math.min(sumCounter,maxCounter*1.8)+Math.min(sumPocket,maxPocket*2.2))*1.85;
  const localDrives:LocalDrive[]=[];
  for(let aj=0;aj<attCount;aj++){
   const j=attIdx[aj],drive=drives[j];
   if(drive.cityAttack){
    for(const {corridor} of cityRoutes.get(j)!){
     localDrives.push({actor:this.driveActor[j],...corridor,w:weights[j],pressureResistance:!drive.guaranteed});
    }
    continue;
   }
   if(drive.cityPush){
    const secs=this.citySpatial[j]??=this.cityDriveSectors(drive);
    if(secs){
     for(const sec of secs){
      localDrives.push({actor:this.driveActor[j],cos:sec.cos,sin:sec.sin,spatial:sec.spatial,w:weights[j],pressureResistance:!drive.guaranteed});
     }
    }
    continue;
   }
   localDrives.push({actor:this.driveActor[j],cos:this.driveCos[j],sin:this.driveSin[j],spatial:this.spatial[j],w:weights[j],
    pressureResistance:drive.pointPush||drive.encirclePush});
  }
  for(const {hold,corridor} of holding){
   const drive=this.data.drives[hold.driveIndex];
   localDrives.push({actor:this.driveActor[hold.driveIndex],...corridor,w:hold.pressure,pressureResistance:!drive.guaranteed});
  }
  const localAttCount=localDrives.length;
  for(const drive of counterActive)localDrives.push(drive);
  const pocketStart=localDrives.length;
  for(const drive of pocketActive)localDrives.push(drive);
  if(!this.cuda||this.cuda.verify)this.driveBlocks.update(localDrives);
  const blocks=this.driveBlocks.byBlock;
  const campaign=m.campaign,war=campaign.enabled!==false&&t>=campaign.start&&t<campaign.start+campaign.duration,actor=campaign.winner===(m.participants?.[0]??'austria')?1:-1,warSpeed=war?Math.sqrt(this.w*this.dx*this.w*this.dx+this.h*this.dy*this.h*this.dy)*3/campaign.duration*smooth((t-campaign.start)/1):0;
  maxSpeed+=warSpeed*1.85;
  const sub=Math.max(1,Math.ceil(maxSpeed*m.dt/(this.cell*.45))),dt=m.dt/sub;
  const dx=this.dx,dy=this.dy,inv2dx=1/(2*dx),inv2dy=1/(2*dy),invDx=1/dx,invDy=1/dy,invDx2=invDx*invDx,invDy2=invDy*invDy;
  const diffCoeff=Math.min(0.004*this.cell*this.cell/dt,2200);
  const active=this.active,band=this.bandK,bc=this.bandCount,lIdx=this.leftIdx,rIdx=this.rightIdx,uIdx=this.upIdx,dIdx=this.downIdx;
  const mob=this.mobility,amob=this.arrowMobility,hS=this.heatS,hC=this.heatC,tempSpeed=effTemp*dyn.thermalSpeedGroundMetresPerSecond*1.35,invCorrSec=1/dyn.correlationSeconds;
  const floorSpeed=dyn.temperatureMin===undefined?tempSpeed:dyn.temperature*dyn.temperatureMin*dyn.thermalSpeedGroundMetresPerSecond*1.35;
  const speedRange=tempSpeed-floorSpeed;
  const dActor=this.driveActor,spatial=this.spatial,changed=this.changed,affected=this.affected;
  const shield=this.arrowShield,mNbrs=this.macroNbrs,mCnt=this.macroNbrCount;
  // Keep narrow city branches open while their current wave is pushing.
  const shields:LocalDrive[]=[];
  for(let aj=0;aj<attCount;aj++){
   const j=attIdx[aj],drive=drives[j],z=t-drive.start;
   if(drive.cityAttack){
    for(const {corridor} of cityRoutes.get(j)!)shields.push({actor:0,...corridor,w:1});
    continue;
   }
   if(drive.pointPush||drive.cityPush||z<0||z>=1.45)continue;
   shields.push({actor:0,cos:0,sin:0,w:z<=1.05?1:1-smooth((z-1.05)/.4),spatial:spatial[j]});
  }
  for(const {corridor} of holding)shields.push({actor:0,...corridor,w:1});
  if(!this.cuda||this.cuda.verify){
   for(let k=0;k<bc;k++){
    const i=active[band[k]];let value=0;
    for(const drive of shields){
     const sp=drive.spatial[i];
     if(sp>.03)value=Math.max(value,drive.w*Math.min(1,sp*4));
    }
    shield[i]=value;
   }
  }
  let gpu:SubstepResult|undefined;
  if(this.cuda){
   const defenseStart=localDrives.length;
   for(let dj=0;dj<defCount;dj++){const j=defIdx[dj];localDrives.push({actor:dActor[j],cos:0,sin:0,w:weights[j],spatial:spatial[j]});}
   gpu=this.cuda.solve(this,this.curvatureMobility,localDrives,localAttCount,pocketStart,defenseStart,sub,dt,t,invCorrSec,floorSpeed,speedRange,actor*warSpeed,diffCoeff,shields);

  }
  const audit=!!gpu&&this.cuda.verify;
  if(!gpu||audit)for(let s=0;s<sub;s++){const p=this.phi,next=this.next;const phase=(t+s*dt)*invCorrSec,sn=Math.sin(phase),cs=Math.cos(phase),subTime=this.time+s*dt;
   for(let k0=0;k0<bc;k0++){const k=band[k0],i=active[k],v=p[i];
    const l=p[lIdx[k]],r=p[rIdx[k]],u=p[uIdx[k]],d=p[dIdx[k]];
    const lap=(l+r-2*v)*invDx2+(u+d-2*v)*invDy2;
    let speed=0,counterSpeed=0,pocketSpeed=0;
    const candidates=blocks[i>>>5];
    if(candidates.length){
     const gx=(r-l)*inv2dx,gy=(u-d)*inv2dy,invLen=1/(Math.sqrt(gx*gx+gy*gy)||1);
     const breached=affected[i]!==0,transmission=this.pressureTransmission[i];
     for(let lane=0;lane<candidates.length;lane++){
      const j=candidates[lane],drive=localDrives[j],weight=drive.spatial[i];
      if(!weight)continue;
      // Preserve the Float32 rounding of the former preweighted grids.
      const sp=drive.pressureResistance?Math.fround(weight*transmission):weight;
      if(!sp)continue;
      const al=drive.actor*(gx*drive.cos+gy*drive.sin)*invLen;
      let factor:number;
      if(j>=pocketStart)factor=al > 0 ? .30+.70*Math.pow(al,1.25) : .30;
      else if(breached)factor=al > 0 ? .28+.72*Math.pow(al,1.3) : .28;
      else factor=al > 0 ? .08+.92*Math.pow(al,1.8) : .08;
      const impulse=drive.actor*drive.w*2.4*sp*factor;
      if(j<localAttCount)speed+=impulse;
      else if(j<pocketStart)counterSpeed+=impulse;
      else pocketSpeed+=impulse;
     }
    }
    const mi=mob[i],ami=amob[i],pmi=ami>0.28?ami:0.28;
    speed=speed*ami+pocketSpeed*pmi+counterSpeed*mi+(floorSpeed+speedRange*this.heatWeight[i])*(hS[i]*sn+hC[i]*cs)*mi;
    if(war)speed+=actor*warSpeed*(.12+.88*mi);
    // Defense attenuates opposing motion continuously; it never paints ownership.
    if(defCount){
     let resistance=0;for(let dj=0;dj<defCount;dj++){const j=defIdx[dj];if(speed*dActor[j]<0){const r0=.85*weights[j]*spatial[j][i];if(r0>resistance)resistance=r0;}}
     speed*=1-resistance;
    }
    const bx=(v-l)*invDx,fx=(r-v)*invDx,by=(v-u)*invDy,fy=(d-v)*invDy;
    let grad=0;
    if(speed>=0){const g0=bx>0?bx:0,g1=fx<0?fx:0,g2=by>0?by:0,g3=fy<0?fy:0;grad=Math.sqrt(g0*g0+g1*g1+g2*g2+g3*g3);}
    else{const g0=bx<0?bx:0,g1=fx>0?fx:0,g2=by<0?by:0,g3=fy>0?fy:0;grad=Math.sqrt(g0*g0+g1*g1+g2*g2+g3*g3);}
    // Large-scale flank flattening (radius ~4 cells): normalized curvature velocity keeps active arrows unstoppable while gently pulling back thin unsupported flanks after >=1s.
    let macroPush=0;
    const mc=mCnt[k];
    if(mc>=4&&shield[i]<0.995&&affected[i]){
     const base=k*8;let sumM=0;
     for(let r0=0;r0<mc;r0++)sumM+=p[mNbrs[base+r0]];
     const mDiff=sumM/mc-v,excess=Math.abs(mDiff);
     if(excess>0.4*this.cell){
      const gate=smooth((excess-0.4*this.cell)/(0.9*this.cell));
      const fieldScale=this.curvatureMobility[i];
      const normCurv=Math.max(-2,Math.min(2,mDiff/(4*this.cell)));
      // Time-strengthening macro straightening when a region has no recent front crossings, while preserving small-scale jaggedness (excess <= 0.4*cell).
      const calm=Math.max(0,subTime-changed[i]);
      const u=Math.min(1,Math.max(0,(calm-1.5)/12.5));
      let timeMult=1+4.5*(u*u*(3-2*u));
      if(calm>=5&&mDiff*v<0&&excess>0.75*this.cell){
       const neck=Math.min(1,Math.max(0,(excess-0.75*this.cell)/(0.8*this.cell)));
       const age5=Math.min(1,(calm-5)/3);
       timeMult+=10*(neck*neck*(3-2*neck))*(age5*age5*(3-2*age5));
      }
      macroPush=dt*900*timeMult*gate*(1-shield[i])*fieldScale*normCurv;
     }
    }
    const nv=v-dt*speed*grad+dt*diffCoeff*lap+macroPush;next[i]=nv;
    if((v<0)!==(nv<0)){changed[i]=subTime+dt*Math.abs(v)/(Math.abs(v)+Math.abs(nv));affected[i]=1;}
   }this.phi=next;this.next=p;}
  if(!gpu||audit){this.relaxEikonal();}
  if(gpu){
   if(audit){
    for(let i=0;i<this.n;i++){
     if(!Object.is(this.phi[i],gpu.field[i])||!Object.is(changed[i],gpu.changed[i])||affected[i]!==gpu.affected[i])
      throw Error('CUDA state mismatch at tick '+this.tick+' cell '+i);
    }
   }else{
    this.phi=gpu.field;this.changed=gpu.changed;this.affected=gpu.affected;
   }
  }
  this.extend();
  if(gpu){
   // The device returns 32 active-cell flags per word. Preserve ascending lane order.
   let count=0;
   for(let w=0;w<gpu.bandWords.length;w++){
    let bits=gpu.bandWords[w];
    while(bits){
     band[count++]=32*w+31-Math.clz32(bits&-bits);
     bits&=bits-1;
    }
   }
   this.bandCount=count;if(audit)this.next.set(this.phi);
  }else this.rebuildBand();
  this.tick++;this.time=this.tick*m.dt;
  this.finishCityAttackArrows();
  if(this.tick%100===0)this.snapshots.set(this.tick,this.captureSnapshot());
 }
 private seedLanding({gx,gy}:SeaLanding,actor:number,t:number,scope?:Uint8Array){
  const {w,h,phi:p,domain:dom}=this;
  for(let oy=-1;oy<=1;oy++)for(let ox=-1;ox<=1;ox++){
   const nx=gx+ox,ny=gy+oy;
   if(nx<0||nx>=w||ny<0||ny>=h)continue;
   const ni=ny*w+nx;
   if(dom[ni]&&(!scope||scope[ni])&&p[ni]*actor<0)return false;
  }
  const seedVal=-actor*Math.max(900,this.cell*.7);
  for(let oy=-1;oy<=1;oy++)for(let ox=-1;ox<=1;ox++){
   const nx=gx+ox,ny=gy+oy;
   if(nx<0||nx>=w||ny<0||ny>=h)continue;
   const ni=ny*w+nx;
   if(dom[ni]&&(!scope||scope[ni])&&p[ni]*actor>0){p[ni]=seedVal;this.changed[ni]=t;this.affected[ni]=1;}
  }
  return true;
 }
 seedAmphibious(t:number){
  if(!this.hasAmphibious&&!this.cityAttacks.size)return;
  const drives=this.data.drives,dlen=drives.length,p=this.phi;
  const dActor=this.driveActor,dOrigin=this.driveOriginIdx,rays=this.driveSeaRays;
  let seeded=false;
  for(const [j,{branches}] of this.cityAttacks){
   const actor=dActor[j];
   for(const {route} of branches){
    const landing=route?.landing;
    if(landing&&t>=landing.time&&p[landing.idx]*actor>0&&this.seedLanding(landing,actor,t,this.cityAttackScopes.get(j)))seeded=true;
   }
  }
  for(let j=0;j<dlen;j++){
   const ray=rays[j];if(!ray)continue;
   const c=drives[j];if(t<c.start||t>=c.start+c.duration)continue;
   if(c.untilTarget&&!Number.isNaN(this.driveCompletedAt[j]))continue;
   const actorSign=dActor[j],fi=dOrigin[j];
   if(!c.cityPush&&p[fi]*actorSign>=0)continue;
   for(const landing of ray){
    if(p[landing.idx]*actorSign>0){
     if(t>=landing.time&&this.seedLanding(landing,actorSign,t))seeded=true;
     break;
    }
   }
  }
  if(seeded)this.reinitialize();
 }
 advance(t){const target=Math.floor(t/this.data.dt+1e-7);if(target<this.tick)this.restore(t);while(this.tick<target)this.step();}
 frontBounds():[number,number,number,number]|null{
  const p=this.phi,w=this.w,h=this.h,b=this.data.bounds,sx=this.dx*this.data.metric,sy=this.dy*this.data.metric,ac=this.activeCount,active=this.active,aff=this.affected;
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,found=false;
  for(let k=0;k<ac;k++){const i=active[k],x=i%w,y=(i-x)/w,v=p[i];
   const cross=(x<w-1&&((v<0)!==(p[i+1]<0)))||(y<h-1&&((v<0)!==(p[i+w]<0)));
   if(cross||aff[i]){const wx=b[0]+x*sx,wy=b[3]-y*sy;if(wx<minX)minX=wx;if(wx>maxX)maxX=wx;if(wy<minY)minY=wy;if(wy>maxY)maxY=wy;found=true;}
  }
  return found?[minX,minY,maxX,maxY]:null;
 }
 activeFrontBounds():[number,number,number,number]|null{
  const p=this.phi,w=this.w,h=this.h,b=this.data.bounds,metric=this.data.metric,sx=this.dx*metric,sy=this.dy*metric,ac=this.activeCount,active=this.active,aff=this.affected,ch=this.changed,now=this.time;
  let hMinX=Infinity,hMinY=Infinity,hMaxX=-Infinity,hMaxY=-Infinity,hasHot=false;
  const includeDrive=(d:Drive,path?:CityAttackPath)=>{
   if(now<d.start-0.5||now>d.start+d.duration+2.5)return;
   const rad=d.headingDegrees*Math.PI/180,len=(d.lengthMetres||0)*metric,sec=Math.max(40000,(d.sectorMetres||60000)*metric)*0.9;
   const x=path?.from[0]??d.x,y=path?.from[1]??d.y;
   const ex=path?.to[0]??(d.x+Math.cos(rad)*len),ey=path?.to[1]??(d.y+Math.sin(rad)*len);
   const x0=Math.max(b[0],Math.min(x,ex)-sec),y0=Math.max(b[1],Math.min(y,ey)-sec);
   const x1=Math.min(b[2],Math.max(x,ex)+sec),y1=Math.min(b[3],Math.max(y,ey)+sec);
   if(x0<hMinX)hMinX=x0;if(x1>hMaxX)hMaxX=x1;if(y0<hMinY)hMinY=y0;if(y1>hMaxY)hMaxY=y1;hasHot=true;
  };
  for(const [j,d] of this.data.drives.entries()){
   if(!d.cityAttack)includeDrive(d);
   else{
    for(const {path,route} of this.cityAttacks.get(j)?.branches??[])if(route)includeDrive(d,path);
   }
  }
  for(const {hold} of this.cityAttackHolds){
   if(now<hold.completedAt+CITY_ATTACK_ARROW_HOLD)includeDrive(this.data.drives[hold.driveIndex],hold.path);
  }
  for(const d of this.counterDrives)includeDrive(d.drive);
  for(const d of this.pocketDrives)includeDrive(d.drive);
  let cMinX=Infinity,cMinY=Infinity,cMaxX=-Infinity,cMaxY=-Infinity,hasCross=false;
  for(let k=0;k<ac;k++){const i=active[k],x=i%w,y=(i-x)/w,v=p[i];
   const cross=(x<w-1&&((v<0)!==(p[i+1]<0)))||(y<h-1&&((v<0)!==(p[i+w]<0)));
   const recent=aff[i]&&ch[i]>=0&&now-ch[i]<=12;
   if(!cross&&!recent)continue;
   const wx=b[0]+x*sx,wy=b[3]-y*sy;
   if(cross){if(wx<cMinX)cMinX=wx;if(wx>cMaxX)cMaxX=wx;if(wy<cMinY)cMinY=wy;if(wy>cMaxY)cMaxY=wy;hasCross=true;}
   if(recent){if(wx<hMinX)hMinX=wx;if(wx>hMaxX)hMaxX=wx;if(wy<hMinY)hMinY=wy;if(wy>hMaxY)hMaxY=wy;hasHot=true;}
  }
  if(!hasHot)return hasCross?[cMinX,cMinY,cMaxX,cMaxY]:this.frontBounds();
  if(!hasCross)return [hMinX,hMinY,hMaxX,hMaxY];
  const margin=Math.max(100000,this.cell*metric*12);
  const w0=hMinX-margin,s0=hMinY-margin,w1=hMaxX+margin,s1=hMaxY+margin;
  let minX=hMinX,minY=hMinY,maxX=hMaxX,maxY=hMaxY;
  for(let k=0;k<ac;k++){const i=active[k],x=i%w,y=(i-x)/w,v=p[i];
   const cross=(x<w-1&&((v<0)!==(p[i+1]<0)))||(y<h-1&&((v<0)!==(p[i+w]<0)));
   if(!cross)continue;
   const wx=b[0]+x*sx,wy=b[3]-y*sy;
   if(wx>=w0&&wx<=w1&&wy>=s0&&wy<=s1){if(wx<minX)minX=wx;if(wx>maxX)maxX=wx;if(wy<minY)minY=wy;if(wy>maxY)maxY=wy;}
  }
  return [minX,minY,maxX,maxY];
 }
 probe(x,y){const b=this.data.bounds,ix=Math.max(0,Math.min(this.w-1,Math.round((x-b[0])/(b[2]-b[0])*(this.w-1)))),iy=Math.max(0,Math.min(this.h-1,Math.round((b[3]-y)/(b[3]-b[1])*(this.h-1)))),i=iy*this.w+ix;return {time:this.time,level:this.phi[i],owner:!this.domain[i]?'neutral':this.phi[i]<0?(this.data.factions?.red?.[0]??this.data.participants?.[0]??'austria'):(this.data.factions?.blue?.[0]??this.data.participants?.[1]??'hungary'),attraction:this.data.evidence[i],mobility:this.mobility[i],controlClass:!this.domain[i]?0:(this.phi[i]<0?1:4)+(!this.affected[i]?0:this.time-this.changed[i]>=this.data.dynamics.stableSeconds?1:2)};}
 contours(values=this.phi){// Marching squares, shared edge keys and asymptotic center saddle choice.
  const w=this.w,h=this.h,p=values,stride=w+2,totalEdges=2*stride*(h+2);
  if(!this.msLink0||this.msLink0.length<totalEdges){
   this.msLink0=new Int32Array(totalEdges);this.msLink0.fill(-1);
   this.msLink1=new Int32Array(totalEdges);this.msLink1.fill(-1);
   this.msEdgeX=new Float64Array(totalEdges);this.msEdgeY=new Float64Array(totalEdges);
   this.msTouched=new Int32Array(totalEdges);
   this.msSegA=new Int32Array(2048);this.msSegB=new Int32Array(2048);this.msSeen=new Uint8Array(2048);
  }
  const link0=this.msLink0,link1=this.msLink1,edgeX=this.msEdgeX,edgeY=this.msEdgeY,touched=this.msTouched;
  let segA=this.msSegA,segB=this.msSegB,segCap=segA.length,segCount=0,touchedCount=0;
  const hit=new Int32Array(4);
  const add=(a:number,b:number)=>{
   if(segCount===segCap){
    segCap*=2;const na=new Int32Array(segCap);na.set(segA);segA=this.msSegA=na;
    const nb=new Int32Array(segCap);nb.set(segB);segB=this.msSegB=nb;
    this.msSeen=new Uint8Array(segCap);
   }
   const k=segCount++;segA[k]=a;segB[k]=b;
   if(link0[a]<0){link0[a]=k;touched[touchedCount++]=a;}else link1[a]=k;
   if(link0[b]<0){link0[b]=k;touched[touchedCount++]=b;}else link1[b]=k;
  };
  for(let y=-1;y<h;y++){
   const row0=y>=0?y*w:-1,row1=y+1<h?(y+1)*w:-1,yCell=y+1;
   for(let x=-1;x<w;x++){
    const v0=x>=0&&row0>=0?p[row0+x]:30000;
    const v1=x+1<w&&row0>=0?p[row0+x+1]:30000;
    const v2=x+1<w&&row1>=0?p[row1+x+1]:30000;
    const v3=x>=0&&row1>=0?p[row1+x]:30000;
    const s0=v0<0,s1=v1<0,s2=v2<0,s3=v3<0;
    if(s0===s1&&s1===s2&&s2===s3)continue;
    let hc=0;const xCell=x+1;
    if(s0!==s1){const id=(yCell*stride+xCell)*2;if(link0[id]<0){edgeX[id]=x+v0/(v0-v1);edgeY[id]=y;}hit[hc++]=id;}
    if(s1!==s2){const id=(yCell*stride+xCell+1)*2+1;if(link0[id]<0){edgeX[id]=x+1;edgeY[id]=y+v1/(v1-v2);}hit[hc++]=id;}
    if(s2!==s3){const id=((yCell+1)*stride+xCell)*2;if(link0[id]<0){edgeX[id]=x+1-v2/(v2-v3);edgeY[id]=y+1;}hit[hc++]=id;}
    if(s3!==s0){const id=(yCell*stride+xCell)*2+1;if(link0[id]<0){edgeX[id]=x;edgeY[id]=y+1-v3/(v3-v0);}hit[hc++]=id;}
    if(hc===2)add(hit[0],hit[1]);
    else if(hc===4){if(s0===(v0+v1+v2+v3<0)){add(hit[0],hit[1]);add(hit[2],hit[3]);}else{add(hit[0],hit[3]);add(hit[1],hit[2]);}}
   }
  }
  const seen=this.msSeen;seen.fill(0,0,segCount);
  const rings=[],b=this.data.bounds,sx=this.dx*this.data.metric,sy=this.dy*this.data.metric,b0=b[0],b3=b[3];
  for(let k=0;k<segCount;k++){
   if(seen[k])continue;
   const ring=[],start=segA[k];let key=start,index=k;
   while(!seen[index]){
    seen[index]=1;
    ring.push([b0+edgeX[key]*sx,b3-edgeY[key]*sy]);
    key=segA[index]===key?segB[index]:segA[index];
    if(key===start)break;
    const n0=link0[key],n1=link1[key];
    if(n0>=0&&!seen[n0])index=n0;else if(n1>=0&&!seen[n1])index=n1;else break;
   }
   if(ring.length>2){ring.push(ring[0]);rings.push(ring);}
  }
  for(let t=0;t<touchedCount;t++){const id=touched[t];link0[id]=-1;link1[id]=-1;}
  return rings;
 }
}
export { FrontModel as NomosFrontModel };
export { NomosMapFractal,NomosDecorateFront } from '../../../2026-052-NomosCore/b-code-图引擎/src/fractal-geometry.js';
