import type { Camera } from '../contracts/index.js';

export function coverTitleLines(title: string): string[] {
  const words = title.trim().split(/\s+/u);
  const glyphs = [...title.trim()];
  if (glyphs.length <= 4) return [title.trim()];
  if (words.length > 1) {
    const middle = Math.ceil(words.length / 2);
    return [words.slice(0, middle).join(' '), words.slice(middle).join(' ')];
  }
  const middle = Math.ceil(glyphs.length / 2);
  return [glyphs.slice(0, middle).join(''), glyphs.slice(middle).join('')];
}

/** Runs in the rendering page against Nomos's clean map canvas. */
export function composeBronzeFrontlineCover({ camera, lines, subtitle, sides }: {
  camera: Camera;
  lines: string[];
  subtitle: string;
  sides?: [string, string];
}): { wide: string; classic: string } {
  const map = document.getElementById('renderSurface') as HTMLCanvasElement;
  const mapWidth = map.width, mapHeight = map.height;
  const bg = '#1c2026', accent = '#e6edf5';
  const serif = 'Georgia, "Noto Serif SC", "Source Han Serif SC", "SimSun", serif';
  const sans = '"Noto Sans SC", "Microsoft YaHei", sans-serif';

  function compose({
    width, zoom, typeX, maxWidth, typeScale,
  }: {
    width: number; zoom: number; typeX: number; maxWidth: number; typeScale: number;
  }) {
    const height = 1080;
    const cover = Object.assign(document.createElement('canvas'), { width, height });
    const ctx = cover.getContext('2d')!;
    const cx = width / 2, cy = height / 2;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.drawImage(map, cx - mapWidth * zoom / 2, cy - mapHeight * zoom / 2, mapWidth * zoom, mapHeight * zoom);
    const step = 100000 * zoom / camera.scale;
    ctx.strokeStyle = '#ddf6eb18';
    ctx.beginPath();
    for (let x = cx % step; x < width; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
    for (let y = cy % step; y < height; y += step) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
    ctx.stroke();
    ctx.restore();

    ctx.textBaseline = 'middle';
    ctx.save();
    ctx.shadowColor = 'rgba(8, 10, 14, 0.85)';
    ctx.shadowBlur = 14 * typeScale;
    ctx.shadowOffsetY = 3 * typeScale;
    ctx.fillStyle = accent;
    ctx.font = `700 ${36 * typeScale}px ${serif}`;
    ctx.fillText('Nomos', typeX, 108);
    ctx.fillRect(typeX + 138 * typeScale, 108 - 14 * typeScale, 2, 28 * typeScale);
    ctx.fillStyle = '#eef2f6';
    ctx.font = `600 ${26 * typeScale}px ${sans}`;
    ctx.fillText('架空推演', typeX + 160 * typeScale, 108);
    ctx.restore();

    const hasMatchup = Boolean(sides?.[0] && sides?.[1] && !subtitle);
    const displayLines = hasMatchup ? [sides![0], sides![1]] : lines;
    const textBoxWidth = width * 0.82;
    let size = Math.floor(248 * typeScale);
    ctx.font = `700 ${size}px ${serif}`;
    const measured = Math.max(...displayLines.map(line => ctx.measureText(line).width));
    if (measured > textBoxWidth) size = Math.floor(size * textBoxWidth / measured);
    ctx.font = `700 ${size}px ${serif}`;
    const centerX = width / 2;
    const centerY = height / 2;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(6, 9, 14, 0.88)';
    ctx.shadowBlur = 28 * typeScale;
    ctx.shadowOffsetY = 6 * typeScale;
    ctx.strokeStyle = 'rgba(12, 16, 22, 0.84)';
    ctx.lineWidth = Math.max(8, Math.round(14 * typeScale));
    if (hasMatchup) {
      const vsSize = Math.round(68 * typeScale);
      const vsGap = Math.round(size * 0.72);
      ctx.strokeText(displayLines[0], centerX, centerY - vsGap);
      ctx.strokeText(displayLines[1], centerX, centerY + vsGap);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(displayLines[0], centerX, centerY - vsGap);
      ctx.fillText(displayLines[1], centerX, centerY + vsGap);

      ctx.font = `700 ${vsSize}px ${serif}`;
      const vsWidth = ctx.measureText('VS').width;
      const ruleGap = 24 * typeScale;
      const ruleSpan = Math.round(180 * typeScale);
      ctx.fillStyle = accent;
      ctx.fillRect(centerX - vsWidth / 2 - ruleGap - ruleSpan, centerY - 2, ruleSpan, 4);
      ctx.fillRect(centerX + vsWidth / 2 + ruleGap, centerY - 2, ruleSpan, 4);
      ctx.lineWidth = Math.max(5, Math.round(8 * typeScale));
      ctx.strokeText('VS', centerX, centerY);
      ctx.fillStyle = accent;
      ctx.fillText('VS', centerX, centerY);
    } else {
      const gap = Math.min(256 * typeScale, size * 1.16);
      const blockShift = subtitle ? 44 * typeScale : 0;
      const firstY = centerY - blockShift - (displayLines.length - 1) * gap / 2;
      displayLines.forEach((line, index) => {
        const y = firstY + gap * index;
        ctx.strokeText(line, centerX, y);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(line, centerX, y);
      });
      if (subtitle) {
        const ruleY = firstY + (displayLines.length - 1) * gap + size * 0.68;
        const ruleW = 140 * typeScale;
        ctx.fillStyle = accent;
        ctx.fillRect(centerX - ruleW / 2, ruleY, ruleW, 4);
        ctx.font = `600 ${48 * typeScale}px ${sans}`;
        ctx.lineWidth = Math.max(4, Math.round(7 * typeScale));
        const subY = ruleY + 52 * typeScale;
        ctx.strokeText(subtitle, centerX, subY, textBoxWidth);
        ctx.fillStyle = '#eef2f6';
        ctx.fillText(subtitle, centerX, subY, textBoxWidth);
      }
    }
    ctx.restore();
    return cover.toDataURL('image/jpeg', .95);
  }
  return {
    wide: compose({ width: 1920, zoom: 1.0, typeX: 92, maxWidth: 648, typeScale: 1 }),
    classic: compose({ width: 1440, zoom: .86, typeX: 74, maxWidth: 468, typeScale: .82 }),
  };
}
