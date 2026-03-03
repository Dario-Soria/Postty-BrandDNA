import type { BrandCollectedSignals, BrandPalette } from '../types';

function normalizeHex(input: string): string | null {
  const raw = (input || '').trim();
  const hex = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const body = hex[1];
    if (body.length === 3) {
      return `#${body
        .split('')
        .map((x) => x + x)
        .join('')
        .toUpperCase()}`;
    }
    return `#${body.toUpperCase()}`;
  }

  const rgb = raw.match(/^rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) {
    const [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])].map((n) =>
      Math.max(0, Math.min(255, n))
    );
    return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  }
  return null;
}

function isNeutral(hex: string): boolean {
  const match = hex.match(/^#([0-9A-F]{6})$/);
  if (!match) return false;
  const n = match[1];
  const r = parseInt(n.slice(0, 2), 16);
  const g = parseInt(n.slice(2, 4), 16);
  const b = parseInt(n.slice(4, 6), 16);
  const maxDiff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b));
  return maxDiff <= 14;
}

function luminance(hex: string): number {
  const match = hex.match(/^#([0-9A-F]{6})$/);
  if (!match) return 0;
  const n = match[1];
  const r = parseInt(n.slice(0, 2), 16);
  const g = parseInt(n.slice(2, 4), 16);
  const b = parseInt(n.slice(4, 6), 16);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

type RankedColor = { color: string; count: number; source: string };

function rankColors(colors: Array<{ value: string; source: string }>): RankedColor[] {
  const map = new Map<string, RankedColor>();
  for (const item of colors) {
    const normalized = normalizeHex(item.value);
    if (!normalized) continue;
    if (!map.has(normalized)) {
      map.set(normalized, { color: normalized, count: 0, source: item.source });
    }
    const current = map.get(normalized)!;
    current.count += 1;
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count);
}

export function extractPaletteProfile(params: {
  signals: BrandCollectedSignals;
  logoPaletteHints: string[];
}): BrandPalette {
  const rawColors: Array<{ value: string; source: string }> = [];

  for (const c of params.logoPaletteHints || []) rawColors.push({ value: c, source: 'logo' });
  for (const entry of params.signals.cssVars || []) rawColors.push({ value: entry.value, source: `cssvar:${entry.name}` });
  for (const c of params.signals.stylesheetColorHints || []) rawColors.push({ value: c, source: 'stylesheet' });
  for (const sample of params.signals.styleSamples || []) {
    rawColors.push({ value: sample.color, source: `style:${sample.selector}:text` });
    rawColors.push({ value: sample.backgroundColor, source: `style:${sample.selector}:bg` });
    rawColors.push({ value: sample.borderColor, source: `style:${sample.selector}:border` });
  }

  const ranked = rankColors(rawColors);
  const hex = ranked.map((x) => x.color).slice(0, 16);
  const nonNeutral = ranked.filter((x) => !isNeutral(x.color));
  const neutrals = ranked
    .filter((x) => isNeutral(x.color))
    .map((x) => x.color)
    .slice(0, 6);

  const primary = nonNeutral[0]?.color || hex[0] || '';
  const secondary = nonNeutral[1]?.color || hex[1] || '';
  const accent = nonNeutral[2]?.color || nonNeutral.find((x) => luminance(x.color) > 170)?.color || '';

  return {
    hex,
    primary,
    secondary,
    accent,
    neutrals,
    sources: ranked
      .map((x) => x.source)
      .filter(Boolean)
      .slice(0, 20),
  };
}
