import { load } from 'cheerio';
import type { BrandCollectedSignals, CollectedAssetCandidate } from '../types';
import { assertHostIsPublic, assertSafeHttpUrl } from './networkGuards';

const FETCH_TIMEOUT_MS = 12_000;

function compact(v: string): string {
  return (v || '').replace(/\s+/g, ' ').trim();
}

function toAbsolute(base: string, raw: string): string {
  try {
    return new URL(raw, base).toString();
  } catch {
    return '';
  }
}

export async function collectWebsiteSignalsHttpFallback(inputUrl: string): Promise<{
  collected: BrandCollectedSignals;
  errors: string[];
}> {
  const errors: string[] = [];
  const parsed = assertSafeHttpUrl(inputUrl);
  await assertHostIsPublic(parsed.hostname);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'user-agent': 'postty-brand-intelligence/1.0 (+http-fallback)',
        accept: 'text/html,application/xhtml+xml',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP fallback fetch failed (${response.status})`);
    }

    const html = await response.text();
    const finalUrl = response.url || parsed.toString();
    const $ = load(html);

    const title = compact($('title').first().text());
    const description = compact($('meta[name="description"]').attr('content') || '');
    const siteName = compact($('meta[property="og:site_name"]').attr('content') || '');
    const generator = compact($('meta[name="generator"]').attr('content') || '');
    const ogImage = toAbsolute(finalUrl, $('meta[property="og:image"]').attr('content') || '');
    const h1 = compact($('h1').first().text());
    const heroText = compact(($('main').first().text() || '').slice(0, 1200));
    const navTextSample = compact(($('nav').first().text() || '').slice(0, 240));
    const topTextSample = compact([h1, heroText].filter(Boolean).join(' | ')).slice(0, 1200);

    const iconLinks = $('link[rel*="icon"]')
      .map((_, el) => toAbsolute(finalUrl, $(el).attr('href') || ''))
      .get()
      .filter(Boolean)
      .slice(0, 20);

    const assetHosts = new Set<string>();
    const addHost = (raw: string) => {
      if (!raw) return;
      try {
        assetHosts.add(new URL(raw, finalUrl).hostname.toLowerCase());
      } catch {
        // noop
      }
    };
    $('script[src],link[href],img[src]').each((_, el) => {
      addHost($(el).attr('src') || $(el).attr('href') || '');
    });

    const platformHints: string[] = [];
    const lower = html.toLowerCase();
    if (lower.includes('/cdn/shop/') || lower.includes('shopify-features') || generator.toLowerCase().includes('shopify')) {
      platformHints.push('shopify:http-fallback');
    }
    if (
      lower.includes('nuvemshop') ||
      lower.includes('tiendanube') ||
      generator.toLowerCase().includes('nuvemshop') ||
      generator.toLowerCase().includes('tiendanube')
    ) {
      platformHints.push('tiendanube:http-fallback');
    }
    if (lower.includes('pretienda') || generator.toLowerCase().includes('pretienda')) {
      platformHints.push('pretienda:http-fallback');
    }

    const logoCandidates: CollectedAssetCandidate[] = [];
    if (ogImage) {
      logoCandidates.push({
        kind: 'ogimage',
        url: ogImage,
        alt: '',
        width: null,
        height: null,
        bboxWidth: null,
        bboxHeight: null,
        signature: 'fallback-og:image',
        source: 'meta',
      });
    }
    for (const icon of iconLinks.slice(0, 8)) {
      logoCandidates.push({
        kind: 'favicon',
        url: icon,
        alt: '',
        width: null,
        height: null,
        bboxWidth: null,
        bboxHeight: null,
        signature: 'fallback-favicon',
        source: 'link[rel*=icon]',
      });
    }

    const collected: BrandCollectedSignals = {
      sourceType: 'website',
      sourceValue: parsed.toString(),
      finalUrl,
      title,
      description,
      h1,
      heroText,
      navTextSample,
      topTextSample,
      siteName,
      generator,
      ogImage,
      iconLinks,
      assetHosts: Array.from(assetHosts).slice(0, 50),
      platformHints,
      domSignatures: [],
      logoCandidates,
      cssVars: [],
      styleSamples: [],
      stylesheetColorHints: [],
      fontFaceHints: [],
      fontLinks: [],
    };

    if (!topTextSample) errors.push('HTTP fallback collected limited readable text content');
    errors.push('Playwright unavailable or blocked, used HTTP fallback');
    return { collected, errors };
  } finally {
    clearTimeout(timer);
  }
}
