import type { BrandCollectedSignals, BrandPlatform, PlatformEngine } from '../types';

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function hasAnyHost(signals: BrandCollectedSignals, needles: string[]): boolean {
  const hosts = (signals.assetHosts || []).map((h) => h.toLowerCase());
  return needles.some((needle) => hosts.some((h) => h.includes(needle)));
}

/**
 * Deterministic platform detection.
 *
 * NOTE: This is intentionally heuristic-based and must degrade gracefully.
 */
export function extractPlatform(signals: BrandCollectedSignals): BrandPlatform {
  const generator = (signals.generator || '').toLowerCase();
  const platformHints = (signals.platformHints || []).map((h) => h.toLowerCase());
  const domSignatures = (signals.domSignatures || []).map((h) => h.toLowerCase());
  const urlLower = (signals.finalUrl || signals.sourceValue || '').toLowerCase();

  const scores: Record<PlatformEngine, number> = {
    shopify: 0,
    tiendanube: 0,
    pretienda: 0,
    custom: 0.15,
  };
  const hintsByEngine: Record<PlatformEngine, string[]> = {
    shopify: [],
    tiendanube: [],
    pretienda: [],
    custom: [],
  };
  const add = (engine: PlatformEngine, score: number, hint: string) => {
    scores[engine] += score;
    hintsByEngine[engine].push(hint);
  };

  // Shopify
  if (platformHints.some((h) => h.includes('shopify'))) add('shopify', 0.35, 'hint:shopify');
  if (generator.includes('shopify')) add('shopify', 0.35, 'generator:shopify');
  if (hasAnyHost(signals, ['cdn.shopify.com', 'shopifycdn', 'shopify.com', 'myshopify.com'])) {
    add('shopify', 0.3, 'assetHost:shopify');
  }
  if (domSignatures.some((s) => s.includes('/cdn/shop/') || s.includes('shopify-features'))) {
    add('shopify', 0.25, 'dom:shopify-signature');
  }
  if (urlLower.includes('myshopify.com')) add('shopify', 0.2, 'url:myshopify');

  // Tiendanube / Nuvemshop
  if (platformHints.some((h) => h.includes('nuvemshop') || h.includes('tiendanube'))) {
    add('tiendanube', 0.35, 'hint:tiendanube');
  }
  if (generator.includes('nuvemshop') || generator.includes('tiendanube')) {
    add('tiendanube', 0.35, 'generator:tiendanube');
  }
  if (hasAnyHost(signals, ['assets.nuvemshop.com', 'nuvemshop', 'tiendanube', 'mitiendanube.com'])) {
    add('tiendanube', 0.3, 'assetHost:tiendanube');
  }
  if (urlLower.includes('mitiendanube.com')) add('tiendanube', 0.2, 'url:mitiendanube');

  // Pretienda
  if (platformHints.some((h) => h.includes('pretienda'))) add('pretienda', 0.3, 'hint:pretienda');
  if (generator.includes('pretienda')) add('pretienda', 0.35, 'generator:pretienda');
  if (hasAnyHost(signals, ['pretienda'])) add('pretienda', 0.3, 'assetHost:pretienda');
  if (urlLower.includes('pretienda')) add('pretienda', 0.2, 'url:pretienda');

  const ordered = (Object.entries(scores) as Array<[PlatformEngine, number]>).sort((a, b) => b[1] - a[1]);
  const [winner, winnerScore] = ordered[0];
  const runnerUp = ordered[1]?.[1] ?? 0;
  const conflictPenalty = runnerUp > 0.35 ? 0.15 : 0;
  const confidence = clamp01(winnerScore - conflictPenalty);

  return {
    engine: winnerScore >= 0.35 ? winner : 'custom',
    confidence: winnerScore >= 0.35 ? confidence : 0.35,
    hints: [...hintsByEngine[winner], ...(runnerUp > 0.35 ? ['conflict:multi_engine'] : [])].slice(0, 12),
  };
}
