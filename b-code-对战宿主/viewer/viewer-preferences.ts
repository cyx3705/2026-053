import {TERRAIN_DETAIL_KEYS,type ViewerSettings} from '../contracts/panel.js';
import {apiFetch} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';

const STORAGE_KEY='nomos.viewer.settings.v1';
export const PERSISTED_VIEWER_KEYS=[
 'layer','projection','globeLighting','globeAtmosphere','sunLon','frontLayer','frontGlowStyle','situationBoxStyle',
 'borders','regionTimeline','regionYear','waterOverlay','cities','heightOverlay','landscapeOverlay','economyOverlay',
 'boundaryOverlay','frontfieldOverlay','trafficOverlay','eventOverlay','combatVisible','arrows','contourDetail',
 ...TERRAIN_DETAIL_KEYS,'grid','roi','displayQuality','bendStrength','fractalIntensity','sourceStrength',
 'phaseShift','boundaryYear','boundaryScale','frontSpeed','frontFieldStrength','frontTemperature','frontTemperatureMin','frontSurgeKm',
] as const;

async function postViewerPreferences(patch:Record<string,unknown>,defaults=false){
 const response=await apiFetch('/viewer-settings'+(defaults?'?defaults=1':''),{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch),signal:AbortSignal.timeout(5000)
 });
 if(!response.ok)throw Error('保存地图设置失败');
 return response.json() as Promise<Record<string,unknown>>;
}
export async function readViewerPreferences():Promise<Record<string,unknown>>{
 let local:Record<string,unknown>={};
 try{
  const cached=JSON.parse(localStorage.getItem(STORAGE_KEY)||'{}');
  local=Object.fromEntries([...PERSISTED_VIEWER_KEYS,'cityTimeline','cityYear'].filter(key=>Object.hasOwn(cached??{},key)).map(key=>[key,cached[key]]));
 }catch{}
 try{
  const response=await apiFetch('/viewer-settings',{signal:AbortSignal.timeout(3000)});
  if(response.ok){
   const saved=await response.json();
   const missing=Object.fromEntries(Object.entries(local).filter(([key])=>!Object.hasOwn(saved,key)));
   if(Object.keys(missing).length){
    try{return await postViewerPreferences(missing,true);}catch{return {...local,...saved};}
   }
   return saved;
  }
 }catch{}
 return local;
}
export function createViewerPreferenceWriter(settings:Record<string,unknown>,readOnly:boolean,onChange:()=>void){
 let pending=Promise.resolve();
 return (patch:Partial<ViewerSettings>)=>{
  if(readOnly||!Object.keys(patch).length)return Promise.resolve();
  Object.assign(settings,patch);
  try{localStorage.setItem(STORAGE_KEY,JSON.stringify(settings));}catch{}
  onChange();
  pending=pending.catch(()=>{}).then(async()=>{await postViewerPreferences(patch);});
  return pending;
 };
}
