import { chromium, type Page } from 'playwright';
import type { BrandCollectedSignals, CollectedAssetCandidate } from '../types';
import { assertHostIsPublic, assertSafeHttpUrl } from './networkGuards';

const NAV_TIMEOUT_MS = 10_000;
const ALLOWED_RESOURCE_TYPES = new Set(['document', 'stylesheet', 'image', 'font']);
const MAX_REDIRECTS = 3;
const MAX_LOGO_CANDIDATES = 15;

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
  if (rgb) {
    const [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])].map((n) =>
      Math.max(0, Math.min(255, n))
    );
    return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  }
  return null;
}

function toAbsolute(base: string, rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl, base).toString();
    return u;
  } catch {
    return null;
  }
}

async function collectFromPage(page: Page): Promise<Omit<BrandCollectedSignals, 'sourceType' | 'sourceValue'>> {
  const rawData = await page.evaluate(`
    (() => {
      const abs = (raw) => {
        try {
          return new URL(raw, window.location.href).toString();
        } catch {
          return null;
        }
      };

      const pickMeta = (selectors) => {
        for (const selector of selectors) {
          const node = document.querySelector(selector);
          if (!node) continue;
          const content = (node.getAttribute('content') || node.getAttribute('href') || '').trim();
          if (content) return content;
        }
        return '';
      };

      const logoCandidates = [];
      const addCandidate = (url, kind) => {
        if (!url) return;
        logoCandidates.push({ url, kind });
      };

      addCandidate(abs(pickMeta(['link[rel="icon"]', 'link[rel="shortcut icon"]'])), 'favicon');
      addCandidate(abs(pickMeta(['meta[property="og:image"]'])), 'og_image');

      document.querySelectorAll('img,svg').forEach((el) => {
        const attrs = [
          el.getAttribute('alt') || '',
          el.getAttribute('class') || '',
          el.getAttribute('id') || '',
        ].join(' ').toLowerCase();
        if (!attrs.includes('logo')) return;
        const src = el.src || el.getAttribute('src') || '';
        addCandidate(abs(src), 'logo_hint');
      });

      const header = document.querySelector('header');
      if (header) {
        header.querySelectorAll('img').forEach((img) => {
          addCandidate(abs(img.src || img.getAttribute('src') || ''), 'header_asset');
        });
      }

      const cssVariables = [];
      const rootStyle = getComputedStyle(document.documentElement);
      for (const name of Array.from(rootStyle)) {
        if (!name.startsWith('--')) continue;
        const value = rootStyle.getPropertyValue(name).trim();
        if (value) cssVariables.push({ name, value });
      }

      const fontSelectors = ['body', 'h1', 'nav', 'button', 'a'];
      const fontSamples = [];
      for (const selector of fontSelectors) {
        const node = document.querySelector(selector);
        if (!node) continue;
        const family = getComputedStyle(node).fontFamily || '';
        if (family.trim()) fontSamples.push({ selector, family: family.trim() });
      }

      const colorSelectors = ['body', 'h1', 'h2', 'button', 'a', 'nav'];
      const styleColors = [];
      for (const selector of colorSelectors) {
        const node = document.querySelector(selector);
        if (!node) continue;
        const style = getComputedStyle(node);
        styleColors.push(style.color || '');
        styleColors.push(style.backgroundColor || '');
        styleColors.push(style.borderColor || '');
      }

      return {
        finalUrl: window.location.href,
        title: (document.title || '').trim(),
        description: pickMeta(['meta[name="description"]']).trim(),
        logoCandidates,
        cssVariables,
        styleColors,
        fontSamples,
      };
    })()
  `);
  const data = rawData as {
    finalUrl: string;
    title: string;
    description: string;
    logoCandidates: Array<{ url: string; kind: string }>;
    cssVariables: Array<{ name: string; value: string }>;
    styleColors: string[];
    fontSamples: Array<{ selector: string; family: string }>;
  };

  const uniqueLogoCandidates = new Map<string, CollectedAssetCandidate>();
  for (const candidate of data.logoCandidates) {
    const url = candidate.url?.trim();
    if (!url) continue;
    if (!uniqueLogoCandidates.has(url)) {
      uniqueLogoCandidates.set(url, {
        url,
        kind: (candidate.kind as CollectedAssetCandidate['kind']) || 'logo_hint',
      });
    }
  }

  const normalizedColors: string[] = [];
  for (const c of data.styleColors) {
    const normalized = normalizeColor(c);
    if (!normalized) continue;
    if (!normalizedColors.includes(normalized)) normalizedColors.push(normalized);
  }

  return {
    finalUrl: data.finalUrl,
    title: data.title,
    description: data.description,
    logoCandidates: Array.from(uniqueLogoCandidates.values()).slice(0, MAX_LOGO_CANDIDATES),
    cssVariables: data.cssVariables,
    styleColors: normalizedColors,
    fontSamples: data.fontSamples,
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

    const response = await page.goto(parsed.toString(), {
      waitUntil: 'domcontentloaded',
      timeout: NAV_TIMEOUT_MS,
    });
    if (!response) {
      throw new Error('No navigation response');
    }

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
  return await collectWebsiteSignals(parsed.toString());
}
