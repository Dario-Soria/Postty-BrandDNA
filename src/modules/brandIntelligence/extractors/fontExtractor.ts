import type { BrandCollectedSignals, BrandFonts } from '../types';

function normalizeFontFamily(raw: string): string[] {
  const blocked = new Set(['sans-serif', 'serif', 'monospace', 'system-ui', 'inherit', 'initial', 'unset']);
  return raw
    .split(',')
    .map((chunk) => chunk.replace(/["']/g, '').trim())
    .filter(Boolean)
    .map((name) => name.replace(/\s+/g, ' '))
    .filter((name) => !blocked.has(name.toLowerCase()));
}

function readWeights(samples: BrandCollectedSignals['styleSamples']): string[] {
  const out = new Set<string>();
  for (const sample of samples) {
    const weight = (sample.fontWeight || '').trim();
    if (!weight) continue;
    if (/^\d+$/.test(weight) || ['normal', 'bold', 'bolder', 'lighter'].includes(weight)) {
      out.add(weight);
    }
  }
  return Array.from(out).slice(0, 8);
}

function parseFontFamiliesFromLinks(fontLinks: string[]): string[] {
  const out = new Set<string>();
  for (const link of fontLinks) {
    if (!link) continue;
    try {
      const url = new URL(link);
      if (!url.hostname.includes('fonts.googleapis.com')) continue;
      const families = url.searchParams.getAll('family');
      for (const familyParam of families) {
        const familyName = familyParam.split(':')[0].replace(/\+/g, ' ').trim();
        if (familyName) out.add(familyName);
      }
    } catch {
      // Ignore invalid links.
    }
  }
  return Array.from(out);
}

function parseFontFaceHints(hints: string[]): string[] {
  const out = new Set<string>();
  for (const hint of hints) {
    const match = hint.match(/font-family:\s*["']?([^;"']+)["']?/i);
    if (match?.[1]) out.add(match[1].trim());
  }
  return Array.from(out);
}

export function extractDeterministicFonts(signals: BrandCollectedSignals): BrandFonts {
  const families: string[] = [];
  const pushFamily = (name: string) => {
    if (!name) return;
    if (!families.includes(name)) families.push(name);
  };

  for (const sample of signals.styleSamples || []) {
    for (const family of normalizeFontFamily(sample.fontFamily || '')) pushFamily(family);
  }
  for (const family of parseFontFamiliesFromLinks(signals.fontLinks || [])) pushFamily(family);
  for (const family of parseFontFaceHints(signals.fontFaceHints || [])) pushFamily(family);

  return {
    families: families.slice(0, 10),
    primary: families[0] || '',
    secondary: families[1] || '',
    weights: readWeights(signals.styleSamples || []),
  };
}
