import {
  REFERENCE_GRID_CELL_METRES,
  computeGeographicGridCellMetres,
  geographicLatitudeScale,
} from '../contracts/battle-script.js';
import type { Bounds } from '../contracts/battle-types.js';

export interface FrontlineGridLike {
  modelData?: { bounds?: Bounds; width?: number; height?: number } | null;
  scene?: { bounds?: Bounds } | null;
}

const MIN_DAYS_PER_SECOND = 0.25;
const MAX_DAYS_PER_SECOND = 14;

/** Computes calendar days per simulation second from the frontline grid cell size. */
export function frontlineDaysPerSecond(frontline: FrontlineGridLike | null | undefined): number {
  let cellMetres = REFERENCE_GRID_CELL_METRES;
  const model = frontline?.modelData;
  if (model?.bounds && (model.width ?? 0) >= 2 && (model.height ?? 0) >= 2) {
    cellMetres = computeGeographicGridCellMetres(model.bounds, model.width!, model.height!);
  } else if (frontline?.scene?.bounds) {
    const b = frontline.scene.bounds;
    const span = Math.max(1000, b[2] - b[0], b[3] - b[1]);
    const latScale = geographicLatitudeScale((b[1] + b[3]) * 0.5);
    cellMetres = Math.max(800, Math.round((span / 260) * latScale));
  }
  return Math.max(MIN_DAYS_PER_SECOND, Math.min(MAX_DAYS_PER_SECOND, cellMetres / REFERENCE_GRID_CELL_METRES));
}

/** Formats the corner HUD calendar date (`YYYY-MM-DD`), matching `createCornerHud`. */
export function formatBattleClockDate(
  year: number | undefined,
  simTime: number,
  daysPerSecond = 1,
  calendarDate?: string
): string {
  const safeTime = Number.isFinite(simTime) ? Math.max(0, simTime) : 0;
  const safeRate = Number.isFinite(daysPerSecond) && daysPerSecond > 0 ? daysPerSecond : 1;
  const day = Math.floor(safeTime * safeRate + 1e-8);
  const match = typeof calendarDate === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(calendarDate.trim()) : null;
  const date = new Date(0);
  if (match) {
    date.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + day);
  } else {
    const baseYear = Number.isFinite(year) ? Math.round(year!) : new Date().getUTCFullYear();
    date.setUTCFullYear(baseYear, 0, day + 1);
  }
  return date.toISOString().split('T')[0];
}
