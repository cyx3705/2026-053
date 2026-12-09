import type {Camera,ExportConfig} from './index.js';
export const PANEL_VERSION=1;
export const PANEL_CHANNEL='nomos-control';
export type PanelPage='home'|'battleTools'|'tests'|'data'|'about';
export const MAP_OVERLAY_KEYS=['heightOverlay','landscapeOverlay','economyOverlay','boundaryOverlay','frontfieldOverlay','trafficOverlay','cities','borders','waterOverlay'] as const;
export const TERRAIN_DETAIL_KEYS=['terrainFractal'] as const;
export interface ViewerSettings {
 dataset:'europe'|'procedural'; layer:'background'|'height'|'landscape'|'economy'|'boundary'|'frontfield';
 projection:'globe'|'flat'; globeLighting:'studio'|'solar'; globeAtmosphere:boolean; globePitch:number; sunLon:number;
 borders:boolean; regionTimeline:boolean; regionYear:number; regionFill:boolean; waterOverlay:boolean; cities:boolean; combatVisible:boolean; arrows:boolean; contourDetail:boolean; grid:boolean; roi:boolean;
 heightOverlay:boolean; landscapeOverlay:boolean; economyOverlay:boolean; boundaryOverlay:boolean; frontfieldOverlay:boolean; trafficOverlay:boolean;
 displayQuality:number; bendStrength:number; fractalIntensity:number; sourceStrength:number; phaseShift:number;
 terrainFractal:boolean;
 seed:number; landscapeSeed:number; detail:number; boundaryYear:number; boundaryScale:number;
 frontSurgeKm:number; frontSpeed:number; frontFieldStrength:number; frontTemperature:number; frontTemperatureMin:number; frontLayer:'control'|'evidence'|'river'|'divide'|'city'|'mobility'|'speed'; frontGlowStyle:'1'|'2'|'3'|'4'|'5'; situationBoxStyle:'1'|'2'|'3'|'4';
}
export function viewerHistoricalSettings(saved:Record<string,unknown>):Pick<ViewerSettings,'regionTimeline'|'regionYear'>|undefined {
 const {regionYear,regionTimeline,cityYear,cityTimeline}=saved;
 const year=typeof regionYear==='number'?regionYear:
  cityTimeline===true&&typeof cityYear==='number'?cityYear:undefined;
 if(year===undefined&&typeof regionTimeline!=='boolean')return;
 const historical=year!==undefined&&Number.isInteger(year)&&year>=0&&year<2000;
 return {regionTimeline:historical,regionYear:historical?year:2000};
}
export function waterOverlaySetting(layer:unknown, flags:Record<string,unknown>|undefined):boolean|undefined {
 if(typeof flags?.waterOverlay==='boolean')return flags.waterOverlay;
 if(layer==='coast')return true;
 if(flags?.coastline===true||flags?.rivers===true)return true;
 if(flags?.coastline===false||flags?.rivers===false)return false;
}
export function economyOverlaySetting(layer:unknown, flags:Record<string,unknown>|undefined):boolean|undefined {
 if(typeof flags?.economyOverlay==='boolean')return flags.economyOverlay;
 if(layer==='economy')return true;
}
export const VIEWER_ACTIONS=['proceduralExperiment','reset','viewGlobe','viewEurope','alignNorth','view1','view100','view10000','alpineDetail','corsicaDetail','fractalCoastDetail','rhineView','deLuExperiment','europeBoundaryOverview','resegment','clearResegment','gpuCheck','lineCheck','frontEnter','frontPlay','frontDeclareWar','frontRecord','frontReset','frontFocus','frontOverview','frontLeave','frontSave','frontSaveScript','newSeed'] as const;
export type ViewerAction=typeof VIEWER_ACTIONS[number];
export type SettingCommand = {[K in keyof ViewerSettings]:{kind:'setting';key:K;value:ViewerSettings[K]}&
 (K extends 'regionYear'?{playback?:boolean}:unknown)}[keyof ViewerSettings];
export type PanelCommand=SettingCommand|{kind:'action';name:ViewerAction}|{kind:'seek';time:number}|{kind:'situation';title:string;text:string;time?:number}|{kind:'import';scene:unknown}|{kind:'exportView'};
export interface ViewerSnapshot {
 cameraInteracting?:boolean;
 calendarDate?:string;
 experiment:'none'|'procedural'|'boundary'|'combat';
 settings:ViewerSettings; camera:Camera; text:Record<string,string>; gpu:boolean; waterOverlayAvailable:boolean; historicalRegions?:{available:boolean;minYear:number;maxYear:number}; experimentActive:boolean; busy:boolean;
 combat:{active:boolean;loaded:boolean;showcase?:boolean;playing:boolean;time:number;duration:number;title?:string;participants?:string[]};
 availableBattleTools?:string[];
 phaseProbe:{land:boolean;x:number;y:number}|null;
 partition:Array<{id:string;before:number;after:number}>;
}
export type PanelToViewer = {channel:typeof PANEL_CHANNEL;version:1;type:'ready'|'snapshot'|'close'} |
 {channel:typeof PANEL_CHANNEL;version:1;type:'move';dx:number;dy:number} |
 {channel:typeof PANEL_CHANNEL;version:1;type:'tab';page:PanelPage} |
 {channel:typeof PANEL_CHANNEL;version:1;type:'command';id:number;command:PanelCommand};
export type ViewerToPanel = {channel:typeof PANEL_CHANNEL;version:1;type:'state';snapshot:ViewerSnapshot} |
 {channel:typeof PANEL_CHANNEL;version:1;type:'page';page:PanelPage} |
 {channel:typeof PANEL_CHANNEL;version:1;type:'result';id:number;ok:boolean;error?:string;value?:ExportConfig['view']};
