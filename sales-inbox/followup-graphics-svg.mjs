// Cross-platform SVG generator for Feishu follow-up dossier graphics.
// Mirrors the visual layout, palette, and proportions of followup-graphics-win.ps1
// with zero external npm dependencies so Linux servers can rasterize crisp PNGs via rsvg-convert.

const FONT_FAMILY = "'Noto Sans CJK SC', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', 'PingFang SC', 'WenQuanYi Micro Hei', sans-serif";

const PALETTES_3 = [
  { bg: '#EEF5FF', border: '#CFE2FF', title: '#1D4ED8', dot: '#2563EB' },
  { bg: '#ECF9FA', border: '#C6EEF2', title: '#0E7490', dot: '#0891B2' },
  { bg: '#F2F9EC', border: '#D3ECC0', title: '#3F7D20', dot: '#65A30D' },
];

const PALETTES_2 = [
  { bg: '#FFF6EB', border: '#FDE1BE', title: '#B45309', dot: '#D97706' },
  { bg: '#FFF0F3', border: '#FDD3DC', title: '#BE123C', dot: '#E11D48' },
];

const JOURNEY_TONES = {
  blue:   { bg: '#EFF6FF', border: '#BFDBFE', accent: '#2563EB' },
  teal:   { bg: '#ECFEFF', border: '#A5F3FC', accent: '#0891B2' },
  green:  { bg: '#F0FDF4', border: '#BBF7D0', accent: '#16A34A' },
  orange: { bg: '#FFF7ED', border: '#FED7AA', accent: '#EA580C' },
  rose:   { bg: '#FFF1F2', border: '#FECDD3', accent: '#E11D48' },
  purple: { bg: '#F5F3FF', border: '#DDD6FE', accent: '#7C3AED' },
  gray:   { bg: '#F8FAFC', border: '#CBD5E1', accent: '#475569' },
};

function escapeXml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeColor(value, fallback) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim()) ? value.trim() : fallback;
}

function charWidthUnits(ch) {
  const code = ch.codePointAt(0);
  if (code <= 0x20) return 0.34;
  if (code <= 0x7E) {
    if (/[ilI1.,:;|!'`()]/.test(ch)) return 0.36;
    if (/[mwMW@]/.test(ch)) return 0.86;
    if (/[A-Z]/.test(ch)) return 0.68;
    return 0.56;
  }
  if (ch === '•' || ch === '·') return 0.5;
  return 1.02;
}

function textWidthPx(text, fontSize) {
  let units = 0;
  for (const ch of String(text ?? '')) units += charWidthUnits(ch);
  return units * fontSize;
}

export function wrapLines(text, maxWidthPx, fontSize, maxLines = 12) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const limit = Math.max(fontSize * 2, maxWidthPx);
  const lines = [];
  let current = '';
  let width = 0;
  for (const ch of clean) {
    const w = charWidthUnits(ch) * fontSize;
    if (current && width + w > limit) {
      lines.push(current.trimEnd());
      if (lines.length >= maxLines) {
        const last = lines[lines.length - 1];
        lines[lines.length - 1] = last.length > 1 ? last.slice(0, -1) + '…' : '…';
        return lines;
      }
      current = ch === ' ' ? '' : ch;
      width = ch === ' ' ? 0 : w;
    } else {
      current += ch;
      width += w;
    }
  }
  if (current) lines.push(current.trimEnd());
  return lines;
}

function rect({ x, y, w, h, r = 12, fill, stroke = null, strokeWidth = 1 }) {
  const attrs = [
    `x="${x}"`, `y="${y}"`, `width="${w}"`, `height="${h}"`,
    ...(r > 0 ? [`rx="${r}"`, `ry="${r}"`] : []),
    `fill="${fill}"`,
    ...(stroke ? [`stroke="${stroke}"`, `stroke-width="${strokeWidth}"`] : []),
  ];
  return `<rect ${attrs.join(' ')}/>`;
}

function drawLines(lines, { x, y, fontSize, lineHeight, color, bold = false, anchor = 'start' }) {
  if (!lines.length) return '';
  const weight = bold ? '700' : '400';
  const baselineOffset = Math.round(fontSize * 0.88);
  return lines.map((line, i) =>
    `<text x="${x}" y="${y + baselineOffset + i * lineHeight}" font-family="${escapeXml(FONT_FAMILY)}" font-size="${fontSize}" font-weight="${weight}" fill="${color}" text-anchor="${anchor}">${escapeXml(line)}</text>`
  ).join('\n');
}

export function renderSummaryCardSvg(card) {
  const width = 1360;
  const pad = 36;
  const innerW = width - pad * 2;
  const gap = 18;
  const bodySize = 16;
  const bodyLineH = 24;

  const overviewLines = (Array.isArray(card?.overviewLines) ? card.overviewLines : [])
    .map(line => wrapLines('• ' + String(line ?? ''), innerW - 44, bodySize, 3));
  let overviewH = 26;
  for (const wrapped of overviewLines) overviewH += wrapped.length * bodyLineH + 8;
  overviewH = Math.max(68, overviewH + 10);

  const topCards = (Array.isArray(card?.topCards) ? card.topCards : []).slice(0, 3);
  const col3W = Math.floor((innerW - gap * 2) / 3);
  const topWrapped = topCards.map(c => (Array.isArray(c?.items) ? c.items : [])
    .map(item => wrapLines('• ' + String(item ?? ''), col3W - 36, bodySize, 4)));
  let topRowH = 160;
  for (const cardItems of topWrapped) {
    let h = 54;
    for (const wrapped of cardItems) h += wrapped.length * bodyLineH + 8;
    if (h + 18 > topRowH) topRowH = h + 18;
  }

  const bottomCards = (Array.isArray(card?.bottomCards) ? card.bottomCards : []).slice(0, 2);
  const col2W = Math.floor((innerW - gap) / 2);
  const bottomWrapped = bottomCards.map(c => (Array.isArray(c?.items) ? c.items : [])
    .map(item => wrapLines('• ' + String(item ?? ''), col2W - 36, bodySize, 4)));
  let bottomRowH = 148;
  for (const cardItems of bottomWrapped) {
    let h = 54;
    for (const wrapped of cardItems) h += wrapped.length * bodyLineH + 8;
    if (h + 18 > bottomRowH) bottomRowH = h + 18;
  }

  const height = Math.round(36 + 46 + 18 + overviewH + 24 + 30 + topRowH + 24 + 30 + bottomRowH + 40);
  const parts = [];
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#FFFFFF"/>`);
  parts.push(rect({ x: 8, y: 8, w: width - 16, h: height - 16, r: 16, fill: '#FFFFFF', stroke: '#E3E8F0', strokeWidth: 1.5 }));

  let y = 32;
  const headline = wrapLines(card?.headline || '客户全景档案', innerW - 280, 30, 1);
  parts.push(drawLines(headline, { x: pad, y, fontSize: 30, lineHeight: 38, color: '#142033', bold: true }));

  const badgeText = String(card?.badge || '').trim();
  if (badgeText) {
    const badgeW = Math.min(260, Math.max(120, Math.ceil(textWidthPx(badgeText, 15) + 32)));
    const badgeX = width - pad - badgeW;
    parts.push(rect({
      x: badgeX, y: y + 4, w: badgeW, h: 34, r: 17,
      fill: safeColor(card?.badgeBg, '#F1F5F9'),
      stroke: safeColor(card?.badgeBorder, '#CBD5E1'),
      strokeWidth: 1,
    }));
    parts.push(drawLines([badgeText], {
      x: badgeX + badgeW / 2, y: y + 11, fontSize: 15, lineHeight: 20,
      color: safeColor(card?.badgeColor, '#475569'), bold: true, anchor: 'middle',
    }));
  }
  y += 52;

  parts.push(rect({ x: pad, y, w: innerW, h: overviewH, r: 10, fill: '#F5F7FA', stroke: '#E5E9F2', strokeWidth: 1 }));
  let oy = y + 14;
  for (const wrapped of overviewLines) {
    parts.push(drawLines(wrapped, { x: pad + 20, y: oy, fontSize: bodySize, lineHeight: bodyLineH, color: '#2B3A4E' }));
    oy += wrapped.length * bodyLineH + 8;
  }
  y += overviewH + 22;

  parts.push(drawLines([String(card?.topSectionLabel || '客户画像与当前推进态势')], {
    x: pad, y, fontSize: 18, lineHeight: 26, color: '#1F2D3D', bold: true,
  }));
  y += 30;

  for (let i = 0; i < topCards.length; i++) {
    const c = topCards[i];
    const p = PALETTES_3[i];
    const cx = pad + i * (col3W + gap);
    parts.push(rect({ x: cx, y, w: col3W, h: topRowH, r: 12, fill: p.bg, stroke: p.border, strokeWidth: 1 }));
    parts.push(rect({ x: cx + 16, y: y + 18, w: 8, h: 8, r: 4, fill: p.dot }));
    parts.push(drawLines(wrapLines(c?.title || '', col3W - 48, 19, 1), {
      x: cx + 32, y: y + 11, fontSize: 19, lineHeight: 26, color: p.title, bold: true,
    }));
    let iy = y + 48;
    for (const wrapped of topWrapped[i]) {
      parts.push(drawLines(wrapped, { x: cx + 16, y: iy, fontSize: bodySize, lineHeight: bodyLineH, color: '#2C3E50' }));
      iy += wrapped.length * bodyLineH + 8;
    }
  }
  y += topRowH + 24;

  parts.push(drawLines([String(card?.bottomSectionLabel || '卡点洞察与下一步策略')], {
    x: pad, y, fontSize: 18, lineHeight: 26, color: '#1F2D3D', bold: true,
  }));
  y += 30;

  for (let i = 0; i < bottomCards.length; i++) {
    const c = bottomCards[i];
    const p = PALETTES_2[i];
    const cx = pad + i * (col2W + gap);
    parts.push(rect({ x: cx, y, w: col2W, h: bottomRowH, r: 12, fill: p.bg, stroke: p.border, strokeWidth: 1 }));
    parts.push(rect({ x: cx + 16, y: y + 18, w: 8, h: 8, r: 4, fill: p.dot }));
    parts.push(drawLines(wrapLines(c?.title || '', col2W - 48, 19, 1), {
      x: cx + 32, y: y + 11, fontSize: 19, lineHeight: 26, color: p.title, bold: true,
    }));
    let iy = y + 48;
    for (const wrapped of bottomWrapped[i]) {
      parts.push(drawLines(wrapped, { x: cx + 16, y: iy, fontSize: bodySize, lineHeight: bodyLineH, color: '#2C3E50' }));
      iy += wrapped.length * bodyLineH + 8;
    }
  }

  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n${parts.join('\n')}\n</svg>\n`;
  return { svg, width, height };
}

export function renderJourneyFlowSvg(flow) {
  const steps = Array.isArray(flow?.steps) ? flow.steps : [];
  if (!steps.length) return null;
  const width = 560;
  const pad = 24;
  const boxW = width - pad * 2;
  const stepH = 86;
  const arrowGap = 28;
  const headerH = 56;
  const height = headerH + steps.length * stepH + Math.max(0, steps.length - 1) * arrowGap + 28;

  const parts = [];
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#FFFFFF"/>`);
  parts.push(rect({ x: 6, y: 6, w: width - 12, h: height - 12, r: 14, fill: '#FAFBFD', stroke: '#E3E8F0', strokeWidth: 1.2 }));
  parts.push(drawLines(wrapLines(flow?.title || '跟进脉络与阶段节点', boxW, 20, 1), {
    x: pad, y: 18, fontSize: 20, lineHeight: 28, color: '#142033', bold: true,
  }));

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const tone = JOURNEY_TONES[step?.tone] || JOURNEY_TONES.blue;
    const sy = headerH + i * (stepH + arrowGap);
    parts.push(rect({ x: pad, y: sy, w: boxW, h: stepH, r: 12, fill: tone.bg, stroke: tone.border, strokeWidth: 1.2 }));
    parts.push(rect({ x: pad, y: sy + 14, w: 5, h: stepH - 28, r: 3, fill: tone.accent }));
    parts.push(drawLines(wrapLines(step?.label || '', boxW - 140, 17, 1), {
      x: pad + 18, y: sy + 11, fontSize: 17, lineHeight: 22, color: tone.accent, bold: true,
    }));
    if (step?.at) {
      parts.push(drawLines([String(step.at)], {
        x: pad + boxW - 14, y: sy + 13, fontSize: 13, lineHeight: 18, color: '#64748B', anchor: 'end',
      }));
    }
    parts.push(drawLines(wrapLines(step?.detail || '', boxW - 34, 14, 2), {
      x: pad + 18, y: sy + 40, fontSize: 14, lineHeight: 20, color: '#334155',
    }));

    if (i < steps.length - 1) {
      const cx = width / 2;
      const y1 = sy + stepH + 3;
      const y2 = sy + stepH + arrowGap - 7;
      parts.push(`<line x1="${cx}" y1="${y1}" x2="${cx}" y2="${y2}" stroke="#94A3B8" stroke-width="2"/>`);
      parts.push(`<polygon points="${cx - 5},${y2 - 2} ${cx + 5},${y2 - 2} ${cx},${y2 + 6}" fill="#94A3B8"/>`);
    }
  }

  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n${parts.join('\n')}\n</svg>\n`;
  return { svg, width, height };
}
