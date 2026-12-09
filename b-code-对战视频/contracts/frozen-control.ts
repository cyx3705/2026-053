import type {Bounds} from '../../b-code-对战宿主/contracts/index.js';

export const CONTROL_PAINT_STRIDE = 7;
export const COMPLETE_CONTROL = 3;
export const MAX_CONTROL_RASTER_SIDE = 2048;

export function controlPaintSize(width: number, height: number): [number, number] {
 const scale = Math.min(8, MAX_CONTROL_RASTER_SIDE / Math.max(width, height));
 return [Math.ceil(width * scale), Math.ceil(height * scale)];
}

export interface FrozenOccupationField {
 time: number;
 bounds: Bounds;
 width: number;
 height: number;
 /** Flat [left, right, row, side] runs in paint order. Side 0 clears an earlier span. */
 runs: number[];
}

/** Use the exact display raster and keep only fully established foreign control. */
export function freezeOccupation(
 time: number, grid: {bounds: Bounds; width: number; height: number},
 paint: Float32Array|undefined, highlightAt = 0,
): FrozenOccupationField|undefined {
 if (!paint || !highlightAt) return;
 const end = highlightAt * CONTROL_PAINT_STRIDE;
 const runs: number[] = [];
 let occupied = false;
 for (let at = 0; at < end; at += CONTROL_PAINT_STRIDE) {
  const side = paint[at + 3] === COMPLETE_CONTROL ? 1 : paint[at + 4] === COMPLETE_CONTROL ? 2 : 0;
  occupied ||= side !== 0;
  runs.push(paint[at], paint[at + 1], paint[at + 2], side);
 }
 if (!occupied) return;
 const [width,height] = controlPaintSize(grid.width,grid.height);
 return {time, bounds: grid.bounds, width, height, runs};
}

export function validateFrozenOccupation(field: FrozenOccupationField|undefined, time: number) {
 if (field === undefined) return;
 const {time:at, bounds, width, height, runs} = field;
 if (!Number.isFinite(at) || Math.abs(at-time)>1e-7 ||
     !Array.isArray(bounds) || bounds.length!==4 || !bounds.every(Number.isFinite) ||
     bounds[0]>=bounds[2] || bounds[1]>=bounds[3] ||
     ![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=MAX_CONTROL_RASTER_SIDE) ||
     !Array.isArray(runs) || runs.length%4!==0) throw Error('冻结占领图层无效');
 for (let i=0;i<runs.length;i+=4) {
  const left=runs[i],right=runs[i+1],row=runs[i+2],side=runs[i+3];
  if (!Number.isInteger(left)||!Number.isInteger(right)||!Number.isInteger(row)||
      left<0||right>width||left>=right||row<0||row>=height||
      (side!==0&&side!==1&&side!==2)) throw Error('冻结占领图层范围无效');
 }
}

export function occupationExtent(field: FrozenOccupationField): Bounds|undefined {
 const {bounds,width,height,runs}=field;
 let left=width,right=0,top=height,bottom=0;
 for(let i=0;i<runs.length;i+=4){
  if(!runs[i+3])continue;
  left=Math.min(left,runs[i]);right=Math.max(right,runs[i+1]);
  top=Math.min(top,runs[i+2]);bottom=Math.max(bottom,runs[i+2]+1);
 }
 if(left>=right)return;
 const dx=(bounds[2]-bounds[0])/width,dy=(bounds[3]-bounds[1])/height;
 return [bounds[0]+left*dx,bounds[3]-bottom*dy,bounds[0]+right*dx,bounds[3]-top*dy];
}
