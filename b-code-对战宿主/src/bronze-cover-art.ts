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

export interface CoverTypography {
  lines: string[];
  subtitle: string;
}

/** Paint the cover once. The 4:3 image is the central crop of the same composition. */
export async function composeExportCovers({image, mapScale, lines, subtitle}: CoverTypography & {
  image?: string;
  mapScale?: number;
}) {
  const width = 1920, height = 1080, classicWidth = 1440;
  const cropX = (width - classicWidth) / 2;
  const cover = Object.assign(document.createElement('canvas'), {width, height});
  const ctx = cover.getContext('2d')!;
  let source: HTMLCanvasElement | HTMLImageElement;
  if (image) {
    source = new Image();
    source.src = image;
    await source.decode();
  } else {
    source = document.getElementById('renderSurface') as HTMLCanvasElement;
  }
  await document.fonts.ready;
  const sourceW = 'naturalWidth' in source ? source.naturalWidth : source.width;
  const sourceH = 'naturalHeight' in source ? source.naturalHeight : source.height;
  const zoom = Math.max(width / sourceW, height / sourceH);
  const centerX = width / 2, centerY = height / 2;
  ctx.fillStyle = '#1c2026';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, centerX - sourceW * zoom / 2, centerY - sourceH * zoom / 2, sourceW * zoom, sourceH * zoom);

  if (mapScale) {
    const step = Math.max(8, 100000 * zoom / mapScale);
    ctx.strokeStyle = '#ddf6eb18';
    ctx.beginPath();
    for (let x = centerX % step; x < width; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
    for (let y = centerY % step; y < height; y += step) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
    ctx.stroke();
  }

  const accent = '#e6edf5';
  const serif = 'Georgia, "Noto Serif SC", "Source Han Serif SC", "SimSun", serif';
  const sans = '"Noto Sans SC", "Microsoft YaHei", sans-serif';
  const typeX = cropX + 74;
  ctx.textBaseline = 'middle';
  ctx.save();
  ctx.shadowColor = 'rgba(8, 10, 14, 0.85)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = accent;
  ctx.font = '700 36px ' + serif;
  ctx.fillText('Nomos', typeX, 108);
  ctx.fillRect(typeX + 138, 94, 2, 28);
  ctx.fillStyle = '#eef2f6';
  ctx.font = '600 26px ' + sans;
  ctx.fillText('架空推演', typeX + 160, 108);
  ctx.restore();

  const textBoxWidth = classicWidth * 0.82;
  let size = 248;
  ctx.font = '700 ' + size + 'px ' + serif;
  const measured = Math.max(...lines.map(line => ctx.measureText(line).width));
  if (measured > textBoxWidth) size = Math.floor(size * textBoxWidth / measured);
  ctx.font = '700 ' + size + 'px ' + serif;
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(6, 9, 14, 0.88)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 6;
  ctx.strokeStyle = 'rgba(12, 16, 22, 0.84)';
  ctx.lineWidth = Math.max(4, Math.min(14, size * .085));
  const gap = Math.min(256, size * 1.16);
  const firstY = centerY - (subtitle ? 44 : 0) - (lines.length - 1) * gap / 2;
  lines.forEach((line, index) => {
    const y = firstY + gap * index;
    ctx.strokeText(line, centerX, y);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(line, centerX, y);
  });
  if (subtitle) {
    const ruleY = firstY + (lines.length - 1) * gap + size * 0.68;
    ctx.fillStyle = accent;
    ctx.fillRect(centerX - 70, ruleY, 140, 4);
    ctx.font = '600 48px ' + sans;
    ctx.lineWidth = 7;
    ctx.strokeText(subtitle, centerX, ruleY + 52, textBoxWidth);
    ctx.fillStyle = '#eef2f6';
    ctx.fillText(subtitle, centerX, ruleY + 52, textBoxWidth);
  }

  const classic = Object.assign(document.createElement('canvas'), {width: classicWidth, height});
  classic.getContext('2d')!.drawImage(cover, cropX, 0, classicWidth, height, 0, 0, classicWidth, height);
  return {wide: cover.toDataURL('image/jpeg', .95), classic: classic.toDataURL('image/jpeg', .95), width, height};
}
