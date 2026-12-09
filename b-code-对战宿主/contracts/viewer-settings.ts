import type {ViewSettings} from './index.js';
import {economyOverlaySetting,viewerHistoricalSettings,waterOverlaySetting} from './panel.js';

export const DEFAULT_TERRAIN_LAYERS={heightOverlay:true,landscapeOverlay:true} as const;

/** Converts persisted map preferences into rendering defaults. */
export function viewerSettingsToView(saved:Record<string,unknown>|null|undefined):ViewSettings{
 if(!saved||typeof saved!=='object')return {};
 const num=(k:string,min:number,max:number)=>{const v=saved[k];return typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:undefined;};
 const bool=(k:string)=>typeof saved[k]==='boolean'?(saved[k] as boolean):undefined;
 const layers:Record<string,boolean>={};
 for(const k of ['borders','cities','heightOverlay','landscapeOverlay','frontfieldOverlay','trafficOverlay']){const b=bool(k);if(b!==undefined)layers[k]=b;}
 let layer=saved.layer;
 const boundary=bool('boundaryOverlay');
 if(boundary!==undefined||layer==='boundary')layers.boundaryOverlay=boundary??true;
 if(layer==='boundary')layer='background';
 const frontfield=bool('frontfieldOverlay');
 if(frontfield!==undefined||layer==='frontfield')layers.frontfieldOverlay=frontfield??true;
 if(layer==='frontfield')layer='background';
 const water=waterOverlaySetting(layer,saved);
 if(water!==undefined)layers.waterOverlay=water;
 const economy=economyOverlaySetting(layer,saved);
 if(economy!==undefined)layers.economyOverlay=economy;
 if(layer==='economy')layer='background';
 if(layer==='coast')layer='background';
 if(layer==='height'||layer==='landscape'){
  layers[layer==='height'?'heightOverlay':'landscapeOverlay']=true;
  layer='background';
 }
 const range=num('bendStrength',0,4);
 const intensity=num('fractalIntensity',0,2);
 const sourceStrength=num('sourceStrength',0,1);
 const displayQuality=num('displayQuality',.5,2.5);
 const phaseShift=num('phaseShift',-.5,.5);
 const contourDetail=bool('contourDetail');
 const terrainFractal=bool('terrainFractal');
 const globeAtmosphere=bool('globeAtmosphere');
 const sunLon=num('sunLon',-180,180);
 const boundaryYear=num('boundaryYear',1500,2100);
 const boundaryScale=num('boundaryScale',300,10000);
 const regionFill=bool('regionFill');
 const glowRaw=saved.frontGlowStyle;
 const glowNum=typeof glowRaw==='string'&&glowRaw.trim()!==''?Number(glowRaw):typeof glowRaw==='number'?glowRaw:NaN;
 const glowStyle=Number.isInteger(glowNum)&&glowNum>=0&&glowNum<=5?glowNum:undefined;
 const sitStyleRaw=saved.situationBoxStyle;
 const sitStyleNum=typeof sitStyleRaw==='string'&&sitStyleRaw.trim()!==''?Number(sitStyleRaw):typeof sitStyleRaw==='number'?sitStyleRaw:NaN;
 const situationStyle=Number.isInteger(sitStyleNum)&&sitStyleNum>=1&&sitStyleNum<=4?sitStyleNum:undefined;
 return {
  ...(boundaryYear!==undefined?{boundaryYear}:{}),
  ...(boundaryScale!==undefined?{boundaryScale}:{}),
  ...viewerHistoricalSettings(saved),
  ...(regionFill!==undefined?{regionFill}:{}),
  ...(saved.projection==='globe'||saved.projection==='flat'?{projection:saved.projection}:{}),
  ...(saved.globeLighting==='studio'||saved.globeLighting==='solar'?{globeLighting:saved.globeLighting}:{}),
  ...(globeAtmosphere!==undefined?{globeAtmosphere}:{}),
  ...(sunLon!==undefined?{sunLon}:{}),
  ...(Object.keys(layers).length?{layers}:{}),
  ...(range!==undefined?{range}:{}),
  ...(intensity!==undefined?{intensity}:{}),
  ...(sourceStrength!==undefined?{sourceStrength}:{}),
  ...(displayQuality!==undefined?{displayQuality}:{}),
  ...(contourDetail!==undefined?{contourDetail}:{}),
  ...(terrainFractal!==undefined?{terrainFractal}:{}),
  ...(phaseShift!==undefined?{phaseShift}:{}),
  ...(typeof layer==='string'?{layer}:{}),
  ...(typeof saved.frontLayer==='string'?{frontLayer:saved.frontLayer}:{}),
  ...(glowStyle!==undefined?{glowStyle}:{}),
  ...(situationStyle!==undefined?{situationStyle}:{})
 };
}
