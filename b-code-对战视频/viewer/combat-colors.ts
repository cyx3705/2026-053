import {countryRGB} from '../../../2026-052-NomosCore/b-code-图引擎/src/country-colors.js';

export {countryRGB};
export const COMBAT_SIDE_TIERS:[number[][],number[][]]=[[[167,12,50],[238,64,82],[255,148,112]],[[18,61,204],[40,101,255],[85,184,255]]];
// Unified deep red / deep blue (matching tier=0 national border pigment = COMBAT_SIDE_TIERS[*][1] * 0.40)
// for warring factions' province (tier 1) and county (tier 2) borders.
export const COMBAT_ADMIN_BORDER_COLORS: [number[], number[]] = [
 [95, 26, 33],   // #5f1a21 — Red faction (deep crimson)
 [16, 40, 102],  // #102866 — Blue faction (deep navy)
];
export function countryTiers(id:string){const rgb=countryRGB(id);return [rgb.map(v=>Math.round(v*.68)),rgb,rgb.map(v=>Math.round(v+(255-v)*.48))];}
export function sideTiersFromRgb(rgb:readonly [number,number,number]):number[][]{
 const [r,g,b]=rgb.map(v=>Math.max(0,Math.min(255,Math.round(v))));
 const luma=0.299*r+0.587*g+0.114*b;
 if(luma>=210){
  return [
   [Math.round(r*0.92),Math.round(g*0.92),Math.round(b*0.92)],
   [Math.round(r*0.97),Math.round(g*0.97),Math.round(b*0.97)],
   [255,255,255]
  ];
 }
 return [
  [Math.round(r*0.84),Math.round(g*0.84),Math.round(b*0.84)],
  [r,g,b],
  [Math.round(r+(255-r)*0.42),Math.round(g+(255-g)*0.42),Math.round(b+(255-b)*0.42)]
 ];
}
export function resolveControlStyleColors(
 factions?:{red:string[];blue:string[]}|null,
 splitEntities?:Record<string,{rgb?:[number,number,number]}>
):number[][]{
 const pick=(ids:string[]|undefined,fallback:number[][])=>{
  if(!ids?.length||!splitEntities)return fallback;
  for(let i=ids.length-1;i>=0;i--){
   const rgb=splitEntities[ids[i]]?.rgb;
   if(rgb)return sideTiersFromRgb(rgb);
  }
  return fallback;
 };
 return [[0,0,0],...pick(factions?.red,COMBAT_SIDE_TIERS[0]),...pick(factions?.blue,COMBAT_SIDE_TIERS[1])];
}
