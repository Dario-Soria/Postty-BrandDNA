import type { BrandCollectedSignals, ExtractedBrandSignals } from '../types';

export function scoreBrandProfileConfidence(params: {
  collected: BrandCollectedSignals;
  extracted: ExtractedBrandSignals;
}): number {
  let score = 0;

  if (params.extracted.logos.length > 0) score += 0.35;
  if (params.extracted.palette.hex.length >= 3) score += 0.25;
  if (params.extracted.fonts.families.length >= 1) score += 0.2;
  if (params.collected.title.trim().length > 0) score += 0.1;
  if (params.collected.description.trim().length > 0) score += 0.1;

  return Math.max(0, Math.min(1, Number(score.toFixed(4))));
}
