/* Deterministic terminator (sun longitude) for battle scripts.

   The value is a *derived* quantity, not a user preference: night must stay
   east of every warring country while the theater keeps low-angle relief
   shadows. Both the live director and the offline export must arrive at the
   same number from the same bounds, so the formula lives here instead of
   being persisted as a viewer setting. */

import type {Bounds} from '../../b-code-对战宿主/contracts/index.js';

/* Mirrors b-code-TS前端/src/globe.ts. Kept local so host-side export can
   compute lighting without loading the GPU globe module. */
export const TERMINATOR_EARTH_R=6378137.0;
export const TERMINATOR_DECLINATION_RAD=16.5*Math.PI/180;
/** sin(solar elevation) at the eastern edge: 0.16 ≈ 9.2°, a golden-hour sun. */
export const TERMINATOR_ELEVATION_SIN=0.16;
/** Push the sunset line this far east of the bounds so the whole theater is lit. */
export const TERMINATOR_DUSK_MARGIN_DEG=6;

/** Solar longitude (degrees) that leaves `bounds` in evening light with night to its east. */
export function terminatorSunLon(bounds:Bounds, options?:{elevationSin?:number;duskMarginDeg?:number}):number{
 const R=TERMINATOR_EARTH_R,sDecl=TERMINATOR_DECLINATION_RAD;
 const targetSDot=options?.elevationSin??TERMINATOR_ELEVATION_SIN;
 const marginDeg=options?.duskMarginDeg??TERMINATOR_DUSK_MARGIN_DEG;
 const eastLon=bounds[2]/R;
 const lat0=2*Math.atan(Math.exp(bounds[1]/R))-Math.PI/2;
 const lat1=2*Math.atan(Math.exp(bounds[3]/R))-Math.PI/2;
 const lats=[lat0,(lat0+lat1)*0.5,lat1];
 let minDelta=Infinity;
 for(const lat of lats){
  const denom=Math.max(1e-4,Math.cos(lat)*Math.cos(sDecl));
  const cosD=Math.max(-1,Math.min(1,(targetSDot-Math.sin(lat)*Math.sin(sDecl))/denom));
  minDelta=Math.min(minDelta,Math.acos(cosD));
 }
 let deg=Math.round(((eastLon-minDelta)*180)/Math.PI)+marginDeg;
 while(deg>180)deg-=360;
 while(deg<-180)deg+=360;
 return deg;
}
