import sharp from 'sharp';
import type { BrandCollectedSignals } from '../types';

function normalizeColor(value: string): string | null {
  const v = value.trim();
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const body = hex[1];
    if (body.length === 3) {
      return (
        '#' +
        body
          .split('')
          .map((c) => c + c)
          .join('')
          .toUpperCase()
      );
    }
    return `#${body.toUpperCase()}`;
  }

  const rgb = v.match(/^rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!rgb) return null;
  const [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])].map((n) =>
    Math.max(0, Math.min(255, n))
  );
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

function dedupe(colors: string[]): string[] {
  const out: string[] = [];
  for (const c of colors) {
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

async function extractPaletteFromLogo(logoUrl: string): Promise<string[]> {
  try {
    const response = await fetch(logoUrl, { method: 'GET' });
    if (!response.ok) return [];
    const data = Buffer.from(await response.arrayBuffer());

    const image = sharp(data).resize(80, 80, { fit: 'inside' });
    const raw = await image.raw().toBuffer({ resolveWithObject: true });
    const channels = raw.info.channels;
    const counts = new Map<string, number>();

    for (let i = 0; i < raw.data.length; i += channels) {
      const r = raw.data[i];
      const g = raw.data[i + 1];
      const b = raw.data[i + 2];
      const quantized = [r, g, b].map((n) => Math.round(n / 32) * 32);
      const color = `#${quantized.map((n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
      counts.set(color, (counts.get(color) || 0) + 1);
    }

    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map((entry) => entry[0]);
  } catch {
    return [];
  }
}

export async function extractDeterministicColors(params: {
  signals: BrandCollectedSignals;
  uploadedLogoUrls: string[];
}): Promise<string[]> {
  const colorsFromCssVariables = (params.signals.cssVars || [])
    .map((entry) => normalizeColor(entry.value))
    .filter((value): value is string => !!value);

  const colorsFromStyles = (params.signals.styleSamples || [])
    .flatMap((sample) => [sample.color, sample.backgroundColor, sample.borderColor])
    .map((value) => normalizeColor(value))
    .filter((value): value is string => !!value);

  const colorsFromStylesheets = (params.signals.stylesheetColorHints || [])
    .map((value) => normalizeColor(value))
    .filter((value): value is string => !!value);

  const colorsFromLogos: string[] = [];
  for (const url of params.uploadedLogoUrls.slice(0, 3)) {
    const palette = await extractPaletteFromLogo(url);
    colorsFromLogos.push(...palette);
  }

  return dedupe([...colorsFromCssVariables, ...colorsFromStylesheets, ...colorsFromStyles, ...colorsFromLogos]).slice(
    0,
    12
  );
}
