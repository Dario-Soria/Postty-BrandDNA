import type { BrandCollectedSignals } from '../types';

function normalizeWhitespace(s: string): string {
  return (s || '').replace(/\s+/g, ' ').trim();
}

function brandNameFromTitle(title: string): string {
  const t = normalizeWhitespace(title);
  if (!t) return '';
  // Common separators for ecommerce titles.
  const parts = t.split(/\s*[\-|–|—|\||:]+\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return '';
  // Heuristic: first segment is often the brand.
  return parts[0].slice(0, 60);
}

export function extractIdentity(signals: BrandCollectedSignals): {
  brandName: string;
  tagline: string;
  domain: string;
} {
  const url = new URL(signals.finalUrl || signals.sourceValue);
  const domain = url.hostname;

  const siteName = normalizeWhitespace(signals.siteName);
  const titleName = brandNameFromTitle(signals.title);
  const brandName = (siteName || titleName || domain).slice(0, 80);

  const tagline = normalizeWhitespace(
    signals.description || signals.h1 || signals.heroText || signals.topTextSample || ''
  ).slice(0, 160);

  return {
    brandName,
    tagline,
    domain,
  };
}
