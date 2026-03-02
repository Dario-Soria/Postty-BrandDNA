import type { BrandCollectedSignals } from '../types';

function normalizeFontFamily(raw: string): string[] {
  return raw
    .split(',')
    .map((chunk) => chunk.replace(/["']/g, '').trim())
    .filter(Boolean)
    .filter((name) => !['sans-serif', 'serif', 'monospace', 'system-ui'].includes(name.toLowerCase()));
}

export function extractDeterministicFonts(signals: BrandCollectedSignals): string[] {
  const fonts: string[] = [];
  for (const sample of signals.fontSamples) {
    const candidates = normalizeFontFamily(sample.family);
    for (const candidate of candidates) {
      if (!fonts.includes(candidate)) fonts.push(candidate);
    }
  }
  return fonts.slice(0, 6);
}
