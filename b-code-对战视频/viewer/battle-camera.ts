import { GlobeCamera, MERCATOR_WORLD_WIDTH } from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import type { Bounds, Camera, Point } from '../contracts/battle-types.js';
import { hasModelEventText, situationEndTime, type BattleScript } from '../contracts/battle-script.js';
import { fitDeclarationOutlines, type DeclarationViewport } from './declaration-camera.js';

export async function resolveOpeningBounds(
  script: BattleScript,
  countryAt: (x: number, y: number) => string | undefined,
  countryBounds: (id: string) => Promise<Bounds | null>,
): Promise<Bounds | null> {
  const events = [
    ...script.situations.filter(hasModelEventText).map(({ time, point }) => ({ time, point, country: undefined })),
    ...(script.chronicles ?? []).map(event => ({ time: event.time, point: event.origins?.[0] ?? event.point, country: event.countries?.[0] })),
  ].sort((a, b) => a.time - b.time);
  for (const { point, country } of events) {
    const site: Point | undefined = point && [point[0] - Math.round(point[0] / MERCATOR_WORLD_WIDTH) * MERCATOR_WORLD_WIDTH, point[1]];
    const owner = (site && countryAt(...site)) ?? country;
    const bounds = owner ? await countryBounds(owner) : null;
    if (bounds) return bounds;
    if (site) return [...site, ...site];
  }
  return null;
}

export function fitBattleCoverage(points: readonly Point[], view: DeclarationViewport): Camera | undefined {
  return fitDeclarationOutlines(points, view, 48000, true);
}

const EVENT_CAMERA_LEAD = 4;
const EVENT_CAMERA_RELEASE = 2.5;

function cameraWindowWeight(time: number, start: number, end: number): number {
  const phase = Math.max(0, Math.min(1,
    (time - start + EVENT_CAMERA_LEAD) / EVENT_CAMERA_LEAD,
    (end + EVENT_CAMERA_RELEASE - time) / EVENT_CAMERA_RELEASE,
  ));
  return phase ** 3 * (10 + phase * (-15 + 6 * phase));
}

export function situationCameraWeight(time: number, situation: Parameters<typeof situationEndTime>[0], anticipation = 0): number {
  return cameraWindowWeight(time, situation.time - anticipation, situationEndTime(situation));
}

export function battlefieldTransitionMargin(time: number, transition: { time: number; duration: number }): number {
  return .12 * cameraWindowWeight(time, transition.time - 1.5, transition.time + transition.duration);
}

export function approachBattleSubject(point: Point, camera: Camera, weight: number, globe: boolean): Point {
  if (weight === 1) return point;
  let dx = point[0] - camera.x;
  if (globe) dx -= Math.round(dx / MERCATOR_WORLD_WIDTH) * MERCATOR_WORLD_WIDTH;
  return [camera.x + dx * weight, camera.y + (point[1] - camera.y) * weight];
}

export function keepBattleCoverage(camera: Camera, fit: Camera, points: readonly Point[], view: DeclarationViewport): Camera {
  const insetX = view.width * .45, insetY = view.height * .45;
  if (!view.globe) {
    let scale = camera.scale;
    for (const [x, y] of points) scale = Math.max(scale, Math.abs(x - camera.x) / insetX, Math.abs(y - camera.y) / insetY);
    return scale === camera.scale ? camera : { ...camera, scale };
  }
  const globe = new GlobeCamera();
  globe.pitch = view.pitch ?? 0;
  globe.bearing = view.bearing ?? 0;
  const covers = (pose: Camera) => {
    globe.syncFromMercator(pose);
    const frame = globe.frame(view.width, view.height);
    return points.every(([x, y]) => {
      const p = globe.projectMercator(x, y, frame);
      return p.visible && p.limb > .02 && Math.abs(p.x - view.width / 2) <= insetX && Math.abs(p.y - view.height / 2) <= insetY;
    });
  };
  if (covers(camera)) return camera;

  // Keep the tracked pan. Recenter only if a subject lies beyond this view of the globe.
  let limit = { ...camera, scale: Math.max(camera.scale, fit.scale, 38000) };
  if (!covers(limit)) limit = fit;
  let dx = limit.x - camera.x;
  dx -= Math.round(dx / MERCATOR_WORLD_WIDTH) * MERCATOR_WORLD_WIDTH;
  let low = 0, high = 1, result = limit;
  for (let i = 0; i < 18; i++) {
    const t = (low + high) / 2;
    const pose = { x: camera.x + dx * t, y: camera.y + (limit.y - camera.y) * t, scale: camera.scale + (limit.scale - camera.scale) * t };
    if (covers(pose)) {
      result = pose;
      high = t;
    } else {
      low = t;
    }
  }
  return result;
}
