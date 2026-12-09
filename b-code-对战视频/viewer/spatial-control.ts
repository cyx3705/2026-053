import type {Bounds, Point} from '../contracts/battle-types.js';
import {COMPLETE_CONTROL,CONTROL_PAINT_STRIDE,controlPaintSize} from '../contracts/frozen-control.js';

export interface ControlFootprint {
 homeSide: number;
 cells: Int32Array;
 halo?: Int32Array;
 mercRings: Point[][];
}

interface FootprintSnapshot {
 homeSide: number;
 cells: Int32Array;
 bounds?: Bounds;
}

interface ControlPhase {
 latched: boolean;
 complete: boolean;
 readySince: number;
 fadeStart: number;
}

interface District {
 shape: ControlFootprint;
 parent?: Region;
 counts: Int32Array;
 deadline?: number;
 sides: [ControlPhase, ControlPhase];
}

interface Region {
 shape: ControlFootprint;
 children: District[];
 deadline?: number;
 completedChildren: [number, number];
 complete: [boolean, boolean];
 flash: [number, number];
}

export interface SpatialControlCheckpoint {
 sampleReady: Int32Array;
 classified?: boolean;
 districts: {footprint: FootprintSnapshot; sides: [ControlPhase, ControlPhase]; timerOrder?: number}[];
 flashes: {footprint: FootprintSnapshot; start: [number, number]}[];
}

export interface ControlFootprints {
 counties: ControlFootprint[];
 provinces: ControlFootprint[];
}

export const TIER3_HOLD_SECONDS = 3;
export const TIER3_FADE_SECONDS = 1;
export const PROVINCE_FLASH_SECONDS = 2;


const makePhase = (complete: boolean): ControlPhase => ({
 latched: complete, complete, readySince: -1, fadeStart: -1,
});

function sidePaint(phase: ControlPhase, home: boolean) {
 // The sampled value encodes a control phase and, during a fade, its start time.
 const value = phase.complete ? COMPLETE_CONTROL : phase.fadeStart >= 0 ? 4 + (phase.latched ? 2 : 0) : phase.latched ? 2 : 1;
 return [(home ? -value : value), phase.fadeStart] as const;
}

const boundsByFootprint = new WeakMap<ControlFootprint,Bounds>();
function shapeBounds(shape: ControlFootprint): Bounds | undefined {
 if (!shape.mercRings.length) return undefined;
 const cached = boundsByFootprint.get(shape);
 if (cached) return cached;
 const bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
 for (const ring of shape.mercRings) for (const [x, y] of ring) {
  bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
  bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);
 }
 boundsByFootprint.set(shape,bounds);
 return bounds;
}

function atCell<T>(index: (T[] | undefined)[], cell: number, value: T) {
 (index[cell] ??= []).push(value);
}

function snapshot(shape: ControlFootprint): FootprintSnapshot {
 return {homeSide: shape.homeSide, cells: shape.cells, bounds: shapeBounds(shape)};
}

function sameFootprint(shape: ControlFootprint, saved: FootprintSnapshot) {
 if (shape.homeSide !== saved.homeSide || shape.cells.length !== saved.cells.length ||
     !shape.cells.every((cell, i) => cell === saved.cells[i])) return false;
 const bounds = shapeBounds(shape);
 return bounds ? bounds.every((value, i) => value === saved.bounds?.[i]) : !saved.bounds;
}

function sampleClass(sample: number, blue: boolean, ready: number, tick: number, threshold: number) {
 return Number(blue) + (tick >= (blue ? ~ready : ready) && Math.abs(sample) > threshold ? 2 : 0);
}

type Source = {
 w: number; h: number; n: number; phi: Float32Array; time: number; tick: number;
 data: {bounds?: Bounds; dt: number};
};

function schedule<T extends {deadline?: number}>(queue: Map<number, Set<T>>, entry: T, tick?: number) {
 if (entry.deadline === tick) return;
 if (entry.deadline !== undefined) {
  const scheduled = queue.get(entry.deadline);
  scheduled?.delete(entry);
  if (!scheduled?.size) queue.delete(entry.deadline);
 }
 entry.deadline = tick;
 if (tick === undefined) return;
 let scheduled = queue.get(tick);
 if (!scheduled) queue.set(tick,scheduled = new Set());
 scheduled.add(entry);
}

let nextPaintRevision = 0;

export class SpatialControl {
 private districts: District[];
 private regions: Region[];
 private districtsAt: (District[] | undefined)[];
 private regionsAt: (Region[] | undefined)[];
 private classes: Uint8Array;
 private pending = new Set<District>();
 private districtTimers = new Map<number, Set<District>>();
 private highlightTimers = new Map<number, Set<Region>>();
 private changed = new Set<District>();
 private sampleReady: Int32Array;
 private occupationCells = new Set<number>();
 private occupationLatch: Uint8Array;
 private occupationStart: Float32Array;
 private flashing = new Set<Region>();
 private covers = new WeakMap<ControlFootprint, Int32Array>();
 private paint?: {controlPaint: Float32Array; paintRevision: number; highlightAt: number};

 constructor(private model: Source, geometry: ControlFootprints, private stableTicks: number) {
  this.classes = new Uint8Array(model.n).fill(255);
  this.sampleReady = new Int32Array(model.n);
  this.occupationLatch = new Uint8Array(model.n * 2);
  this.occupationStart = new Float32Array(model.n * 2).fill(Infinity);
  this.districtsAt = new Array(model.n);
  this.regionsAt = new Array(model.n);
  const parent = [new Array<Region | undefined>(model.n), new Array<Region | undefined>(model.n)];
  this.regions = geometry.provinces.map(shape => {
   const region: Region = {shape, children: [], completedChildren: [0,0], complete: [false, false], flash: [-1, -1]};
   for (const cell of shape.cells) {
    parent[shape.homeSide][cell] = region;
    atCell(this.regionsAt, cell, region);
   }
   return region;
  });
  this.districts = geometry.counties.map(shape => {
   const overlap = new Map<Region, number>();
   for (const cell of shape.cells) {
    const region = parent[shape.homeSide][cell];
    if (region) overlap.set(region, (overlap.get(region) ?? 0) + 1);
   }
   let container: Region | undefined;
   let best = 0;
   for (const [region, count] of overlap) {
    if (count > best) {container = region; best = count;}
   }
   return this.addDistrict(shape, container);
  });
  for (const region of this.regions) {
   if (!region.children.length && region.shape.cells.length) this.districts.push(this.addDistrict(region.shape, region));
  }
  this.reset();
 }

 private addDistrict(shape: District['shape'], parent?: Region): District {
  const district: District = {
   shape, parent, counts: new Int32Array(4),
   sides: [makePhase(shape.homeSide === 0), makePhase(shape.homeSide === 1)],
  };
  parent?.children.push(district);
  for (const cell of shape.cells) atCell(this.districtsAt, cell, district);
  return district;
 }

 reset() {
  this.classes.fill(255);
  this.pending.clear(); this.changed.clear(); this.flashing.clear();
  this.districtTimers.clear(); this.highlightTimers.clear();
  for (let i=0;i<this.model.n;i++) this.sampleReady[i] = this.model.phi[i] < 0 ? 0 : -1;
  for (const cell of this.occupationCells) {
   this.occupationLatch.fill(0, cell * 2, cell * 2 + 2);
   this.occupationStart.fill(Infinity, cell * 2, cell * 2 + 2);
  }
  this.occupationCells.clear();
  this.paint = undefined;
  for (const district of this.districts) {
   district.counts.fill(0);
   district.deadline = undefined;
   district.sides = [makePhase(district.shape.homeSide === 0), makePhase(district.shape.homeSide === 1)];
  }
  for (const region of this.regions) {
   region.deadline = undefined;
   region.completedChildren = [region.shape.homeSide === 0 ? region.children.length : 0,
                               region.shape.homeSide === 1 ? region.children.length : 0];
   region.complete = [region.shape.homeSide === 0, region.shape.homeSide === 1];
   region.flash = [-1, -1];
  }
 }

 seed(unbA: Float32Array, unbB: Float32Array) {
  this.reset();
  const phi = this.model.phi;
  for (const district of this.districts) {
   const {shape, sides} = district;
   for (const side of [0, 1] as const) {
    const allOwned = shape.cells.length > 0 && shape.cells.every(i => Number(phi[i] >= 0) === side);
    const unbreached = side === 0 ? unbA : unbB;
    if (allOwned && shape.cells.every(i => Number(unbreached[i] >= 0) === side)) sides[side] = makePhase(true);
   }
   this.updateSets(district);
  }
  this.seedOccupation();
  this.restoreProvinceCompletion();
 }

 private deadline(time: number) {
  return Number.isFinite(time)
   ? Math.max(this.model.tick + 1, Math.ceil((time - 1e-6) / this.model.data.dt))
   : undefined;
 }

 private updateSets(district: District) {
  const [a, b] = district.sides;
  const home = district.sides[district.shape.homeSide];
  const away = district.sides[1 - district.shape.homeSide];
  const time = Math.min(
   a.readySince < 0 ? Infinity : a.readySince + TIER3_HOLD_SECONDS,
   b.readySince < 0 ? Infinity : b.readySince + TIER3_HOLD_SECONDS,
   a.fadeStart < 0 ? Infinity : a.fadeStart + TIER3_FADE_SECONDS,
   b.fadeStart < 0 ? Infinity : b.fadeStart + TIER3_FADE_SECONDS,
  );
  if (Number.isFinite(time)) this.pending.add(district);
  else this.pending.delete(district);
  schedule(this.districtTimers, district, this.deadline(time));
  if (!home.complete || away.latched || away.fadeStart >= 0) this.changed.add(district);
  else this.changed.delete(district);

 }

 private scheduleHighlights(region: Region) {
  const [a,b] = region.flash;
  const at = Math.min(a < 0 ? Infinity : a, b < 0 ? Infinity : b) + PROVINCE_FLASH_SECONDS;
  schedule(this.highlightTimers, region, this.deadline(at));
 }

 private seedOccupation() {
  const cells = new Set<number>();
  for (const {shape, sides} of this.changed) {
   const away = sides[1 - shape.homeSide];
   if (away.latched || away.fadeStart >= 0) for (const cell of shape.cells) cells.add(cell);
  }
  this.writeOccupation(cells);
 }

 private writeOccupation(cells: Iterable<number>) {
  for (const cell of cells) {
   const k = cell * 2;
   this.occupationLatch.fill(0, k, k + 2);
   this.occupationStart.fill(Infinity, k, k + 2);
   for (const {shape, sides} of this.districtsAt[cell]!) {
    const side = 1 - shape.homeSide, phase = sides[side];
    if (phase.latched) this.occupationLatch[k + side] = 1;
    const start = phase.complete ? -Infinity : phase.fadeStart >= 0 ? phase.fadeStart : Infinity;
    this.occupationStart[k + side] = Math.min(this.occupationStart[k + side], start);
   }
   if (this.occupationLatch[k] || this.occupationLatch[k + 1] ||
       this.occupationStart[k] !== Infinity || this.occupationStart[k + 1] !== Infinity) this.occupationCells.add(cell);
   else this.occupationCells.delete(cell);
  }
 }

 private restoreProvinceCompletion() {
  for (const region of this.regions) for (const side of [0,1] as const) {
   const complete = region.children.reduce((sum,d) => sum + Number(d.sides[side].complete),0);
   region.completedChildren[side] = complete;
   region.complete[side] = complete > 0 && complete === region.children.length;
  }
 }

 update(threshold: number, unbreached: [Float32Array, Float32Array]) {
  if (!this.districts.length) return 0;
  const {phi, time, tick} = this.model;
  const dirty = this.districtTimers.get(tick) ?? new Set<District>();
  this.districtTimers.delete(tick);
  const expiring = this.highlightTimers.get(tick);
  this.highlightTimers.delete(tick);
  const dirtyRegions = new Set<Region>();
  const dirtyOccupation = new Set<number>();
  // A changed sample updates only the footprints covering that position.
  // Stable footprints never enter the state machine.
  const classes = this.classes;
  const members = this.districtsAt;
  for (let cell = 0; cell < classes.length; cell++) {
   const sample = phi[cell];
   // Sign encodes the current side. The other bits store the first tick at
   // which every sample in the inclusive history window belongs to that side.
   const blue=sample>=0;
   let ready=this.sampleReady[cell];
   if ((ready<0)!==blue) {
    const at=tick+this.stableTicks;
    this.sampleReady[cell]=ready=blue ? ~at : at;
   }
   const next=sampleClass(sample,blue,ready,tick,threshold);
   const before = classes[cell];
   if (next === before) continue;
   classes[cell] = next;
   const at = members[cell];
   if (!at) continue;
   for (const district of at) {
    if (before !== 255) district.counts[before]--;
    district.counts[next]++;
    dirty.add(district);
   }
  }
  let extend = 0;
  for (const district of dirty) {
   const {counts, shape} = district;
   const halo = shape.halo;
   for (const side of [0, 1] as const) {
    const state = district.sides[side], wasComplete = state.complete, wasLatched = state.latched, wasFading = state.fadeStart;
    const owned = counts[side] + counts[side + 2];
    if (!owned || owned !== shape.cells.length) {
     if (!owned) state.latched = false;
     state.complete = false;
     state.readySince = -1;
     state.fadeStart = -1;
    } else if (!state.complete) {
     if (state.fadeStart >= 0) {
      if (time - state.fadeStart >= TIER3_FADE_SECONDS - 1e-6) {
       state.complete = state.latched = true;
       state.fadeStart = -1;
       const target = unbreached[side];
       for (const cell of shape.cells) target[cell] = phi[cell];
       if (halo) for (const cell of halo) {
        if (Number(phi[cell] >= 0) === side && !members[cell]?.[0].sides[side].latched) target[cell] = phi[cell];
       }
       extend |= 1 << side;
      }
     } else if (counts[side + 2] === shape.cells.length) {
      if (state.readySince < 0) state.readySince = Math.fround(time);
      else if (time - state.readySince >= TIER3_HOLD_SECONDS - 1e-6) {
       state.fadeStart = Math.fround(time);
       state.readySince = -1;
      }
     } else state.readySince = -1;
    }
    if (wasComplete !== state.complete && district.parent) {
     district.parent.completedChildren[side] += state.complete ? 1 : -1;
     dirtyRegions.add(district.parent);
    }
    if (wasComplete !== state.complete || wasLatched !== state.latched || wasFading !== state.fadeStart) {
     this.paint = undefined;
     if (side !== shape.homeSide) for (const cell of shape.cells) dirtyOccupation.add(cell);
    }
   }
   this.updateSets(district);
  }

  this.writeOccupation(dirtyOccupation);
  for (const region of dirtyRegions) {
   for (const side of [0, 1] as const) {
    const complete = region.completedChildren[side] > 0 && region.completedChildren[side] === region.children.length;
    if (complete && !region.complete[side] && region.flash[side] < 0) {
     region.flash[side] = Math.fround(time);
     this.flashing.add(region);
     this.paint = undefined;
    }
    region.complete[side] = complete;
   }
   this.scheduleHighlights(region);
  }
  if (expiring) for (const region of expiring) {
   for (const side of [0, 1] as const) if (region.flash[side] >= 0 && time - region.flash[side] >= PROVINCE_FLASH_SECONDS - 1e-6) {
    region.flash[side] = -1;
    this.paint = undefined;
   }
   if (region.flash.every(start => start < 0)) this.flashing.delete(region);
   this.scheduleHighlights(region);
  }
  return extend;
 }

 capture(): SpatialControlCheckpoint {
  const timerOrder = new Map<District, number>();
  for (const queued of this.districtTimers.values()) {
   let order = 0;
   for (const district of queued) timerOrder.set(district, order++);
  }
  return {
   sampleReady: this.sampleReady.slice(),
   classified: this.classes[0] !== 255,
   districts: [...new Set([...this.changed, ...this.pending])].map(d => ({
    footprint: snapshot(d.shape),
    sides: [{...d.sides[0]}, {...d.sides[1]}],
    timerOrder: timerOrder.get(d),
   })),
   flashes: [...this.flashing].map(r => ({footprint: snapshot(r.shape), start: [...r.flash]})),
  };
 }

 restore(saved: SpatialControlCheckpoint, threshold: number) {
  if(saved.sampleReady?.length!==this.model.n)throw Error('Checkpoint stability grid changed');
  this.reset();
  this.sampleReady.set(saved.sampleReady);
  if (saved.classified) {
   // Rebuild counts from the restored simulation tick. Leaving every sample
   // dirty changes the first-change order and the paint winner at overlaps.
   const {phi, tick} = this.model;
   for (let cell = 0; cell < this.classes.length; cell++) {
    const sample = phi[cell], next = sampleClass(sample,sample >= 0,this.sampleReady[cell],tick,threshold);
    this.classes[cell] = next;
    const members = this.districtsAt[cell];
    if (members) for (const district of members) district.counts[next]++;
   }
  }
  const order = new Map<District, number>();
  for (const {footprint, sides, timerOrder} of saved.districts) {
   const district = this.districtsAt[footprint.cells[0]]?.find(d => sameFootprint(d.shape, footprint));
   if (!district) throw Error('Checkpoint control footprint changed');
   district.sides = [{...sides[0]}, {...sides[1]}];
   this.updateSets(district);
   if (timerOrder !== undefined) order.set(district, timerOrder);
  }
  for (const [tick, queued] of this.districtTimers) {
   if (queued.size > 1) {
    const priority = (d: District) => order.get(d) ?? Number.MAX_SAFE_INTEGER;
    this.districtTimers.set(tick, new Set([...queued].sort((a,b) => priority(a) - priority(b))));
   }
  }
  this.seedOccupation();
  this.restoreProvinceCompletion();
  for (const {footprint, start} of saved.flashes) {
   const region = this.regionsAt[footprint.cells[0]]?.find(r => sameFootprint(r.shape, footprint));
   if (!region) throw Error('Checkpoint highlight footprint changed');
   region.flash = [...start];
   this.flashing.add(region);
   this.scheduleHighlights(region);
  }
 }

 private scanlines(shape: ControlFootprint) {
  const cached = this.covers.get(shape);
  if (cached) return cached;
  const [w, h] = controlPaintSize(this.model.w, this.model.h);
  const bounds = this.model.data.bounds;
  const hits: number[][] = [];
  if (bounds) {
   const [west, south, east, north] = bounds;
   const sx = w / (east - west), sy = h / (north - south);
   for (const ring of shape.mercRings) {
    for (let a = ring.length - 1, b = 0; b < ring.length; a = b++) {
     const [ax, ay] = ring[a], [bx, by] = ring[b];
     if (ay === by) continue;
     const ya = (north - ay) * sy - .5, yb = (north - by) * sy - .5;
     const first = Math.max(0, Math.ceil(Math.min(ya, yb)));
     const end = Math.min(h, Math.ceil(Math.max(ya, yb)));
     for (let y = first; y < end; y++) {
      const x = (ax + (bx - ax) * (y - ya) / (yb - ya) - west) * sx - .5;
      (hits[y] ??= []).push(x);
     }
    }
   }
  }
  const spans: number[] = [];
  for (let row = 0; row < hits.length; row++) {
   const rowHits = hits[row];
   if (!rowHits) continue;
   rowHits.sort((a, b) => a - b);
   for (let i = 1; i < rowHits.length; i += 2) {
    const left = Math.max(0, Math.ceil(rowHits[i - 1])), right = Math.min(w, Math.ceil(rowHits[i]));
    if (left < right) spans.push(left, right, row);
   }
  }
  if (!spans.length) {
   const box = shapeBounds(shape);
   if (box && bounds) {
    const x = Math.min(w - 1, Math.max(0, Math.floor(((box[0] + box[2]) * .5 - bounds[0]) * w / (bounds[2] - bounds[0]))));
    const y = Math.min(h - 1, Math.max(0, Math.floor((bounds[3] - (box[1] + box[3]) * .5) * h / (bounds[3] - bounds[1]))));
    spans.push(x, x + 1, y);
   } else {
    const sx = w / this.model.w, sy = h / this.model.h;
    for (const cell of shape.cells) {
     const x = cell % this.model.w, y = Math.floor(cell / this.model.w);
     for (let row = Math.round(y * sy); row < Math.round((y + 1) * sy); row++) {
      spans.push(Math.round(x * sx), Math.round((x + 1) * sx), row);
     }
    }
   }
  }
  const result = Int32Array.from(spans);
  this.covers.set(shape, result);
  return result;
 }

 output(unbreached: [Float32Array, Float32Array]) {
  const {phi, n, time} = this.model;
  let occupation: Float32Array | undefined;
  for (const cell of this.occupationCells) {
   const side = Number(phi[cell] >= 0), k = cell * 2 + side;
   const steady = this.occupationLatch[k] && Number(unbreached[side][cell] >= 0) === side;
   const u = Math.max(0, Math.min(1, (time - this.occupationStart[k]) / TIER3_FADE_SECONDS));
   const weight = steady ? 1 : u * u * (3 - 2 * u);
   if (weight <= 0) continue;
   occupation ??= new Float32Array(n * 2);
   occupation[cell * 2] = occupation[cell * 2 + 1] = weight;
  }
  if (!this.paint) {
   const layout = [...this.changed].map(d => ({spans: this.scanlines(d.shape), sides: d.sides, homeSide: d.shape.homeSide}));
   const highlights = [...this.flashing].map(r => ({spans: this.scanlines(r.shape), flash: r.flash}));
   const records = [...layout, ...highlights].reduce((total, entry) => total + entry.spans.length / 3, 0);
   const controlPaint = new Float32Array(records * CONTROL_PAINT_STRIDE);
   let j = 0;
   for (const {spans, sides, homeSide} of layout) {
    const [a, ta] = sidePaint(sides[0], homeSide === 0);
    const [b, tb] = sidePaint(sides[1], homeSide === 1);
    for (let i = 0; i < spans.length; i += 3) {
     controlPaint[j++] = spans[i]; controlPaint[j++] = spans[i + 1]; controlPaint[j++] = spans[i + 2];
     controlPaint[j++] = a; controlPaint[j++] = b;
     controlPaint[j++] = ta; controlPaint[j++] = tb;
    }
   }
   const highlightAt = j / CONTROL_PAINT_STRIDE;
   for (const {spans, flash} of highlights) for (let i = 0; i < spans.length; i += 3) {
    controlPaint[j++] = spans[i]; controlPaint[j++] = spans[i + 1]; controlPaint[j++] = spans[i + 2];
    controlPaint[j++] = flash[0] + 1; controlPaint[j++] = flash[1] + 1;
    controlPaint[j++] = 0; controlPaint[j++] = 0;
   }
   this.paint = {controlPaint, paintRevision: ++nextPaintRevision, highlightAt};
  }
  return {occupation, ...this.paint};
 }
}
