/* Unified WebGL2 surface-baked styled event text-box layout & renderer:
 * deterministic world-space non-overlapping placement across concurrent events,
 * epicenter pins, sibling leader stems, combat arrows, and cities on both 3D globe and flat map. */
import {
  EventSurface,
  drawStyledEventBoxCanvas,
  eventTextUnits,
  measureEventBoxSpan,
  normalizeEventBoxStyle,
  resolveEventBoxStyle as resolveSituationBoxStyle,
  type CollisionDisc,
  type EventBoxStyle,
  type FrontlineSurfaceContext,
  type SurfaceEventSpec,
} from '../../../2026-052-NomosCore/b-code-图引擎/src/event-surface.js';
import type { GlobeCamera, GlobeFrame } from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import type { Bounds, Camera, MapState, Point, ScenarioSituation } from '../contracts/battle-types.js';
import {
  SITUATION_DISPLAY_SECONDS,
  resolveEventDisplayText,
  situationEndTime,
  type BattleOrderEntry,
} from '../contracts/battle-script.js';

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const clamp01 = (x: number) => clamp(x, 0, 1);

const MAX_ROT_RAD = (78 * Math.PI) / 180;
const DEG_TO_RAD = Math.PI / 180;

export interface WorldCityObstacle {
  x: number;
  y: number;
  name?: string;
  minor?: boolean;
  capital?: boolean;
  provincial?: boolean;
}

type Rect = { x: number; y: number; w: number; h: number };
type WorldSeg = { x0: number; y0: number; x1: number; y1: number };
type WorldDisc = { x: number; y: number; r: number };

export interface LockedWorldPose {
  key: string;
  id: string;
  text: string;
  subtext?: string;
  wx: number;
  wy: number;
  boxStyle: EventBoxStyle;
  boxOffsetX: number;
  boxOffsetY: number;
  boxW: number;
  boxH: number;
  boxRect: Rect;
  leaderSeg: WorldSeg;
  curvature: number;
  sideSign: 1 | -1;
  gapPx: number;
  anchorBias: number;
  rotRad: number;
  sizeScale: number;
  worldMeterPerDesignPx: number;
  worldDiscs: Array<{ x: number; y: number; r: number }>;
}

let sharedSurface: EventSurface | null = null;
let surfaceUnavailable = false;
const poseMemory = new Map<string, LockedWorldPose>();
const cityObstacleCache = new WeakMap<object, Rect>();
let lastFrontlinePtsKey = '';
let lastFrontlinePts = new Float64Array(0);
let lastFrontlineModel: FrontlineSurfaceContext['model'] | undefined;
let lastFrontlineBounds: Bounds | null = null;

function collectFrontlineZeroPoints(ctx?: FrontlineSurfaceContext | null): Float64Array {
  const m = ctx?.model;
  if (!m?.domain || !m.width || !m.height) return new Float64Array(0);
  const key = ctx?.versionKey || `model:${m.width}x${m.height}`;
  if (m === lastFrontlineModel && key === lastFrontlinePtsKey) return lastFrontlinePts;

  const w = m.width;
  const h = m.height;
  const b = m.bounds;
  const dx = (b[2] - b[0]) / Math.max(1, w - 1);
  const dy = (b[3] - b[1]) / Math.max(1, h - 1);
  const field = ctx?.field;
  const hasField = Boolean(field && field.length >= w * h * 5);
  const phiAt = (idx: number) => (hasField ? field![idx * 5] : (m.phi?.[idx] ?? 0));

  const pts: number[] = [];
  for (let gy = 0; gy < h; gy++) {
    const rowOff = gy * w;
    const wy = b[3] - gy * dy;
    for (let gx = 0; gx < w; gx++) {
      const idx = rowOff + gx;
      if (!m.domain[idx]) continue;
      const p0 = phiAt(idx);
      if (gx + 1 < w && m.domain[idx + 1]) {
        const p1 = phiAt(idx + 1);
        if ((p0 < 0 && p1 >= 0) || (p0 >= 0 && p1 < 0)) {
          const t = Math.abs(p1 - p0) > 1e-6 ? Math.abs(p0) / Math.abs(p1 - p0) : 0.5;
          pts.push(b[0] + (gx + t) * dx, wy);
        }
      }
      if (gy + 1 < h && m.domain[idx + w]) {
        const p2 = phiAt(idx + w);
        if ((p0 < 0 && p2 >= 0) || (p0 >= 0 && p2 < 0)) {
          const t = Math.abs(p2 - p0) > 1e-6 ? Math.abs(p0) / Math.abs(p2 - p0) : 0.5;
          pts.push(b[0] + gx * dx, wy - t * dy);
        }
      }
    }
  }
  lastFrontlinePtsKey = key;
  lastFrontlineModel = m;
  lastFrontlinePts = Float64Array.from(pts);
  lastFrontlineBounds = null;
  if (pts.length) {
    const bounds: Bounds = [pts[0], pts[1], pts[0], pts[1]];
    for (let i = 2; i < pts.length; i += 2) {
      bounds[0] = Math.min(bounds[0], pts[i]); bounds[2] = Math.max(bounds[2], pts[i]);
      bounds[1] = Math.min(bounds[1], pts[i + 1]); bounds[3] = Math.max(bounds[3], pts[i + 1]);
    }
    lastFrontlineBounds = bounds;
  }
  return lastFrontlinePts;
}

if (typeof document !== 'undefined' && document.fonts) {
  document.fonts.addEventListener('loadingdone', () => {
    poseMemory.clear();
  });
}

export function clearEventPoseCache() {
  poseMemory.clear();
}

export function captureEventPoses(): [string, LockedWorldPose][] {
  return [...poseMemory];
}

export function restoreEventPoses(poses: readonly [string, LockedWorldPose][]) {
  poseMemory.clear();
  for (const [key, pose] of poses) poseMemory.set(key, pose);
}

export function disposeEventSurface() {
  clearEventPoseCache();
  sharedSurface?.dispose();
  sharedSurface = null;
  surfaceUnavailable = false;
}

export {resolveSituationBoxStyle};

/** Computes a fixed world-metre size basis for events from theater bounds (independent of camera zoom/pan). */
export function computeTheaterMeterPerDesignPx(sceneBounds?: Bounds | null, fallbackBounds?: Bounds | null): number {
  const b = (sceneBounds && sceneBounds[2] > sceneBounds[0] && sceneBounds[3] > sceneBounds[1])
    ? sceneBounds
    : (fallbackBounds && fallbackBounds[2] > fallbackBounds[0] && fallbackBounds[3] > fallbackBounds[1])
      ? fallbackBounds
      : null;
  const bw = b ? b[2] - b[0] : 850_000;
  const bh = b ? b[3] - b[1] : 520_000;
  return clamp(Math.max((bw * 1.18) / 1920, (bh * 1.18) / 1080), 60, 12_000);
}

let lastCitySources: [unknown, unknown, unknown] | null = null;
let lastCollectedCities: WorldCityObstacle[] = [];

/** Collects static/theater-wide world cities deterministically (excluding zoom-transient minor tiles). */
export function collectWorldCities(citiesObj: any, scene?: any): WorldCityObstacle[] {
  const eu = citiesObj?.data?.cities;
  const gl = citiesObj?.globalData;
  const sc = scene?.cities;
  if (lastCitySources && lastCitySources[0] === eu && lastCitySources[1] === gl && lastCitySources[2] === sc) {
    return lastCollectedCities;
  }
  const rawLists = [eu, gl, sc];
  const out: WorldCityObstacle[] = [];
  const seen = new Set<string>();
  for (const list of rawLists) {
    if (!Array.isArray(list)) continue;
    for (const c of list) {
      if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) continue;
      const key = `${Math.round(c.x / 500)}:${Math.round(c.y / 500)}:${String(c.name || '')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        x: c.x,
        y: c.y,
        ...(c.name ? { name: String(c.name) } : {}),
        ...(c.minor ? { minor: true } : {}),
        ...(c.capital ? { capital: true } : {}),
        ...(c.provincial ? { provincial: true } : {}),
      });
    }
  }
  lastCitySources = [eu, gl, sc];
  lastCollectedCities = out;
  return out;
}

export function buildFrontlineSurfaceContext(frontline: any, combatActive: boolean): FrontlineSurfaceContext | undefined {
  if (!combatActive || !frontline?.modelData) return undefined;
  const cols = frontline.scene?.controlStyle?.colors;
  const sideColors: [[number, number, number], [number, number, number]] | undefined =
    Array.isArray(cols) && cols.length >= 7
      ? [[cols[2][0], cols[2][1], cols[2][2]], [cols[5][0], cols[5][1], cols[5][2]]]
      : undefined;
  const c = frontline.colors;
  const versionKey = c
    ? `${frontline.colorRevision ?? 0}:${c.revision ?? 0}:${c.versions?.owner ?? ''}:${c.time ?? 0}`
    : `init:${frontline.colorRevision ?? 0}`;
  return {
    field: c?.field,
    model: frontline.modelData,
    versionKey,
    sideColors,
  };
}

/** Resolves a unified (title + optional subtext) pair, or legacy single phrase. */
export function formatSurfaceEventPhrase(sit: Pick<ScenarioSituation, 'title' | 'text'>): string {
  return resolveEventDisplayText(sit).title;
}

export function projectEventPoint(
  wx: number,
  wy: number,
  camera: Camera,
  w: number,
  h: number,
  globe?: GlobeCamera | null,
  gFrame?: GlobeFrame | null
): { x: number; y: number; visible: boolean; limb?: number } {
  if (globe && gFrame) {
    const pr = globe.projectMercator(wx, wy, gFrame);
    return { x: pr.x, y: pr.y, visible: pr.visible && pr.limb >= -0.08, limb: pr.limb };
  }
  return { x: (wx - camera.x) / camera.scale + w / 2, y: (camera.y - wy) / camera.scale + h / 2, visible: true };
}

function boundsCenter(b: Bounds | null | undefined): [number, number] | null {
  if (!b || b.length < 4) return null;
  return [(b[0] + b[2]) * 0.5, (b[1] + b[3]) * 0.5];
}

function fallbackSideNum(side?: ScenarioSituation['side']): -1 | 0 | 1 | null {
  if (side === 'red') return -1;
  if (side === 'blue') return 1;
  if (side === 'neutral') return 0;
  return null;
}

function sampleFallbackSideAt(wx: number, wy: number, ctx?: FrontlineSurfaceContext | null, fallback: -1 | 0 | 1 = 0): -1 | 0 | 1 {
  const m = ctx?.model;
  if (!m?.domain || !m.width || !m.height) return fallback;
  const b = m.bounds;
  if (wx < b[0] || wx > b[2] || wy < b[1] || wy > b[3]) return fallback;
  const gx = Math.max(0, Math.min(m.width - 1, Math.round(((wx - b[0]) / Math.max(1, b[2] - b[0])) * (m.width - 1))));
  const gy = Math.max(0, Math.min(m.height - 1, Math.round(((b[3] - wy) / Math.max(1, b[3] - b[1])) * (m.height - 1))));
  const idx = gy * m.width + gx;
  if (!m.domain[idx]) return 0;
  const phi = ctx.field && ctx.field.length >= idx * 5 + 1 ? ctx.field[idx * 5] : (m.phi?.[idx] ?? 0);
  return phi < 0 ? -1 : 1;
}

function foldReadableAngle(rad: number, maxAbs = MAX_ROT_RAD): number {
  let a = ((rad + Math.PI) % (2 * Math.PI));
  if (a <= 0) a += 2 * Math.PI;
  a -= Math.PI;
  if (a > Math.PI * 0.5) a -= Math.PI;
  else if (a < -Math.PI * 0.5) a += Math.PI;
  return clamp(a, -maxAbs, maxAbs);
}

function hashIdAngle(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const u = ((h >>> 0) % 1000) / 1000;
  return (u * 2 - 1) * 0.42;
}

function sampleFrontlineTangentRad(wx: number, wy: number, ctx?: FrontlineSurfaceContext | null): number | null {
  const m = ctx?.model;
  if (!m?.domain || m.width < 3 || m.height < 3) return null;
  const b = m.bounds;
  if (wx < b[0] || wx > b[2] || wy < b[1] || wy > b[3]) return null;
  const w = m.width, h = m.height;
  const gx = clamp(Math.round(((wx - b[0]) / Math.max(1, b[2] - b[0])) * (w - 1)), 1, w - 2);
  const gy = clamp(Math.round(((b[3] - wy) / Math.max(1, b[3] - b[1])) * (h - 1)), 1, h - 2);
  if (!m.domain[gy * w + gx]) return null;
  const phiAt = (ix: number, iy: number) => {
    const idx = iy * w + ix;
    return ctx.field && ctx.field.length >= idx * 5 + 1 ? ctx.field[idx * 5] : (m.phi?.[idx] ?? 0);
  };
  const dpx = (phiAt(gx + 1, gy) - phiAt(gx - 1, gy)) * 0.5;
  const dpy = (phiAt(gx, gy - 1) - phiAt(gx, gy + 1)) * 0.5;
  if (Math.hypot(dpx, dpy) < 1e-2) return null;
  return foldReadableAngle(Math.atan2(dpx, -dpy), 1.05);
}

export type SituationCommandLike = {
  id?: string;
  orderId?: string;
  orderKind?: string;
  start: number;
  duration: number;
  kind?: string;
  point?: number[];
  pressure?: number;
  side?: 'red' | 'blue';
  from?: number[];
  to?: number[];
  sectorMetres?: number;
  pressureGroundMetresPerSecond?: number;
  lengthMetres?: number;
};

function orderAnchorPoints(o: BattleOrderEntry): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  if (o.point) pts.push([o.point[0], o.point[1]]);
  if (o.from) pts.push([o.from[0], o.from[1]]);
  if (o.to) pts.push([o.to[0], o.to[1]]);
  if (o.target) pts.push([o.target[0], o.target[1]]);
  if (o.origins) for (const p of o.origins) pts.push([p[0], p[1]]);
  if (o.vectors) for (const v of o.vectors) pts.push([v.from[0], v.from[1]], [v.to[0], v.to[1]]);
  if (o.targetPolyline) for (const p of o.targetPolyline) pts.push([p[0], p[1]]);
  if (o.launchPolyline) for (const p of o.launchPolyline) pts.push([p[0], p[1]]);
  return pts;
}

function measureOrderSpanAndAxis(o: BattleOrderEntry): { span: number; vx: number; vy: number; prongCount: number; polySegs: number } {
  let vx = 0, vy = 0, span = 0;
  if (o.kind === 'pressure' || o.kind === 'encircle') {
    if (o.point && o.target) {
      vx = o.target[0] - o.point[0];
      vy = o.target[1] - o.point[1];
      span = Math.hypot(vx, vy);
    }
    const p = typeof o.pressure === 'number' ? o.pressure : 50;
    return { span: Math.max(span, o.sectorMetres ?? (14000 + p * 120)), vx, vy, prongCount: 1, polySegs: 0 };
  }
  if (o.kind === 'attack' || o.kind === 'defend') {
    if (o.from && o.to) {
      vx = o.to[0] - o.from[0];
      vy = o.to[1] - o.from[1];
      span = Math.hypot(vx, vy);
    }
    return { span, vx, vy, prongCount: 1, polySegs: 0 };
  }
  if (o.kind === 'multi_attack') {
    if (o.vectors?.length) {
      for (const v of o.vectors) {
        const dx = v.to[0] - v.from[0], dy = v.to[1] - v.from[1];
        vx += dx; vy += dy;
        span = Math.max(span, Math.hypot(dx, dy));
      }
      return { span, vx, vy, prongCount: o.vectors.length, polySegs: 0 };
    }
    if (o.origins?.length && o.target) {
      for (const p of o.origins) {
        const dx = o.target[0] - p[0], dy = o.target[1] - p[1];
        vx += dx; vy += dy;
        span = Math.max(span, Math.hypot(dx, dy));
      }
      const pts = orderAnchorPoints(o);
      if (pts.length >= 2) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const p of pts) {
          if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
          if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
        }
        span = Math.max(span, Math.hypot(x1 - x0, y1 - y0));
      }
      return { span, vx, vy, prongCount: o.origins.length, polySegs: 0 };
    }
    return { span: 0, vx: 0, vy: 0, prongCount: 2, polySegs: 0 };
  }
  const poly = o.targetPolyline || [];
  if (poly.length >= 2) {
    vx = poly[poly.length - 1][0] - poly[0][0];
    vy = poly[poly.length - 1][1] - poly[0][1];
    let arcLen = 0;
    for (let i = 1; i < poly.length; i++) arcLen += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
    return { span: Math.max(arcLen, Math.hypot(vx, vy)), vx, vy, prongCount: poly.length, polySegs: poly.length - 1 };
  }
  return { span: 0, vx: 0, vy: 0, prongCount: 3, polySegs: 2 };
}

function resolveEventScaleAndAxis(
  sit: ScenarioSituation,
  wx: number,
  wy: number,
  orders: BattleOrderEntry[] | undefined,
  commands: SituationCommandLike[] | undefined,
  sceneBounds: Bounds | null | undefined,
  frontline: FrontlineSurfaceContext | null | undefined
): { sizeScale: number; preferredRotRad: number } {
  const theaterSpan = sceneBounds ? Math.hypot(sceneBounds[2] - sceneBounds[0], sceneBounds[3] - sceneBounds[1]) : 900000;
  const refSpan = Math.max(120000, theaterSpan * 0.22);
  const refSector = Math.max(20000, theaterSpan * 0.055);
  const sEnd = situationEndTime(sit);

  let linkedOrder: BattleOrderEntry | undefined;
  if (sit.orderId && orders?.length) {
    linkedOrder = orders.find(o => o.id === sit.orderId);
  }
  let matchingCmds: SituationCommandLike[] = [];
  if (sit.orderId && commands?.length) {
    matchingCmds = commands.filter(c => c.orderId === sit.orderId || c.id === sit.orderId);
  }

  if (!linkedOrder && !matchingCmds.length && orders?.length) {
    let bestD = 220000;
    for (const o of orders) {
      const oEnd = o.time + (o.duration ?? 24);
      if (o.time > sEnd + 1 || oEnd < sit.time - 3) continue;
      for (const p of orderAnchorPoints(o)) {
        const d = Math.hypot(p[0] - wx, p[1] - wy);
        if (d < bestD) { bestD = d; linkedOrder = o; }
      }
    }
  }
  if (!linkedOrder && !matchingCmds.length && commands?.length) {
    let bestD = 220000;
    let bestCmd: SituationCommandLike | undefined;
    for (const c of commands) {
      if (c.start > sEnd + 1 || c.start + c.duration < sit.time - 3) continue;
      for (const p of [c.from, c.to]) {
        if (!p) continue;
        const d = Math.hypot(p[0] - wx, p[1] - wy);
        if (d < bestD) { bestD = d; bestCmd = c; }
      }
    }
    if (bestCmd) {
      matchingCmds = bestCmd.orderId && commands ? commands.filter(c => c.orderId === bestCmd!.orderId) : [bestCmd];
    }
  }

  let sizeScale = 0.94;
  let axisRad: number | null = null;

  if (linkedOrder) {
    const info = measureOrderSpanAndAxis(linkedOrder);
    let kindFactor = 1.0;
    if (linkedOrder.kind === 'defend') kindFactor = 0.92;
    else if (linkedOrder.kind === 'multi_attack') kindFactor = 1.0 + 0.08 * Math.min(3, Math.max(1, info.prongCount - 1));
    else if (linkedOrder.kind === 'front_advance') kindFactor = 1.12 + 0.03 * Math.min(4, info.polySegs);

    const sector = linkedOrder.sectorMetres ?? refSector * 0.65;
    const spanRatio = info.span > 1 ? info.span / refSpan : 0.7;
    const reachFactor = Math.pow(clamp(spanRatio * 0.65 + (sector / refSector) * 0.35, 0.45, 2.0), 0.18);
    const opDur = linkedOrder.duration ?? SITUATION_DISPLAY_SECONDS;
    const opPress = (linkedOrder.kind === 'pressure' || linkedOrder.kind === 'encircle') ? 1400 + (linkedOrder.pressure ?? 50) * 52 : (linkedOrder.pressureGroundMetresPerSecond ?? 5200);
    const impulseFactor = Math.pow(clamp((opDur / 22) * (opPress / 5200), 0.45, 2.0), 0.12);
    sizeScale = clamp(kindFactor * reachFactor * impulseFactor, 0.82, 1.24);

    if (Math.hypot(info.vx, info.vy) > 5000) {
      const maxTilt = (linkedOrder.kind === 'defend' || linkedOrder.kind === 'front_advance') ? 1.26 : 1.12;
      axisRad = foldReadableAngle(Math.atan2(info.vy, info.vx), maxTilt);
    }
  } else if (matchingCmds.length) {
    const first = matchingCmds[0];
    const orderKind = first.orderKind || (matchingCmds.length >= 2 ? 'multi_attack' : first.kind || 'attack');
    let kindFactor = 1.0;
    if (orderKind === 'defend') kindFactor = 0.92;
    else if (orderKind === 'multi_attack') kindFactor = 1.0 + 0.08 * Math.min(3, Math.max(1, matchingCmds.length - 1));
    else if (orderKind === 'front_advance') kindFactor = 1.12 + 0.03 * Math.min(4, matchingCmds.length);

    let span = 0, vx = 0, vy = 0, maxSector = 0, maxDur = 0, maxPress = 0;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of matchingCmds) {
      if (c.sectorMetres) maxSector = Math.max(maxSector, c.sectorMetres);
      maxDur = Math.max(maxDur, c.duration || 0);
      if (c.pressureGroundMetresPerSecond) maxPress = Math.max(maxPress, c.pressureGroundMetresPerSecond);
      if (c.lengthMetres) span = Math.max(span, c.lengthMetres);
      if (c.from && c.to) {
        const dx = c.to[0] - c.from[0], dy = c.to[1] - c.from[1];
        vx += dx; vy += dy;
        span = Math.max(span, Math.hypot(dx, dy));
        for (const p of [c.from, c.to]) {
          if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
          if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
        }
      }
    }
    if (Number.isFinite(x0)) span = Math.max(span, Math.hypot(x1 - x0, y1 - y0));
    const sector = maxSector || refSector * 0.65;
    const spanRatio = span > 1 ? span / refSpan : 0.7;
    const reachFactor = Math.pow(clamp(spanRatio * 0.65 + (sector / refSector) * 0.35, 0.45, 2.0), 0.18);
    const impulseFactor = Math.pow(clamp(((maxDur || SITUATION_DISPLAY_SECONDS) / 22) * ((maxPress || 5200) / 5200), 0.45, 2.0), 0.12);
    sizeScale = clamp(kindFactor * reachFactor * impulseFactor, 0.82, 1.24);

    if (Math.hypot(vx, vy) > 5000) {
      axisRad = foldReadableAngle(Math.atan2(vy, vx), orderKind === 'defend' ? 1.26 : 1.12);
    }
  }

  if (typeof sit.scale === 'number' && Number.isFinite(sit.scale)) {
    sizeScale = clamp(sit.scale, 0.78, 1.25);
  }

  let preferredRotRad: number;
  if (typeof sit.angle === 'number' && Number.isFinite(sit.angle)) {
    preferredRotRad = foldReadableAngle(sit.angle * DEG_TO_RAD, MAX_ROT_RAD);
  } else if (axisRad !== null) {
    preferredRotRad = axisRad;
  } else {
    preferredRotRad = sampleFrontlineTangentRad(wx, wy, frontline) ?? hashIdAngle(sit.id);
  }

  return { sizeScale, preferredRotRad };
}

function pointRectDistance(px: number, py: number, r: Rect): number {
  const qx = clamp(px, r.x, r.x + r.w);
  const qy = clamp(py, r.y, r.y + r.h);
  return Math.hypot(px - qx, py - qy);
}

function distToSegment(px: number, py: number, s: WorldSeg): number {
  const dx = s.x1 - s.x0, dy = s.y1 - s.y0;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-6) return Math.hypot(px - s.x0, py - s.y0);
  const t = clamp01(((px - s.x0) * dx + (py - s.y0) * dy) / len2);
  return Math.hypot(px - (s.x0 + dx * t), py - (s.y0 + dy * t));
}

function segmentIntersectsRect(s: WorldSeg, r: Rect): boolean {
  const rx0 = r.x, ry0 = r.y, rx1 = r.x + r.w, ry1 = r.y + r.h;
  const dx = s.x1 - s.x0, dy = s.y1 - s.y0;
  let t0 = 0, t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, s.x0 - rx0],
    [dx, rx1 - s.x0],
    [-dy, s.y0 - ry0],
    [dy, ry1 - s.y0],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

function segmentRectDistance(s: WorldSeg, r: Rect): number {
  if (segmentIntersectsRect(s, r)) return 0;
  const rx0 = r.x, ry0 = r.y, rx1 = r.x + r.w, ry1 = r.y + r.h;
  return Math.min(
    pointRectDistance(s.x0, s.y0, r),
    pointRectDistance(s.x1, s.y1, r),
    distToSegment(rx0, ry0, s),
    distToSegment(rx1, ry0, s),
    distToSegment(rx0, ry1, s),
    distToSegment(rx1, ry1, s)
  );
}

function segmentsIntersect(a: WorldSeg, b: WorldSeg): boolean {
  const ccw = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
    (cy - ay) * (bx - ax) > (by - ay) * (cx - ax);
  if (Math.max(a.x0, a.x1) < Math.min(b.x0, b.x1) || Math.max(b.x0, b.x1) < Math.min(a.x0, a.x1)) return false;
  if (Math.max(a.y0, a.y1) < Math.min(b.y0, b.y1) || Math.max(b.y0, b.y1) < Math.min(a.y0, a.y1)) return false;
  return (
    ccw(a.x0, a.y0, b.x0, b.y0, b.x1, b.y1) !== ccw(a.x1, a.y1, b.x0, b.y0, b.x1, b.y1) &&
    ccw(a.x0, a.y0, a.x1, a.y1, b.x0, b.y0) !== ccw(a.x0, a.y0, a.x1, a.y1, b.x1, b.y1)
  );
}

function rectOverlapPenalty(a: Rect, b: Rect, marginM: number, worldMPerPx: number, basePenalty: number): number {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + marginM;
  if (ox <= 0) return 0;
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + marginM;
  if (oy <= 0) return 0;
  const minPenPx = Math.min(ox, oy) / worldMPerPx;
  const areaPen = (ox / worldMPerPx) * (oy / worldMPerPx);
  return basePenalty + minPenPx * 95 + Math.sqrt(areaPen) * 36;
}

function collectWorldArrowSegmentsAt(
  evalTime: number,
  dur: number,
  orders: BattleOrderEntry[] | undefined,
  commands: SituationCommandLike[] | undefined,
  fallbackArrows: Array<{ from: { x: number; y: number }; to: { x: number; y: number }; start: number; duration: number }> | undefined
): WorldSeg[] {
  const segs: WorldSeg[] = [];
  const t0 = evalTime - 1.5;
  const t1 = evalTime + dur + 1.5;

  if (orders?.length) {
    for (const o of orders) {
      const oEnd = o.time + (o.duration ?? 24);
      if (o.time > t1 || oEnd < t0) continue;
      if ((o.kind === 'attack' || o.kind === 'defend') && o.from && o.to) {
        segs.push({ x0: o.from[0], y0: o.from[1], x1: o.to[0], y1: o.to[1] });
      } else if (o.kind === 'multi_attack') {
        if (o.vectors?.length) {
          for (const v of o.vectors) segs.push({ x0: v.from[0], y0: v.from[1], x1: v.to[0], y1: v.to[1] });
        } else if (o.origins?.length && o.target) {
          for (const p of o.origins) segs.push({ x0: p[0], y0: p[1], x1: o.target[0], y1: o.target[1] });
        }
      } else if (o.kind === 'front_advance' && o.targetPolyline && o.targetPolyline.length >= 2) {
        for (let i = 1; i < o.targetPolyline.length; i++) {
          segs.push({
            x0: o.targetPolyline[i - 1][0],
            y0: o.targetPolyline[i - 1][1],
            x1: o.targetPolyline[i][0],
            y1: o.targetPolyline[i][1],
          });
        }
      }
    }
  }

  if (commands?.length) {
    for (const c of commands) {
      if (orders?.length && c.orderId) continue;
      if (c.start > t1 || c.start + c.duration < t0) continue;
      if (c.from && c.to) segs.push({ x0: c.from[0], y0: c.from[1], x1: c.to[0], y1: c.to[1] });
    }
  }

  if (!orders?.length && !commands?.length && fallbackArrows?.length) {
    for (const a of fallbackArrows) {
      if (a.start > t1 || a.start + a.duration < t0) continue;
      segs.push({ x0: a.from.x, y0: a.from.y, x1: a.to.x, y1: a.to.y });
    }
  }
  return segs;
}

function cityWorldRect(city: WorldCityObstacle, worldMPerPx: number): Rect {
  const approxUnits = Math.max(2, eventTextUnits(city.name || ''));
  const scaleF = city.capital ? 1.15 : city.provincial ? 1.05 : city.minor ? 0.8 : 0.98;
  const w = (16 + approxUnits * 11.5) * scaleF * worldMPerPx;
  const h = 22 * scaleF * worldMPerPx;
  return {
    x: city.x - 7 * scaleF * worldMPerPx,
    y: city.y - h * 0.5,
    w,
    h,
  };
}

function cityRectKeyed(city: WorldCityObstacle, worldMPerPx: number): Rect {
  if (typeof city === 'object' && city !== null && worldMPerPx === Math.round(worldMPerPx)) {
    const cached = cityObstacleCache.get(city);
    if (cached) return cached;
  }
  return cityWorldRect(city, worldMPerPx);
}

export interface DiplomaticCaption extends ScenarioSituation {
  captionEnd: number;
  captionWorldScale?: number;
  subtext?: string;
  duration?: number;
}

export type MapCaption = ScenarioSituation | DiplomaticCaption | {
  id: string;
  time: number;
  duration?: number;
  title: string;
  text?: string;
  subtext?: string;
  point?: Point;
  side?: 'red' | 'blue' | 'neutral';
  orderId?: string;
  scale?: number;
  angle?: number;
  curvature?: number;
  captionEnd?: number;
  captionWorldScale?: number;
};

export interface SolveWorldPoseOptions {
  allSituations?: MapCaption[];
  fallbackBounds?: Bounds | null;
  sceneBounds?: Bounds | null;
  sceneBoundsAt?: (time: number) => Bounds | null | undefined;
  frontline?: FrontlineSurfaceContext | null;
  orders?: BattleOrderEntry[];
  commands?: SituationCommandLike[];
  worldCities?: WorldCityObstacle[];
  boxStyle?: EventBoxStyle;
  textAtAnchor?: boolean;
  arrows?: Array<{ from: { x: number; y: number }; to: { x: number; y: number }; start: number; duration: number }>;
  worldMeterPerDesignPx?: number;
}

function coverageCorners([west, south, east, north]: Bounds, pad: number): Point[] {
  return [[west - pad, south - pad], [west - pad, north + pad], [east + pad, south - pad], [east + pad, north + pad]];
}

export function battleFrontCoveragePoints(frontline: FrontlineSurfaceContext | undefined): Point[] {
  const model = frontline?.model;
  if (model && collectFrontlineZeroPoints(frontline).length && lastFrontlineBounds) {
    const b = model.bounds;
    const pad = 2 * Math.max((b[2] - b[0]) / Math.max(1, model.width - 1), (b[3] - b[1]) / Math.max(1, model.height - 1));
    return coverageCorners(lastFrontlineBounds, pad);
  }
  return [];
}

export function battleSituationCoveragePoints(situation: ScenarioSituation, opts: SolveWorldPoseOptions): Point[] {
  const pose = solveEventWorldPose(situation, opts);
  if (!pose) return [];
  const { x, y, w, h } = pose.boxRect;
  const pad = pose.worldMeterPerDesignPx * 12;
  return [
    ...coverageCorners([x, y, x + w, y + h], pad),
    ...coverageCorners([pose.wx, pose.wy, pose.wx, pose.wy], pad),
    [pose.leaderSeg.x1, pose.leaderSeg.y1],
  ];
}

function captionDisplay(sit: MapCaption): { title: string; subtext?: string } {
  if ('subtext' in sit && sit.subtext !== undefined) {
    const title = sit.title.trim().replace(/\s+/g, ' ');
    const subtext = sit.subtext.trim().replace(/\s+/g, ' ');
    return { title, ...(subtext && subtext !== title ? { subtext } : {}) };
  }
  return resolveEventDisplayText({ title: sit.title, text: sit.text });
}

function captionEnd(sit: MapCaption): number {
  if ('captionEnd' in sit && typeof sit.captionEnd === 'number' && Number.isFinite(sit.captionEnd)) {
    return sit.captionEnd;
  }
  if ('duration' in sit && typeof sit.duration === 'number' && Number.isFinite(sit.duration) && sit.duration > 0) {
    return sit.time + sit.duration;
  }
  return situationEndTime(sit);
}

function situationGeometry(situation: MapCaption, opts: SolveWorldPoseOptions) {
  const eventBounds = opts.sceneBoundsAt?.(situation.time);
  const sceneBounds = eventBounds ?? opts.sceneBounds;
  const fallbackBounds = eventBounds ?? opts.fallbackBounds;
  return {
    point: situation.point ?? boundsCenter(fallbackBounds) ?? boundsCenter(sceneBounds),
    sceneBounds,
    worldMPerPx: 'captionWorldScale' in situation && typeof situation.captionWorldScale === 'number'
      ? situation.captionWorldScale
      : opts.worldMeterPerDesignPx ?? computeTheaterMeterPerDesignPx(sceneBounds, fallbackBounds),
  };
}

function compareSituationPriority(a: MapCaption, b: MapCaption, sizeA: number, sizeB: number): number {
  if (a.time !== b.time) return a.time - b.time;
  if (sizeB !== sizeA) return sizeB - sizeA;
  return a.id.localeCompare(b.id);
}

const DIRECTION_ANGLES_DEG = [
  -90, 90, 0, 180,
  -60, -120, 60, 120,
  -30, -150, 30, 150,
  -45, -135, 45, 135,
  -75, -105, 75, 105,
  -15, -165, 15, 165,
];
const GAP_RINGS_PX = [14, 28, 48, 74, 106, 144, 190];

function boxCoverageDiscs(boxRect: Rect, worldMPerPx: number): WorldDisc[] {
  const r = Math.max(12 * worldMPerPx, boxRect.h * 0.5);
  const count = Math.max(3, Math.ceil(boxRect.w / Math.max(1, r * 1.15)));
  const cy = boxRect.y + boxRect.h * 0.5;
  const discs: WorldDisc[] = [];
  for (let i = 0; i < count; i++) {
    const u = count === 1 ? 0.5 : i / (count - 1);
    const x = boxRect.x + r * 0.4 + u * Math.max(0, boxRect.w - r * 0.8);
    discs.push({ x, y: cy, r });
  }
  return discs;
}

/**
 * Solves and caches a deterministic non-overlapping world-space pose for a styled event text box
 * based strictly on world obstacles (active sibling event boxes, sibling pins & leaders, arrows, and cities).
 * Never depends on viewport size, camera pan/zoom/orbit, or HUD cards.
 */
export function solveEventWorldPose(
  sit: MapCaption,
  opts: SolveWorldPoseOptions,
  visiting = new Set<string>()
): LockedWorldPose | null {
  const { title: text, subtext } = captionDisplay(sit);
  if (!text) return null;

  const { point: pt, sceneBounds, worldMPerPx } = situationGeometry(sit, opts);
  if (!pt) return null;
  const wx = pt[0], wy = pt[1];
  const boxStyle = normalizeEventBoxStyle(opts.boxStyle);
  const worldCities = opts.worldCities;
  const sitEnd = captionEnd(sit);
  const overlapping = (opts.allSituations ?? []).filter(event =>
    event.id !== sit.id && event.time < sitEnd && captionEnd(event) > sit.time
  );

  const cacheKey = JSON.stringify([
    'box-v2',
    boxStyle,
    sit.id,
    text,
    subtext ?? '',
    Math.round(wx),
    Math.round(wy),
    typeof sit.scale === 'number' && Number.isFinite(sit.scale) ? Number(sit.scale.toFixed(3)) : null,
    Math.round(worldMPerPx),
    worldCities?.length ? 1 : 0,
    overlapping.map(event => {
      const d = captionDisplay(event);
      return [event.id, event.time, event.point, d.title, d.subtext ?? '', event.scale,
        'captionWorldScale' in event ? event.captionWorldScale : undefined];
    }),
  ]);

  const hit = poseMemory.get(cacheKey);
  if (hit) return hit;

  const { sizeScale, preferredRotRad } = resolveEventScaleAndAxis(
    sit as ScenarioSituation, wx, wy, opts.orders, opts.commands, sceneBounds, opts.frontline
  );

  const baseMeasure = measureEventBoxSpan(text, sizeScale, 0, -56, boxStyle, subtext);
  const boxW = baseMeasure.boxW;
  const boxH = baseMeasure.boxH;
  const hw = boxW * 0.5;
  const hh = boxH * 0.5;

  const activeSiblings = overlapping.filter(event =>
    situationGeometry(event, opts).point && captionDisplay(event).title);
  const siblingScale = new Map<string, number>();
  const getSize = (s: MapCaption) => {
    let sc = siblingScale.get(s.id);
    if (sc === undefined) {
      const geometry = situationGeometry(s, opts);
      sc = resolveEventScaleAndAxis(s as ScenarioSituation, ...geometry.point!, opts.orders, opts.commands, geometry.sceneBounds, opts.frontline).sizeScale;
      siblingScale.set(s.id, sc);
    }
    return sc;
  };
  siblingScale.set(sit.id, sizeScale);

  activeSiblings.sort((a, b) => compareSituationPriority(a, b, getSize(a), getSize(b)));

  const siblingBoxes: Array<{ rect: Rect; leader: WorldSeg }> = [];
  const siblingPins: Array<{ x: number; y: number; sizeScale: number }> = [];
  visiting.add(sit.id);
  for (const sib of activeSiblings) {
    const sibScale = getSize(sib);
    const sibPt = situationGeometry(sib, opts).point!;
    siblingPins.push({ x: sibPt[0], y: sibPt[1], sizeScale: sibScale });
    if (!visiting.has(sib.id) && compareSituationPriority(sib, sit, sibScale, sizeScale) < 0) {
      const sibPose = solveEventWorldPose(sib, opts, visiting);
      if (sibPose) {
        siblingBoxes.push({ rect: sibPose.boxRect, leader: sibPose.leaderSeg });
      }
    }
  }
  visiting.delete(sit.id);

  let meanWy = wy;
  if (activeSiblings.length) {
    let sumY = wy;
    for (const s of activeSiblings) sumY += situationGeometry(s, opts).point![1];
    meanWy = sumY / (activeSiblings.length + 1);
  }
  const preferNorth = !activeSiblings.length || wy >= meanWy;

  const searchRadiusM = 580 * worldMPerPx;
  const majorCities: Rect[] = [];
  const minorCities: Rect[] = [];
  if (worldCities) {
    for (const c of worldCities) {
      if (Math.abs(c.x - wx) > searchRadiusM + 360 * worldMPerPx || Math.abs(c.y - wy) > searchRadiusM + 140 * worldMPerPx) continue;
      const r = cityRectKeyed(c, worldMPerPx);
      if (c.minor) minorCities.push(r);
      else majorCities.push(r);
    }
  }

  const arrowSegs = collectWorldArrowSegmentsAt(sit.time, SITUATION_DISPLAY_SECONDS, opts.orders, opts.commands, opts.arrows);
  const frontlinePts = collectFrontlineZeroPoints(opts.frontline);
  const frontMarginM = 18 * worldMPerPx;
  const arrowHalfWM = 12 * worldMPerPx;
  const siblingMarginM = 12 * worldMPerPx;
  const cityMarginM = 6 * worldMPerPx;
  const axisCos = Math.cos(preferredRotRad);
  const axisSin = Math.sin(preferredRotRad);

  const computeOffset = (angleDeg: number, gapPx: number) => {
    const rad = angleDeg * DEG_TO_RAD;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const reach = 1 / Math.max(Math.abs(ux) / Math.max(1, hw), Math.abs(uy) / Math.max(1, hh));
    let ox = ux * (reach + gapPx);
    let oy = uy * (reach + gapPx);
    // Ensure Euclidean distance from pin (0, 0) to box AABB is at least gapPx * 0.94
    const nearX = clamp(0, ox - hw, ox + hw);
    const nearY = clamp(0, oy - hh, oy + hh);
    const edgeDist = Math.hypot(nearX, nearY);
    if (edgeDist < gapPx * 0.94) {
      const push = gapPx * 0.94 - edgeDist;
      ox += ux * push;
      oy += uy * push;
    }
    return { ox, oy, ux, uy };
  };

  let bestOx = 0;
  let bestOy = -(hh + 18);
  let bestGap = 18;
  let bestRect: Rect = {
    x: wx - hw * worldMPerPx,
    y: wy - (bestOy + hh) * worldMPerPx,
    w: boxW * worldMPerPx,
    h: boxH * worldMPerPx,
  };
  let bestLeader: WorldSeg = { x0: wx, y0: wy, x1: wx, y1: wy + 18 * worldMPerPx };
  let bestScore = Infinity;

  const evaluateCandidate = (angleDeg: number, gapPx: number) => {
    const { ox, oy, ux, uy } = computeOffset(angleDeg, gapPx);
    const m = measureEventBoxSpan(text, sizeScale, ox, oy, boxStyle);
    const boxRect: Rect = {
      x: wx + (ox - hw) * worldMPerPx,
      y: wy - (oy + hh) * worldMPerPx,
      w: boxW * worldMPerPx,
      h: boxH * worldMPerPx,
    };
    const leaderSeg: WorldSeg = {
      x0: wx,
      y0: wy,
      x1: wx + m.anchorX * worldMPerPx,
      y1: wy - m.anchorY * worldMPerPx,
    };

    // Soft preferences: keep leader short, gently favor North/South over extreme diagonals, avoid arrow axis
    const verticalBias = preferNorth ? (uy > 0.2 ? 6 : 0) : (uy < -0.2 ? 6 : 0);
    const axisAlignment = Math.abs(ux * axisCos - uy * axisSin) * 5;
    const diagonalBias = Math.abs(Math.abs(ux) - Math.abs(uy)) < 0.25 ? 2.5 : 0;
    const soft = gapPx * 0.62 + verticalBias + axisAlignment + diagonalBias;
    if (soft >= bestScore) return false;

    let hard = 0;

    // 1. Earlier-priority concurrent sibling boxes + leaders
    for (let i = 0; i < siblingBoxes.length; i++) {
      const sb = siblingBoxes[i];
      hard += rectOverlapPenalty(boxRect, sb.rect, siblingMarginM, worldMPerPx, 2800);
      const dSibLeader = segmentRectDistance(sb.leader, boxRect);
      if (dSibLeader < 8 * worldMPerPx) {
        hard += 680 + (8 - dSibLeader / worldMPerPx) * 65;
      }
      const dCandLeader = segmentRectDistance(leaderSeg, sb.rect);
      if (dCandLeader < 6 * worldMPerPx) {
        hard += 680 + (6 - dCandLeader / worldMPerPx) * 65;
      }
      if (segmentsIntersect(leaderSeg, sb.leader)) {
        hard += 920;
      }
      if (hard + soft >= bestScore) return false;
    }

    // 2. Active sibling epicenter pins
    for (let i = 0; i < siblingPins.length; i++) {
      const pin = siblingPins[i];
      const minD = 15 * pin.sizeScale * worldMPerPx;
      const d = pointRectDistance(pin.x, pin.y, boxRect);
      if (d < minD) {
        hard += 1400 + (minD - d) / worldMPerPx * 90;
        if (hard + soft >= bestScore) return false;
      }
    }

    // 3. World cities
    for (let i = 0; i < majorCities.length; i++) {
      const pen = rectOverlapPenalty(boxRect, majorCities[i], cityMarginM, worldMPerPx, 520);
      if (pen > 0) {
        hard += pen;
        if (hard + soft >= bestScore) return false;
      }
    }
    for (let i = 0; i < minorCities.length; i++) {
      const pen = rectOverlapPenalty(boxRect, minorCities[i], cityMarginM * 0.7, worldMPerPx, 280);
      if (pen > 0) {
        hard += pen;
        if (hard + soft >= bestScore) return false;
      }
    }

    // 4. Combat arrows & tactical order vectors
    for (let i = 0; i < arrowSegs.length; i++) {
      const dM = segmentRectDistance(arrowSegs[i], boxRect);
      if (dM < arrowHalfWM) {
        hard += 380 + ((arrowHalfWM - dM) / worldMPerPx) * 58;
        if (hard + soft >= bestScore) return false;
      }
    }

    // 5. Active frontline zero-contour (avoid covering the fighting front & anchors)
    if (frontlinePts.length >= 2) {
      const rx0 = boxRect.x - frontMarginM;
      const ry0 = boxRect.y - frontMarginM;
      const rx1 = boxRect.x + boxRect.w + frontMarginM;
      const ry1 = boxRect.y + boxRect.h + frontMarginM;
      let minFrontDist = frontMarginM;
      let hitCount = 0;
      for (let i = 0; i < frontlinePts.length; i += 2) {
        const fx = frontlinePts[i];
        const fy = frontlinePts[i + 1];
        if (fx < rx0 || fx > rx1 || fy < ry0 || fy > ry1) continue;
        const d = pointRectDistance(fx, fy, boxRect);
        if (d < frontMarginM) {
          hitCount++;
          if (d < minFrontDist) minFrontDist = d;
        }
      }
      if (hitCount > 0) {
        hard += 1100 + ((frontMarginM - minFrontDist) / worldMPerPx) * 85 + Math.min(8, hitCount) * 45;
        if (hard + soft >= bestScore) return false;
      }
    }

    const total = hard + soft;
    if (total < bestScore) {
      bestScore = total;
      bestOx = ox;
      bestOy = oy;
      bestGap = gapPx;
      bestRect = boxRect;
      bestLeader = leaderSeg;
    }
    return hard === 0 && gapPx <= 20 && soft <= 16;
  };

  // All events now render copperplate medallions at (0, 0). Keep room for the medal at the end of the leader.
  const badgeClearance = 35;
  outer: for (const gap of GAP_RINGS_PX) {
    for (const angleDeg of DIRECTION_ANGLES_DEG) {
      if (evaluateCandidate(angleDeg, gap + badgeClearance)) break outer;
    }
  }

  const pose: LockedWorldPose = {
    key: cacheKey,
    id: sit.id,
    text,
    ...(subtext ? { subtext } : {}),
    wx,
    wy,
    boxStyle,
    boxOffsetX: bestOx,
    boxOffsetY: bestOy,
    boxW,
    boxH,
    boxRect: bestRect,
    leaderSeg: bestLeader,
    curvature: 0,
    sideSign: bestOy <= 0 ? 1 : -1,
    gapPx: bestGap,
    anchorBias: clamp(bestOx / Math.max(1, boxW), -0.55, 0.55),
    rotRad: 0,
    sizeScale,
    worldMeterPerDesignPx: worldMPerPx,
    worldDiscs: boxCoverageDiscs(bestRect, worldMPerPx),
  };

  if (poseMemory.size >= 512) poseMemory.delete(poseMemory.keys().next().value!);
  poseMemory.set(cacheKey, pose);
  return pose;
}

function drawCanvasFallbackSituations(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  specs: Array<SurfaceEventSpec & { sx: number; sy: number }>,
  effScale: number,
  rw: number,
  rh: number,
  frontline?: FrontlineSurfaceContext | null
) {
  const maxScreenFontPx = Math.max(24, rh * 0.032);
  const maxScreenSpanW = rw * 0.38;
  const maxScreenSpanH = rh * 0.32;

  for (const ev of specs) {
    const style = normalizeEventBoxStyle(ev.boxStyle);
    const ox = ev.boxOffsetX ?? 0;
    const oy = ev.boxOffsetY ?? -56;
    const m = measureEventBoxSpan(ev.text, ev.sizeScale ?? 1, ox, oy, style, ev.subtext);
    const rawDs = ev.worldMeterPerDesignPx / Math.max(1e-3, effScale);
    const rawFontPx = m.fontSize * rawDs;
    let capRatio = rawFontPx > maxScreenFontPx ? maxScreenFontPx / rawFontPx : 1;
    const rawSpanW = m.boxW * rawDs;
    const rawSpanH = m.boxH * rawDs;
    if (rawSpanW > maxScreenSpanW) capRatio = Math.min(capRatio, maxScreenSpanW / rawSpanW);
    if (rawSpanH > maxScreenSpanH) capRatio = Math.min(capRatio, maxScreenSpanH / rawSpanH);
    const ds = rawDs * capRatio;
    const screenFontPx = rawFontPx * capRatio;
    if (screenFontPx <= 1.8) continue;
    const microFade = screenFontPx >= 5.0 ? 1 : clamp01((screenFontPx - 1.8) / 3.2);
    const alpha = ev.alpha * microFade;
    if (alpha <= 0.005) continue;

    const side = ev.fallbackSide !== 0
      ? ev.fallbackSide
      : sampleFallbackSideAt(ev.wx, ev.wy, frontline, ev.fallbackSide);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(ev.sx, ev.sy);
    drawStyledEventBoxCanvas(ctx, m, side, ds, ev.accent);
    ctx.restore();
  }
}

export function renderUnifiedEventBoxes(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  specs: Array<SurfaceEventSpec & { sx: number; sy: number }>,
  camera: Camera,
  gFrame: GlobeFrame | null,
  rw: number,
  rh: number,
  effScale: number,
  frontline?: FrontlineSurfaceContext | null
) {
  if (!specs.length) return;
  if (!sharedSurface && !surfaceUnavailable) {
    try {
      sharedSurface = new EventSurface();
    } catch {
      surfaceUnavailable = true;
    }
  }
  if (sharedSurface) {
    const dpr = Math.max(1, ctx.canvas.width / rw);
    sharedSurface.render(specs, camera, gFrame, rw, rh, dpr);
    ctx.drawImage(sharedSurface.canvas, 0, 0, rw, rh);
    return;
  }
  drawCanvasFallbackSituations(ctx, specs, effScale, rw, rh, frontline);
}
