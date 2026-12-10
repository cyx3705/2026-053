/* Shared live and export rules for placing the evening terminator. */

import type {Bounds} from '../../b-code-对战宿主/contracts/index.js';
import {clamp,DEG,EARTH_R,mercatorToLonLat,RAD,SOLAR_DECLINATION,wrapLon} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';

export const BATTLE_DUSK_RENDER_VIEW={projection:'globe',globeLighting:'solar',sunLonFromScene:true} as const;

/** Place evening well east of the theater's earliest sunset latitude. */
export function battleDuskSunLon([west,south,east]:Bounds):number{
 const {lon,lat}=mercatorToLonLat(east,south);
 const eastMargin=clamp((east-west)/EARTH_R*0.25,4*DEG,12*DEG);
 const hourAngle=Math.acos(clamp(-Math.tan(lat)*Math.tan(SOLAR_DECLINATION),-1,1));
 return wrapLon(lon+eastMargin-hourAngle)*RAD;
}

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
