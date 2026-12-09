import type {LocalDrive,NomosFrontModel} from './frontline-model.js';

type View = Uint8Array | Int32Array | Float32Array | Float64Array;
export interface SubstepResult { field:Float32Array; changed:Float32Array; affected:Uint8Array; bandWords:Uint32Array }

// Each session has one native context. Its mapped host view is stable between ticks.
export class CudaSubsteps {
 private owner:NomosFrontModel;
 private strength:number;
 private heatVersion=-1;
 private resident=false;
 private mirror:SubstepResult;
 invalidate(){this.resident=false;}
 private slots=new Map<Float32Array,number>();
 constructor(private dispatch:(packet:ArrayBuffer)=>ArrayBuffer|undefined,readonly verify:boolean){}
 private send(arrays:View[]){
  const bytes=new Uint8Array(arrays.reduce((sum,a)=>sum+a.byteLength,0));
  let offset=0;
  for(const a of arrays){bytes.set(new Uint8Array(a.buffer,a.byteOffset,a.byteLength),offset);offset+=a.byteLength;}
  return this.dispatch(bytes.buffer);
 }
 solve(m:NomosFrontModel,curvature:Float64Array,drives:LocalDrive[],attack:number,pockets:number,defense:number,
       sub:number,dt:number,phaseTime:number,invCorr:number,floorSpeed:number,speedRange:number,warSpeed:number,diff:number,shields:LocalDrive[]):SubstepResult {
  const strength=m.data.dynamics.fieldStrength;
  if(this.owner!==m){
   // Park inactive epochs in ordinary RAM so repeated epoch switches do not
   // keep the old CUDA page-locked mirrors alive through cached models.
   if(this.owner&&this.owner.phi===this.mirror.field){
    this.owner.phi=this.owner.phi.slice();
    this.owner.changed=this.owner.changed.slice();
    this.owner.affected=this.owner.affected.slice();
   }
   const mirror=this.send([Int32Array.of(4,m.n,m.activeCount,m.w),m.active,m.leftIdx,m.rightIdx,m.upIdx,m.downIdx,m.macroNbrs,
    Int32Array.from(m.macroNbrCount),m.mobility,m.arrowMobility,m.pressureTransmission,m.heatS,m.heatC,m.heatWeight,curvature,m.outside,m.outsideNearest]);
   const words=Math.ceil(m.activeCount/32);
   if(!mirror||mirror.byteLength!==9*m.n+4*words)throw Error('Invalid CUDA host mirror');
   this.mirror={field:new Float32Array(mirror,0,m.n),changed:new Float32Array(mirror,4*m.n,m.n),
    bandWords:new Uint32Array(mirror,8*m.n,words),affected:new Uint8Array(mirror,8*m.n+4*words,m.n)};
   this.owner=m;this.heatVersion=m.heatVersion;this.strength=strength;this.slots.clear();this.invalidate();
  }else{
   if(this.strength!==strength){
    this.send([Int32Array.of(5),m.mobility,m.arrowMobility,m.pressureTransmission,curvature]);
    this.strength=strength;
   }
   if(this.heatVersion!==m.heatVersion){
    this.send([Int32Array.of(6),m.heatS,m.heatC]);
    this.heatVersion=m.heatVersion;
   }
  }
  if(shields.length)drives=drives.concat(shields);
  const live=new Set(drives.map(d=>d.spatial));
  for(const field of this.slots.keys())if(!live.has(field))this.slots.delete(field);
  const used=new Set(this.slots.values()),slots=new Int32Array(drives.length),updates:View[]=[];
  let free=0;
  for(let j=0;j<drives.length;j++){
   const field=drives[j].spatial;let slot=this.slots.get(field);
   if(slot===undefined){
    while(used.has(free))free++;
    slot=free++;used.add(slot);this.slots.set(field,slot);updates.push(Int32Array.of(slot),field);
   }
   slots[j]=slot;
  }
  const params=new Float64Array(5*drives.length);
  drives.forEach((d,i)=>params.set([d.actor,d.w,d.cos,d.sin,d.pressureResistance?1:0],5*i));
  const phases=new Float64Array(3*sub);
  for(let s=0;s<sub;s++){const phase=(phaseTime+s*dt)*invCorr;phases.set([Math.sin(phase),Math.cos(phase),m.time+s*dt],3*s);}
  const ix=1/m.dx,iy=1/m.dy;
  const arrays:View[]=[Int32Array.of(2,m.bandCount,sub,attack,pockets,defense,drives.length,updates.length/2,shields.length,+!this.resident),
   Float64Array.of(m.dx,m.dy,dt,1/(2*m.dx),1/(2*m.dy),ix,iy,ix*ix,iy*iy,floorSpeed,warSpeed,m.cell,diff,speedRange),phases,params,slots,...updates];
  if(!this.resident)arrays.push(m.phi,m.affected,m.changed);
  this.send(arrays);
  this.resident=true;
  return this.mirror;
 }
}
