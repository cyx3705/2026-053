import {drawTerrainRelief,ensureRenderSurface} from '../../../2026-052-NomosCore/b-code-图引擎/src/render-surface.js';
import {composeMapLayers} from '../../../2026-052-NomosCore/b-code-图引擎/src/map-compositor.js';
import {computeExpandedCombatGridBounds,countryCameraBounds,isCombatGridCropped,needsCombatGridExpansion,prepareBattlePocketGeography,rebuildCombatGridForBounds,unionBounds} from './combat-builder.js';
import {packFloatMembers} from '../../b-code-对战宿主/viewer/live-map-codec.js';
import {hasHistoricalProvinces,HISTORICAL_ADMIN_FIRST_YEAR} from '../../../2026-052-NomosCore/b-code-图引擎/src/historical-administration.js';
import {regionTime} from '../../../2026-052-NomosCore/b-code-图引擎/src/region-window.js';
import type { DirectorAdvance, FrameConfig, RenderAPI, StillStrip } from '../../b-code-对战宿主/contracts/index.js';
import { economyOverlaySetting, waterOverlaySetting } from '../../b-code-对战宿主/contracts/panel.js';
import type { ViewerSettings } from '../../b-code-对战宿主/contracts/panel.js';
import {drawSettlementDraftBorders,drawSettlementSequence,drawTransitionSequence,settlementWarFade} from './settlement-sequence.js';
import { buildWarBorderMap,settlementFrame} from './settlement-map.js';
import { COMBAT_ADMIN_BORDER_COLORS } from './combat-colors.js';
import {settlementAt} from './arbitration.js';
import type { BattleArbitrationMark, BattleCameraKeyframe, BattleOrderEntry, BattleScript, BattleTelemetry } from '../contracts/battle-script.js';
import { settlementEnd, settlementSubject } from '../contracts/settlement.js';
import { BATTLE_TERRAIN_LAYERS, hasModelEventText, resolveTimelineClock, scriptFactions } from '../contracts/battle-script.js';
import { terminatorSunLon } from '../contracts/terminator.js';
import {
  battleTelemetryCamera,
  buildCoalitionPalette,
  buildControlRegionEntries,
  buildSceneFromBattleScript,
  collectBattleTelemetry,
  controlRegionsInGrid,
  DeterministicCameraTracker,
  drawDiagnosticOverlay,
  expandOrderItems,
  listCountryDirectory,
  loadStaticBattleAssets,
  prepareSceneEpochPlans,
  resolveCountryAnchorInAssets,
  syncDynamicCapitals,
  type TransitionVisualPolys,
} from './battle-compiler-runtime.js';
import { INTRO_DURATION, OUTRO_DURATION, fitBoundsCamera, followCamera, sceneDomainBounds, computeIntroCamera, computeIntroGlobePose, computeOutroCamera, computeIntroVisuals, drawIntroHUD, pointInSceneDomain, type IntroGlobePose } from './record-intro.js';
import { formatBattleClockDate, frontlineDaysPerSecond } from './hud-clock.js';
import {createSettledHud,hudGroundScale} from '../../../2026-052-NomosCore/b-code-图引擎/src/map-hud.js';
import { planCityAdvancePressure, planSinglePointPincer, resolveTargetCity } from './battle-orders.js';
import { EventCameraTimeline } from './event-camera.js';
import { declarationOutline } from './declaration-camera.js';
import { approachBattleSubject, battlefieldTransitionMargin, fitBattleCoverage, keepBattleCoverage, resolveOpeningBounds, situationCameraWeight } from './battle-camera.js';
import { NomosMapFractalView } from '../../../2026-052-NomosCore/b-code-图引擎/src/fractal.js';
import {apiFetch} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';
import {params as queryParams} from '../../../2026-052-NomosCore/b-code-图引擎/src/dom.js';
import {cropGlobeFrame, GlobeCamera, mercatorToLonLat, SolarGaze, RAD} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import { battleFrontCoveragePoints, battleSituationCoveragePoints, buildFrontlineSurfaceContext, captureEventPoses, collectWorldCities, disposeEventSurface, resolveSituationBoxStyle, restoreEventPoses } from './situation-hud.js';
import { computeChronicleCountryOverrides, computeCountryColorPalette, drawBattleMapEvents, disposeMarkerLabelSurface } from './map-markers.js';
import type { Bounds, Camera, Drive, GridModel, MapState, ScenarioSituation } from '../contracts/battle-types.js';
import type { EpochPlan, FrontlineExportCheckpoint } from './frontline.js';
import { packExportCheckpoint, unpackExportCheckpoint } from './export-checkpoint.js';

type TimelineStepEvent = {time:number;seq:number}&(
  {kind:'dyn';dyn:BattleScript['dynamicsChanges'][number]}|{kind:'order';order:BattleOrderEntry}
);
type SavedEpochGrid=import('./frontline.js').EpochGrid;
interface RecordCheckpoint {
  grid?:SavedEpochGrid;
  initialGrid?:GridModel;
  frontline:FrontlineExportCheckpoint;
  appliedIdx:number;
  appliedOrderIds?:string[];
  appliedDynIds?:string[];
  tracker:Pick<DeterministicCameraTracker,'current'|'target'|'vel'|'lastTime'|'initialized'>;
  camera:Camera;
  gaze:ReturnType<SolarGaze['capture']>;
  firstSceneTime:number|null;
  manualCamera?:BattleCameraKeyframe|null;
  eventPoses?:ReturnType<typeof captureEventPoses>;
}

const DEFAULT_EUROPE_BOUNDS: [number, number, number, number] = [
  -3757032.814272983, 2504688.542848654, 6261721.357121639, 12523442.714243278,
];

const LAYER_VALUES: readonly string[] = ['background', 'height', 'landscape', 'economy', 'boundary', 'frontfield'];
const EMPTY_ALIASES: Record<string, string> = {};

export interface RecordBridgeDeps {
  arbitration:import('./arbitration.js').Arbitration;
  renderMode: boolean;
  camera: Camera;
  state: MapState;
  globe: GlobeCamera;
  frontline: any;
  cities: any;
  combatLayer: any;
  arrows: any;
  getRecordLines: () => any;
  datasetsReady: Promise<unknown>;
  sharedMapReady: Promise<unknown>;
  getGpu: () => any;
  getGpuFailure: () => string | null;
  getGisBounds: () => [number, number, number, number] | null;
  isDisposed: () => boolean;
  isGlobeActive: () => boolean;
  getElement: (id: string) => any;
  resizeBuffers: () => void;
  draw: () => void;
  clearRenderTimer: () => void;
  disposeLoop: () => void;
  regionControl: () => any;
  regionPalette: () => any;
  combatRegionCodes: (participants: string[]) => (string | undefined)[];
  buildScene?: typeof buildSceneFromBattleScript;
}

/**
 * Creates the offline video recording compositor, async simulation waiter, and `window.nomosRender` bridge.
 */
export function createRecordBridge(deps: RecordBridgeDeps) {
  const { camera, state, globe, frontline, cities, combatLayer, arrows, renderMode } = deps;
  const recGlobe = new GlobeCamera();
  const recordGaze = new SolarGaze();
  const batchRender=renderMode&&new URLSearchParams(location.search).has('batch');
  const getBatchFront=()=>batchRender&&deps.getGpu()&&frontline.gpu;
  const frameTimings = { assetWaitMs: 0, simWaitMs: 0, composeMs: 0 };
  let firstSceneTime: number | null = null;
  function gazeSceneTime(time: number) {
    firstSceneTime ??= time;
    return INTRO_DURATION + time - firstSceneTime;
  }
  let exportHud: OffscreenCanvas | undefined;
  const settledHud=document.createElement('canvas'),paintSettledHud=createSettledHud(settledHud);
  let exportLoaded = false;
  const eventCamera=new EventCameraTimeline((id,time)=>{
    const clock=frontline.scene?frontline.clockAt(time):undefined;
    const scene=frontline.epochPlans?.[clock?.epochIndex??0]?.scene??frontline.scene;
    return declarationOutline(combatLayer.data,id,clock?.cumulativeBorders,scene?.political.countries);
  });
  let compiledPlan: {
    script: BattleScript;
    events: TimelineStepEvent[];
    appliedIdx: number;
    appliedOrderIds?: Set<string>;
    appliedDynIds?: Set<string>;
    tracker: DeterministicCameraTracker;
    manualCamera: BattleCameraKeyframe | null;
    openingBounds: Bounds | null;
  } | null = null;
  let lastRefreshedGpu: { cam: Camera; key: string; pitch: number } | null = null;
  let exportBaseCamera: Camera | null = null;
  let outroStartCam: { scene: any; endTime: number; width: number; height: number; cam: Camera } | null = null;
  let compiledTransitionPolys: Record<string, [number, number][][][]> = {};
  let compiledTransitionDetails: Record<string, TransitionVisualPolys> = {};
  let lastFrameCfg: FrameConfig | null = null;
  let restoreRound:((config:FrameConfig)=>Promise<void>)|undefined;
  let openingSun: { bounds: Bounds; lon: number } | null = null;

  /** Opening scene decides the terminator once: a settlement scene swap must not
      move the sun mid-film, and two exports of one script must match exactly. */
  function openingSunLon(): number | null {
    const first = frontline.epochPlans?.[0]?.scene ?? frontline.scene;
    const bounds = first ? sceneDomainBounds(first, first.bounds ?? null, state.projection === 'globe') : null;
    if (!bounds) return null;
    if (openingSun && openingSun.bounds.every((value, index) => value === bounds[index])) return openingSun.lon;
    openingSun = { bounds: [...bounds] as Bounds, lon: terminatorSunLon(bounds) };
    return openingSun.lon;
  }


  async function syncExportEpochPlans(startEpochIndex = 0,savedGrid?:SavedEpochGrid) {
    if (!frontline.scene || !frontline.modelData) return;
    const baseModel = frontline.epochPlans[0]?.model ?? frontline.modelData;
    const firstScene=frontline.epochPlans[0]?.scene??frontline.scene;
    const baseScene = { ...frontline.scene, bounds:firstScene.bounds,borderBounds:firstScene.borderBounds,
      political:firstScene.political,controlStyle:firstScene.controlStyle,factions:frontline.initialFactions,participants:firstScene.participants };
    const { plans, transitionPolys, transitionDetails } = await prepareSceneEpochPlans(combatLayer.data, cities.data?.cities || [], baseScene, baseModel, undefined, { previous:frontline.epochPlans,startEpochIndex,savedGrid });
    compiledTransitionPolys = transitionPolys;
    compiledTransitionDetails = transitionDetails;
    frontline.setEpochPlans(plans);
    const active = frontline.activeFactions();
    state.combatPair = [active.red[0] || active.blue[0] || 'Austria', active.blue[0] || active.red[0] || 'Austria'];
    state.combatCountries = [...active.red, ...active.blue];
    state.combatBounds = frontline.scene.bounds;
  }

  async function waitUntil(test: () => boolean, stage: string, worker?: Worker, timeoutMs = 60000) {
    const deadline = performance.now() + timeoutMs;
    while (!test()) {
      const gpu = deps.getGpu();
      if (deps.isDisposed()) throw Error('Renderer disposed');
      if (gpu?.error) throw Error(gpu.error);
      if (frontline.error) throw Error(frontline.error);
      if (performance.now() > deadline) throw Error('Timed out waiting for ' + stage);
      if (worker) {
        await new Promise<void>(resolve => {
          const wake = () => {
            clearTimeout(timer);
            worker.removeEventListener('message', wake);
            worker.removeEventListener('error', wake);
            resolve();
          };
          const timer = setTimeout(wake, 100);
          worker.addEventListener('message', wake);
          worker.addEventListener('error', wake);
        });
      } else if (renderMode && frontline.gpu) await new Promise<void>(r => setTimeout(r, 1));
      else await new Promise<void>(r => requestAnimationFrame(() => r()));
    }
  }

  function countryAnchor(id: string) {
    return resolveCountryAnchorInAssets(combatLayer.data, cities.data?.cities || [], id);
  }

  function situationLayout(view: MapState) {
    const opening = !view.combatActive ? compiledPlan?.openingBounds : null;
    const allEvents = frontline.getUnifiedEvents
      ? frontline.getUnifiedEvents({
          aliases: combatLayer.data?.aliases || EMPTY_ALIASES,
          anchorForCountry: countryAnchor,
        })
      : frontline.situations;
    return {
      allSituations: allEvents,
      fallbackBounds: opening || frontline.getFrontCameraBounds?.() || frontline.getFrontBounds?.() || frontline.scene?.bounds,
      frontline: buildFrontlineSurfaceContext(frontline, !!view.combatActive),
      orders: compiledPlan?.script.orders || frontline.scene?.scenario?.scriptOrders,
      commands: frontline.scene?.scenario?.commands,
      sceneBounds: opening || frontline.scene?.bounds,
      sceneBoundsAt: compiledPlan ? (time: number): Bounds | undefined => {
        const clock = frontline.clockAt(time);
        if (!clock.activeFactions.red.length || !clock.activeFactions.blue.length) {
          return compiledPlan?.openingBounds ?? frontline.epochPlans[0]?.situationBounds;
        }
        return frontline.epochPlans[clock.epochIndex]?.situationBounds;
      } : undefined,
      worldCities: (() => {
        const base = collectWorldCities(cities, frontline.scene);
        if (!view.cities) return undefined;
        const minorPool = [
          ...(Array.isArray(cities.minorData) ? cities.minorData : []),
          ...(directorMinorCache?.cities ?? []),
        ];
        if (!minorPool.length || !allEvents.length) return base;
        const extra = [...base];
        const seen = new Set(base.map(c => `${Math.round(c.x / 500)}:${Math.round(c.y / 500)}:${c.name || ''}`));
        for (const ev of allEvents) {
          if (!ev?.point) continue;
          for (const c of minorPool) {
            if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) continue;
            if (Math.hypot(c.x - ev.point[0], c.y - ev.point[1]) > 80000) continue;
            const k = `${Math.round(c.x / 500)}:${Math.round(c.y / 500)}:${String(c.name || '')}`;
            if (seen.has(k)) continue;
            seen.add(k);
            extra.push({ x: c.x, y: c.y, ...(c.name ? { name: String(c.name) } : {}), minor: true });
          }
        }
        return extra;
      })(),
      boxStyle: resolveSituationBoxStyle(view),
    };
  }

  function composeUnifiedEvents(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null,
    cam: Camera, view: MapState,
    displayTime: number, frontlineTime: number, introTime: number,
    chronicleEvents: ReturnType<typeof frontline.getChronicleEvents>,
    peace: ReturnType<typeof settlementAt>,
  ) {
    const showDiplomatic = !view.hideEventBar && introTime >= INTRO_DURATION - 1e-4;
    drawBattleMapEvents(ctx, cam, view, frontlineTime, frontline, {
      aliases: combatLayer.data?.aliases || EMPTY_ALIASES,
      anchorForCountry: countryAnchor,
      includeFront: !peace,
      includeDiplomatic: showDiplomatic,
      markerPlayback: showDiplomatic ? eventCamera.markerPlaybackAt(chronicleEvents, displayTime) : undefined,
      layout: () => situationLayout(view),
      displayTime,
      introTime,
      introDuration: INTRO_DURATION,
    });
  }

  function cameraViewportBounds(cam: Camera, w: number, h: number): Bounds {
    const halfW = Math.max(50000, cam.scale * w * 0.5);
    const halfH = Math.max(50000, cam.scale * h * 0.5);
    return [cam.x - halfW, cam.y - halfH, cam.x + halfW, cam.y + halfH];
  }

  function syncPeacetimeBounds(camBounds: Bounds) {
    if (!frontline.scene?.peacetime) return;
    frontline.scene.bounds = camBounds;
    frontline.scene.borderBounds = camBounds;
    if (frontline.modelData) frontline.modelData.bounds = camBounds;
    for (const ep of frontline.epochPlans as EpochPlan[]) {
      if (ep.scene?.peacetime) {
        ep.scene.bounds = camBounds;
        ep.scene.borderBounds = camBounds;
        if (ep.model) ep.model.bounds = camBounds;
        ep.situationBounds = camBounds;
      }
    }
    state.combatBounds = camBounds;
  }

  function overviewCoverageBounds(globe: boolean): Bounds {
    const sb = sceneDomainBounds(frontline.scene, frontline.scene.bounds, globe) ?? frontline.scene.bounds;
    const fb = frontline.getFrontBounds?.();
    if (!fb) return sb;
    return [
      Math.min(sb[0], fb[0]),
      Math.min(sb[1], fb[1]),
      Math.max(sb[2], fb[2]),
      Math.max(sb[3], fb[3]),
    ];
  }

  function scriptedCoverage(time: number, c: FrameConfig) {
    if (!compiledPlan || settlementAt(frontline, time) || frontline.scene?.showcase) return;
    const { activeFactions } = frontline.clockAt(time);
    const combatActive = !!(activeFactions.red.length && activeFactions.blue.length);
    const activeKf = compiledPlan.tracker.activeKeyframeAt(time);
    if (activeKf?.mode === 'focus' && activeKf.center) return;
    if (!combatActive && activeKf?.mode === 'overview') return;
    const view = { width: c.width, height: c.height, globe: deps.isGlobeActive() };
    const front = buildFrontlineSurfaceContext(frontline, combatActive);
    const points = battleFrontCoveragePoints(front);
    if (activeKf?.mode === 'overview') {
      const [west, south, east, north] = overviewCoverageBounds(view.globe);
      points.push([west, south], [west, north], [east, south], [east, north]);
    }
    const opening = !combatActive ? compiledPlan.openingBounds : null;
    if (opening) {
      const [west, south, east, north] = opening;
      points.push([west, south], [west, north], [east, south], [east, north]);
    }
    const planned = points.slice();
    if (!state.hideSituationHud) {
      const layout = situationLayout({ ...state, combatActive });
      const anchor = fitBattleCoverage(points, view) ??
        followCamera(sceneDomainBounds(frontline.scene, frontline.scene.bounds, view.globe)!, layout.fallbackBounds, c.width, c.height);
      for (const situation of frontline.situations as ScenarioSituation[]) {
        const weight = situationCameraWeight(time, situation);
        const leadWeight = situationCameraWeight(time, situation, 1.5);
        if (leadWeight <= 0 || !hasModelEventText(situation)) continue;
        const subject = battleSituationCoveragePoints(situation, layout);
        planned.push(...subject.map(point => approachBattleSubject(point, anchor, leadWeight, view.globe)));
        if (weight > 0) points.push(...subject.map(point => approachBattleSubject(point, anchor, weight, view.globe)));
      }
    }
    const fit = fitBattleCoverage(planned, view) ?? fitBattleCoverage(points, view);
    if (fit) {
      // The replacement solver grid can reveal more of the front as it takes effect.
      let margin = 0;
      for (const { transition } of frontline.epochPlans as EpochPlan[]) {
        if (transition) margin = Math.max(margin, battlefieldTransitionMargin(time, transition));
      }
      return { fit: { ...fit, scale: fit.scale * (1 + margin) }, points, view };
    }
  }

  function composeRecordFrame(
    rctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    rcam: { x: number; y: number; scale: number },
    rw: number,
    rh: number,
    introTime: number,
    videoTime: number,
    restoreViewport: boolean,
    opts?: { telemetry?: BattleTelemetry; introPose?: IntroGlobePose; outroTime?: number; stillStrip?: StillStrip; showCityAttackArrows?: boolean }
  ) {
    const composeStarted = performance.now();
    const outroT = opts?.outroTime;
    const isOutro = outroT !== undefined;
    const displayTime = isOutro ? videoTime + outroT : videoTime;
    const gpu = deps.getGpu();
    const useGlobe = state.dataset === 'europe' && !!gpu && state.projection === 'globe';
    const chronicleEvents=frontline.getChronicleEvents(combatLayer.data?.aliases||EMPTY_ALIASES);
    const introPeacetime = Boolean(
      frontline.scene?.peacetime ||
      (frontline.scene && !frontline.initialFactions?.red?.length && !frontline.initialFactions?.blue?.length)
    );
    if(!isOutro&&restoreViewport&&introTime>=INTRO_DURATION&&!state.hideEventBar){
      rcam=eventCamera.poseAt(chronicleEvents,videoTime,rcam,{width:rw,height:rh,globe:useGlobe});
    }
    if (useGlobe) {
      if (opts?.introPose) {
        recGlobe.stopMotion();
        recGlobe.lon = opts.introPose.lon;
        recGlobe.lat = opts.introPose.lat;
        recGlobe.scale = opts.introPose.scale;
        recGlobe.pitch = opts.introPose.pitch;
        recGlobe.bearing = opts.introPose.bearing;
      } else if (introTime < INTRO_DURATION) {
        const eb = deps.getGisBounds() || DEFAULT_EUROPE_BOUNDS;
        const sb = sceneDomainBounds(frontline.scene,frontline.scene?.bounds||[-5e5,5e6,5e5,6e6],true)!;
        const fb = frontline.getFrontCameraBounds?.() || frontline.getFrontBounds() || sb;
        const pose = computeIntroGlobePose(introTime, eb, sb, fb, rw, rh, rcam, introPeacetime, compiledPlan?.openingBounds);
        recGlobe.stopMotion();
        recGlobe.lon = pose.lon;
        recGlobe.lat = pose.lat;
        recGlobe.scale = pose.scale;
        recGlobe.pitch = pose.pitch;
        recGlobe.bearing = pose.bearing;
      } else {
        recGlobe.stopMotion();
        recGlobe.syncFromMercator(rcam);
        recGlobe.pitch = 0;
        recGlobe.bearing = 0;
      }
    }
    const strip = opts?.stillStrip;
    const fullFrame = useGlobe ? recGlobe.frame(strip?.fullWidth ?? rw, rh, state.globeLighting, state.sunLon) : null;
    if (introTime < INTRO_DURATION) firstSceneTime = null;
    if (fullFrame) recordGaze.update(fullFrame, introTime < INTRO_DURATION ? introTime : gazeSceneTime(displayTime));
    else recordGaze.reset();
    const gFrame = fullFrame && strip ? cropGlobeFrame(fullFrame, strip.x, rw) : fullFrame;
    const smooth01 = (v: number) => { const t = Math.max(0, Math.min(1, v)); return t * t * (3 - 2 * t); };
    const clock = frontline.scene ? frontline.clockAt(videoTime) : null;
    const oneEmpty = Boolean(clock && !clock.activeTransition && (!clock.activeFactions.red.length || !clock.activeFactions.blue.length));
    const activeFactions = frontline.scene ? (clock?.activeFactions ?? frontline.activeFactions()) : null;
    const isCombatNow = Boolean(
      !frontline.scene?.showcase &&
      !frontline.scene?.peacetime &&
      !oneEmpty &&
      activeFactions?.red?.length &&
      activeFactions?.blue?.length
    );
    const vis = computeIntroVisuals(introTime, introTime < INTRO_DURATION ? introPeacetime : Boolean(frontline.scene?.peacetime));
    const peace=(state.combatActive||isCombatNow||Boolean(frontline.scene?.settlement))?settlementAt(frontline,videoTime):undefined;
    const noWarFill = oneEmpty && !peace;
    const activeTr = !peace && !frontline.scene?.preview ? clock?.activeTransition ?? null : null;
    const warBorderMap = clock && Object.keys(clock.cumulativeBorders).length ? buildWarBorderMap(clock.cumulativeBorders, combatLayer.data?.borders) : undefined;
    const trCountries = noWarFill ? undefined : activeFactions ? [...activeFactions.red, ...activeFactions.blue] : state.combatCountries;
    const peaceElapsed = peace ? Math.max(0, videoTime - peace.time) : 0;
    const ratify = peace?.sequence?.ratify ?? 4.2;
    const outroFade = isOutro ? Math.max(0, 1 - smooth01(outroT / 0.8)) : 1;
    const warFade = settlementWarFade(peace, videoTime) * (peace && isOutro ? outroFade : 1);
    const countryOverrides: Record<string, { rgb?: [number, number, number]; mix?: number; alphaScale?: number; alpha?: number }> = {};
    const chOverrides = computeChronicleCountryOverrides(videoTime, chronicleEvents);
    for (const [cid, ov] of Object.entries(chOverrides)) countryOverrides[cid] = ov;
    const introPair = trCountries?.length ? trCountries : frontline.scene?.participants;
    if (introTime < INTRO_DURATION && !introPeacetime && vis.combatAlpha < 0.995 && introPair?.length) {
      const normalAlpha = 1 - vis.combatAlpha;
      for (const id of introPair) countryOverrides[id] = { alphaScale: normalAlpha };
    }
    const baseState = {
      ...state,
      projection: useGlobe ? 'globe' : 'flat',
      globe: recGlobe,
      globeFrame: gFrame,
      stillFieldView: strip && fullFrame ? {frame: fullFrame, x: strip.x} : undefined,
      globePitch: Math.round(recGlobe.pitch * RAD),
      width: rw,
      height: rh,
      fractalDpr: 1,
      cityScale: (strip?.fullWidth ?? rw) / 1600,
      deterministicFields: renderMode,
      warBorderMap,
      combatCountries: trCountries,
      combatActive: isCombatNow,
      regionPalette: (() => {
        const cc = computeCountryColorPalette(countryOverrides);
        const bp = buildCoalitionPalette(combatLayer.data, isCombatNow && !noWarFill ? activeFactions : null,
          isCombatNow && !noWarFill ? frontline.scene?.controlStyle?.colors : undefined,
          hasHistoricalProvinces(combatLayer.historicalYear) ? frontline.scene?.political.countries : undefined);
        const merged = cc ? { ...bp, countryColors: cc } : bp;
        return noWarFill ? { ...merged, participants: undefined, colors: undefined, sides: undefined, sameFactionBorders: undefined } : merged;
      })(),
      regionControl: noWarFill ? undefined : deps.regionControl(),
      ...(noWarFill ? { combatActive: false, ...(warBorderMap ? { settled: true, settlementMap: warBorderMap } : {}) } : {}),
      ...(Object.keys(countryOverrides).length ? { countryOverrides } : {}),
    };
    const recState = settlementFrame(baseState,peace,combatLayer.data?.borders,frontline.scene?.preview?undefined:videoTime);
    const gpuCanvas = deps.getElement('gpuMap') as HTMLCanvasElement;
    const lineFields=deps.getRecordLines();
    const lineCanvas=lineFields.canvas;
    const aspect = rw / Math.max(1, rh);
    const lvw = Math.min(lineCanvas.width, Math.floor(lineCanvas.height * aspect));
    const lvh = Math.max(2, Math.round(lvw / aspect));
    const drawLines = state.dataset === 'europe' && lvw > 0;
    const paintAdmin = drawLines && recState.combatVisible && !!combatLayer.countryGPU &&
      regionTime(recState).year >= HISTORICAL_ADMIN_FIRST_YEAR && 'gl' in lineFields;
    let preparedLineState: MapState | undefined;
    const prepareRecordLines = (lineState: MapState) => {
      if (preparedLineState === lineState) return;
      lineFields.draw(rcam, { ...lineState, regionBorderOverlay: paintAdmin }, [lvw, lvh]);
      preparedLineState = lineState;
    };
    const drawRecordLines = (lineState = recState, alpha = 1) => {
      if (!drawLines || alpha <= 0.004) return;
      prepareRecordLines(lineState);
      rctx.save();
      rctx.globalAlpha = alpha;
      rctx.drawImage(lineCanvas, 0, lineCanvas.height - lvh, lvw, lvh, 0, 0, rw, rh);
      rctx.restore();
    };
    const warLineState = peace && baseState.regionPalette?.colors
      ? (() => {
          const surrenderId = settlementSubject(peace);
          const surrenderIsBlue = activeFactions ? activeFactions.blue.includes(surrenderId) : surrenderId === peace.pair[1];
          const k = smooth01(peaceElapsed / Math.max(0.8, ratify * 0.65));
          const baseAdmin = baseState.regionPalette.adminColors ?? COMBAT_ADMIN_BORDER_COLORS;
          return {
            ...baseState,
            combatVisible: true,
            combatPair: peace.pair,
            regionPalette: {
              ...baseState.regionPalette,
              colors: baseState.regionPalette.colors.map((c: number[], i: number) => {
                const sOff = surrenderIsBlue ? 3 : 0;
                if (i < sOff || i >= sOff + 3) return c;
                const target = surrenderIsBlue ? [110, 140, 188] : [188, 120, 120];
                return [c[0] + (target[0] - c[0]) * k, c[1] + (target[1] - c[1]) * k, c[2] + (target[2] - c[2]) * k];
              }),
              adminColors: baseAdmin.map((c: number[], s: number) => {
                if ((s === 1) !== surrenderIsBlue) return c;
                const target = surrenderIsBlue ? [44, 56, 75] : [75, 48, 48];
                return [c[0] + (target[0] - c[0]) * k, c[1] + (target[1] - c[1]) * k, c[2] + (target[2] - c[2]) * k];
              }) as [number[], number[]],
            },
          };
        })()
      : { ...baseState, combatVisible: true, ...(peace ? { combatPair: peace.pair } : {}) };
    composeMapLayers({
      terrain() {
        if (state.dataset !== 'europe' || !gpu || gpuCanvas.width <= 0 || gpuCanvas.height <= 0) return;
        const vw = Math.min(gpuCanvas.width, Math.floor(gpuCanvas.height * aspect));
        const vh = Math.max(2, Math.round(vw / aspect));
        gpu.draw(rcam, recState, false, [vw, vh]);
        rctx.drawImage(gpuCanvas, 0, gpuCanvas.height - vh, vw, vh, 0, 0, rw, rh);
      },
      territories() {
        if (paintAdmin) prepareRecordLines(recState);
        combatLayer.drawView(rctx, rcam, rw, rh, state.combatBounds, { ...recState,
          regionBorderOverlay: paintAdmin, regionReferenceFrame: paintAdmin ? lineFields.referenceFrame : undefined });
      },
      overlay() {
        const combatLayerAlpha = frontline.scene?.preview ? 0.28 : vis.combatAlpha * warFade;
        if (!noWarFill && (recState.combatActive || (peace && warFade > 0.005)) && combatLayerAlpha > 0.005) {
          rctx.save();
          rctx.globalAlpha = combatLayerAlpha;
          frontline.drawControlView(rctx, rcam, rw, rh, gFrame, { ...recState, combatActive: true });
          rctx.restore();
        }
      },
      territoryEffects() {
        if (peace && !frontline.scene?.preview) drawSettlementSequence(rctx,rcam,recState,peace,videoTime);
        else if (activeTr) drawTransitionSequence(rctx,rcam,recState,activeTr,videoTime,compiledTransitionPolys[activeTr.id],compiledTransitionDetails[activeTr.id]);
      },
      relief() {
        if (state.dataset === 'europe' && gpu?.hasReliefOverlay && gpu.reliefCanvas) drawTerrainRelief(rctx, gpu.reliefCanvas, rw, rh);
      },
      lines() {
        if (introTime < INTRO_DURATION && vis.combatAlpha < 0.99) {
          drawRecordLines(vis.combatAlpha > 0.005 ? recState : { ...recState, regionControl: undefined });
        } else if (peace && !frontline.scene?.preview && warFade >= 0.995) {
          drawRecordLines(warLineState);
        } else if (peace && !frontline.scene?.preview && warFade > 0.005) {
          drawRecordLines(warLineState, warFade);
          drawRecordLines(recState, 1 - warFade);
        } else {
          drawRecordLines(recState);
        }
      },
      referenceBorders() {
        const neutral = paintAdmin && combatLayer.countryGPU?.referenceOverlay;
        if (neutral) rctx.drawImage(neutral,0,0,rw,rh);
      },
      borders() {
        if (!paintAdmin) return;
        const national = combatLayer.countryGPU?.borderOverlay;
        if (national) rctx.drawImage(national,0,0,rw,rh);
      },
      cities() {
        syncDynamicCapitals(cities, frontline, combatLayer.data, videoTime);
        if (state.cities && cities.data && vis.warringCitiesAlpha > 0.005) {
          cities.draw(
            rctx,
            rcam,
            recState,
            vis.otherCitiesAlpha >= .995
              ? undefined
              : introPeacetime
               ? { group: () => 0, opacity: [vis.otherCitiesAlpha, vis.otherCitiesAlpha] }
               : { domain:frontline.scene?.political?.domain,
                   group:(city:any)=>!city.global&&pointInSceneDomain(city.x,city.y,frontline.scene)?0:1,
                   opacity:[vis.warringCitiesAlpha,vis.otherCitiesAlpha] }
          );
        }
      },
      annotations() {
        if (peace && frontline.scene?.preview) drawSettlementDraftBorders(rctx, rcam, recState, peace);
        if (!peace && (recState.arrows || opts?.showCityAttackArrows))
          arrows?.draw(rctx, rcam, recState, frontline.getSimTime(videoTime), false, recState.arrows || opts?.showCityAttackArrows);
      },
      events() {
        if (!isOutro) composeUnifiedEvents(rctx, rcam, recState, displayTime, videoTime, introTime, chronicleEvents, peace);
      },
    });
    if (restoreViewport) deps.draw();
    const groundScale = hudGroundScale(rcam.scale, gFrame?.lat);
    const rawIntroTitle = frontline.scene?.title || '';
    const introSubtitle = introPeacetime && rawIntroTitle === '战前态势' ? '' : rawIntroTitle;
    if (!(state as any).hideCornerHud) {
      const clockLabel = formatBattleClockDate(
        recState.regionYear ?? state.regionYear,
        videoTime,
        frontlineDaysPerSecond(frontline),
        recState.calendarDate ?? state.calendarDate
      );
      if (introTime >= INTRO_DURATION) {
        paintSettledHud(rw,rh,rcam,videoTime,groundScale,clockLabel);
        rctx.drawImage(settledHud,0,0);
      } else if (renderMode) {
        if (!exportHud || exportHud.width !== rw || exportHud.height !== rh) exportHud=new OffscreenCanvas(rw,rh);
        const hud=exportHud.getContext('2d')!;
        hud.clearRect(0,0,rw,rh);
        drawIntroHUD(hud,rcam,rw,rh,introTime,videoTime,introSubtitle,groundScale,clockLabel);
        rctx.drawImage(exportHud,0,0);
      } else {
        drawIntroHUD(rctx,rcam,rw,rh,introTime,videoTime,introSubtitle,groundScale,clockLabel);
      }
    }
    if (opts?.telemetry) drawDiagnosticOverlay(rctx, opts.telemetry);
    frameTimings.composeMs += performance.now() - composeStarted;
  }

  function applyFrame(c: FrameConfig) {
    lastFrameCfg = c;
    const gpu = deps.getGpu();
    state.width = c.width;
    state.height = c.height;
    state.displayQuality = c.displayQuality ?? state.displayQuality;
    state.hideFrontBanner = !!c.introHud;
    if (c.projection === 'flat' || c.projection === 'globe') state.projection = gpu ? c.projection : 'flat';
    else if (!gpu) state.projection = 'flat';
    if (c.globeLighting === 'studio' || c.globeLighting === 'solar') state.globeLighting = c.globeLighting;
    if (c.globeAtmosphere !== undefined) state.globeAtmosphere = c.globeAtmosphere;
    if (c.sunLonFromScene) {
      const sceneLon = openingSunLon();
      if (sceneLon !== null) state.sunLon = sceneLon;
    } else if (c.sunLon !== undefined) state.sunLon = c.sunLon;
    if (c.showArrows !== undefined) state.arrows = c.showArrows;
    if (c.camera) Object.assign(camera, c.camera);
    if (c.contourDetail !== undefined) state.contourDetail = c.contourDetail;
    if (c.terrainFractal !== undefined) state.terrainFractal = c.terrainFractal;
    if (c.phaseShift !== undefined) state.phaseShift = c.phaseShift;
    if (c.bendScale !== undefined) state.bendScale = c.bendScale;
    if (c.crossSamples !== undefined) state.crossSamples = c.crossSamples;
    if (c.layer === 'coast' || c.layer === 'economy' || c.layer === 'boundary') state.layer = 'background';
    else if (c.layer && LAYER_VALUES.includes(c.layer)) state.layer = c.layer as ViewerSettings['layer'];
    if (c.frontLayer && (['control', 'evidence', 'river', 'divide', 'city', 'mobility', 'speed'] as const).includes(c.frontLayer as any)) {
      frontline.layer = c.frontLayer as ViewerSettings['frontLayer'];
    }
    state.bendStrength = c.range ?? state.bendStrength;
    state.fractalIntensity = c.intensity ?? state.fractalIntensity;
    state.sourceStrength = c.sourceStrength ?? state.sourceStrength;
    for (const key of ['borders', 'cities'] as const) {
      if (c.layers?.[key] !== undefined) state[key] = c.layers[key];
    }
    state.heightOverlay = c.layers?.heightOverlay ?? BATTLE_TERRAIN_LAYERS.heightOverlay;
    state.landscapeOverlay = c.layers?.landscapeOverlay ?? BATTLE_TERRAIN_LAYERS.landscapeOverlay;
    state.waterOverlay = waterOverlaySetting(c.layer, c.layers) ?? state.waterOverlay;
    state.economyOverlay = economyOverlaySetting(c.layer, c.layers) ?? state.economyOverlay;
    state.boundaryOverlay = c.layers?.boundaryOverlay ?? (c.layer === 'boundary' || !!state.boundaryOverlay);
    state.frontfieldOverlay = c.layers?.frontfieldOverlay ?? (c.layer === 'frontfield' || !!state.frontfieldOverlay);
    state.trafficOverlay = c.layers?.trafficOverlay ?? state.trafficOverlay;
    state.boundaryYear = c.boundaryYear ?? state.boundaryYear;
    state.boundaryScale = c.boundaryScale ?? state.boundaryScale;
    const metaHist = typeof compiledPlan?.script.meta.historicalYear === 'number' && Number.isFinite(compiledPlan.script.meta.historicalYear)
      ? Math.round(compiledPlan.script.meta.historicalYear) : null;
    if (metaHist !== null && metaHist < 2000) {
      state.regionTimeline = true;
      state.regionYear = metaHist;
    } else {
      if (c.regionTimeline !== undefined) state.regionTimeline = c.regionTimeline;
      if (typeof c.regionYear === 'number' && Number.isFinite(c.regionYear)) state.regionYear = Math.round(c.regionYear);
    }
    if (c.regionFill !== undefined) state.regionFill = c.regionFill;
    state.cityTimeline = c.cityTimeline === true;
    state.cityYear = typeof c.cityYear === 'number' && Number.isFinite(c.cityYear) ? Math.round(c.cityYear) : 2000;
    if (state.regionTimeline && Math.round(state.regionYear ?? 2000) < 2000) {
      if (!state.cityTimeline || Math.round(state.cityYear ?? 2000) >= 2000) {
        state.cityTimeline = true;
        state.cityYear = Math.round(state.regionYear);
      }
    }
    (state as any).highlightCountry = c.highlightCountry;
    (state as any).highlightColor = c.highlightColor;
    (state as any).soloHighlight = !!c.soloHighlight;
    (state as any).hideSituationHud = !!c.hideSituationHud;
    (state as any).hideCornerHud = !!c.hideCornerHud;
    (state as any).hideEventBar = !!c.hideEventBar;
    (state as any).glowStyle = (c as any).glowStyle;
    (state as any).situationStyle = (c as any).situationStyle;
    frontline.fractalDisplay = NomosMapFractalView.enabled(state);
    frontline.fractalStrength = state.bendStrength;
    frontline.fractalIntensity = state.fractalIntensity;
    frontline.sourceStrength = state.sourceStrength;
    deps.resizeBuffers();
  }

  function syncFrameCamera(cam:Camera,pose?:IntroGlobePose){
    Object.assign(camera, cam);
    if (deps.isGlobeActive()) {
      globe.stopMotion();
      if (pose) {
        globe.lon = pose.lon;
        globe.lat = pose.lat;
        globe.scale = pose.scale;
        globe.pitch = pose.pitch;
        globe.bearing = pose.bearing;
      } else {
        globe.syncFromMercator(cam);
        globe.pitch = 0;
        globe.bearing = 0;
      }
    }
  }

  async function ensureGpuForCamera(cam: Camera, c: FrameConfig, fine = false, pose?: IntroGlobePose) {
    const assetsStarted = performance.now();
    const gpu = deps.getGpu();
    syncFrameCamera(cam,pose);
    const isGlobe = deps.isGlobeActive(), strip = c.stillStrip;
    const pitchNow = isGlobe ? globe.pitch : 0;
    const fullFrame = isGlobe ? globe.frame(strip?.fullWidth ?? c.width, c.height, state.globeLighting, state.sunLon) : null;
    const frame = fullFrame && strip ? cropGlobeFrame(fullFrame, strip.x, c.width) : fullFrame;
    const view = { ...state, width: c.width, height: c.height, globeFrame: frame,
      stillFieldView: strip && fullFrame ? {frame: fullFrame, x: strip.x} : undefined };
    const key = JSON.stringify([
      c.width, c.height, state.displayQuality, state.borders, state.regionTimeline, state.regionYear, state.regionFill,
      state.waterOverlay, state.layer, state.projection,
      state.heightOverlay, state.landscapeOverlay, state.economyOverlay, state.boundaryOverlay, state.frontfieldOverlay, state.trafficOverlay,
      state.globeLighting, state.bendStrength, state.bendScale, strip?.x, strip?.fullWidth,
    ]);
    // Intro zoom refreshes in small LOD steps so texel density per screen pixel stays constant (no low-res -> high-res pop).
    const maxLn = fine ? 0.07 : 0.16, maxShift = fine ? 0.12 : 0.22;
    const need = !lastRefreshedGpu || lastRefreshedGpu.key !== key || Math.abs(pitchNow - lastRefreshedGpu.pitch) > 0.08 ||
      Math.abs(Math.log(Math.max(1e-6, cam.scale) / Math.max(1e-6, lastRefreshedGpu.cam.scale))) > maxLn ||
      Math.hypot(cam.x - lastRefreshedGpu.cam.x, cam.y - lastRefreshedGpu.cam.y) > c.width * cam.scale * maxShift;
    const refresh = need ? Promise.all([gpu.refresh(camera, view), deps.getRecordLines().refresh(camera, view)]).then(() => {
      lastRefreshedGpu = { cam: { ...cam }, key, pitch: pitchNow };
    }) : undefined;
    if (renderMode) {
      const canvas = gpu.canvas as HTMLCanvasElement, aspect = c.width / c.height;
      const width = Math.min(canvas.width, Math.floor(canvas.height * aspect));
      const prepareMap = () => Promise.all([
        gpu.prepareFieldFrame(cam, view, width),
        !need ? deps.getRecordLines().prepareLineTiles(cam, view, frame) : undefined,
        deps.getRecordLines().prepareBorderFrame(cam, view, frame),
      ]);
      // Cities and country meshes have independent caches and WebGL contexts.
      await Promise.all([
        refresh ? refresh.then(prepareMap) : prepareMap(),
        state.combatVisible && combatLayer.prepareDetail ? combatLayer.prepareDetail(cam, view, frame, true).catch(() => {}) : undefined,
        state.cities ? (async () => {
          const histYear = state.regionTimeline && Math.round(state.regionYear ?? 2000) < 2000
            ? (state.cityTimeline && Math.round(state.cityYear ?? 2000) < 2000 ? Math.round(state.cityYear) : Math.round(state.regionYear))
            : (state.cityTimeline && Math.round(state.cityYear ?? 2000) < 2000 ? Math.round(state.cityYear) : 2000);
          await cities.setHistoricalYear(histYear).catch(() => histYear >= 2000 ? cities.setHistoricalYear(null) : Promise.resolve());
          await Promise.all([
            cities.load(),
            cities.prewarmSurface(),
            cities.prepareGlobal().catch(() => {}),
            cities.prepareMinorFrame?.(cam, view, frame, true).catch(() => {})
          ]);
        })() : undefined,
      ]);
    } else if (refresh) await refresh;
    frameTimings.assetWaitMs += performance.now() - assetsStarted;
  }

  async function waitForSimulationAt(targetTime: number) {
    targetTime=Math.min(targetTime,frontline.scene?.settlement?.time??targetTime);
    if ((frontline.scene as any)?.showcase) {
      frontline.time = targetTime;
      return;
    }
    frontline.pause();
    const {simTime:expectedSim,epochIndex}=frontline.clockAt(targetTime);
    // A cold administrative layer can take minutes. Give grid initialization its
    // own deadline, separate from ordinary requests to an already-ready solver.
    const gridTimeoutMs = 600000;
    if(renderMode && frontline.gpu){
      if(!frontline.workerReady)await waitUntil(()=>frontline.workerReady,'initial administrative grid',frontline.worker,gridTimeoutMs);
      // A headless director also lacks a preview RAF to reissue a stale seek.
      if(frontline.colorPending)await waitUntil(()=>!frontline.colorPending,'pending simulation',frontline.worker);
      const colors=frontline.colors;
      if(colors?.revision===frontline.colorRevision&&Math.abs(colors.requestedTime-expectedSim)<1e-8&&
         epochIndex===frontline.activeEpochIndex){
        frontline.time=targetTime;
        return;
      }
    }
    const switchingGrid=epochIndex!==frontline.activeEpochIndex;
    const needSeek = switchingGrid || !frontline.colors || frontline.colors.revision !== frontline.colorRevision || Math.abs(frontline.colors.requestedTime - expectedSim) > 1e-7 || Math.abs(frontline.time - targetTime) > 1e-7;
    if (needSeek) {
      frontline.seek(targetTime);
      if (renderMode && frontline.gpu) frontline.updateColors();
      else deps.draw();
      await waitUntil(() => !!frontline.workerReady && !frontline.colorPending && frontline.activeEpochIndex===epochIndex && frontline.colors?.revision === frontline.colorRevision && Math.abs(frontline.colors.requestedTime - expectedSim) < 1e-8, 'simulation', renderMode && frontline.gpu ? frontline.worker : undefined, switchingGrid ? gridTimeoutMs : undefined);
    }
    if (!frontline.gpu) {
      deps.draw();
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const view = frontline.renderViewKey, revision = frontline.colorRevision;
      await waitUntil(() => !frontline.renderBusy && !frontline.renderQueued && frontline.colors.revision === revision && frontline.renderPaths && frontline.acceptedProfileKey === frontline.renderProfileKey && frontline.acceptedRevision === revision && frontline.acceptedViewKey === view && Math.abs(frontline.renderTime - frontline.colors.time) < 1e-8, 'front geometry');
    }
  }

  function buildTimelineEvents(script: BattleScript): TimelineStepEvent[] {
    const events: TimelineStepEvent[] = [];
    let seq = 0;
    for (const d of script.dynamicsChanges || []) events.push({ time: d.time, seq: seq++, kind: 'dyn', dyn: d });
    for (const o of script.orders || []) events.push({ time: o.time, seq: 1000 + seq++, kind: 'order', order: o });
    events.sort((a, b) => a.time !== b.time ? a.time - b.time : a.seq - b.seq);
    return events;
  }

  async function advanceCompiledEventsTo(targetTime: number) {
    if (!compiledPlan) return;
    while (compiledPlan.appliedIdx < compiledPlan.events.length) {
      const ev = compiledPlan.events[compiledPlan.appliedIdx];
      if (ev.time > targetTime + 1e-6) break;
      if (ev.kind === 'dyn' && compiledPlan.appliedDynIds?.has(ev.dyn.id)) {
        compiledPlan.appliedIdx++;
        continue;
      }
      if (ev.kind === 'order' && compiledPlan.appliedOrderIds?.has(ev.order.id)) {
        compiledPlan.appliedIdx++;
        continue;
      }
      await waitForSimulationAt(ev.time);
      if (ev.kind === 'dyn') {
        if (ev.dyn.fieldStrength !== undefined) frontline.setFieldStrength(ev.dyn.fieldStrength);
        if (ev.dyn.temperature !== undefined || ev.dyn.temperatureMin !== undefined || ev.dyn.surgeKm !== undefined) frontline.setTemperature(ev.dyn.temperature ?? frontline.temperature,ev.dyn.temperatureMin,ev.dyn.surgeKm);
        compiledPlan.appliedIdx++;
      } else {
        const staged:Drive[]=[];
        while(compiledPlan.appliedIdx<compiledPlan.events.length){
          const next=compiledPlan.events[compiledPlan.appliedIdx];
          if(next.kind!=='order'||next.time!==ev.time)break;
          compiledPlan.appliedIdx++;
          if(compiledPlan.appliedOrderIds?.has(next.order.id))continue;
          const items=expandOrderItems(next.order,arrows,frontline);
          if(items.length){
            try{await frontline.addArrows(items,{atTime:next.time,ignoreCap:true,staged});}catch{}
          }
        }
        frontline.submitDrives(staged);
      }
    }
  }

  let directorMinorCache: { key: string; cities: any[] } | null = null;
  async function ensureDirectorMinorCities() {
    const b = frontline.modelData?.bounds ?? frontline.scene?.bounds;
    if (!b || b.length < 4) return;
    const histYear = typeof cities.historicalYear === 'number' && cities.historicalYear < 2000 ? cities.historicalYear : null;
    if (histYear !== null && (cities.minorCount ?? 0) <= 0) return;
    const key = `${histYear ?? 'modern'}:${Math.round(b[0] / 50000)}:${Math.round(b[1] / 50000)}:${Math.round(b[2] / 50000)}:${Math.round(b[3] / 50000)}`;
    if (directorMinorCache?.key === key) return;
    const cx = (b[0] + b[2]) * 0.5, cy = (b[1] + b[3]) * 0.5;
    const { lon, lat } = mercatorToLonLat(cx, cy);
    const radius = Math.max(0.05, Math.min(0.45, Math.hypot(b[2] - b[0], b[3] - b[1]) / (2 * 6378137) * 0.72));
    const q = queryParams({
      kind: 'cities',
      minor: 1,
      ...(histYear !== null ? { year: histYear } : {}),
      lon,
      lat,
      radius,
      scale: 150,
      quality: 1.5,
      limit: 2000,
    });
    const res = await apiFetch('/_engine/vectors/window?' + q).catch(() => null);
    if (!res?.ok) return;
    const payload = await res.json().catch(() => null);
    const rows = Array.isArray(payload?.cities) ? payload.cities.map((c: any) => ({ ...c, minor: true })) : [];
    directorMinorCache = { key, cities: rows };
  }

  const telemetryCities = () => [
    ...(cities.data?.cities || []),
    ...(cities.minorData || []),
    ...(directorMinorCache?.cities || []),
  ];

  async function renderSurfaceFrame(time: number, c: FrameConfig, camOverride?: Camera, arbMarks?: BattleArbitrationMark[], renderOpts?: { outroTime?: number; fineGpu?: boolean; showCityAttackArrows?: boolean }): Promise<BattleTelemetry | undefined> {
    const renderCam = camOverride || camera;
    Object.assign(camera, renderCam);
    await ensureGpuForCamera(renderCam, c, renderOpts?.fineGpu);
    if(getBatchFront())frontline.uploadExportField();
    const surface = ensureRenderSurface(c.width, c.height);
    const out = surface.getContext('2d', { alpha: false })!;
    out.reset();
    out.fillStyle = '#070b14';
    out.fillRect(0, 0, c.width, c.height);
    let telemetry: BattleTelemetry | undefined;
    const isGlobe = deps.isGlobeActive();
    if (c.overlay) {
      syncDynamicCapitals(cities, frontline, combatLayer.data, time);
      telemetry = collectBattleTelemetry(frontline, renderCam, c.width, c.height, telemetryCities(), combatLayer.data?.aliases || {}, isGlobe ? globe : null, { skipAnchors: true });
      if (arbMarks?.length) {
        const gf = isGlobe ? globe.frame(c.width, c.height, state.globeLighting || 'studio', state.sunLon ?? 22) : null;
        const placed: {x:number;y:number}[]=[];
        telemetry.arbitrationMarks = arbMarks.flatMap(m => {
          let sx: number, sy: number;
          if (gf) {
            const pr = globe.projectMercator(m.world[0], m.world[1], gf);
            if(!pr.visible)return [];
            sx = pr.x;
            sy = pr.y;
          } else {
            sx = (m.world[0] - renderCam.x) / renderCam.scale + c.width / 2;
            sy = (renderCam.y - m.world[1]) / renderCam.scale + c.height / 2;
          }
          const nx = Math.round(sx / c.width * 1000), ny = Math.round(sy / c.height * 1000);
          const x=nx*c.width/1000,y=ny*c.height/1000;
          if(x<17||x>c.width-17||y<16||y>c.height-16||
             placed.some(p=>Math.abs(p.x-x)<34&&Math.abs(p.y-y)<21))return [];
          placed.push({x,y});
          return [{...m,norm:[nx,ny] as [number,number]}];
        });
      }
    }
    composeRecordFrame(out, renderCam, c.width, c.height, INTRO_DURATION, time, false, { telemetry, outroTime: renderOpts?.outroTime, stillStrip: c.stillStrip, showCityAttackArrows: renderOpts?.showCityAttackArrows });
    return telemetry;
  }

  async function directorTelemetry(c: FrameConfig, cam = camera) {
    syncDynamicCapitals(cities, frontline, combatLayer.data, frontline.time);
    await ensureDirectorMinorCities();
    return collectBattleTelemetry(frontline, cam, c.width, c.height, telemetryCities(), combatLayer.data?.aliases || {}, deps.isGlobeActive() ? globe : null, { skipAnchors: !c.overlay });
  }

  async function directorKeyframe(time: number, c: FrameConfig, cam = camera) {
    if(c.renderSurface===false){
      syncFrameCamera(cam);
      return directorTelemetry(c,cam);
    }
    return await renderSurfaceFrame(time, c, cam, undefined, {showCityAttackArrows:true}) || await directorTelemetry(c, cam);
  }

  function applyDirectorDynamics(dynamics:NonNullable<DirectorAdvance['dynamics']>) {
    const {fieldStrength,temperature,temperatureMin,surgeKm}=dynamics;
    if(fieldStrength!==undefined)frontline.setFieldStrength(fieldStrength);
    if(temperature!==undefined||temperatureMin!==undefined||surgeKm!==undefined)frontline.setTemperature(temperature??frontline.temperature,temperatureMin,surgeKm);
  }

  async function maybeExpandActiveGrid(probeBounds?: Bounds | null): Promise<boolean> {
    if (!frontline.active || frontline.scene?.peacetime || frontline.scene?.showcase || !frontline.modelData || !frontline.workerReady || !frontline.worker || !combatLayer.data) return false;
    const fullBounds = frontline.scene?.political?.overviewBounds as Bounds | undefined;
    const probe = unionBounds(frontline.frontBounds, probeBounds);
    if (!needsCombatGridExpansion(frontline.modelData.bounds, fullBounds, probe)) return false;
    const nextBounds = computeExpandedCombatGridBounds(frontline.modelData.bounds, fullBounds!, probe);
    const activePlan = frontline.epochPlans?.[frontline.activeEpochIndex] as EpochPlan | undefined;
    const terr = activePlan?.territories;
    const rebuilt = await rebuildCombatGridForBounds(
      combatLayer.data,
      cities.data?.cities || [],
      frontline.scene,
      frontline.modelData,
      nextBounds,
      { baseBorders: terr?.cumulativeBorders, splitEntities: terr?.splitEntities, annexedCountries: terr?.annexedCountries }
    );
    const regionEntries = controlRegionsInGrid(
      combatLayer.data,
      (activePlan?.regionEntries as any) ?? buildControlRegionEntries(combatLayer.data, frontline.activeFactions(), terr?.splitEntities),
      rebuilt.model
    );
    frontline.expandGrid(rebuilt.scene, rebuilt.model, regionEntries);
    await waitUntil(
      () => !frontline.colorPending && frontline.colors?.revision === frontline.colorRevision,
      'grid expansion', frontline.worker
    );
    return true;
  }

  async function stageDirectorOrders(orders:BattleOrderEntry[]) {
    const scenario=frontline.scene.scenario;
    const scriptOrders=scenario.scriptOrders??=[];
    let ox0=Infinity,oy0=Infinity,ox1=-Infinity,oy1=-Infinity;
    const addPt=(p:readonly number[]|undefined)=>{
      if(p&&p.length>=2&&Number.isFinite(p[0])&&Number.isFinite(p[1])){
        ox0=Math.min(ox0,p[0]);oy0=Math.min(oy0,p[1]);ox1=Math.max(ox1,p[0]);oy1=Math.max(oy1,p[1]);
      }
    };
    for(const order of orders){
      addPt((order as any).point);
      addPt((order as any).target);
      order.cityWaypoints?.forEach(addPt);
      if(Array.isArray((order as any).points))for(const pt of (order as any).points)addPt(pt);
    }
    if(Number.isFinite(ox0))await maybeExpandActiveGrid([ox0,oy0,ox1,oy1]);
    let resolvedCount=0;
    for(const order of orders){
      const items=expandOrderItems(order,arrows,frontline);
      if(!items.length)continue;
      const drives=await frontline.addArrows(items,{atTime:order.time,ignoreCap:true});
      scriptOrders.push({...order});
      resolvedCount+=drives.length;
    }
    if(resolvedCount){
      await waitUntil(
        ()=>!frontline.colorPending&&frontline.colors?.revision===frontline.colorRevision,
        'order simulation',frontline.worker
      );
    }
    return resolvedCount;
  }

  function directorCamera(kf:BattleCameraKeyframe,c:FrameConfig):Camera {
    compiledPlan?.tracker.upsertKeyframe(kf);
    const isGlobe=deps.isGlobeActive();
    const sb=sceneDomainBounds(frontline.scene,frontline.scene.bounds,isGlobe)!;
    if(kf.mode==='overview'){
      if(compiledPlan)compiledPlan.manualCamera=kf;
      const ub=overviewCoverageBounds(isGlobe);
      return fitBattleCoverage([[ub[0],ub[1]],[ub[0],ub[3]],[ub[2],ub[1]],[ub[2],ub[3]]],{width:c.width,height:c.height,globe:isGlobe})
        ??fitBoundsCamera(ub,c.width,c.height,1.08,160000);
    }
    if(kf.mode==='focus'&&kf.center){
      if(compiledPlan)compiledPlan.manualCamera=kf;
      const fallback=fitBoundsCamera(sb,c.width,c.height,1.08,160000).scale;
      return {x:kf.center[0],y:kf.center[1],scale:kf.scale??fallback*0.65};
    }
    if(compiledPlan)compiledPlan.manualCamera=null;
    const fb=frontline.getFrontBounds?.()||frontline.getFrontCameraBounds?.()||sb;
    return followCamera(sb,fb,c.width,c.height);
  }

  function cameraForEvent(time:number,c:FrameConfig,base:Camera){
    if(state.hideEventBar)return base;
    return eventCamera.poseAt(frontline.getChronicleEvents(combatLayer.data?.aliases||EMPTY_ALIASES),time,base,
      {width:c.width,height:c.height,globe:deps.isGlobeActive()});
  }

  async function seekDirector(time:number,c:FrameConfig):Promise<Camera> {
    if(compiledPlan&&!frontline.hasWorkerHistoryAt(time)){
      await renderAPI.loadBattleScript!(compiledPlan.script,c,{confirmedTerritories:true});
    }
    await advanceCompiledEventsTo(Math.min(time,frontline.scene.settlement?.time??time));
    await waitForSimulationAt(time);
    if(c.camera)return cameraForEvent(time,c,c.camera);
    if(!compiledPlan)return cameraForEvent(time,c,exportBaseCamera??camera);
    const coverage=scriptedCoverage(time,c);
    const activeKf=compiledPlan.tracker.activeKeyframeAt(time);
    const manualKf=activeKf?.mode==='focus'&&activeKf.center
      ?activeKf
      :(compiledPlan.manualCamera&&(!activeKf||activeKf.mode===compiledPlan.manualCamera.mode)?compiledPlan.manualCamera:null);
    if(!coverage&&manualKf){
      const manualCam=directorCamera(manualKf,c);
      compiledPlan.tracker.reset(manualCam);
      compiledPlan.tracker.lastTime=time;
      return cameraForEvent(time,c,manualCam);
    }
    const sb=sceneDomainBounds(frontline.scene,frontline.scene.bounds,deps.isGlobeActive())!;
    const fb=frontline.getFrontBounds?.()||frontline.getFrontCameraBounds?.()||frontline.scene.bounds;
    if(time<compiledPlan.tracker.lastTime){
      const desired=compiledPlan.tracker.desiredAt(time,sb,fb,c.width,c.height,null,coverage?.fit);
      compiledPlan.tracker.reset(desired);
      compiledPlan.tracker.lastTime=time;
      return coverage?desired:cameraForEvent(time,c,desired);
    }
    const tracked=compiledPlan.tracker.stepTo(time,sb,fb,c.width,c.height,null,coverage?.fit);
    return coverage?keepBattleCoverage(tracked,coverage.fit,coverage.points,coverage.view):cameraForEvent(time,c,tracked);
  }

  let sharedModel:unknown,sharedScene:unknown;
  let lastHistory:{scene:unknown;transitions:unknown;settlement:unknown}|undefined;
  const separateLiveHistory=new URLSearchParams(location.search).has('liveHistory');
  function sharedMap(includeHistory:boolean|'external'=true){
    const {scene,modelData,colors,situations,chronicles,fieldStrength,temperature,temperatureMin,surgeKm,frozen}=frontline;
    let geometry:string|undefined;
    if(sharedModel!==modelData||sharedScene!==scene){
      geometry=JSON.stringify({scene:separateLiveHistory?{...scene,transitions:undefined,settlement:undefined}:scene,model:packFloatMembers(modelData),initialFactions:frontline.initialFactions});
      sharedModel=modelData;sharedScene=scene;
    }
    const {scenario,transitions,settlement,preview}=scene;
    const history={transitions,settlement};
    let changedHistory:string|undefined;
    if(separateLiveHistory&&includeHistory&&(!lastHistory||lastHistory.scene!==scene||lastHistory.transitions!==transitions||lastHistory.settlement!==settlement)){
      if(includeHistory===true)changedHistory=JSON.stringify(history);
      lastHistory={scene,transitions,settlement};
    }
    const arbitration=deps.arbitration.current;
    return {geometry,history:changedHistory,
      field:JSON.stringify({colors:packFloatMembers(colors),scenario,...(separateLiveHistory?{}:history),preview,situations,chronicles,fieldStrength,temperature,temperatureMin,surgeKm,frozen,arbitration:arbitration?.phase==='draft'?arbitration:undefined})};
  }

  async function advanceDirector(step:DirectorAdvance,c:FrameConfig) {
    if(!exportLoaded)throw Error('Start battle first');
    if(frontline.frozen)throw Error('战局已冻结');
    applyFrame(c);
    deps.clearRenderTimer();
    if(step.dynamics)applyDirectorDynamics(step.dynamics);
    const resolvedCount=step.orders?.length?await stageDirectorOrders(step.orders):0;
    if(step.situations?.length)frontline.writeSituation(step.situations);
    if(step.chronicles?.length)frontline.writeChronicle(step.chronicles);
    if(step.camera){
      const nextManual=directorCamera(step.camera,c);
      Object.assign(camera,nextManual);
      if(compiledPlan&&(step.camera.mode==='focus'||step.camera.mode==='overview')){
        compiledPlan.tracker.reset(nextManual);
        compiledPlan.tracker.lastTime=frontline.time;
      }
    }
    if(!frontline.scene.settlement){
      frontline.scene.scenario.duration=Math.max(step.to,frontline.scene.scenario.duration);
    }
    const target=Math.max(0,Math.min(frontline.scene.scenario.duration,step.to));
    let time=target;
    let nextCam=camera;
    const emit=(window as Window & {nomosLiveFrame?:(t:number,cam:BattleTelemetry['camera'],map:ReturnType<typeof sharedMap>)=>Promise<boolean>}).nomosLiveFrame;
    const untilTargets=step.untilTargets?.length?step.untilTargets:undefined;
    const activeFactions=untilTargets?frontline.activeFactions():undefined;
    const anyTargetCaptured=async()=>{
     if(!untilTargets||!activeFactions)return false;
     for(const ut of untilTargets){
      const pr=await frontline.probe(ut.point[0],ut.point[1]);
      const sideList=ut.side==='red'?activeFactions.red:activeFactions.blue;
      if(pr?.owner&&sideList.includes(pr.owner))return true;
     }
     return false;
    };
    if(step.live && emit && target>frontline.time){
      const start=frontline.time;
      const checkCities=step.stopOnCityCapture && target-start>5;
        const owners=checkCities?new Map((await directorTelemetry(c)).cities.map(city=>[city.name,city.owner])):null;
        for(let tick=1;;tick++){
          time=Math.min(target,start+tick*.5);
          nextCam=await seekDirector(time,c);
          await maybeExpandActiveGrid();
          if(time>=target)break;
          const needCities=owners&&tick%10===0;
          const citiesAtTick=needCities?(await directorTelemetry(c,nextCam)).cities:undefined;
          const frame=battleTelemetryCamera(nextCam,c.width,c.height,deps.isGlobeActive());
          // Political edits are serialized between rounds. Only the first tick needs their history.
          if(await emit(time,frame,sharedMap(tick===1)))break;
          if(owners&&citiesAtTick?.some(city=>owners.has(city.name)&&owners.get(city.name)!==city.owner))break;
          if(untilTargets&&tick%4===0&&await anyTargetCaptured())break;
        }
      }else if((untilTargets||step.stopOnCityCapture||isCombatGridCropped(frontline.modelData?.bounds,frontline.scene?.political?.overviewBounds))&&target-frontline.time>2){
        const initialOwners=step.stopOnCityCapture&&target-frontline.time>5
          ?new Map((await directorTelemetry(c)).cities.map(city=>[city.name,city.owner])):null;
        const chunkSec=untilTargets?2:initialOwners?5:2;
        let cursor=frontline.time;
        while(cursor<target-1e-4){
          cursor=Math.min(target,cursor+chunkSec);
          nextCam=await seekDirector(cursor,c);
          await maybeExpandActiveGrid();
          if(initialOwners&&(await directorTelemetry(c,nextCam)).cities.some(city=>initialOwners.has(city.name)&&initialOwners.get(city.name)!==city.owner)){
          time=cursor;
          break;
        }
        if(untilTargets&&await anyTargetCaptured()){
          time=cursor;
          break;
        }
      }
    }else if(Math.abs(target-frontline.time)>1e-7){
      nextCam=await seekDirector(target,c);
      await maybeExpandActiveGrid();
    }else if(step.chronicles?.length){
      nextCam=cameraForEvent(time,c,c.camera??compiledPlan?.tracker.current??camera);
    }
    return {telemetry:await directorKeyframe(time,c,nextCam),resolvedCount};
  }

  async function readCheckpoint(url:string){
    const response=await fetch(url);
    if(!response.ok)throw Error('Checkpoint download failed: '+response.status);
    return unpackExportCheckpoint(await response.arrayBuffer()) as RecordCheckpoint;
  }

  async function applyCheckpoint(saved:RecordCheckpoint){
    if(!compiledPlan||!frontline.worker)throw Error('Export checkpoints require a battle grid');
    if(!saved?.frontline||saved.appliedIdx<0||saved.appliedIdx>compiledPlan.events.length)throw Error('Invalid export checkpoint');
    if(frontline.colorPending)await waitUntil(()=>!frontline.colorPending,'checkpoint simulation',frontline.worker);
    await frontline.restoreExportCheckpoint(saved.frontline);
    compiledPlan.appliedIdx=saved.appliedIdx;
    compiledPlan.appliedOrderIds=saved.appliedOrderIds?new Set(saved.appliedOrderIds):undefined;
    compiledPlan.appliedDynIds=saved.appliedDynIds?new Set(saved.appliedDynIds):undefined;
    Object.assign(compiledPlan.tracker,saved.tracker);
    Object.assign(camera,saved.camera);
    recordGaze.restore(saved.gaze);
    firstSceneTime=saved.firstSceneTime;
    if(saved.manualCamera!==undefined){
      compiledPlan.manualCamera=saved.manualCamera;
    }else{
      const pastCams=(compiledPlan.script.cameras||[]).filter(k=>k.time<=saved.frontline.time+1e-6);
      const lastCam=pastCams.length?pastCams[pastCams.length-1]:null;
      compiledPlan.manualCamera=lastCam&&(lastCam.mode==='overview'||lastCam.mode==='focus')?lastCam:null;
    }
    outroStartCam=null;
    restoreEventPoses(saved.eventPoses??[]);
  }

  async function initHeadlessScene(scene: any, model: any, c: FrameConfig, opts?: { startEpochIndex?: number; skipInitialSim?: boolean },saved?:RecordCheckpoint) {
    const gpu = deps.getGpu();
    if (!gpu) throw Error(deps.getGpuFailure() || 'WebGL2 unavailable');
    await deps.datasetsReady;
    await deps.sharedMapReady;
    if(c.renderSurface!==false){
      await Promise.all([...gpu.paletteLoads, gpu.loadGlobal().catch(() => {})]);
      await document.fonts.ready;
    }
    applyFrame(c);
    const regHist = typeof compiledPlan?.script.meta.historicalYear === 'number' && Number.isFinite(compiledPlan.script.meta.historicalYear)
      ? Math.round(compiledPlan.script.meta.historicalYear)
      : (state.regionTimeline && Math.round(state.regionYear ?? 2000) < 2000 ? Math.round(state.regionYear) : 2000);
    const cityHist = regHist < 2000
      ? (state.cityTimeline && Math.round(state.cityYear ?? 2000) < 2000 ? Math.round(state.cityYear) : regHist)
      : (state.cityTimeline && Math.round(state.cityYear ?? 2000) < 2000 ? Math.round(state.cityYear) : 2000);
    await cities.setHistoricalYear(cityHist).catch(() => cityHist >= 2000 ? cities.setHistoricalYear(null) : Promise.resolve());
    await cities.load();
    await combatLayer.loadDataset(regHist).catch(() => regHist >= 2000 ? combatLayer.loadDataset(null).catch(() => {}) : undefined);
    if (compiledPlan && combatLayer.data) {
      compiledPlan.openingBounds = await resolveOpeningBounds(compiledPlan.script,
        (x, y) => combatLayer.baseCountryAt(x, y),
        id => countryCameraBounds(combatLayer.data, [id], scene, deps.isGlobeActive()));
    }
    frontline.pause();
    const factions = scriptFactions({ pair: scene.participants, factions: scene.factions, scenario: scene.scenario?.generator });
    const isPeacetime = !!(scene as any).peacetime;
    const isShowcase = !!(scene as any).showcase || (!isPeacetime && (scene.participants?.length ?? 0) < 2);
    const startEpoch = Math.max(0, opts?.startEpochIndex ?? 0);
    const skipInitSim = Boolean(saved || (opts?.skipInitialSim && !isShowcase && !isPeacetime));
    frontline.deferExportUpload=!!getBatchFront();
    const initRegions = isShowcase
      ? deps.combatRegionCodes(scene.participants ?? ['Austria', 'Hungary'])
      : isPeacetime
       ? []
       : (skipInitSim && startEpoch > 0 ? [] : buildControlRegionEntries(combatLayer.data, factions));
    const initTransitions=compiledPlan?.script.transitions??scene.transitions;
    const initSplits=initTransitions?.length?resolveTimelineClock(0,factions,initTransitions).splitEntities:undefined;
    if(!isShowcase && !isPeacetime)await prepareBattlePocketGeography(model,undefined,{
      countriesData:combatLayer.data,participants:[...factions.red,...factions.blue],
      ...(initSplits?{splitEntities:initSplits}:{}),
      historicalYear:cityHist??regHist
    });
    if(regHist!==null&&regHist<2000)model.historicalYear=regHist;
    frontline.loadSession(scene, model, initRegions,Boolean(saved));
    state.exportMode = true;
    state.combatActive = !isShowcase && !isPeacetime;
    state.combatVisible = true;
    frontline.active = !isShowcase && !isPeacetime;
    state.dataset = 'europe';
    state.region = 'europe';
    state.combatBounds = scene.bounds;
    state.combatPair = isPeacetime ? [] : (scene.participants || ['Austria', 'Hungary']);
    state.combatCountries = (isShowcase || isPeacetime) ? undefined : [...factions.red, ...factions.blue];
    const initFocusKf = isPeacetime ? compiledPlan?.script.cameras?.find(k => k.time <= 1e-6 && k.mode === 'focus' && Array.isArray(k.center) && k.center.length >= 2) : undefined;
    if (isPeacetime) {
      if (initFocusKf?.center) {
        const fallback = fitBoundsCamera(compiledPlan?.openingBounds ?? scene.bounds, c.width, c.height, 1.08, 160000).scale;
        const focusCam: Camera = { x: initFocusKf.center[0], y: initFocusKf.center[1], scale: initFocusKf.scale ?? fallback * 0.65 };
        syncPeacetimeBounds(cameraViewportBounds(focusCam, c.width, c.height));
      } else if (compiledPlan?.openingBounds) {
        syncPeacetimeBounds(compiledPlan.openingBounds);
      }
    }
    if (!isShowcase) await syncExportEpochPlans(startEpoch,saved?.grid);
    if (combatLayer.data?.countries && !isShowcase && !isPeacetime && state.combatPair?.length === 2) {
      const hasA = combatLayer.data.countries.some((x: any) => x.id === state.combatPair[0]);
      const hasB = combatLayer.data.countries.some((x: any) => x.id === state.combatPair[1]);
      combatLayer.selected = hasA ? state.combatPair[0] : '';
      combatLayer.opponent = hasB ? state.combatPair[1] : '';
      combatLayer.active = hasA && hasB;
    } else if (isShowcase || isPeacetime) {
      combatLayer.selected = isShowcase ? (state.combatPair?.[0] || '') : '';
      combatLayer.opponent = '';
      combatLayer.active = false;
    }
    lastRefreshedGpu = null;
    applyFrame(c);
    deps.clearRenderTimer();
    if ((state.layer === 'frontfield' || state.frontfieldOverlay) && gpu) await gpu.loadFrontField();
    if (!c.camera) {
      if (isPeacetime && initFocusKf?.center) {
        const fallback = fitBoundsCamera(compiledPlan?.openingBounds ?? scene.bounds, c.width, c.height, 1.08, 160000).scale;
        Object.assign(camera, { x: initFocusKf.center[0], y: initFocusKf.center[1], scale: initFocusKf.scale ?? fallback * 0.65 });
      } else {
        const sb = compiledPlan?.openingBounds ?? sceneDomainBounds(frontline.scene,frontline.scene.bounds,deps.isGlobeActive())!;
        const spanX = (sb[2] - sb[0]) * 1.14, spanY = (sb[3] - sb[1]) * 1.14;
        Object.assign(camera, { x: (sb[0] + sb[2]) / 2, y: (sb[1] + sb[3]) / 2, scale: Math.max(spanX / c.width, spanY / c.height) });
      }
    }
    if(saved)Object.assign(camera,saved.camera);
    else if(c.renderSurface!==false)await ensureGpuForCamera(camera,c);
    if (!skipInitSim) await waitForSimulationAt(0);
    if (gpu.error || gpu.paletteError) throw Error(gpu.error || gpu.paletteError);
    exportBaseCamera = { ...camera };
    exportLoaded = true;
  }

  async function advanceFrame(time: number, c: FrameConfig, warmup = false, reuseConfig = false) {
    if (!exportLoaded) throw Error('Load project first');
    if (time < 0 || time > frontline.scene.scenario.duration) throw Error('Time outside scenario');
    // Lane arguments stay immutable within a render or prefix loop.
    if (!renderMode || !reuseConfig || c !== lastFrameCfg) applyFrame(c);
    else if (c.camera) Object.assign(camera, c.camera);
    deps.clearRenderTimer();
    const simulationTime=Math.min(time,frontline.scene.settlement?.time??time);
    if (compiledPlan) await advanceCompiledEventsTo(simulationTime);
    // Unrendered prefix frames still advance camera smoothing and apply every scripted event.
    // A later seek integrates every intervening model tick before a field-dependent camera or draw.
    const warmSituations=warmup&&!state.hideSituationHud&&!settlementAt(frontline,time)&&frontline.activeSituationsAt(time).length>0;
    if (!warmup || warmSituations || !compiledPlan || (!c.camera && !settlementAt(frontline,time))) {
      const simStarted = performance.now();
      await waitForSimulationAt(simulationTime);
      if (!warmup && simulationTime > 0) await maybeExpandActiveGrid();
      frameTimings.simWaitMs += performance.now() - simStarted;
    }
    let targetCam = exportBaseCamera??camera;
    const coverage = !c.camera ? scriptedCoverage(time, c) : undefined;
    if (c.camera) {
      targetCam = c.camera;
    } else if (compiledPlan) {
      const sb = sceneDomainBounds(frontline.scene,frontline.scene.bounds,deps.isGlobeActive())!;
      const fb = frontline.getFrontBounds?.() || frontline.getFrontCameraBounds?.() || frontline.scene.bounds;
      let peaceBounds: [number, number, number, number] | 'overview' | null = null;
      const st = frontline.scene.settlement;
      if (st?.sequence && time >= st.time + 0.6) {
        const el = time - st.time;
        const ratify = st.sequence.ratify ?? 4.2;
        if (el >= Math.max(0.8, ratify - 0.5)) {
          peaceBounds = 'overview';
        } else {
          const shapes = st.sequence.shapes as Record<string, [number, number][][]>;
          const cutKeys = Object.keys(shapes).filter(k => k.endsWith('-cut'));
          const useCutZoom = cutKeys.length > 0 && el >= 2.6;
          const targetKeys = useCutZoom
            ? cutKeys.flatMap(k => [k, k.replace(/-cut$/, '')]).filter(k => k in shapes)
            : Object.keys(shapes);
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          for (const k of targetKeys) {
            for (const path of shapes[k]) {
              for (const pt of path) {
                if (pt[0] < x0) x0 = pt[0]; if (pt[1] < y0) y0 = pt[1];
                if (pt[0] > x1) x1 = pt[0]; if (pt[1] > y1) y1 = pt[1];
              }
            }
          }
          if (Number.isFinite(x0)) peaceBounds = [x0, y0, x1, y1];
        }
      }
      targetCam = compiledPlan.tracker.stepTo(time, sb, fb, c.width, c.height, peaceBounds, coverage?.fit);
    }
    targetCam=coverage?keepBattleCoverage(targetCam,coverage.fit,coverage.points,coverage.view):cameraForEvent(time,c,targetCam);
    Object.assign(camera, targetCam);
    const warmGlobe=warmup&&deps.isGlobeActive()&&(warmSituations||state.globeLighting==='solar');
    if(warmGlobe){
      recGlobe.syncFromMercator(targetCam);
      recGlobe.pitch=recGlobe.bearing=0;
    }
    const warmFrame=warmGlobe?recGlobe.frame(c.width,c.height,state.globeLighting,state.sunLon):null;
    if(warmFrame&&state.globeLighting==='solar')recordGaze.update(warmFrame,gazeSceneTime(time));
    if(warmSituations){
      if(state.cities)await cities.prepareGlobal().catch(()=>{});
      composeUnifiedEvents(null,targetCam,{...state,width:c.width,height:c.height,globe:recGlobe,globeFrame:warmFrame},time,time,INTRO_DURATION,frontline.getChronicleEvents(combatLayer.data?.aliases||EMPTY_ALIASES),settlementAt(frontline,time));
    }
    return targetCam;
  }

  const renderAPI: RenderAPI = {
    async loadVideoProject(project, config) {
      if(project.modeId!=='battle'||project.schemaVersion!==1)throw Error('无法载入该视频项目');
      if(project.payload===null){await renderAPI.loadProject(config);return;}
      await renderAPI.loadBattleScript!(project.payload as BattleScript,config);
    },
    frameTimings,
    coverFrontBounds() {
      if (!exportLoaded || !frontline.active || frontline.clockAt(frontline.time).frozen) return null;
      const points = battleFrontCoveragePoints(buildFrontlineSurfaceContext(frontline, true));
      if (!points.length) return null;
      return [...points[0], ...points[3]];
    },
    introDuration: INTRO_DURATION,
    outroDuration: OUTRO_DURATION,
    async loadProject(c) {
      recordGaze.reset();
      firstSceneTime = null;
      outroStartCam = null;
      const gpu = deps.getGpu();
      if (!gpu) throw Error(deps.getGpuFailure() || 'WebGL2 unavailable');
      await deps.datasetsReady;
      await deps.sharedMapReady;
      await Promise.all([...gpu.paletteLoads, gpu.loadGlobal().catch(() => {})]);
      await document.fonts.ready;
      applyFrame(c);
      const regHist = state.regionTimeline && Math.round(state.regionYear ?? 2000) < 2000 ? Math.round(state.regionYear) : null;
      const cityHist = regHist !== null
        ? (state.cityTimeline && Math.round(state.cityYear ?? 2000) < 2000 ? Math.round(state.cityYear) : regHist)
        : (state.cityTimeline && Math.round(state.cityYear ?? 2000) < 2000 ? Math.round(state.cityYear) : null);
      await cities.setHistoricalYear(cityHist);
      await cities.load();
      await combatLayer.loadDataset(regHist).catch(() => {});
      await frontline.load(deps.combatRegionCodes(['Austria', 'Hungary']));
      frontline.pause();
      compiledPlan = null;
      lastRefreshedGpu = null;
      state.exportMode = true;
      state.combatActive = true;
      state.combatVisible = true;
      frontline.active = true;
      state.dataset = 'europe';
      state.region = 'europe';
      state.combatPair = frontline.scene?.participants || ['Austria', 'Hungary'];
      applyFrame(c);
      deps.clearRenderTimer();
      if ((state.layer === 'frontfield' || state.frontfieldOverlay) && gpu) await gpu.loadFrontField();
      const eb = deps.getGisBounds() || DEFAULT_EUROPE_BOUNDS;
      const fullEuCam = { x: (eb[0] + eb[2]) / 2, y: (eb[1] + eb[3]) / 2, scale: Math.max((eb[2] - eb[0]) / c.width, (eb[3] - eb[1]) / c.height) };
      Object.assign(camera, fullEuCam);
      if (deps.isGlobeActive()) {
        globe.stopMotion();
        globe.syncFromMercator(fullEuCam);
        globe.pitch = 0;
        globe.bearing = 0;
      }
      await Promise.all([gpu.refresh(camera, state), deps.getRecordLines().refresh(camera, state)]);
      applyFrame(c);
      if (!c.camera) {
        const b = frontline.scene.bounds;
        Object.assign(camera, { x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2, scale: Math.max((b[2] - b[0]) / c.width, (b[3] - b[1]) / c.height) * 1.04 });
      }
      await ensureGpuForCamera(camera, c);
      await waitForSimulationAt(0);
      if (gpu.error || gpu.paletteError) throw Error(gpu.error || gpu.paletteError);
      exportBaseCamera = { ...camera };
      exportLoaded = true;
    },
    async loadBattleScript(script, c, opts) {
      restoreRound=undefined;
      recordGaze.reset();
      firstSceneTime = null;
      outroStartCam = null;
      const startEpoch = Math.max(0, opts?.startEpochIndex ?? 0);
      const [built,saved]=await Promise.all([
        (deps.buildScene??buildSceneFromBattleScript)(script, undefined, undefined, {skipInitialField:Boolean(opts?.checkpointUrl||opts?.skipInitialSim&&startEpoch>0),confirmedTerritories:opts?.confirmedTerritories}),
        opts?.checkpointUrl?readCheckpoint(opts.checkpointUrl):undefined
      ]);
      if(saved&&saved.frontline.solver.epochIndex!==startEpoch)throw Error('战局检查点阶段不匹配');
      const {scene}=built;
      const model=saved?.initialGrid??built.model;
      const initCam = (script.cameras || []).find(k => k.time <= 1e-6);
      const initManual = initCam && (initCam.mode === 'focus' || initCam.mode === 'overview') ? initCam : null;
      compiledPlan = { script, events: buildTimelineEvents(script), appliedIdx: 0, tracker: new DeterministicCameraTracker(script.cameras || []), manualCamera: initManual, openingBounds: null };
      await initHeadlessScene(scene, model, c, opts,saved);
      const sb = sceneDomainBounds(frontline.scene,frontline.scene.bounds,deps.isGlobeActive())!;
      const fb = frontline.getFrontBounds?.() || frontline.getFrontCameraBounds?.() || frontline.scene.bounds;
      compiledPlan.tracker.reset(c.camera || compiledPlan.tracker.desiredAt(0, sb, fb, c.width, c.height, null, scriptedCoverage(0, c)?.fit));
      if(saved)await applyCheckpoint(saved);
      return { bounds: frontline.scene.bounds, participants: frontline.scene.participants || ['Austria', 'Hungary'], duration: frontline.scene.scenario.duration };
    },
    async renderIntroAt(introTime, c, gazeOnly = false) {
      if (!exportLoaded) throw Error('Load project first');
      applyFrame(c);
      deps.clearRenderTimer();
      if (compiledPlan) await advanceCompiledEventsTo(0);
      const simStarted = performance.now();
      await waitForSimulationAt(0);
      frameTimings.simWaitMs += performance.now() - simStarted;
      const eb = deps.getGisBounds() || DEFAULT_EUROPE_BOUNDS;
      const sb = sceneDomainBounds(frontline.scene,frontline.scene.bounds,deps.isGlobeActive())!;
      const fb = frontline.getFrontBounds?.() || frontline.getFrontCameraBounds?.() || frontline.scene.bounds;
      // Land exactly on the camera the battle segment starts from (tracker / fixed export camera) -> no jump at the handoff.
      const endCam: Camera = c.camera ? { ...c.camera } : compiledPlan ? compiledPlan.tracker.desiredAt(0, sb, fb, c.width, c.height, null, scriptedCoverage(0,c)?.fit) : { ...(exportBaseCamera || camera) };
      if (compiledPlan && !c.camera) compiledPlan.tracker.reset(endCam);
      const introPeacetime = Boolean(
        frontline.scene?.peacetime ||
        (frontline.scene && !frontline.initialFactions?.red?.length && !frontline.initialFactions?.blue?.length)
      );
      const opening = compiledPlan?.openingBounds;
      const pose = deps.isGlobeActive() ? computeIntroGlobePose(introTime, eb, sb, fb, c.width, c.height, endCam, introPeacetime, opening) : undefined;
      if (gazeOnly) {
        if (pose) {
          Object.assign(recGlobe, pose);
          recordGaze.update(recGlobe.frame(c.width, c.height, state.globeLighting, state.sunLon), introTime);
        }
        return;
      }
      const surface = ensureRenderSurface(c.width, c.height);
      const out = surface.getContext('2d', { alpha: false })!;
      const rcam = pose ? { x: pose.x, y: pose.y, scale: pose.scale } : computeIntroCamera(introTime, eb, sb, fb, c.width, c.height, endCam, introPeacetime, opening);
      const keep = { ...camera };
      const keepGlobe = { lon: globe.lon, lat: globe.lat, scale: globe.scale, pitch: globe.pitch, bearing: globe.bearing };
      await ensureGpuForCamera(rcam, c, true, pose);
      if(getBatchFront())frontline.uploadExportField();
      out.reset();
      out.fillStyle = deps.isGlobeActive() ? '#070b14' : '#203d4b';
      out.fillRect(0, 0, c.width, c.height);
      composeRecordFrame(out, rcam, c.width, c.height, introTime, 0, false, { introPose: pose });

      Object.assign(camera, keep);
      Object.assign(globe, keepGlobe);
    },
    async advanceFrames(start, begin, end, fps, c) {
      for (let i = begin; i < end; i++) await advanceFrame(start + i / fps, c, true, i > begin);
    },
    async captureExportCheckpoint(url, appliedIds){
      if(!compiledPlan||!frontline.worker||frontline.scene?.showcase)throw Error('Export checkpoints require a battle grid');
      if(frontline.colorPending)await waitUntil(()=>!frontline.colorPending,'checkpoint simulation',frontline.worker);
      const {current,target,vel,lastTime,initialized}=compiledPlan.tracker;
      const saved:RecordCheckpoint={frontline:await frontline.captureExportCheckpoint(Boolean(appliedIds)),appliedIdx:compiledPlan.appliedIdx,
        ...(appliedIds?{appliedOrderIds:appliedIds.orders,appliedDynIds:appliedIds.dynamics}:{}),
        tracker:{current:{...current},target:{...target},vel:{...vel},lastTime,initialized},
        camera:{...camera},gaze:recordGaze.capture(),firstSceneTime,manualCamera:compiledPlan.manualCamera??null,eventPoses:captureEventPoses()};
      if(appliedIds&&saved.frontline.solver.epochIndex===0)saved.initialGrid=frontline.epochPlans[0].model;
      if(appliedIds&&saved.frontline.solver.epochIndex>0){
        const plan=frontline.epochPlans[saved.frontline.solver.epochIndex];
        if(plan?.countryPolygons)saved.grid={scene:plan.scene,model:plan.model,countryPolygons:plan.countryPolygons};
      }
      const response=await fetch(url,{method:'POST',body:packExportCheckpoint(saved)});
      if(!response.ok)throw Error('Checkpoint upload failed: '+response.status);
    },
    async restoreExportCheckpoint(url){
      if(!compiledPlan||!frontline.worker)throw Error('Export checkpoints require a battle grid');
      await applyCheckpoint(await readCheckpoint(url));
    },
    async renderAt(time, c, nextTime, reuseConfig = false) {
      const targetCam = await advanceFrame(time, c, false, reuseConfig);
      if(getBatchFront()&&frontline.active&&compiledPlan&&nextTime!==undefined&&
         nextTime<=(frontline.scene.settlement?.time??Infinity)&&
         nextTime+1e-6<(compiledPlan.events[compiledPlan.appliedIdx]?.time??Infinity)){
        frontline.prefetchExport(nextTime);
      }
      await renderSurfaceFrame(time, c, targetCam);
    },
    async renderOutroAt(outroTime, c, endTimeOverride) {
      if (!exportLoaded) throw Error('Load project first');
      applyFrame(c);
      deps.clearRenderTimer();
      const endTime = Math.max(0, Math.min(frontline.scene.scenario.duration, endTimeOverride ?? frontline.scene.scenario.duration));
      if (!outroStartCam || outroStartCam.scene !== frontline.scene || Math.abs(outroStartCam.endTime - endTime) > 1e-6 || outroStartCam.width !== c.width || outroStartCam.height !== c.height) {
        const startCam = await advanceFrame(endTime, c, true, true);
        outroStartCam = { scene: frontline.scene, endTime, width: c.width, height: c.height, cam: { ...startCam } };
      } else {
        const simTime = Math.min(endTime, frontline.scene.settlement?.time ?? endTime);
        if (compiledPlan) await advanceCompiledEventsTo(simTime);
        await waitForSimulationAt(simTime);
      }
      const sb = sceneDomainBounds(frontline.scene,frontline.scene.bounds,deps.isGlobeActive())!;
      const overviewCam = fitBoundsCamera(sb, c.width, c.height, 1.18, 160000);
      const rcam = c.camera ? { ...c.camera } : computeOutroCamera(outroTime, outroStartCam.cam, overviewCam);
      await renderSurfaceFrame(endTime, c, rcam, undefined, { outroTime, fineGpu: true });
    },
    battle: {
      async saveRound(){
        const plan=compiledPlan;
        if(!plan)throw Error('尚无活动剧本');
        if(frontline.colorPending)await waitUntil(()=>!frontline.colorPending,'round snapshot',frontline.worker);
        const restoreFront=await frontline.saveDirectorRound();
        const {current,target,vel,lastTime,initialized}=plan.tracker;
        const tracker=structuredClone({current,target,vel,lastTime,initialized});
        const {appliedIdx,manualCamera}=plan,chronicles=plan.script.chronicles?.slice();
        const cam={...camera},gaze=recordGaze.capture(),sceneTime=firstSceneTime,eventPoses=captureEventPoses();
        restoreRound=async config=>{
          if(compiledPlan!==plan)throw Error('轮次所属剧本已更换');
          await restoreFront();
          // The host republishes the saved frame, including its matching geometry.
          sharedModel=frontline.modelData;sharedScene=frontline.scene;
          plan.appliedIdx=appliedIdx;plan.manualCamera=manualCamera;plan.script.chronicles=chronicles?.slice();
          Object.assign(plan.tracker,structuredClone(tracker));Object.assign(camera,cam);
          firstSceneTime=sceneTime;recordGaze.restore(gaze);restoreEventPoses(eventPoses);
          applyFrame(config);await renderSurfaceFrame(frontline.time,config,cam);
        };
      },
      async restoreRound(config){
        if(!restoreRound)throw Error('没有可撤销的推演轮次');
        await restoreRound(config);
      },
      arbitrate:async cmd=>{
        const s=await deps.arbitration.run(cmd);
        if(s.phase==='confirmed'&&s.mode==='switch')await syncExportEpochPlans();
        return s;
      },
      confirmFrozenStatusQuo(state){
        deps.arbitration.confirmFrozenStatusQuo(state);
        if(compiledPlan)compiledPlan.script.settlement=state.preview;
      },
      async renderSettlementPreview({ config: c, cameraBounds, marks, omitRaster }) {
        if (!exportLoaded) throw Error('Start battle first');
        applyFrame(c);
        deps.clearRenderTimer();
        let nextCam = camera;
        if (cameraBounds) {
          const padX = Math.max(40000, (cameraBounds[2] - cameraBounds[0]) * 1.24);
          const padY = Math.max(40000, (cameraBounds[3] - cameraBounds[1]) * 1.24);
          nextCam = {
            x: (cameraBounds[0] + cameraBounds[2]) * 0.5,
            y: (cameraBounds[1] + cameraBounds[3]) * 0.5,
            scale: Math.max(40, padX / c.width, padY / c.height)
          };
        }
        if(omitRaster){syncFrameCamera(nextCam);return directorTelemetry(c,nextCam);}
        const peace = frontline.scene?.settlement && !frontline.scene?.preview ? frontline.scene.settlement : undefined;
        const renderTime = peace ? settlementEnd(peace) : frontline.time;
        const tel = await renderSurfaceFrame(renderTime, c, nextCam, marks);
        return tel || collectBattleTelemetry(frontline, nextCam, c.width, c.height, telemetryCities(), combatLayer.data?.aliases || {}, deps.isGlobeActive() ? globe : null);
      },
      async switchFaction(cmd) {
        if (!exportLoaded) throw Error('Start battle first');
        const c = cmd.frame || lastFrameCfg || { width: state.width, height: state.height, overlay: true };
        applyFrame(c);
        if (cmd.action === 'join') {
          if (!cmd.country || (cmd.toSide !== 'red' && cmd.toSide !== 'blue')) throw Error('join 需要指定 country 与 toSide');
          const hadSettlement=Boolean(frontline.scene.settlement);
          const tr = await deps.arbitration.joinNeutral(cmd.country, cmd.toSide);
          if (compiledPlan) {
            compiledPlan.script.settlement = frontline.scene?.settlement;
            compiledPlan.script.transitions = [...(frontline.scene?.transitions ?? [])];
          }
          await syncExportEpochPlans();
          const telemetry=await directorKeyframe(frontline.time,c);
          const anchor = resolveCountryAnchorInAssets(combatLayer.data, cities.data?.cities || [], tr.country, frontline.clockAt(tr.time).cumulativeBorders);
          return { transition: tr, promoted:hadSettlement?frontline.scene.transitions?.at(-2):undefined, factions: frontline.activeFactions(), ...(anchor ? { countryAnchors: { [tr.country]: anchor } } : {}), telemetry };
        }
        if (cmd.action === 'leave' || ((cmd.action === 'begin' || cmd.action === 'switch') && (cmd.noCession === true || cmd.zeroCession === true))) {
          const subject = String(cmd.subject || cmd.country || '').trim();
          const toSide = (cmd.toSide ?? 'neutral') as 'red' | 'blue' | 'neutral';
          if (!subject) throw Error('请指定要退出或换边的国家 subject');
          const tr = await deps.arbitration.quickSwitch(subject, cmd.fromSide, toSide, { title: cmd.title, summary: cmd.summary });
          if (compiledPlan) {
            compiledPlan.script.transitions = [...(frontline.scene?.transitions ?? [])];
          }
          await syncExportEpochPlans();
          const telemetry=await directorKeyframe(frontline.time,c);
          return { phase: 'confirmed', action: 'leave', transition: tr, factions: frontline.activeFactions(), telemetry };
        }
        const s = await deps.arbitration.run({ ...cmd, mode: 'switch' });
        if (s.phase === 'confirmed') {
          await syncExportEpochPlans();
          const latest = frontline.scene?.transitions?.[frontline.scene.transitions.length - 1];
          if (compiledPlan && latest) {
            compiledPlan.script.transitions = [...(frontline.scene?.transitions ?? [])];
          }
          const telemetry=await directorKeyframe(frontline.time,c);
          return { ...s, transition: latest, telemetry };
        }
        return s;
      },
      countryMarkerAnchors(ids) {
        const borders=frontline.clockAt(frontline.time).cumulativeBorders;
        const anchors:Record<string,[number,number]>={};
        for(const id of ids){
          const point=resolveCountryAnchorInAssets(combatLayer.data,cities.data?.cities||[],id,borders);
          if(point)anchors[id]=point;
        }
        return anchors;
      },
      async setAlliance(cmd) {
        if (!exportLoaded) throw Error('Start battle first');
        const c = cmd.frame || lastFrameCfg || { width: state.width, height: state.height, overlay: true };
        applyFrame(c);
        const hadSettlement=Boolean(frontline.scene.settlement);
        const tr = await deps.arbitration.setAlliance({ ...cmd, mapMarker: false });
        if (!tr) return {transition:null,factions:frontline.activeFactions()};
        if (compiledPlan) {
          compiledPlan.script.settlement = frontline.scene?.settlement;
          compiledPlan.script.transitions = [...(frontline.scene?.transitions ?? [])];
        }
        await syncExportEpochPlans();
        const cum = frontline.clockAt(tr.time).cumulativeBorders;
        const allCities = cities.data?.cities || [];
        const countryAnchors: Record<string, [number, number]> = {};
        for (const id of cmd.mapMarker===false?[]:new Set([...(tr.attackers ?? [tr.country]), ...(tr.defenders ?? [])])) {
          const pt = resolveCountryAnchorInAssets(combatLayer.data, allCities, id, cum);
          if (pt) countryAnchors[id] = pt;
        }
        const telemetry=await directorKeyframe(frontline.time,c);
        return {transition:tr,promoted:hadSettlement?frontline.scene.transitions?.at(-2):undefined,
          factions:frontline.clockAt(tr.time+tr.duration).activeFactions,countryAnchors,telemetry};
      },
      async directAnnex(cmd) {
        if (!exportLoaded) throw Error('Start battle first');
        const c = cmd.frame || lastFrameCfg || { width: state.width, height: state.height, overlay: true };
        applyFrame(c);
        const tr = await deps.arbitration.directAnnex(cmd);
        if (compiledPlan) {
          compiledPlan.script.transitions = [...(frontline.scene?.transitions ?? [])];
        }
        await syncExportEpochPlans();
        const telemetry=await directorKeyframe(frontline.time,c);
        return { transition: tr, factions: frontline.activeFactions(), telemetry };
      },
      async splitCountry(cmd) {
        if (!exportLoaded) throw Error('Start battle first');
        const c = cmd.frame || lastFrameCfg || { width: state.width, height: state.height, overlay: true };
        applyFrame(c);
        const tr = await deps.arbitration.splitCountry(cmd);
        if (compiledPlan) {
          compiledPlan.script.transitions = [...(frontline.scene?.transitions ?? [])];
        }
        await syncExportEpochPlans();
        const telemetry=await directorKeyframe(frontline.time,c);
        return { transition: tr, factions: frontline.activeFactions(), telemetry };
      },
      async setCapital(cmd) {
        if (!exportLoaded) throw Error('Start battle first');
        const c = cmd.frame || lastFrameCfg || { width: state.width, height: state.height, overlay: true };
        applyFrame(c);
        const tr = await deps.arbitration.setCapital(cmd);
        if (compiledPlan) {
          compiledPlan.script.transitions = [...(frontline.scene?.transitions ?? [])];
        }
        await syncExportEpochPlans();
        const telemetry=await directorKeyframe(frontline.time,c);
        return { transition: tr, factions: frontline.activeFactions(), telemetry };
      },
      async mergeCountries(cmd) {
        if (!exportLoaded) throw Error('Start battle first');
        const c = cmd.frame || lastFrameCfg || { width: state.width, height: state.height, overlay: true };
        applyFrame(c);
        const tr = await deps.arbitration.mergeCountries(cmd);
        if (compiledPlan) {
          compiledPlan.script.transitions = [...(frontline.scene?.transitions ?? [])];
        }
        await syncExportEpochPlans();
        const telemetry=await directorKeyframe(frontline.time,c);
        return { transition: tr, factions: frontline.activeFactions(), telemetry };
      },
      async continueAfterSettlement(cfg?: FrameConfig) {
        if (!exportLoaded) throw Error('Start battle first');
        const c = cfg ?? { ...(lastFrameCfg || { width: state.width, height: state.height, overlay: true }), renderSurface: true };
        applyFrame(c);
        const tr = await deps.arbitration.promoteSettlementToTransition();
        if (compiledPlan) {
          compiledPlan.script.settlement = undefined;
          compiledPlan.script.transitions = [...(frontline.scene?.transitions ?? [])];
        }
        await syncExportEpochPlans();
        const telemetry=await directorKeyframe(frontline.time,c);
        return { transition: tr, factions: frontline.activeFactions(), telemetry };
      },
      async writeChronicle(entry, cfg) {
        if (!exportLoaded) throw Error('Start battle first');
        frontline.writeChronicle(entry);
        if (compiledPlan) {
          compiledPlan.script.chronicles = (frontline.chronicles || []).map((e: any) => ({ ...e }));
        }
        const c: FrameConfig = cfg || lastFrameCfg || { width: state.width, height: state.height, overlay: true };
        applyFrame(c);
        const base=c.camera??(compiledPlan?.manualCamera?directorCamera(compiledPlan.manualCamera,c):compiledPlan?.tracker.current)??exportBaseCamera??camera;
        return directorKeyframe(frontline.time,c,cameraForEvent(frontline.time,c,base));
      },
      async countryCameraBounds(ids) {
        const assets=await loadStaticBattleAssets(undefined,combatLayer.historicalYear);
        return countryCameraBounds(assets.countries,ids,frontline.scene,deps.isGlobeActive());
      },
      async listCountries() {
        const assets = await loadStaticBattleAssets(undefined,combatLayer.historicalYear);
        return listCountryDirectory(assets.countries);
      },
      async startBattle(script, c, opts) {
        await renderAPI.loadBattleScript!(script, c, opts);
        frontline.openEnded=!script.settlement;
        if (opts?.checkpointUrl || opts?.skipInitialSim && (opts?.startEpochIndex ?? 0) > 0) {
          return directorTelemetry(c, opts?.checkpointUrl ? camera : compiledPlan?.tracker.current || camera);
        }
        await advanceCompiledEventsTo(0);
        await waitForSimulationAt(0);
        return directorKeyframe(0,c,compiledPlan?.tracker.current||camera);
      },
      sharedMap,
      advance: advanceDirector,
      async stepTo(time,c,live){
        return (await advanceDirector({to:time,live},c)).telemetry;
      },
      async advanceReplay(time,c){
        Object.assign(camera,await seekDirector(time,c));
      },
      async renderPreview(){
        if(lastFrameCfg?.renderSurface===false)await renderSurfaceFrame(frontline.time,lastFrameCfg,camera,undefined,{showCityAttackArrows:true});
      },
      async trimCurrentReplay(time,c){
        const simTime=frontline.getSimTime(time);
        if(Math.abs(frontline.time-time)>1e-6||frontline.modelData.drives.some((drive:Drive)=>drive.start>=simTime-1e-6))return null;
        return this.rewindTo(time,c);
      },
      async rewindTo(time, c) {
        if (!exportLoaded) throw Error('Start battle first');
        applyFrame(c);
        deps.clearRenderTimer();
        const target = Math.max(0, Math.min(frontline.scene.scenario.duration, time));
        if(compiledPlan&&!frontline.hasWorkerHistoryAt(target)){
          await renderAPI.loadBattleScript!(compiledPlan.script,c,{confirmedTerritories:true});
          await advanceCompiledEventsTo(target);
        }
        if (compiledPlan?.script.transitions) {
          compiledPlan.script.transitions = compiledPlan.script.transitions.filter(tr => tr.time <= target + 1e-6);
          frontline.scene.transitions = (frontline.scene.transitions??[]).filter(tr => tr.time <= target + 1e-6);
          await syncExportEpochPlans();
        }
        if (compiledPlan) {
          compiledPlan.appliedOrderIds = undefined;
          compiledPlan.appliedDynIds = undefined;
        }
        frontline.frozen=false;
        await waitForSimulationAt(target);
        frontline.truncateAfter(target);
        await waitUntil(() => !!frontline.workerReady && !frontline.colorPending && frontline.colors?.revision === frontline.colorRevision && Math.abs(frontline.colors.requestedTime - frontline.getSimTime(target)) < 1e-8, 'rewind simulation');
        if (compiledPlan) {
          compiledPlan.script.orders = compiledPlan.script.orders.filter(o => o.time < target - 1e-6);
          if (frontline.scene?.scenario) frontline.scene.scenario.scriptOrders = compiledPlan.script.orders.map(o => ({ ...o }));
          compiledPlan.script.situations = compiledPlan.script.situations.filter(s => s.time <= target + 1e-6);
          if (compiledPlan.script.chronicles) compiledPlan.script.chronicles = compiledPlan.script.chronicles.filter(e => e.time <= target + 1e-6);
          compiledPlan.script.dynamicsChanges = compiledPlan.script.dynamicsChanges.filter(d => d.time <= target + 1e-6);
          compiledPlan.script.cameras = compiledPlan.script.cameras.filter(k => k.time <= target + 1e-6);
          const lastCam = compiledPlan.script.cameras.length ? compiledPlan.script.cameras[compiledPlan.script.cameras.length - 1] : null;
          compiledPlan.manualCamera = lastCam && (lastCam.mode === 'overview' || lastCam.mode === 'focus') ? lastCam : null;
          compiledPlan.events = buildTimelineEvents(compiledPlan.script);
          compiledPlan.appliedIdx = compiledPlan.events.length;
          compiledPlan.tracker = new DeterministicCameraTracker(compiledPlan.script.cameras || []);
          const sb = sceneDomainBounds(frontline.scene,frontline.scene.bounds,deps.isGlobeActive())!;
          const fb = frontline.getFrontBounds?.() || frontline.getFrontCameraBounds?.() || frontline.scene.bounds;
          const coverage = !c.camera ? scriptedCoverage(target,c) : undefined;
          const rewoundCam = c.camera ?? compiledPlan.tracker.desiredAt(target,sb,fb,c.width,c.height,null,coverage?.fit);
          compiledPlan.tracker.reset(rewoundCam);
          compiledPlan.tracker.lastTime=target;
          return directorKeyframe(target,c,coverage?rewoundCam:cameraForEvent(target,c,rewoundCam));
        }
        return directorKeyframe(target,c);
      },
      async issueOrders(orders,c){
        return advanceDirector({to:frontline.time,orders},c);
      },
      async planCityAdvance(input){
        if(!exportLoaded||!frontline.modelData)throw Error('Start battle first');
        await ensureDirectorMinorCities();
        const allCities=[...telemetryCities(),...(frontline.scene?.cities||[])];
        const searchBounds=frontline.scene?.political?.overviewBounds??frontline.modelData.bounds;
        const target=input.pickedWorld
          ?{name:input.city,x:input.pickedWorld[0],y:input.pickedWorld[1]}
          :resolveTargetCity(input.city,allCities,searchBounds);
        if(!target){
          const sample=allCities
            .filter(c=>c&&c.x>=frontline.modelData.bounds[0]&&c.x<=frontline.modelData.bounds[2]&&c.y>=frontline.modelData.bounds[1]&&c.y<=frontline.modelData.bounds[3])
            .slice(0,8)
            .map(c=>c.zhName||c.name)
            .filter(Boolean)
            .join('、');
          throw Error(`未在当前战区找到城市「${input.city}」${sample?`（参考：${sample}）`:''}`);
        }
        await maybeExpandActiveGrid([target.x,target.y,target.x,target.y]);
        const plan=planCityAdvancePressure(
          frontline.modelData,
          index=>frontline.gridPhi(index),
          target,
          {
            factions:frontline.activeFactions(),
            side:input.side,
            duration:input.duration,
            pressure:input.pressure,
            allowDistant:input.allowDistant,
            guaranteed:input.guaranteed,
            untilTarget:input.untilTarget,
            staged:input.staged,
            ...(typeof input.maxDistanceKm==='number'&&Number.isFinite(input.maxDistanceKm)&&input.maxDistanceKm>0?{maxDistanceMetres:input.maxDistanceKm*1000}:{}),
            candidates:allCities
          }
        );
        return{
          city:plan.city,
          side:plan.side,
          actor:plan.actor,
          point:plan.point,
          target:plan.target,
          pressure:plan.pressure,
          duration:plan.duration,
          ...(plan.untilTarget?{untilTarget:true}:{}),
          ...(plan.guaranteed?{guaranteed:true}:{}),
          sectorMetres:plan.sectorMetres,
          frontDistanceKm:plan.frontDistanceKm,
          maxFrontDistanceKm:plan.maxFrontDistanceKm,
          ...(plan.cityWaypoints?{cityWaypoints:plan.cityWaypoints}:{})
        };
      },
      async planPincer(input:{point:[number,number];side?:'red'|'blue';pressure?:number;duration?:number}){
        if(!exportLoaded||!frontline.modelData)throw Error('Start battle first');
        await maybeExpandActiveGrid([input.point[0],input.point[1],input.point[0],input.point[1]]);
        const plan=planSinglePointPincer(
          frontline.modelData,
          index=>frontline.gridPhi(index),
          {x:input.point[0],y:input.point[1]},
          {
            factions:frontline.activeFactions(),
            side:input.side,
            pressure:input.pressure,
            duration:input.duration
          }
        );
        return{
          side:plan.side,
          actor:plan.actor,
          target:[plan.target.x,plan.target.y] as [number,number],
          pressure:plan.pressure,
          duration:plan.duration,
          items:plan.items.map(it=>({
            point:[it.point!.x,it.point!.y] as [number,number],
            target:[it.target!.x,it.target!.y] as [number,number],
            startOffset:it.startOffset??0,
            duration:it.duration??plan.duration,
            pressure:it.pressure??plan.pressure
          }))
        };
      },
      async applyDynamics(dynamics){
        if(!exportLoaded)throw Error('Start battle first');
        applyDirectorDynamics(dynamics);
        return directorTelemetry({width:state.width,height:state.height});
      },
      async writeSituation(entry,cfg){
        if(!exportLoaded)throw Error('Start battle first');
        frontline.writeSituation(entry);
        const c:FrameConfig=cfg||{width:state.width,height:state.height,overlay:true};
        applyFrame(c);
        return directorKeyframe(frontline.time,c);
      },
      async setCamera(kf,c){
        if(!exportLoaded)throw Error('Start battle first');
        applyFrame(c);
        deps.clearRenderTimer();
        const cam=directorCamera(kf,c);
        if(frontline.scene?.peacetime&&(kf.mode==='focus'||kf.mode==='overview')){
          syncPeacetimeBounds(cameraViewportBounds(cam,c.width,c.height));
        }
        compiledPlan?.tracker.reset(cam);
        return directorKeyframe(frontline.time,c,cam);
      },
      async getTelemetry() {
        if (!exportLoaded) throw Error('Start battle first');
        return collectBattleTelemetry(frontline, camera, state.width, state.height, telemetryCities(), combatLayer.data?.aliases || {}, deps.isGlobeActive() ? globe : null);
      },
    },
    dispose() {
      deps.disposeLoop();
      frontline.dispose();
      disposeEventSurface();
      disposeMarkerLabelSurface();
      deps.getGpu()?.gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };

  return { waitUntil, waitForSimulationAt, composeRecordFrame, renderAPI };
}
