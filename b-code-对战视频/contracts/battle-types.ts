import type {
  Bounds,
  Camera,
  FractalModel,
  FractalView,
  Guidance,
  GridModel as BaseGridModel,
  MapState as BaseMapState,
  PackedCurves,
  Point,
  Rings,
  TerritoryOverrideMap,
} from '../../../2026-052-NomosCore/b-code-图引擎/src/types.js';
import type { GlobeFrame } from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import type { RenderAPI } from '../../b-code-对战宿主/contracts/index.js';
import type { VideoRenderAPI } from '../../b-code-对战宿主/contracts/video-mode.js';
import type { BattleChronicleEvent } from './battle-script.js';
import type { BattleMapMarkerKind } from './map-markers.js';
import type { FactionTransition, WarFactions } from './settlement.js';
import type { TickCache } from '../viewer/frontline-sample.js';
import type { ControlRegionData, ZoneExportCheckpoint } from '../viewer/control-zones.js';

export type {
  Bounds,
  Camera,
  FractalModel,
  FractalView,
  Guidance,
  PackedCurves,
  Point,
  Rings,
  TerritoryOverrideMap,
};

export interface MapState extends BaseMapState {
  situationStyle?: number;
  situationBoxStyle?: string;
  globeFrame?: GlobeFrame | null;
  gisMassReady?: boolean;
}

export interface Probe {
  level: number;
  owner: string;
  attraction: number;
  mobility: number;
  time: number;
}

export interface CurveStats {
  precisionLimited?: boolean;
  [key: string]: number | boolean | undefined;
}

export interface RenderedMessage {
  type: 'rendered';
  id: number;
  revision: number;
  time: number;
  viewKey: string;
  profileKey: string;
  metrics: Record<string, number>;
  groups: Record<string, PackedCurves>;
}

export interface ColorsMessage {
  occupationError?: string;
  type: 'colors';
  time: number;
  requestedTime: number;
  revision: number;
  rings: Rings;
  layers: Record<string, Rings>;
  versions: Record<string, number>;
  metrics: Record<string, number>;
  field?: Float32Array;
  occupation?: Float32Array;
  controlPaint?: Float32Array;
  paintRevision?: number;
  highlightAt?: number;
  frontBounds?: Bounds | null;
  activeFrontBounds?: Bounds | null;
  cityAttackArrows?: CityAttackArrow[];
  tugDrives?: {
    actor: number;
    x: number;
    y: number;
    tx: number;
    ty: number;
    start: number;
    duration: number;
    isCounter?: boolean;
    isPocket?: boolean;
  }[];
}

export interface CityAttackArrow {
  side: 'red' | 'blue';
  from: Point;
  to: Point;
  width: number;
  completedAt?: number;
}

export const CITY_ATTACK_ARROW_HOLD=1;
export const CITY_ATTACK_ARROW_FADE=.25;

export type CityAttackLayout=[halfWidth:number,spacing:number];
export interface CityAttackPath {
 from:Point;
 to:Point;
 start:number;
 coverageMetres?:number;
}

export interface CityAttackBranchProgress {
 path:CityAttackPath;
 active:boolean;
 retryAt:number;
 retries?:number;
 anchor?:Point;
 goal?:Point;
}

export interface CityAttackHold {
 driveIndex:number;
 path:CityAttackPath;
 completedAt:number;
 pressure:number;
}

export interface RenderRequest {
  type: 'render';
  id: number;
  revision: number;
  time: number;
  viewKey: string;
  profileKey: string;
  key: string;
  groups: Record<string, Rings>;
  versions: Record<string, number>;
  view: FractalView;
  enabled: boolean;
  metrics: Record<string, number>;
}

export interface ControlRegionEntry {
  id: string;
  code?: string;
  side: 0 | 1;
}

export interface SetEpochInput {
  type: 'set-epoch';
  epochIndex: number;
  model: GridModel;
  regionCodes?: ControlRegionEntry[] | (string | undefined)[];
  countryPolygons?: Record<string, Point[][][]>;
  prevSubjectRings?: Point[][];
  transition?: FactionTransition;
  prevFactions?: WarFactions;
  startSimTime?: number;
  time: number;
  revision: number;
  gpuMode?: boolean;
  skipOutput?: boolean;
  retainFromEpoch?: number;
}

export type WorkerInput =
  | { type: 'drive'; drive: Drive; time: number; revision: number; gpuMode?: boolean }
  | { type: 'drives'; drives: Drive[]; time: number; revision: number; gpuMode?: boolean }
  | { type: 'rewind'; time: number; revision: number; gpuMode?: boolean }
  | {
      type: 'regrid';
      epochIndex: number;
      time: number;
      model: GridModel;
      regionCodes?: ControlRegionEntry[] | (string | undefined)[];
      countryPolygons?: Record<string, [number, number][][][]>;
      revision: number;
      gpuMode?: boolean;
    }
  | SetEpochInput
  | { type: 'field-strength'; strength: number }
  | { type: 'temperature'; temperature: number; temperatureMin?: number; surgeKm?: number }
  | RenderRequest
  | { type: 'init-render'; model: FractalModel }
  | {
      type: 'init';
      batchExport?: boolean;
      model: GridModel;
      regionCodes?: ControlRegionEntry[] | (string | undefined)[];
      countryPolygons?: Record<string, [number, number][][][]>;
    }
  | { type: 'time'; time: number; revision: number; gpuMode?: boolean }
  | { type: 'read-field'; reply: MessagePort }
  | { type: 'probe'; id: number; x: number; y: number };

export type PackedDomainMask = {
  vertices: Float32Array<ArrayBuffer>;
  groups: {
    homeSide: number;
    quadFirst: number;
    bounds: Bounds;
    rings: { first: number; count: number }[];
  }[];
};

export type WorkerOutput = RenderedMessage | ColorsMessage | { type: 'ready' } | { type: 'probe'; id: number; value: Probe };

declare global {
  interface Window {
    nomos: any;
    nomosRender: VideoRenderAPI & Partial<RenderAPI>;
  }
}

export interface Drive {
  kind?: 'attack' | 'defend';
  pointPush?: boolean;
  encirclePush?: boolean;
  cityPush?: boolean;
  guaranteed?: boolean;
  untilTarget?: boolean;
  cityAttack?: { layout: CityAttackLayout; arrowWidth: number; lateralScale?: number; fullFront?: boolean };
  launchX?: number;
  launchY?: number;
  targetX?: number;
  targetY?: number;
  lengthMetres?: number;
  headingDegrees: number;
  x: number;
  y: number;
  sectorMetres: number;
  start: number;
  duration: number;
  actor: string;
  pressureGroundMetresPerSecond: number;
  rampSeconds: number;
}

export interface Dynamics {
  seed: number;
  stableSeconds: number;
  temperature: number;
  correlationGroundMetres: number;
  correlationSeconds: number;
  thermalSpeedGroundMetresPerSecond: number;
  fieldStrength?: number;
  temperatureStrength?: number;
  temperatureMin?: number;
  surgeKm?: number;
}

export interface GridModel extends BaseGridModel {
  sea?: number[] | Uint8Array;
  participants?: [string, string];
  factions?: WarFactions;
  countrySides?: Record<string, 0 | 1>;
  historicalYear?: number;
  trafficRevision?: string;
  landscapeModel?: 1;
  thermalDamping?: 1 | 2;
  drives: Drive[];
  dynamics: Dynamics;
  campaign: { enabled?: boolean; winner: string; start: number; duration: number };
  pocketGeography?: { capitals: number[]; externalEdges?: number[]; coastEdges?: number[] };
}

export interface SnapshotDrive {
  drive: Drive;
  actor: number;
  seedIdx: number;
  visualLen?: number;
}

export interface GridSnapshot {
  phi: Float32Array;
  changed: Float32Array;
  affected: Uint8Array;
  counterDrives?: SnapshotDrive[];
  counterBuilt?: Uint8Array;
  pocketAge?: Float32Array;
  nextPocketTick?: number;
  pocketDrives?: SnapshotDrive[];
  nextPocketDriveSeq?: number;
  driveCompletedAt?: number[];
  cityAttacks?: [driveIndex:number,{ branches:CityAttackBranchProgress[]; retryAt:number; cityReached:boolean }][];
  cityAttackScopes?: [driveIndex:number,cells:Uint8Array][];
  cityAttackHolds?: CityAttackHold[];
  fieldStrength?: number;
  temperatureStrength?: number;
  temperatureMin?: number;
  surgeKm?: number;
  nextSurgeTick?: number;
  heatS?: Float32Array;
  heatC?: Float32Array;
}

export interface SolverExportCheckpoint {
  regions?: ControlRegionData;
  epochIndex: number;
  startTick: number;
  tick: number;
  initial: Float32Array;
  initialChanged?: Float32Array;
  initialAffected?: Uint8Array;
  drives: Drive[];
  model: GridSnapshot;
  zones: ZoneExportCheckpoint;
  cache: [TickCache, TickCache];
}

export type ExportWorkerInput =
  | { type: 'save-round' | 'restore-round'; reply: MessagePort }
  | { type: 'capture-export'; reply: MessagePort; includeRegions?: boolean }
  | {
      type: 'restore-export';
      batchExport?: boolean;
      reply: MessagePort;
      saved: SolverExportCheckpoint;
      model: GridModel;
      regionCodes: ControlRegionEntry[] | (string | undefined)[];
      countryPolygons?: Record<string, Point[][][]>;
    }
  | { type: 'prefetch-export'; time: number };

export interface ScenarioSituation {
  id: string;
  time: number;
  title: string;
  text: string;
  point?: [number, number];
  to?: [number, number];
  side?: 'red' | 'blue' | 'neutral';
  marker?: BattleMapMarkerKind;
  countries?: string[];
  orderId?: string;
  scale?: number;
  angle?: number;
  curvature?: number;
}

export interface Scenario {
  duration: number;
  fps: number;
  resolution: [number, number];
  commands: Array<{
    id: string;
    start: number;
    duration: number;
    caption: string;
    kind?: 'attack' | 'defend' | 'pressure' | 'encircle';
    actor?: string;
    side?: 'red' | 'blue';
    point?: number[];
    target?: number[];
    pressure?: number;
    pointPush?: boolean;
    encirclePush?: boolean;
    cityPush?: boolean;
    cityAttack?: Drive['cityAttack'];
    guaranteed?: boolean;
    from?: number[];
    to?: number[];
    orderId?: string;
    orderKind?: string;
    sectorMetres?: number;
    pressureGroundMetresPerSecond?: number;
    lengthMetres?: number;
  }>;
  events: Array<{ id: string; time: number; duration: number; text: string; layer?: string }>;
  situations?: ScenarioSituation[];
  scriptOrders?: any[];
  [key: string]: any;
}

export interface Scene {
  bounds: Bounds;
  schemaVersion: number;
  peacetime?: boolean;
  showcase?: boolean;
  factions?: WarFactions;
  transitions?: FactionTransition[];
  cumulativeBorders?: Record<string, Point[][][]>;
  chronicles?: BattleChronicleEvent[];
  scenario: Scenario;
  political: {
    domain: any;
    borders: any[];
    countries?: Record<string, any>;
    administrativeDomain?: boolean;
    overviewBounds?: Bounds;
    globeOverviewBounds?: Bounds;
  };
  controlStyle: { colors: number[][]; opacity: number };
  cities: any[];
  [key: string]: any;
}
