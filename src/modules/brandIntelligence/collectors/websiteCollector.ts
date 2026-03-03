import { chromium, type Page } from 'playwright';
import type {
  BrandCollectedSignals,
  CollectedAssetCandidate,
  CollectedStyleSample,
} from '../types';
import { assertHostIsPublic, assertSafeHttpUrl } from './networkGuards';

const NAV_TIMEOUT_MS = 10_000;
const ALLOWED_RESOURCE_TYPES = new Set(['document', 'stylesheet', 'image', 'font']);
const MAX_REDIRECTS = 3;
const MAX_LOGO_CANDIDATES = 15;
const MAX_TEXT_LEN = 1200;
const MAX_STYLE_CANDIDATES = 200;

function toAbsolute(base: string, rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl, base).toString();
    return u;
  } catch {
    return null;
  }
}

async function waitForStableStorefront(page: Page): Promise<void> {
  await page
    .waitForFunction(
      () => {
        const hasHeader = !!document.querySelector('header');
        const hasMainSection = !!document.querySelector('main section, main [class*="section"], section');
        const hasProductCard = !!document.querySelector(
          '[class*="product"], [data-product], .product-item, .product-card, [class*="card"]'
        );
        return hasHeader && (hasMainSection || hasProductCard);
      },
      { timeout: 8_000 }
    )
    .catch(() => null);
}

async function collectFromPage(page: Page): Promise<Omit<BrandCollectedSignals, 'sourceType' | 'sourceValue'>> {
  const rawData = await page.evaluate(`
    (() => {
      const maxTextLen = ${MAX_TEXT_LEN};
      const maxStyleCandidates = ${MAX_STYLE_CANDIDATES};
      const abs = (raw) => {
        if (!raw) return '';
        try {
          return new URL(raw, window.location.href).toString();
        } catch {
          return '';
        }
      };
      const compact = (v) => (v || '').replace(/\\s+/g, ' ').trim();
      const pickMeta = (selectors) => {
        for (const selector of selectors) {
          const node = document.querySelector(selector);
          if (!node) continue;
          const content = compact((node.getAttribute('content') || node.getAttribute('href') || '').trim());
          if (content) return content;
        }
        return '';
      };
      const safeText = (node, maxLen = maxTextLen) => {
        if (!node) return '';
        const blocked = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']);
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        const chunks = [];
        while (walker.nextNode()) {
          const current = walker.currentNode;
          const parent = current.parentElement;
          if (!parent || blocked.has(parent.tagName)) continue;
          const text = compact(current.textContent || '');
          if (!text) continue;
          const alphaCount = (text.match(/[a-zA-ZÀ-ÿ]/g) || []).length;
          if (alphaCount < 4) continue;
          if (/[{}[\\];]{4,}/.test(text)) continue;
          chunks.push(text);
          if (chunks.join(' ').length >= maxLen) break;
        }
        return compact(chunks.join(' ')).slice(0, maxLen);
      };
      const hashSignature = (raw) => {
        const short = compact(raw).toLowerCase().slice(0, 200);
        let hash = 0;
        for (let i = 0; i < short.length; i += 1) hash = (hash * 31 + short.charCodeAt(i)) >>> 0;
        return 'sig-' + hash.toString(16);
      };
      const snapshotStyle = (selector) => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const s = getComputedStyle(node);
        return {
          selector,
          color: compact(s.color || ''),
          backgroundColor: compact(s.backgroundColor || ''),
          borderColor: compact(s.borderColor || ''),
          borderRadius: compact(s.borderRadius || ''),
          boxShadow: compact(s.boxShadow || ''),
          fontFamily: compact(s.fontFamily || ''),
          fontWeight: compact(s.fontWeight || ''),
          padding: compact(s.padding || ''),
          margin: compact(s.margin || ''),
        };
      };
      const siteName = pickMeta(['meta[property="og:site_name"]', 'meta[name="application-name"]']);
      const generator = pickMeta(['meta[name="generator"]']);
      const description = pickMeta(['meta[name="description"]']);
      const ogImage = abs(pickMeta(['meta[property="og:image"]']));
      const title = compact(document.title || '');
      const h1Node = document.querySelector('h1');
      const mainNode = document.querySelector('main');
      const heroNode = document.querySelector('[class*="hero"]') || document.querySelector('[id*="hero"]') || document.querySelector('main section') || mainNode || document.body;
      const navNode = document.querySelector('nav');
      const h1 = safeText(h1Node, 180);
      const heroText = safeText(heroNode, maxTextLen);
      const navTextSample = safeText(navNode, 240);
      const topTextSample = compact([h1, heroText].filter(Boolean).join(' | ')).slice(0, maxTextLen);
      const iconLinks = Array.from(document.querySelectorAll('link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"], link[rel="mask-icon"]'))
        .map((el) => abs(el.getAttribute('href')))
        .filter(Boolean);
      const logoCandidates = [];
      const pushCandidate = (candidate) => {
        if (!candidate.url) return;
        logoCandidates.push(candidate);
      };
      if (ogImage) {
        pushCandidate({ kind: 'ogimage', url: ogImage, alt: '', width: null, height: null, bboxWidth: null, bboxHeight: null, signature: 'meta:og:image', source: 'meta' });
      }
      iconLinks.forEach((iconUrl) => {
        pushCandidate({ kind: 'favicon', url: iconUrl, alt: '', width: null, height: null, bboxWidth: null, bboxHeight: null, signature: 'link:icon', source: 'link[rel*=icon]' });
      });
      const header = document.querySelector('header');
      if (header) {
        header.querySelectorAll('img').forEach((img) => {
          const rect = img.getBoundingClientRect();
          const src = abs(img.getAttribute('src') || img.src || '');
          const srcset = (img.getAttribute('srcset') || '').split(',')[0] ? (img.getAttribute('srcset') || '').split(',')[0].trim().split(' ')[0] : '';
          const sourceUrl = src || abs(srcset);
          if (!sourceUrl) return;
          const sigRaw = (img.getAttribute('alt') || '') + '|' + (img.getAttribute('class') || '') + '|' + (img.getAttribute('id') || '');
          pushCandidate({
            kind: 'header',
            url: sourceUrl,
            alt: compact(img.getAttribute('alt') || ''),
            width: Number(img.naturalWidth || 0) || null,
            height: Number(img.naturalHeight || 0) || null,
            bboxWidth: Number(rect.width || 0) || null,
            bboxHeight: Number(rect.height || 0) || null,
            signature: hashSignature(sigRaw),
            source: 'header img',
          });
        });
        header.querySelectorAll('svg').forEach((svg) => {
          const rect = svg.getBoundingClientRect();
          const sigRaw = (svg.getAttribute('class') || '') + '|' + (svg.getAttribute('id') || '') + '|' + svg.querySelectorAll('path').length;
          pushCandidate({
            kind: 'svg',
            url: window.location.href + '#inline-svg-' + hashSignature(sigRaw),
            alt: '',
            width: Number(svg.getAttribute('width') || 0) || null,
            height: Number(svg.getAttribute('height') || 0) || null,
            bboxWidth: Number(rect.width || 0) || null,
            bboxHeight: Number(rect.height || 0) || null,
            signature: hashSignature(sigRaw),
            source: 'header svg',
          });
        });
      }
      const cssVars = [];
      const rootStyle = getComputedStyle(document.documentElement);
      for (const name of Array.from(rootStyle)) {
        if (!name.startsWith('--')) continue;
        const value = compact(rootStyle.getPropertyValue(name));
        if (!value) continue;
        cssVars.push({ name, value });
      }
      const styleSelectors = ['header', 'body', 'main', 'h1', 'nav a', 'button', '[role="button"]', 'footer', '[class*="product"] h2', '[class*="price"]'];
      const styleSamples = [];
      for (const selector of styleSelectors) {
        const sample = snapshotStyle(selector);
        if (sample) styleSamples.push(sample);
      }
      const fontLinks = Array.from(document.querySelectorAll('link[rel="stylesheet"], link[href*="fonts"]'))
        .map((node) => abs(node.getAttribute('href')))
        .filter(Boolean);
      const stylesheetColorHints = [];
      const fontFaceHints = [];
      Array.from(document.styleSheets).slice(0, maxStyleCandidates).forEach((sheet) => {
        let rules;
        try { rules = sheet.cssRules; } catch { rules = undefined; }
        if (!rules) return;
        Array.from(rules).slice(0, maxStyleCandidates).forEach((rule) => {
          const cssText = rule.cssText || '';
          if (!cssText) return;
          if (cssText.toLowerCase().includes('@font-face')) fontFaceHints.push(compact(cssText).slice(0, 180));
          const colorMatches = cssText.match(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\\b|rgba?\\([^)]+\\)/g);
          if (colorMatches && colorMatches.length) stylesheetColorHints.push(...colorMatches.slice(0, 8).map((x) => compact(x)));
        });
      });
      const hosts = new Set();
      const addHost = (raw) => {
        if (!raw) return;
        try {
          const u = new URL(raw, window.location.href);
          if (u.hostname) hosts.add(u.hostname.toLowerCase());
        } catch {}
      };
      document.querySelectorAll('script[src]').forEach((s) => addHost(s.getAttribute('src')));
      document.querySelectorAll('link[href]').forEach((l) => addHost(l.getAttribute('href')));
      document.querySelectorAll('img[src]').forEach((i) => addHost(i.getAttribute('src')));
      const platformHints = [];
      const domSignatures = [];
      const html = (document.documentElement.outerHTML || '').toLowerCase();
      if (typeof window.Shopify !== 'undefined') platformHints.push('window:shopify');
      if (html.includes('/cdn/shop/')) { platformHints.push('shopify:cdn-shop'); domSignatures.push('dom:/cdn/shop/'); }
      if (html.includes('shopify-features')) { platformHints.push('shopify:features'); domSignatures.push('dom:shopify-features'); }
      if (generator.toLowerCase().includes('shopify')) platformHints.push('generator:shopify');
      if (html.includes('nuvemshop') || html.includes('tiendanube')) platformHints.push('nuvemshop:dom');
      if (hosts.has('assets.nuvemshop.com') || Array.from(hosts).some((h) => h.includes('nuvemshop') || h.includes('tiendanube'))) platformHints.push('nuvemshop:assets');
      if (generator.toLowerCase().includes('nuvemshop') || generator.toLowerCase().includes('tiendanube')) platformHints.push('generator:tiendanube');
      if (html.includes('pretienda') || Array.from(hosts).some((h) => h.includes('pretienda'))) platformHints.push('pretienda:dom');
      return {
        finalUrl: window.location.href,
        title,
        description,
        h1,
        heroText,
        navTextSample,
        topTextSample,
        siteName,
        generator,
        ogImage,
        iconLinks: iconLinks.slice(0, 20),
        assetHosts: Array.from(hosts).slice(0, 60),
        platformHints: Array.from(new Set(platformHints)).slice(0, 30),
        domSignatures: Array.from(new Set(domSignatures)).slice(0, 20),
        logoCandidates: logoCandidates.slice(0, 40),
        cssVars: cssVars.slice(0, 250),
        styleSamples: styleSamples.slice(0, 30),
        stylesheetColorHints: Array.from(new Set(stylesheetColorHints)).slice(0, 120),
        fontFaceHints: Array.from(new Set(fontFaceHints)).slice(0, 30),
        fontLinks: Array.from(new Set(fontLinks)).slice(0, 40),
      };
    })()
  `);

  const data = rawData as {
    finalUrl: string;
    title: string;
    description: string;
    h1: string;
    heroText: string;
    navTextSample: string;
    siteName: string;
    generator: string;
    topTextSample: string;
    ogImage: string;
    iconLinks: string[];
    assetHosts: string[];
    platformHints: string[];
    domSignatures: string[];
    logoCandidates: CollectedAssetCandidate[];
    cssVars: Array<{ name: string; value: string }>;
    styleSamples: CollectedStyleSample[];
    stylesheetColorHints: string[];
    fontFaceHints: string[];
    fontLinks: string[];
  };

  const uniqueLogoCandidates = new Map<string, CollectedAssetCandidate>();
  for (const candidate of data.logoCandidates) {
    const url = candidate.url?.trim();
    if (!url) continue;
    if (!uniqueLogoCandidates.has(url)) {
      uniqueLogoCandidates.set(url, {
        url,
        kind: (candidate.kind as CollectedAssetCandidate['kind']) || 'header',
        alt: candidate.alt || '',
        width: candidate.width ?? null,
        height: candidate.height ?? null,
        bboxWidth: candidate.bboxWidth ?? null,
        bboxHeight: candidate.bboxHeight ?? null,
        signature: candidate.signature || '',
        source: candidate.source || '',
      });
    }
  }

  return {
    finalUrl: data.finalUrl,
    title: data.title,
    description: data.description,
    h1: data.h1 || '',
    heroText: data.heroText || '',
    navTextSample: data.navTextSample || '',
    topTextSample: data.topTextSample || '',
    siteName: data.siteName || '',
    generator: data.generator || '',
    ogImage: data.ogImage || '',
    iconLinks: Array.isArray(data.iconLinks) ? data.iconLinks : [],
    assetHosts: Array.isArray(data.assetHosts) ? data.assetHosts : [],
    platformHints: Array.isArray(data.platformHints) ? data.platformHints : [],
    domSignatures: Array.isArray(data.domSignatures) ? data.domSignatures : [],
    logoCandidates: Array.from(uniqueLogoCandidates.values()).slice(0, MAX_LOGO_CANDIDATES),
    cssVars: Array.isArray(data.cssVars) ? data.cssVars : [],
    styleSamples: Array.isArray(data.styleSamples) ? data.styleSamples : [],
    stylesheetColorHints: Array.isArray(data.stylesheetColorHints) ? data.stylesheetColorHints : [],
    fontFaceHints: Array.isArray(data.fontFaceHints) ? data.fontFaceHints : [],
    fontLinks: Array.isArray(data.fontLinks) ? data.fontLinks : [],
  };
}

export async function collectWebsiteSignals(inputUrl: string): Promise<BrandCollectedSignals> {
  const parsed = assertSafeHttpUrl(inputUrl);
  await assertHostIsPublic(parsed.hostname);

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const context = await browser.newContext();
    const page = await context.newPage();

    await page.route('**/*', async (route) => {
      const request = route.request();
      const requestUrl = request.url();
      const resourceType = request.resourceType();

      if (!ALLOWED_RESOURCE_TYPES.has(resourceType)) {
        await route.abort();
        return;
      }

      let parsedRequestUrl: URL;
      try {
        parsedRequestUrl = assertSafeHttpUrl(requestUrl);
      } catch {
        await route.abort();
        return;
      }

      try {
        await assertHostIsPublic(parsedRequestUrl.hostname);
      } catch {
        await route.abort();
        return;
      }

      await route.continue();
    });

    // Dynamic storefronts (Shopify/Nuvemshop/etc) often require a little more time to load CSS/JS.
    // We keep a tight timeout but wait for network idle when possible.
    const response = await page.goto(parsed.toString(), {
      waitUntil: 'domcontentloaded',
      timeout: NAV_TIMEOUT_MS,
    });
    if (!response) {
      throw new Error('No navigation response');
    }

    // Best-effort: allow additional time for client-side hydration.
    await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => null);
    await waitForStableStorefront(page);

    const redirectChain = response.request().redirectedFrom();
    let redirects = 0;
    let cursor = redirectChain;
    while (cursor) {
      redirects += 1;
      cursor = cursor.redirectedFrom();
    }
    if (redirects > MAX_REDIRECTS) {
      throw new Error('Too many redirects');
    }

    const collected = await collectFromPage(page);
    const finalParsed = assertSafeHttpUrl(collected.finalUrl);
    await assertHostIsPublic(finalParsed.hostname);

    return {
      sourceType: 'website',
      sourceValue: parsed.toString(),
      ...collected,
    };
  } finally {
    await browser.close();
  }
}

export async function collectInstagramSignals(inputUrl: string): Promise<BrandCollectedSignals> {
  const normalized = toAbsolute('https://www.instagram.com', inputUrl) || inputUrl;
  const parsed = assertSafeHttpUrl(normalized);
  if (!parsed.hostname.includes('instagram.com')) {
    throw new Error('Instagram collector only allows instagram.com URLs');
  }
  const collected = await collectWebsiteSignals(parsed.toString());
  return {
    ...collected,
    sourceType: 'instagram',
    sourceValue: parsed.toString(),
  };
}
