import type {CityAttackArrow} from '../contracts/battle-types.js';

export interface TickCache{
 tick:number;
 field:Float32Array;
 occupation?:Float32Array;
 controlPaint?:Float32Array;
 paintRevision?:number;
 highlightAt?:number;
 bounds:[number,number,number,number]|null;
 activeBounds?:[number,number,number,number]|null;
 cityAttackArrows?:CityAttackArrow[];
 tugs:{actor:number;x:number;y:number;tx:number;ty:number;start:number;duration:number;isCounter?:boolean;isPocket?:boolean}[];
}

export function sampleTick(s0:TickCache,s1:TickCache|undefined,frac:number,time:number,revision:number,version:number,solveMs:number){
 const started=performance.now();
 let outField:Float32Array;
 let frontBounds=s0.bounds;
 let activeFrontBounds=s0.activeBounds??s0.bounds;
 let tugDrives=s0.tugs;
 let occupation=s0.occupation?.slice();

 if(s1){
  const a=s0.field,b=s1.field,len=a.length;
  outField=new Float32Array(len);
  for(let i=0;i<len;i++)outField[i]=a[i]+(b[i]-a[i])*frac;

  // A missing grid represents zero occupation at that endpoint.
  if(s1.occupation){
   occupation??=new Float32Array(s1.occupation.length);
   for(let i=0;i<occupation.length;i++)occupation[i]+=(s1.occupation[i]-occupation[i])*frac;
  }else if(occupation){
   for(let i=0;i<occupation.length;i++)occupation[i]+=(0-occupation[i])*frac;
  }

  frontBounds=s1.bounds||s0.bounds;
  activeFrontBounds=s1.activeBounds??s0.activeBounds??frontBounds;
  tugDrives=s1.tugs.length>=s0.tugs.length?s1.tugs:s0.tugs;
 }else{
  outField=s0.field.slice();
 }

 return {
  type:'colors' as const,
  time,
  requestedTime:time,
  revision,
  rings:[],
  layers:{},
  versions:{owner:version},
  field:outField,
  occupation,
  controlPaint:s0.controlPaint?.slice(),
  paintRevision:s0.paintRevision,
  highlightAt:s0.highlightAt,
  frontBounds,
  activeFrontBounds,
  tugDrives,
  cityAttackArrows:s0.cityAttackArrows,
  metrics:{solveMs:solveMs+performance.now()-started,contourMs:0},
 };
}
