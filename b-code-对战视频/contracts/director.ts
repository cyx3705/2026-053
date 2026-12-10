import type {BattleCameraKeyframe,BattleChronicleEvent,BattleOrderEntry,BattleScript,BattleSituationEntry,BattleTelemetry} from './battle-script.js';
import type {Bounds,FrameConfig,Point} from '../../b-code-对战宿主/contracts/index.js';
import type {VideoRenderAPI} from '../../b-code-对战宿主/contracts/video-mode.js';

export interface DirectorAdvance {
 to:number;
 live?:boolean;
 orders?:BattleOrderEntry[];
 situations?:BattleSituationEntry[];
 chronicles?:BattleChronicleEvent[];
 camera?:BattleCameraKeyframe;
 dynamics?:{fieldStrength?:number;temperature?:number;temperatureMin?:number;surgeKm?:number};
 stopOnCityCapture?:boolean;
 untilTargets?:Array<{id?:string;point:Point;side:'red'|'blue';label?:string}>;
}
export interface CityAdvancePlan {
 city:{name:string;zhName?:string;world:Point};
 side:'red'|'blue';
 actor:string;
 point:Point;
 target:Point;
 pressure:number;
 duration:number;
 untilTarget?:boolean;
 guaranteed?:boolean;
 sectorMetres:number;
 frontDistanceKm:number;
 maxFrontDistanceKm:number;
 cityWaypoints?:Point[];
}
/** The editable script command emitted by a city pick or a director's cityAdvances entry. */
export function cityPressureOrder(plan:CityAdvancePlan){
 return {
  kind:'pressure' as const,actor:plan.actor,side:plan.side,point:plan.point,target:plan.target,
  pressure:plan.pressure,duration:plan.duration,
  ...(plan.untilTarget?{untilTarget:true}:{}),
  ...(plan.guaranteed?{guaranteed:true}:{}),
  sectorMetres:plan.sectorMetres,
  cityPush:true as const,
  ...(plan.cityWaypoints?{cityWaypoints:plan.cityWaypoints}:{}),
  caption:`向${plan.city.zhName||plan.city.name}周围施压推进`
 } satisfies Omit<BattleOrderEntry,'id'|'time'>;
}
export type CountryColorInput={country:string;color:[number,number,number];time?:number;title?:string;text?:string;freeze?:boolean};
export function countryColorChronicle(input:CountryColorInput){
 if(!input||typeof input.country!=='string'||!input.country.trim()||!Array.isArray(input.color)||input.color.length!==3||!input.color.every(Number.isFinite))
  throw Error('请提供国家及 RGB 三色值');
 return {atTime:input.time,kind:'custom' as const,badge:'改制',title:input.title||input.country+' 更易国色',text:input.text,
  side:'neutral' as const,countries:[input.country],fillColor:input.color.map(n=>Math.max(0,Math.min(255,Math.round(n)))) as [number,number,number],freeze:input.freeze};
}

export interface SharedMapFrame { geometry?:string; history?:string; field:string }
export interface DirectorController {
 saveRound():Promise<void>;
 restoreRound(config:FrameConfig):Promise<void>;
 arbitrate(command:import('./settlement.js').ArbitrationCommand):Promise<import('./settlement.js').ArbitrationState>;
 confirmFrozenStatusQuo(state:import('./settlement.js').ArbitrationState):void;
 renderSettlementPreview?(options:{config:FrameConfig;cameraBounds?:Bounds;marks?:import('./battle-script.js').BattleArbitrationMark[];omitRaster?:boolean}):Promise<BattleTelemetry>;
 switchFaction(command:any):Promise<any>;
 setAlliance(command:any):Promise<any>;
 directAnnex(command:any):Promise<any>;
 splitCountry(command:any):Promise<any>;
 setCapital(command:any):Promise<any>;
 mergeCountries(command:any):Promise<any>;
 continueAfterSettlement?(config?:FrameConfig):Promise<any>;
 countryCameraBounds(ids:string[]):Promise<Bounds|null>;
 listCountries():Promise<Array<{id:string;name:string;neighbors:string[];bounds:Bounds}>>;
 countryMarkerAnchors?(ids:string[]):Record<string,[number,number]>;
 startBattle(script:BattleScript,config:FrameConfig,opts?:{startEpochIndex?:number;skipInitialSim?:boolean;confirmedTerritories?:boolean;checkpointUrl?:string}):Promise<BattleTelemetry>;
 advance(step:DirectorAdvance,config:FrameConfig):Promise<{telemetry:BattleTelemetry;resolvedCount:number}>;
 stepTo(time:number,config:FrameConfig,live?:boolean):Promise<BattleTelemetry>;
 advanceReplay(time:number,config:FrameConfig):Promise<void>;
 renderPreview?():Promise<void>;
 rewindTo(time:number,config:FrameConfig):Promise<BattleTelemetry>;
 trimCurrentReplay?(time:number,config:FrameConfig):Promise<BattleTelemetry|null>;
 issueOrders(orders:BattleOrderEntry[],config:FrameConfig):Promise<{telemetry:BattleTelemetry;resolvedCount:number}>;
 planCityAdvance?(input:{city:string;pickedWorld?:Point;side?:'red'|'blue';duration?:number;pressure?:number;maxDistanceKm?:number;allowDistant?:boolean;guaranteed?:boolean;untilTarget?:boolean;staged?:boolean}):Promise<CityAdvancePlan>;
 planPincer?(input:{point:Point;side?:'red'|'blue';pressure?:number;duration?:number}):Promise<{side:'red'|'blue';actor:string;target:Point;pressure:number;duration:number;items:Array<{point:Point;target:Point;startOffset:number;duration:number;pressure:number}>}>;
 applyDynamics(dynamics:NonNullable<DirectorAdvance['dynamics']>):Promise<BattleTelemetry>;
 writeSituation(entry:BattleSituationEntry|BattleSituationEntry[],config?:FrameConfig):Promise<BattleTelemetry>;
 writeChronicle(entry:import('./battle-script.js').BattleChronicleEvent|import('./battle-script.js').BattleChronicleEvent[],config?:FrameConfig):Promise<BattleTelemetry>;
 setCamera(keyframe:BattleCameraKeyframe,config:FrameConfig):Promise<BattleTelemetry>;
 sharedMap(includeHistory?:boolean|'external'):SharedMapFrame;
 getTelemetry():Promise<BattleTelemetry>;
}
export interface RenderAPI extends VideoRenderAPI { loadProject(config:FrameConfig):Promise<void>; loadBattleScript?(script:BattleScript,config:FrameConfig,opts?:{startEpochIndex?:number;skipInitialSim?:boolean;confirmedTerritories?:boolean;checkpointUrl?:string}):Promise<{bounds:Bounds;participants:[string,string];duration:number}>; captureExportCheckpoint?(url:string,appliedIds?:{orders:string[];dynamics:string[]}):Promise<void>; coverFrontBounds?():Bounds|null; battle?:DirectorController }
export interface BattleGuidance {
 theaterSpanKm:{width:number;height:number};
 gridCellKm?:number;
 scaleAttenuation?:number;
 pressureSpeedMultiplier?:number;
 encirclementJudgmentKm?:number;
 maxCityAdvanceKm?:number;
 pressureRange:[number,number];
 recommendedProbePressure0to100:[number,number];
 recommendedSteadyPressure0to100:[number,number];
 recommendedBreakthroughPressure0to100:[number,number];
 defaultPushDuration:number;
 notes:string[];
}
