import {administrativeAreas,battleMap} from './map-geometry.js';
import {apiFetch} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';
import {DEG, EARTH_R, lonLatToMercator} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import {hasHistoricalProvinces} from '../../../2026-052-NomosCore/b-code-图引擎/src/historical-administration.js';
import {SpatialControl,type SpatialControlCheckpoint} from './spatial-control.js';
import type {NativeFramePreparation} from '../contracts/solver-packet.js';
import type {Bounds, ControlRegionEntry, GridModel, PackedDomainMask} from '../contracts/battle-types.js';

const WORLD = 2 * Math.PI * EARTH_R;

export const TIER2_DELAY_SECONDS = 3;
export {TIER3_HOLD_SECONDS,TIER3_FADE_SECONDS,PROVINCE_FLASH_SECONDS} from './spatial-control.js';
export const TIER3_FRONT_DIST_CELLS = 3;

export interface CountyUnit {
 countryId?: string;
 homeSide: number;
 cells: Int32Array;
 halo?: Int32Array;
 complete: boolean;
 mercRings: [number, number][][];
}

export interface ProvinceUnit {
 countryId?: string;
 homeSide: number;
 cells: Int32Array;
 complete: boolean;
 mercRings: [number, number][][];
}

export interface ControlRegionData {
 counties: CountyUnit[];
 provinces: ProvinceUnit[];
}

export interface ControlGridSource {
 readonly n: number;
 readonly w: number;
 readonly h: number;
 readonly cell: number;
 readonly tick: number;
 readonly epochStartTick?: number;
 readonly time: number;
 readonly phi: Float32Array;
 readonly domain: Uint8Array;
 readonly outside: Int32Array;
 readonly outsideNearest: Int32Array;
 readonly outsideCount: number;
 readonly data: {bounds?: Bounds; dt: number; dynamics: {stableSeconds: number}};
 extend(): void;
 restore(t: number): void;
 reset(): void;
 contours?(values?: Float32Array): any;
}

interface RawUnit {
 countryId?: string;
 homeSide: number;
 level: number;
 cells: Int32Array;
 complete: boolean;
 mercRings: [number, number][][];
}

type RegionSourceChunk = {iso: string; level: number; lod: number; bounds: Bounds};
let historicalSourceIndex: Promise<RegionSourceChunk[]> | undefined;

async function historicalRegionSources(model: GridModel, owners: Uint16Array) {
 historicalSourceIndex ??= apiFetch('/_engine/regions/sources').then(async response => {
  if (!response.ok) throw Error('无法读取省县界参考资料');
  const {chunks} = await response.json() as {chunks: RegionSourceChunk[]};
  return chunks.filter(({level, lod}) => (level === 1 || level === 2) && lod === 0);
 }).catch(error => { historicalSourceIndex = undefined; throw error; });
 const [west, south, east, north] = model.bounds;
 const {width, height} = model;
 const dx = (east - west)/(width - 1), dy = (north - south)/(height - 1);
 const levels = new Map<string, Set<number>>();
 const codes = new Set<string>();
 for (const {iso, level, bounds: [left, bottom, right, top]} of await historicalSourceIndex) {
  let available = levels.get(iso);
  if (!available) levels.set(iso, available = new Set());
  available.add(level);
  if (codes.has(iso)) continue;
  const p = lonLatToMercator(left * DEG, bottom * DEG), q = lonLatToMercator(right * DEG, top * DEG);
  const shift = Math.round(((west + east) - (p.x + q.x)) / (2 * WORLD)) * WORLD;
  const x0 = Math.max(0, Math.ceil((p.x + shift - west)/dx - .5));
  const x1 = Math.min(width - 1, Math.floor((q.x + shift - west)/dx + .5));
  const y0 = Math.max(0, Math.ceil((north - q.y)/dy - .5));
  const y1 = Math.min(height - 1, Math.floor((north - p.y)/dy + .5));
  scan: for (let row = y0; row <= y1; row++) {
   for (let col = x0; col <= x1; col++) {
    if (!owners[row * width + col]) continue;
    codes.add(iso);
    break scan;
   }
  }
 }
 // A province edge can be outside the grid even though its counties are inside it.
 return [...codes].sort().flatMap(iso => [1,2].filter(level => levels.get(iso)!.has(level)).map(level => ({iso, level})));
}

export function hasControlRegionSources(model: GridModel, entries: (ControlRegionEntry|string|undefined)[] = []) {
 if (model.historicalYear != null && model.historicalYear < 2000) {
  return hasHistoricalProvinces(model.historicalYear) && entries.some(entry => typeof entry === 'object' && !!entry?.id);
 }
 return entries.some(entry => typeof entry === 'string' ? !!entry : !!entry?.code);
}

interface ZoneCheckpoint {
 unbreachedA: Float32Array;
 unbreachedB: Float32Array;
 spatial: SpatialControlCheckpoint;
}

export interface ZoneExportCheckpoint extends ZoneCheckpoint {
 origin?:{tick:number;zone:ZoneCheckpoint};
 frontLow:Float32Array[];
 frontHigh:Float32Array[];
 frontTicks:number[];
 backPhi:Float32Array[];
 backTicks:number[];
 backLow:Float32Array;
 backHigh:Float32Array;
}

/** Prepare the spatial samples used to extend a completed control field at county edges. */
export function prepareControlFootprints(
 counties: CountyUnit[],
 provinces: ProvinceUnit[],
 width: number,
 height: number,
 domain?: Uint8Array,
): ControlRegionData {
 const size = width * height;
 const seen = new Uint8Array(size);
 const addHalo = (shape: CountyUnit) => {
  const halo: number[] = [];
  for (const cell of shape.cells) seen[cell] = 1;
  for (const cell of shape.cells) {
   const x = cell % width, y = Math.floor(cell / width);
   const x0 = Math.max(0, x - 2), x1 = Math.min(width - 1, x + 2);
   const y0 = Math.max(0, y - 2), y1 = Math.min(height - 1, y + 2);
   for (let row = y0; row <= y1; row++) for (let col = x0; col <= x1; col++) {
    const i = row * width + col;
    if (seen[i] || (domain && !domain[i])) continue;
    seen[i] = 1;
    halo.push(i);
   }
  }
  for (const cell of shape.cells) seen[cell] = 0;
  for (const cell of halo) seen[cell] = 0;
  shape.halo = Int32Array.from(halo);
 };
 for (const shape of counties) addHalo(shape);
 for (const shape of provinces) addHalo(shape);

 return {counties, provinces};
}

function rasterizeCountryPolys(polys: [number, number][][][], model: GridModel, owners:Uint16Array, owner:number) {
 const [west, south, east, north] = model.bounds;
 const w = model.width, h = model.height;
 const dx = (east - west) / Math.max(1, w - 1), dy = (north - south) / Math.max(1, h - 1);
 const rowHits: number[][] = Array.from({length: h}, () => []);
 for (const poly of polys) {
  for (const ring of poly) {
   for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1], b = ring[i];
    if (a[1] === b[1]) continue;
    const ay = (north - a[1]) / dy, by = (north - b[1]) / dy;
    const ax = (a[0] - west) / dx, bx = (b[0] - west) / dx;
    const begin = Math.max(0, Math.ceil(Math.min(ay, by)));
    const end = Math.min(h - 1, Math.floor(Math.max(ay, by)));
    for (let row = begin; row <= end; row++) {
     if ((ay > row) !== (by > row)) rowHits[row].push(ax + (bx - ax) * (row - ay) / (by - ay));
    }
   }
  }
 }
 for (let row = 0; row < h; row++) {
  const hits = rowHits[row];
  if (hits.length < 2) continue;
  hits.sort((a, b) => a - b);
  const off = row * w;
  for (let i = 0; i + 1 < hits.length; i += 2) {
   const c0 = Math.max(0, Math.ceil(hits[i]));
   const c1 = Math.min(w - 1, Math.floor(hits[i + 1]));
   for (let col = c0; col <= c1; col++) {
    const idx = off + col;
    if (model.domain[idx] && !owners[idx]) owners[idx] = owner;
   }
  }
 }
}

/** Rasterize the available administrative units for the current map era. */
export async function loadControlRegions(
 model: GridModel,
 codesOrEntries: (string | undefined)[] | ControlRegionEntry[],
 countryPolygons?: Record<string, [number, number][][][]>,
 includeGeometry=true,
 map=battleMap(),
): Promise<ControlRegionData> {
 if (!hasControlRegionSources(model, codesOrEntries)) return {counties: [], provinces: []};
 const historical = hasHistoricalProvinces(model.historicalYear);
 const entries: ControlRegionEntry[] = (codesOrEntries as any[]).every(x => !x || typeof x === 'string')
  ? (codesOrEntries as (string | undefined)[]).map((code, idx) => ({
     id: model.participants?.[idx] ?? (idx === 0 ? 'side0' : 'side1'),
     code,
     side: (idx === 0 ? 0 : 1) as 0 | 1,
    })).filter(e => Boolean(e.code))
  : (codesOrEntries as ControlRegionEntry[]).filter(e => historical ? !!e.id : !!e.code);

 const [west, south, east, north] = model.bounds;
 const dx = (east - west) / (model.width - 1);
 const dy = (north - south) / (model.height - 1);
 const byIso=new Map<string,ControlRegionEntry>();
 for(const entry of entries)if(entry.code&&!byIso.has(entry.code))byIso.set(entry.code,entry);
 const queryBounds:Bounds=[west-dx*.5,south-dy*.5,east+dx*.5,north+dy*.5];
 // A padded transcontinental grid may cover more than one world. Request
 // one full longitude period, then place the returned rings on this grid.
 if(queryBounds[2]-queryBounds[0]>WORLD){
  queryBounds[0]=-WORLD*.5;
  queryBounds[2]=WORLD*.5;
 }
 const ownerCells=new Uint16Array(model.width*model.height);
 const owners:ControlRegionEntry[]=[];
 if (countryPolygons) {
  const seenOwners=new Set<string>();
  for (const entry of entries) {
   if (seenOwners.has(entry.id)) continue;
   const polys = countryPolygons[entry.id];
   if(!polys?.length)continue;
   seenOwners.add(entry.id);
   owners.push(entry);
   rasterizeCountryPolys(polys,model,ownerCells,owners.length);
  }
 }
 if (historical && !owners.length) return {counties: [], provinces: []};
 const requestList: {iso: string; entry?: ControlRegionEntry; level: number}[] = historical
  ? await historicalRegionSources(model, ownerCells)
  : [...byIso].flatMap(([iso,entry])=>[1,2].map(level=>({iso,entry,level})));
 const sources: {entry?: ControlRegionEntry; level: number; features: Awaited<ReturnType<typeof administrativeAreas>>}[] = [];
 // Bound cold boundary requests across country groups.
 for(let start=0;start<requestList.length;start+=4){
  sources.push(...await Promise.all(requestList.slice(start,start+4).map(async ({iso,entry,level})=>({
   entry, level, features:await administrativeAreas(map,iso,level,queryBounds)
  }))));
 }
 const rawUnits: RawUnit[] = [];
 const partialCountyCells = historical ? new Set<number>() : undefined;
 const domain = model.domain;
 const centre=(west+east)/2;
 const wrap=(x:number)=>Math.round((centre-x)/WORLD);
 for (const {entry, level, features} of sources) {
  for (const {polygons,bounds:[x0,y0,x1,y1]} of features) {
   if(y1<south-dy*.5||y0>north+dy*.5)continue;
   const w0=wrap(x0),w1=wrap(x1);
   if(w0===w1&&(x1+w0*WORLD<west-dx*.5||x0+w0*WORLD>east+dx*.5))continue;
   const cells = new Set<number>();
   let inside = true;
   let minGx = Infinity, maxGx = -Infinity, minGy = Infinity, maxGy = -Infinity;
   for (const polygon of polygons) {
    const rings=polygon.map(ring=>{
     const grid=new Float64Array(ring.length);
     for(let i=0;i<ring.length;i+=2){
      const x=ring[i],y=ring[i+1];
      const gx=(x+wrap(x)*WORLD-west)/dx,gy=(north-y)/dy;
      if(gx<minGx)minGx=gx;if(gx>maxGx)maxGx=gx;
      if(gy<minGy)minGy=gy;if(gy>maxGy)maxGy=gy;
      grid[i]=gx;grid[i+1]=gy;
     }
     return grid;
    });
    const outer = rings[0];
    if (!outer?.length) continue;
    let lo = Infinity;
    let hi = -Infinity;
    for(let i=0;i<outer.length;i+=2){
     const x=outer[i],y=outer[i+1];
     if(x<-.5||x>model.width-.5||y<-.5||y>model.height-.5)inside=false;
     if (y < lo) lo = y;
     if (y > hi) hi = y;
    }
    const firstRow = Math.max(0, Math.ceil(lo));
    const lastRow = Math.min(model.height - 1, Math.floor(hi));
    if (lastRow < firstRow) continue;
    const rowHits: number[][] = Array.from({length: lastRow - firstRow + 1}, () => []);
    for (const ring of rings) {
     for(let i=2;i<ring.length;i+=2){
      const ax=ring[i-2],ay=ring[i-1],bx=ring[i],by=ring[i+1];
      if (ay === by) continue;
      const begin = Math.max(firstRow, Math.ceil(Math.min(ay, by)));
      const end = Math.min(lastRow + 1, Math.ceil(Math.max(ay, by)));
      for (let row = begin; row < end; row++) {
       rowHits[row - firstRow].push(ax + (bx - ax) * (row - ay) / (by - ay));
      }
     }
    }
    for (let row = firstRow; row <= lastRow; row++) {
     const hits = rowHits[row - firstRow];
     hits.sort((a, b) => a - b);
     for (let i = 0; i + 1 < hits.length; i += 2) {
      const c0 = Math.max(0, Math.ceil(hits[i]));
      const c1 = Math.min(model.width - 1, Math.floor(hits[i + 1]));
      for (let col = c0; col <= c1; col++) {
       const idx = row * model.width + col;
       if (domain[idx]) cells.add(idx);
      }
     }
    }
   }
   // Sub-cell ADM2 polygons that fall cleanly between grid cell centers must bind to
   // their nearest active grid cell so a sub-cell footprint can reach Tier 3.
   if (!cells.size && (!historical || (level === 2 && inside)) &&
       maxGx >= -0.5 && minGx <= model.width - 0.5 && maxGy >= -0.5 && minGy <= model.height - 0.5) {
    const cx = (minGx + maxGx) * 0.5;
    const cy = (minGy + maxGy) * 0.5;
    const bx0 = Math.max(0, Math.floor(Math.min(minGx, cx)) - 1);
    const bx1 = Math.min(model.width - 1, Math.ceil(Math.max(maxGx, cx)) + 1);
    const by0 = Math.max(0, Math.floor(Math.min(minGy, cy)) - 1);
    const by1 = Math.min(model.height - 1, Math.ceil(Math.max(maxGy, cy)) + 1);
    let bestAny = -1, bestAnyD2 = Infinity;
    let bestMasked = -1, bestMaskedD2 = Infinity;
    for (let row = by0; row <= by1; row++) {
     for (let col = bx0; col <= bx1; col++) {
      const idx = row * model.width + col;
      if (!domain[idx]) continue;
      const d2 = (col - cx) * (col - cx) + (row - cy) * (row - cy);
      if (!model.sea?.[idx] && d2 < bestAnyD2) { bestAnyD2 = d2; bestAny = idx; }
      if (ownerCells[idx] && d2 < bestMaskedD2) {
       bestMaskedD2=d2;
       bestMasked=idx;
      }
     }
    }
    const picked = bestMasked >= 0 || historical ? bestMasked : bestAny;
    if (picked >= 0) cells.add(picked);
   }
   if (!cells.size) continue;
   if (historical && !inside) {
    if (level === 2 && partialCountyCells) for (const cell of cells) partialCountyCells.add(cell);
    continue;
   }
   const mercRings:[number,number][][]=[];
   if(includeGeometry)for(const polygon of polygons)for(const ring of polygon){
    if(ring.length<6)continue;
    const points:[number,number][]=[];
    for(let i=0;i<ring.length;i+=2){
     const x=ring[i];
     points.push([x+wrap(x)*WORLD,ring[i+1]]);
    }
    mercRings.push(points);
   }
   if (owners.length) {
    const byCountry = new Map<ControlRegionEntry,number[]>();
    for (const ci of cells) {
     const owner=owners[ownerCells[ci]-1];
     if(!owner)continue;
     let bucket=byCountry.get(owner);
     if(!bucket)byCountry.set(owner,bucket=[]);
     bucket.push(ci);
    }
    if (!byCountry.size) continue;
    const multi = byCountry.size > 1;
    for (const [owner, bucket] of byCountry) {
     if (!historical && multi && bucket.length < Math.max(1, Math.floor(cells.size * 0.02))) continue;
     rawUnits.push({
      countryId: owner.id,
      homeSide: owner.side,
      level,
      cells: Int32Array.from(bucket),
      complete: inside && (historical || !multi),
      // A historical unit crossing the dated frontier paints only its owner's sampled portion.
      mercRings: historical && bucket.length !== cells.size ? [] : mercRings,
     });
    }
   } else if (entry) {
    rawUnits.push({
     countryId: entry.id,
     homeSide: entry.side,
     level,
     cells: Int32Array.from(cells),
     complete: inside,
     mercRings,
    });
   }
  }
 }

 const counties = rawUnits.filter(u => u.level === 2);
 // Ignore shared edge samples already covered by a complete neighboring county.
 if (partialCountyCells?.size) {
  for (const county of counties) for (const cell of county.cells) partialCountyCells.delete(cell);
 }
 // An off-grid county cannot complete. Its province also cannot flash or fall back to a province-sized district.
 const provinces = rawUnits.filter(u => u.level === 1 &&
  (!partialCountyCells?.size || !u.cells.some(cell => partialCountyCells.has(cell))));
 // Fall back to ADM1 units as counties per country that has no ADM2 polygons.
 for (const entry of historical ? [] : entries) {
  if (!counties.some(c => c.countryId === entry.id)) {
   for (const prov of provinces) {
    if (prov.countryId === entry.id) {
     counties.push({...prov, level: 2, cells: prov.cells.slice()});
    }
   }
  }
 }

 return prepareControlFootprints(counties, provinces, model.width, model.height, Uint8Array.from(domain));
}

/**
 * Pack polygon rings into a flat Float32 vertex buffer and bounding quads for GPU stencil baking.
 */
export function packDomainMask(bounds: Bounds, units: {homeSide: number; mercRings: [number, number][][]}[]): PackedDomainMask {
 const [west, south, east, north] = bounds;
 const cx = (west + east) * 0.5;
 const cy = (south + north) * 0.5;
 let count = 0;
 for (const unit of units) for (const ring of unit.mercRings) count += ring.length;
 const vertices = new Float32Array((count + 4 * units.length) * 2);
 const groups: PackedDomainMask['groups'] = [];
 let offset = 0;
 units.forEach(unit => {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  const rings = unit.mercRings.map(ring => {
   const first = offset / 2;
   for (const [x, y] of ring) {
    const dx = x - cx;
    const dy = y - cy;
    vertices[offset++] = dx;
    vertices[offset++] = dy;
    if (dx < x0) x0 = dx;
    if (dx > x1) x1 = dx;
    if (dy < y0) y0 = dy;
    if (dy > y1) y1 = dy;
   }
   return {first, count: ring.length};
  });
  if (x0 === Infinity) return;
  const quadFirst = offset / 2;
  const pad = Math.max(1, Math.max(Math.abs(x0), Math.abs(x1), Math.abs(y0), Math.abs(y1)) * 1e-6);
  vertices.set([x0 - pad, y0 - pad, x1 + pad, y0 - pad, x0 - pad, y1 + pad, x1 + pad, y1 + pad], offset);
  const qBounds: Bounds = [vertices[offset], vertices[offset + 1], vertices[offset + 6], vertices[offset + 7]];
  offset += 8;
  groups.push({homeSide: unit.homeSide, rings, quadFirst, bounds: qBounds});
 });
 return {vertices, groups};
}

/**
 * Tracks the 3-tier control zone state machine (O(n) 3s sliding window, unbreached defender fields,
 * spatial control transitions and province highlights) with deterministic checkpoint restore.
 */
export class ControlZoneTracker {
 readonly model: ControlGridSource;
 readonly stableTicks: number;
 readonly frontDistThreshold: number;
 readonly checkpoints = new Map<number, ZoneCheckpoint>();

 private spatial: SpatialControl;

 // O(n) Two-Stack Prefix-Suffix sliding window over [tick - stableTicks, tick]
 private frontLow: Float32Array[] = [];
 private frontHigh: Float32Array[] = [];
 private frontTicks: number[] = [];
 private backPhi: Float32Array[] = [];
 private backTicks: number[] = [];
 private freePhi: Float32Array[];
 private freeHigh: Float32Array[];
 private backLow: Float32Array;
 private backHigh: Float32Array;
 readonly winLow: Float32Array;
 readonly winHigh: Float32Array;

 // Defender unbreached continuous level-sets: Red (side 0, phi < 0), Blue (side 1, phi >= 0)
 readonly unbreachedA: Float32Array;
 readonly unbreachedB: Float32Array;

 constructor(model: ControlGridSource, regions?: ControlRegionData, private frames?:NativeFramePreparation) {
  this.model = model;
  const n = model.n;
  const stableSec = model.data.dynamics.stableSeconds || TIER2_DELAY_SECONDS;
  this.stableTicks = Math.max(1, Math.round(stableSec / model.data.dt));
  this.frontDistThreshold = Math.min(18000, Math.max(4000, model.cell * TIER3_FRONT_DIST_CELLS));
  const ringCap = Math.max(2, this.stableTicks + 2);
  this.freePhi = Array.from({length: ringCap}, () => new Float32Array(n));
  this.freeHigh = Array.from({length: ringCap}, () => new Float32Array(n));
  this.backLow = new Float32Array(n);
  this.backHigh = new Float32Array(n);
  this.winLow = new Float32Array(n);
  this.winHigh = new Float32Array(n);
  this.unbreachedA = new Float32Array(n);
  this.unbreachedB = new Float32Array(n);
  this.spatial = new SpatialControl(model, regions ?? {counties:[], provinces:[]}, this.stableTicks);
  this.reset();
 }

 setRegions(regions: ControlRegionData) {
  this.spatial = new SpatialControl(this.model, regions, this.stableTicks);
  if (this.model.tick === this.model.epochStartTick || this.model.tick === 0) {
   this.saveCheckpoint(this.model.tick);
  }
 }

 seedFromFields(unbA: Float32Array, unbB: Float32Array, resetHomeSides?: { counties?: boolean }) {
  this.unbreachedA.set(unbA);
  this.unbreachedB.set(unbB);
  if (resetHomeSides?.counties) this.spatial.seed(unbA, unbB);
  this.clearWindow();
  this.pushWindowSample();
  this.checkpoints.clear();
  this.saveCheckpoint(this.model.tick);
 }

 private clearWindow() {
  while (this.frontLow.length) {
   this.freePhi.push(this.frontLow.pop()!);
   this.freeHigh.push(this.frontHigh.pop()!);
  }
  this.frontTicks.length = 0;
  while (this.backPhi.length) this.freePhi.push(this.backPhi.pop()!);
  this.backTicks.length = 0;
 }

 private flushBack() {
  const n = this.model.n;
  const topPhi = this.backPhi.pop()!;
  const topTick = this.backTicks.pop()!;
  const topHigh = this.freeHigh.pop()!;
  topHigh.set(topPhi);
  this.frontLow.push(topPhi);
  this.frontHigh.push(topHigh);
  this.frontTicks.push(topTick);
  while (this.backPhi.length) {
   const phi = this.backPhi.pop()!;
   const tick = this.backTicks.pop()!;
   const hi = this.freeHigh.pop()!;
   this.frontLow.push(phi);
   this.frontHigh.push(hi);
   this.frontTicks.push(tick);
  }
  if(this.frontTicks.length===1)return;
  if(this.frames){this.frames.rebuildHistory(this.frontLow,this.frontHigh);return;}
  for(let j=1;j<this.frontTicks.length;j++){
   const phi=this.frontLow[j],hi=this.frontHigh[j],prevLow=this.frontLow[j-1],prevHigh=this.frontHigh[j-1];
   for (let i = 0; i < n; i++) {
    const v = phi[i];
    const pl = prevLow[i];
    const ph = prevHigh[i];
    if (pl < v) phi[i] = pl;
    hi[i] = v > ph ? v : ph;
   }
  }
 }

 private pushWindowSample(advance=false) {
  const m = this.model;
  const n = m.n;
  const phi = m.phi;
  const buf = this.freePhi.pop()!;
  if(this.frames){
   this.frames.appendSample(phi,buf,this.backLow,this.backHigh,this.unbreachedA,this.unbreachedB,this.backPhi.length===0,advance);
  } else {
   buf.set(phi);
   if(this.backPhi.length===0){
    this.backLow.set(phi);
    this.backHigh.set(phi);
   }else{
    for (let i=0;i<n;i++){
     const v=phi[i];
     if(v<this.backLow[i])this.backLow[i]=v;
     if(v>this.backHigh[i])this.backHigh[i]=v;
    }
   }
   if(advance){
    for(let i=0;i<n;i++){
     const v=phi[i];
     if(v>this.unbreachedA[i])this.unbreachedA[i]=v;
     if(v<this.unbreachedB[i])this.unbreachedB[i]=v;
    }
   }
  }
  this.backPhi.push(buf);
  this.backTicks.push(m.tick);
  const cutoff = m.tick - this.stableTicks;
  while (this.frontTicks.length + this.backTicks.length > 1) {
   if (!this.frontTicks.length) this.flushBack();
   if (this.frontTicks[this.frontTicks.length - 1] >= cutoff) break;
   this.frontTicks.pop();
   this.freePhi.push(this.frontLow.pop()!);
   this.freeHigh.push(this.frontHigh.pop()!);
  }
  this.computeWindow();
 }

 private computeWindow() {
  const n = this.model.n;
  const winLow = this.winLow;
  const winHigh = this.winHigh;
  const flen = this.frontLow.length;
  const blen = this.backPhi.length;
  if (flen && blen) {
   const fl = this.frontLow[flen - 1];
   const fh = this.frontHigh[flen - 1];
   const bl = this.backLow;
   const bh = this.backHigh;
   for (let i = 0; i < n; i++) {
    const a = fl[i];
    const b = bl[i];
    const c = fh[i];
    const d = bh[i];
    winLow[i] = a < b ? a : b;
    winHigh[i] = c > d ? c : d;
   }
  } else if (flen) {
   winLow.set(this.frontLow[flen - 1]);
   winHigh.set(this.frontHigh[flen - 1]);
  } else {
   winLow.set(this.backLow);
   winHigh.set(this.backHigh);
  }
 }

 private extendUnbreached(arr: Float32Array) {
  const out = this.model.outside;
  const near = this.model.outsideNearest;
  const oc = this.model.outsideCount;
  for (let k = 0; k < oc; k++) arr[out[k]] = arr[near[k]];
 }

 private captureZone():ZoneCheckpoint {
  return {
   unbreachedA: this.unbreachedA.slice(),
   unbreachedB: this.unbreachedB.slice(),
   spatial: this.spatial.capture(),
  };
 }

 private saveCheckpoint(tick: number) {
  this.checkpoints.set(tick,this.captureZone());
 }

 captureExportCheckpoint():ZoneExportCheckpoint {
  const start=this.model.epochStartTick??0;
  const origin=this.checkpoints.get(start);
  return {
   ...this.captureZone(),
   ...(origin&&start!==this.model.tick?{origin:{tick:start,zone:origin}}:{}),
   frontLow:this.frontLow.map(field=>field.slice()),frontHigh:this.frontHigh.map(field=>field.slice()),
   frontTicks:[...this.frontTicks],backPhi:this.backPhi.map(field=>field.slice()),backTicks:[...this.backTicks],
   backLow:this.backLow.slice(),backHigh:this.backHigh.slice(),
  };
 }

 restoreExportCheckpoint(saved:ZoneExportCheckpoint) {
  if(saved.unbreachedA.length!==this.model.n||!saved.spatial)throw Error('Checkpoint spatial control layout changed');
  this.restoreZone(saved);
  this.clearWindow();
  // Keep the original two-stack partition and its extrema. Recomputing from phi alone
  // would drop the past control window at the segment boundary.
  for(const field of saved.frontLow){const buf=this.freePhi.pop()!;buf.set(field);this.frontLow.push(buf);}
  for(const field of saved.frontHigh){const buf=this.freeHigh.pop()!;buf.set(field);this.frontHigh.push(buf);}
  for(const field of saved.backPhi){const buf=this.freePhi.pop()!;buf.set(field);this.backPhi.push(buf);}
  this.frontTicks=[...saved.frontTicks];this.backTicks=[...saved.backTicks];
  this.backLow.set(saved.backLow);this.backHigh.set(saved.backHigh);this.computeWindow();
  this.checkpoints.clear();
  if(saved.origin?.tick===(this.model.epochStartTick??0))this.checkpoints.set(saved.origin.tick,saved.origin.zone);
  this.saveCheckpoint(this.model.tick);
 }

 private restoreZone(saved:ZoneCheckpoint) {
  this.unbreachedA.set(saved.unbreachedA);
  this.unbreachedB.set(saved.unbreachedB);
  this.spatial.restore(saved.spatial,this.frontDistThreshold);
 }

 invalidateCheckpointsAfter(tick: number) {
  for (const k of this.checkpoints.keys()) {
   if (k > tick) this.checkpoints.delete(k);
  }
 }

 invalidateCheckpointsFromTime(time: number) {
  const dt = this.model.data.dt;
  for (const k of this.checkpoints.keys()) {
   if (k * dt >= time - 1e-8) this.checkpoints.delete(k);
  }
 }

 reset() {
  this.model.extend();
  this.unbreachedA.set(this.model.phi);
  this.unbreachedB.set(this.model.phi);
  this.spatial.reset();
  this.clearWindow();
  this.checkpoints.clear();
  this.pushWindowSample();
  this.saveCheckpoint(this.model.tick);
 }

 restore(time: number) {
  const m = this.model;
  // Rebuild the floating-point extrema before the requested frame. The
  // spatial checkpoint supplies exact readiness ticks during this warm-up.
  m.restore(Math.max(0, time - this.stableTicks * m.data.dt));
  const saved = this.checkpoints.get(m.tick);
  if (saved) {
   this.restoreZone(saved);
   this.clearWindow();
   this.pushWindowSample();
  } else {
   m.reset();
   this.reset();
  }
 }

 onStep() {
  const m = this.model;
  this.pushWindowSample(true);

  const changed = this.spatial.update(this.frontDistThreshold, [this.unbreachedA, this.unbreachedB]);
  if (changed & 1) this.extendUnbreached(this.unbreachedA);
  if (changed & 2) this.extendUnbreached(this.unbreachedB);

  if (m.tick % 100 === 0) {
   this.saveCheckpoint(m.tick);
  }
 }

 packField(): Float32Array {
  const m = this.model;
  const n = m.n;
  const phi = m.phi;
  const wh = this.winHigh;
  const wl = this.winLow;
  const uA = this.unbreachedA;
  const uB = this.unbreachedB;
  const out = new Float32Array(n * 5);
  const grid = m.data as { domain?: ArrayLike<number>; nearest?: ArrayLike<number> };
  const dom = grid.domain;
  const near = grid.nearest;
  if(this.frames){this.frames.packField(phi,wh,wl,uA,uB,out);}
  else{
   for (let i = 0, j = 0; i < n; i++, j += 5) {
    const src = dom && near && !dom[i] && near[i] >= 0 ? near[i] : i;
    out[j] = phi[src];
    out[j + 1] = wh[src];
    out[j + 2] = wl[src];
    out[j + 3] = uA[src];
    out[j + 4] = uB[src];
   }
   return out;
  }
  if (dom && near) {
   for (let i = 0; i < n; i++) {
    if (!dom[i] && near[i] >= 0) {
     const j = i * 5, sj = near[i] * 5;
     out[j] = out[sj];
     out[j + 1] = out[sj + 1];
     out[j + 2] = out[sj + 2];
     out[j + 3] = out[sj + 3];
     out[j + 4] = out[sj + 4];
    }
   }
  }
  return out;
 }

 packOutputs() {
  return this.spatial.output([this.unbreachedA, this.unbreachedB]);
 }

 contours() {
  const m = this.model;
  if (!m.contours) return {coreA: [], coreB: [], matureA: [], matureB: []};
  return {
   coreA: m.contours(this.unbreachedA),
   coreB: m.contours(this.unbreachedB),
   matureA: m.contours(this.winHigh),
   matureB: m.contours(this.winLow),
  };
 }
}
