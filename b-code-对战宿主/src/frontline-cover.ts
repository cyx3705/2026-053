import type { Page } from 'playwright';
import type { FrameConfig, RenderAPI } from '../contracts/index.js';
import { eventDuration, resolveTimelineClock, scriptFactions, type BattleScript } from '../../b-code-对战视频/contracts/battle-script.js';
import { composeBronzeFrontlineCover, coverTitleLines } from './bronze-cover-art.js';

export interface CoverWindow { start?: number; duration?: number; fps?: number }

/** Sample the exported wartime, skipping the opening, diplomacy freezes, and settlement. */
export function frontlineCoverTimes(script: BattleScript | null, window: CoverWindow): number[] {
  if (script?.meta.scenario === 'showcase') return [];
  const start = window.start ?? 0;
  const end = Math.min(start + (window.duration ?? Infinity), script?.meta.duration ?? 300, script?.settlement?.time ?? Infinity);
  const fps = window.fps ?? script?.meta.fps ?? 30;
  if (!(end > start)) return [];
  const intervals: [number, number][] = [];
  if (!script) {
    intervals.push([start, end]);
  } else {
    const transitions = script.transitions ?? [];
    const chronicles = script.chronicles ?? [];
    const factions = scriptFactions(script.meta);
    const edges = [
      start, end,
      ...transitions.flatMap(tr => [tr.time, tr.time + tr.duration]),
      ...chronicles.filter(ev => ev.freeze).flatMap(ev => [ev.time, ev.time + eventDuration(ev)]),
    ].filter(time => time >= start && time <= end).sort((a, b) => a - b);
    for (let i = 1; i < edges.length; i++) {
      const from = edges[i - 1], to = edges[i];
      if (to <= from) continue;
      const clock = resolveTimelineClock((from + to) / 2, factions, transitions, script.settlement, chronicles);
      if (!clock.frozen && clock.activeFactions.red.length && clock.activeFactions.blue.length) intervals.push([from, to]);
    }
  }
  const length = intervals.reduce((sum, [from, to]) => sum + to - from, 0);
  if (!length) return [];
  const samples = [.52, .65, .39, .77, .26].flatMap((fraction, priority) => {
    let remaining = length * fraction;
    for (const [from, to] of intervals) {
      if (remaining < to - from) {
        const first = Math.ceil((from - start) * fps - 1e-7);
        const last = Math.ceil((to - start) * fps - 1e-7) - 1;
        if (last < first) return [];
        const frame = Math.max(first, Math.min(last, Math.round((from + remaining - start) * fps)));
        const time = start + frame / fps;
        const hasOrders = script?.orders?.some(order => Math.abs(order.time - time) <= 6);
        return [{ time, score: priority - (hasOrders ? 1.5 : 0) }];
      }
      remaining -= to - from;
    }
    return [];
  });
  return [...new Set(samples.sort((a, b) => a.score - b.score).map(({ time }) => time))];
}

export function frontlineCoverText(title: string, sides: [string, string]): { lines: string[]; subtitle: string } {
  const [matchup, ...story] = title.split(/\s+[·—|｜]\s+/u);
  const normalize = (value: string) => value.replace(/\s+|vs\.?|×/giu, '').toLowerCase();
  const matchesSides = sides.every(side => normalize(title).includes(normalize(side)));
  return {
    lines: coverTitleLines(story.length ? story.join(' · ') : matchup),
    subtitle: story.length ? matchup.replace(/\s+vs\.?\s+/giu, ' × ') : matchesSides ? '' : sides.filter(Boolean).join(' × '),
  };
}

export async function renderBronzeFrontlineCover(page: Page, script: BattleScript | null, times: number[], frame: FrameConfig, title: string, sides: [string, string]) {
  const targetTime = times[0] ?? 0;
  const shot = await page.evaluate(async ({ script, frame, targetTime }) => {
    const api = (window as unknown as { nomosRender: RenderAPI }).nomosRender;
    if (!api.renderAt || !api.battle?.countryCameraBounds) return;
    const coverScript = script ? { ...script, meta: { ...script.meta, includeIntro: false } } : script;
    await api.loadVideoProject({ modeId: 'battle', schemaVersion: 1, payload: coverScript }, frame);
    const metaPair = script?.meta?.factions
      ? [...script.meta.factions.red, ...script.meta.factions.blue]
      : script?.meta?.pair ?? [];
    const trCountries = (script?.transitions ?? [])
      .map(tr => tr.country)
      .filter((id): id is string => Boolean(id));
    const pair = [...new Set(metaPair.length ? metaPair : trCountries)];
    const bounds = pair.length ? await api.battle.countryCameraBounds(pair).catch(() => null) : null;
    const fb = bounds ?? api.coverFrontBounds?.();
    if (!fb) return;
    const [west, south, east, north] = fb;
    const camera = {
      x: (west + east) / 2,
      y: (south + north) / 2,
      scale: Math.max((east - west) / 1450, (north - south) / 860, 32),
    };
    await api.renderAt(targetTime, { ...frame, camera, introHud: false, hideCornerHud: true, hideEventBar: true } as FrameConfig);
    await document.fonts.ready;
    return { time: targetTime, camera };
  }, { script, frame, targetTime });
  if (!shot) return;
  const jpeg = await page.evaluate(composeBronzeFrontlineCover, { camera: shot.camera, ...frontlineCoverText(title, sides), sides });
  return {
    coverTime: shot.time,
    image: Buffer.from(jpeg.wide.split(',')[1], 'base64'),
    image4x3: Buffer.from(jpeg.classic.split(',')[1], 'base64'),
  };
}
