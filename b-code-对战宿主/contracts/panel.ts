import type {Camera,ExportConfig} from './index.js';
export const PANEL_VERSION=1;
export const PANEL_CHANNEL='nomos-control';
export type PanelPage='home'|'battleTools'|'data'|'about';
export const MAP_OVERLAY_KEYS=['heightOverlay','landscapeOverlay','economyOverlay','boundaryOverlay','frontfieldOverlay','trafficOverlay','cities','borders','waterOverlay'] as const;
export const TERRAIN_DETAIL_KEYS=['terrainFractal'] as const;
export interface ViewerSettings {
 projection:'globe'|'flat'; globeLighting:'studio'|'solar'; globeAtmosphere:boolean; globePitch:number; sunLon:number;
 borders:boolean; regionTimeline:boolean; regionYear:number; regionFill:boolean; waterOverlay:boolean; cities:boolean; combatVisible:boolean; arrows:boolean; contourDetail:boolean; grid:boolean; roi:boolean;
 heightOverlay:boolean; landscapeOverlay:boolean; economyOverlay:boolean; boundaryOverlay:boolean; frontfieldOverlay:boolean; trafficOverlay:boolean;
 displayQuality:number; bendStrength:number; fractalIntensity:number; sourceStrength:number; phaseShift:number;
 terrainFractal:boolean;
 frontSurgeKm:number; frontSpeed:number; frontFieldStrength:number; frontTemperature:number; frontTemperatureMin:number; frontLayer:'control'|'evidence'|'river'|'divide'|'city'|'mobility'|'speed'; frontGlowStyle:'1'|'2'|'3'|'4'|'5'; situationBoxStyle:'1'|'2'|'3'|'4';
}
export function viewerHistoricalSettings(saved:Record<string,unknown>):Pick<ViewerSettings,'regionTimeline'|'regionYear'>|undefined {
 const {regionYear,regionTimeline}=saved;
 const year=typeof regionYear==='number'?regionYear:undefined;
 if(year===undefined&&typeof regionTimeline!=='boolean')return;
 const historical=year!==undefined&&Number.isInteger(year)&&year>=0&&year<2000;
 return {regionTimeline:historical,regionYear:historical?year:2000};
}
export const VIEWER_ACTIONS=['reset','viewGlobe','viewEurope','alignNorth','view1','view100','view10000','frontPlay','frontDeclareWar','frontRecord','frontReset','frontFocus','frontOverview','frontLeave','frontSave','frontSaveScript'] as const;
export type ViewerAction=typeof VIEWER_ACTIONS[number];
export type SettingCommand = {[K in keyof ViewerSettings]:{kind:'setting';key:K;value:ViewerSettings[K]}&
 (K extends 'regionYear'?{playback?:boolean}:unknown)}[keyof ViewerSettings];
export type PanelCommand=SettingCommand|{kind:'action';name:ViewerAction}|{kind:'seek';time:number}|{kind:'situation';title:string;text:string;time?:number}|{kind:'import';scene:unknown}|{kind:'exportView'};
export interface ViewerSnapshot {
 cameraInteracting?:boolean;
 calendarDate?:string;
 settings:ViewerSettings; camera:Camera; text:Record<string,string>; gpu:boolean; waterOverlayAvailable:boolean; historicalRegions?:{available:boolean;minYear:number;maxYear:number}; busy:boolean;
 combat:{active:boolean;loaded:boolean;showcase?:boolean;playing:boolean;time:number;duration:number;title?:string;participants?:string[]};
 availableBattleTools?:string[];
}
export type PanelToViewer = {channel:typeof PANEL_CHANNEL;version:1;type:'ready'|'snapshot'|'close'} |
 {channel:typeof PANEL_CHANNEL;version:1;type:'move';dx:number;dy:number} |
 {channel:typeof PANEL_CHANNEL;version:1;type:'tab';page:PanelPage} |
 {channel:typeof PANEL_CHANNEL;version:1;type:'command';id:number;command:PanelCommand};
export type ViewerToPanel = {channel:typeof PANEL_CHANNEL;version:1;type:'state';snapshot:ViewerSnapshot} |
 {channel:typeof PANEL_CHANNEL;version:1;type:'page';page:PanelPage} |
 {channel:typeof PANEL_CHANNEL;version:1;type:'result';id:number;ok:boolean;error?:string;value?:ExportConfig['view']};
