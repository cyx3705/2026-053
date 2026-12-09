/* Bottom-left fade-in/fade-out chronicle event bar (Archival Atlas copperplate style):
 * consolidates war declarations, treaties, country splits, direct annexations, faction switches, and custom events
 * across both 2K video rendering and live preview without frame caching drops. */
import type { BattleChronicleEvent, BattleChronicleKind } from '../contracts/battle-script.js';
import { eventDuration, isOnMapChronicleEvent } from '../contracts/battle-script.js';
import { nomosFont } from '../../../2026-052-NomosCore/b-code-图引擎/src/dom.js';

export const EVENT_BAR_FADE_IN_SEC = 0.65;
export const EVENT_BAR_FADE_OUT_SEC = 0.90;
export const EVENT_BAR_MAX_VISIBLE = 3;

export interface ChronicleCardState {
  event: BattleChronicleEvent;
  alpha: number;
  fadeIn: number;
  fadeOut: number;
  elapsed: number;
  remaining: number;
  duration: number;
  slidePxFrac: number;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const ease = (x: number) => {
  const t = clamp01(x);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

interface KindVisualStyle {
  badge: string;
  accent: string;
  badgeBg: string;
  badgeFg: string;
  borderTint: string;
}

const KIND_STYLES: Record<BattleChronicleKind, KindVisualStyle> = {
  war_decl: {
    badge: '宣战',
    accent: '#8b2e2e',
    badgeBg: 'rgba(139, 46, 46, 0.13)',
    badgeFg: '#741e1e',
    borderTint: 'rgba(139, 46, 46, 0.42)',
  },
  treaty: {
    badge: '条约',
    accent: '#1f4478',
    badgeBg: 'rgba(31, 68, 120, 0.13)',
    badgeFg: '#163561',
    borderTint: 'rgba(31, 68, 120, 0.42)',
  },
  split: {
    badge: '分裂',
    accent: '#a65c1e',
    badgeBg: 'rgba(166, 92, 30, 0.14)',
    badgeFg: '#84430f',
    borderTint: 'rgba(166, 92, 30, 0.44)',
  },
  annex: {
    badge: '吞并',
    accent: '#6b2140',
    badgeBg: 'rgba(107, 33, 64, 0.14)',
    badgeFg: '#541530',
    borderTint: 'rgba(107, 33, 64, 0.44)',
  },
  switch: {
    badge: '转阵',
    accent: '#7a5b24',
    badgeBg: 'rgba(140, 107, 50, 0.15)',
    badgeFg: '#5e4315',
    borderTint: 'rgba(140, 107, 50, 0.44)',
  },
  custom: {
    badge: '纪要',
    accent: '#2e3b38',
    badgeBg: 'rgba(46, 59, 56, 0.12)',
    badgeFg: '#1e2421',
    borderTint: 'rgba(46, 59, 56, 0.36)',
  },
};

/** Computes per-frame fade-in/fade-out opacity and subtle vertical float for active chronicle cards. */
export function computeChronicleCardStates(
  videoTime: number,
  events: BattleChronicleEvent[],
  maxVisible = EVENT_BAR_MAX_VISIBLE
): ChronicleCardState[] {
  if (!events.length || !Number.isFinite(videoTime)) return [];
  const active: ChronicleCardState[] = [];
  for (const ev of events) {
    if (isOnMapChronicleEvent(ev)) continue;
    const dur = eventDuration(ev);
    const elapsed = videoTime - ev.time;
    const remaining = dur - elapsed;
    if (elapsed < -1e-6 || remaining <= 1e-6) continue;
    const inSec = Math.min(EVENT_BAR_FADE_IN_SEC, dur * 0.35);
    const outSec = Math.min(EVENT_BAR_FADE_OUT_SEC, dur * 0.40);
    const fadeIn = ease(inSec > 1e-4 ? elapsed / inSec : 1);
    const fadeOut = ease(outSec > 1e-4 ? remaining / outSec : 1);
    const alpha = clamp01(Math.min(fadeIn, fadeOut));
    if (alpha <= 0.004) continue;
    const slidePxFrac = (1 - fadeIn) * 0.35 - (1 - fadeOut) * 0.18;
    active.push({ event: ev, alpha, fadeIn, fadeOut, elapsed, remaining, duration: dur, slidePxFrac });
  }
  if (!active.length) return [];
  // Keep chronological order (oldest on top, newest at bottom nearest corner), capped at maxVisible.
  active.sort((a, b) => a.event.time !== b.event.time ? a.event.time - b.event.time : a.event.id.localeCompare(b.event.id));
  return active.length > maxVisible ? active.slice(active.length - maxVisible) : active;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

// Only wrapped paragraphs need repeated shaping. Reuse their lines during fades and playback.
const wrappedParagraphs = new Map<string, string[]>();
if (typeof document !== 'undefined') document.fonts?.addEventListener('loadingdone', () => wrappedParagraphs.clear());
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function wrapParagraph(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, text: string, width: number): string[] {
  if (ctx.measureText(text).width <= width) return [text];
  const key = ctx.font + '|' + width + '|' + text;
  const cached = wrappedParagraphs.get(key);
  if (cached) return cached;
  const lines: string[] = [];
  let line = '';
  for (const { segment: ch } of graphemes.segment(text)) {
    if (line && ctx.measureText(line + ch).width > width) {
      lines.push(line);
      line = '';
    }
    line += ch;
  }
  lines.push(line);
  if (wrappedParagraphs.size >= 32) wrappedParagraphs.delete(wrappedParagraphs.keys().next().value!);
  wrappedParagraphs.set(key, lines);
  return lines;
}

function formatClockTag(t: number): string {
  const secTotal = Math.max(0, Math.floor(t));
  const mins = Math.floor(secTotal / 60);
  const secs = secTotal % 60;
  return `T+${mins}:${String(secs).padStart(2, '0')}`;
}

export function drawChronicleEventBar(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  rw: number,
  rh: number,
  introTime: number,
  introDuration: number,
  videoTime: number,
  events: BattleChronicleEvent[],
  opts?: { bottomMarginPx?: number; leftMarginPx?: number; baseWidthPx?: number; maxVisible?: number }
) {
  if (introTime < introDuration - 1e-4) return;
  const cards = computeChronicleCardStates(videoTime, events, opts?.maxVisible ?? EVENT_BAR_MAX_VISIBLE);
  if (!cards.length) return;

  const hs = Math.max(0.55, Math.min(1.5, rw / 1920));
  const marginLeft = (opts?.leftMarginPx ?? 28) * hs;
  const marginBottom = (opts?.bottomMarginPx ?? 26) * hs;
  const baseWidth = Math.min(opts?.baseWidthPx ?? 720 * hs, Math.max(360 * hs, rw * 0.48));
  const gapY = 14 * hs;
  const padX = 20 * hs;
  const padY = 15 * hs;

  const titleFontPx = Math.round(30 * hs);
  const subFontPx = Math.round(22 * hs);
  const badgeFontPx = Math.round(18.5 * hs);
  const timeFontPx = Math.round(17.5 * hs);
  const barW = Math.max(3, 4.2 * hs);
  const leftInset = barW + padX * 0.85;
  const row1H = Math.max(32 * hs, titleFontPx * 1.28);
  const subLineH = Math.max(26 * hs, subFontPx * 1.28);
  const availableW = Math.max(1, rw - marginLeft * 2);

  ctx.save();
  const layouts = cards.map(card => {
    const ev = card.event;
    const style = KIND_STYLES[ev.kind] || KIND_STYLES.custom;
    const badgeLabel = (ev.badge || style.badge).trim();
    const timeStr = formatClockTag(ev.time);
    ctx.font = nomosFont(badgeFontPx, 700);
    const badgeW = ctx.measureText(badgeLabel).width + 22 * hs;
    ctx.font = nomosFont(timeFontPx, 500);
    const headerInsets = leftInset + badgeW + 9 * hs + 10 * hs + ctx.measureText(timeStr).width + padX;
    ctx.font = nomosFont(titleFontPx, 700);
    const paragraphs = ev.title.trim().split(/\r\n|[\r\n]/);
    const titleW = paragraphs.reduce((w, p) => Math.max(w, ctx.measureText(p).width), 0);
    const cardW = Math.min(availableW, Math.max(baseWidth, Math.ceil(headerInsets + titleW)));
    const titleLines = paragraphs.flatMap(p => wrapParagraph(ctx, p, cardW - headerInsets));
    ctx.font = nomosFont(subFontPx, 400);
    const text = ev.text?.trim();
    const subLines = text ? text.split(/\r\n|[\r\n]/).flatMap(p => wrapParagraph(ctx, p, cardW - leftInset - padX)) : [];
    const headerH = titleLines.length * row1H;
    const cardH = padY * 2 + headerH + (subLines.length ? 6 * hs + subLines.length * subLineH : 0);
    return {card, style, badgeLabel, badgeW, timeStr, cardW, titleLines, subLines, headerH, cardH};
  });

  // Keep the title anchored while the body fills the lower-left area. Move the
  // stack up at the bottom edge and scale it only if it exceeds the viewport.
  const stackH = layouts.reduce((sum, layout) => sum + layout.cardH, gapY * (layouts.length - 1));
  const scale = Math.min(1, Math.max(1, rh - 2 * marginBottom) / stackH);
  const newestH = layouts[layouts.length - 1].cardH;
  const reservedH = padY * 2 + row1H + 6 * hs + 3 * subLineH;
  const bottomRoom = Math.max(0, reservedH - newestH);
  const stackY = Math.max(marginBottom, rh - marginBottom - stackH * scale - bottomRoom);
  ctx.translate(marginLeft, stackY);
  ctx.scale(scale, scale);
  let cursorTop = 0;
  for (const {card, style, badgeLabel, badgeW, timeStr, cardW, titleLines, subLines, headerH, cardH} of layouts) {
    const x = 0;
    const y = cursorTop + card.slidePxFrac * 24 * hs;
    cursorTop += cardH + gapY;

    ctx.save();
    ctx.globalAlpha = card.alpha;

    // Outer parchment plate + crisp drop shadow
    ctx.shadowColor = 'rgba(14, 18, 16, 0.28)';
    ctx.shadowBlur = 14 * hs;
    ctx.shadowOffsetY = 3 * hs;
    roundRectPath(ctx, x, y, cardW, cardH, 2 * hs);
    ctx.fillStyle = 'rgba(244, 239, 228, 0.94)';
    ctx.fill();
    ctx.shadowColor = 'transparent';

    // Outer ink frame
    ctx.lineWidth = Math.max(1, 1.4 * hs);
    ctx.strokeStyle = 'rgba(32, 38, 35, 0.92)';
    ctx.stroke();

    // Inner bronze hairline
    const inset = 3.5 * hs;
    roundRectPath(ctx, x + inset, y + inset, cardW - inset * 2, cardH - inset * 2, 1 * hs);
    ctx.lineWidth = Math.max(0.7, 0.85 * hs);
    ctx.strokeStyle = 'rgba(140, 107, 50, 0.56)';
    ctx.stroke();

    // Left category accent stripe
    ctx.fillStyle = style.accent;
    ctx.fillRect(x + 1.2 * hs, y + 1.2 * hs, barW, cardH - 2.4 * hs);

    // Content bounds
    const cLeft = x + leftInset;
    const contentRight = x + cardW - padX;

    // Badge stamp
    ctx.font = nomosFont(badgeFontPx, 700);
    const badgeH = Math.max(26 * hs, badgeFontPx * 1.45);
    const badgeY = y + padY + (row1H - badgeH) * 0.5;
    roundRectPath(ctx, cLeft, badgeY, badgeW, badgeH, 1.5 * hs);
    ctx.fillStyle = style.badgeBg;
    ctx.fill();
    ctx.lineWidth = Math.max(0.8, 1 * hs);
    ctx.strokeStyle = style.borderTint;
    ctx.stroke();
    ctx.fillStyle = style.badgeFg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeLabel, cLeft + badgeW / 2, badgeY + badgeH / 2 + 0.5 * hs);

    // Timestamp pill on top-right
    ctx.font = nomosFont(timeFontPx, 500);
    ctx.fillStyle = '#686458';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(timeStr, contentRight, y + padY + row1H * 0.5 + 0.5 * hs);

    // Main title
    const titleLeft = cLeft + badgeW + 9 * hs;
    ctx.font = nomosFont(titleFontPx, 700);
    ctx.fillStyle = '#1e2421';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    titleLines.forEach((line, i) => ctx.fillText(line, titleLeft, y + padY + row1H * (i + 0.5) + 0.5 * hs));

    // Body starts below the full title.
    if (subLines.length) {
      ctx.font = nomosFont(subFontPx, 400);
      ctx.fillStyle = 'rgba(30, 36, 33, 0.84)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let li = 0; li < subLines.length; li++) {
        const subY = y + padY + headerH + 6 * hs + (li + 0.5) * subLineH;
        ctx.fillText(subLines[li], cLeft, subY);
      }
    }

    ctx.restore();
  }
  ctx.restore();
}
