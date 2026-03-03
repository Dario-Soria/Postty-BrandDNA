import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { GoogleGenerativeAI } from '@google/generative-ai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BASE_PORT = Number(process.env.TEST_WEBSCRAPPER_PORT || 9091);
const MAX_PORT_ATTEMPTS = 10;

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function sendHtml(res, statusCode, html) {
  res.writeHead(statusCode, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
}

function normalizeUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('url is required');
  const parsed = new URL(raw.trim());
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http/https URLs are allowed');
  }
  return parsed.toString();
}

function normalizeColor(value) {
  const raw = String(value || '').trim();
  const hex = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const body = hex[1];
    if (body.length === 3) {
      return `#${body
        .split('')
        .map((c) => c + c)
        .join('')
        .toUpperCase()}`;
    }
    return `#${body.toUpperCase()}`;
  }
  const rgb = raw.match(/^rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!rgb) return null;
  const [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])].map((n) =>
    Math.max(0, Math.min(255, n))
  );
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

function dedupe(values) {
  const out = [];
  for (const value of values) {
    if (!value) continue;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

function scoreLogo(candidate, brandName) {
  let score = 0.2;
  if (candidate.kind === 'header') score += 0.35;
  if (candidate.kind === 'svg') score += 0.3;
  if (candidate.kind === 'ogimage') score += 0.25;
  if (candidate.kind === 'favicon') score += 0.15;

  const lowerUrl = (candidate.url || '').toLowerCase();
  const lowerAlt = (candidate.alt || '').toLowerCase();
  const lowerName = (brandName || '').toLowerCase();
  if (lowerUrl.includes('logo') || lowerAlt.includes('logo')) score += 0.2;
  if (lowerName && (lowerAlt.includes(lowerName) || lowerUrl.includes(lowerName.replace(/\s+/g, '-')))) score += 0.1;
  if ((candidate.width || 0) > 20 && (candidate.height || 0) > 20) score += 0.08;
  return Math.max(0, Math.min(1, score));
}

function detectPlatform({ generator, assetHosts, platformHints, finalUrl }) {
  const hints = [];
  let shopify = 0;
  let tiendanube = 0;
  let pretienda = 0;

  const g = (generator || '').toLowerCase();
  const url = (finalUrl || '').toLowerCase();
  const hosts = (assetHosts || []).map((h) => h.toLowerCase());
  const hintsLower = (platformHints || []).map((h) => h.toLowerCase());

  if (g.includes('shopify')) {
    shopify += 0.35;
    hints.push('generator:shopify');
  }
  if (hosts.some((h) => h.includes('shopify') || h.includes('myshopify.com'))) {
    shopify += 0.35;
    hints.push('asset:shopify');
  }
  if (hintsLower.some((h) => h.includes('shopify'))) {
    shopify += 0.3;
    hints.push('hint:shopify');
  }

  if (g.includes('nuvemshop') || g.includes('tiendanube')) {
    tiendanube += 0.35;
    hints.push('generator:tiendanube');
  }
  if (hosts.some((h) => h.includes('nuvemshop') || h.includes('tiendanube') || h.includes('mitiendanube'))) {
    tiendanube += 0.35;
    hints.push('asset:tiendanube');
  }
  if (hintsLower.some((h) => h.includes('nuvemshop') || h.includes('tiendanube'))) {
    tiendanube += 0.25;
    hints.push('hint:tiendanube');
  }
  if (url.includes('mitiendanube')) tiendanube += 0.15;

  if (g.includes('pretienda')) {
    pretienda += 0.35;
    hints.push('generator:pretienda');
  }
  if (hosts.some((h) => h.includes('pretienda')) || hintsLower.some((h) => h.includes('pretienda')) || url.includes('pretienda')) {
    pretienda += 0.35;
    hints.push('hint:pretienda');
  }

  const candidates = [
    { engine: 'shopify', score: shopify },
    { engine: 'tiendanube', score: tiendanube },
    { engine: 'pretienda', score: pretienda },
  ].sort((a, b) => b.score - a.score);

  const winner = candidates[0];
  if (!winner || winner.score < 0.35) {
    return { engine: 'custom', confidence: 0.35, hints: dedupe(hints).slice(0, 10) };
  }
  return {
    engine: winner.engine,
    confidence: Math.max(0, Math.min(1, winner.score)),
    hints: dedupe(hints).slice(0, 10),
  };
}

function inferVerticalFromText(text) {
  const t = (text || '').toLowerCase();
  if (/(camisa|pantal|ropa|outfit|fashion|indumentaria|streetwear|old money|remera)/.test(t)) return 'fashion';
  if (/(beauty|skin|cosmetic|maquillaje|perfume)/.test(t)) return 'beauty';
  if (/(supplement|protein|fitness|gym|whey)/.test(t)) return 'fitness';
  if (/(home|decor|furniture|kitchen|living room)/.test(t)) return 'home_decor';
  return 'unknown';
}

async function enrichSemanticSafe(envelope) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return {
      vertical: inferVerticalFromText([envelope.identity?.tagline, envelope.textSamples?.heroText].join(' ')),
      archetype: 'unspecified',
      brandVoice: 'neutral',
      keywords: [],
      confidence: 0.3,
    };
  }

  try {
    const ai = new GoogleGenerativeAI(apiKey);
    const model = ai.getGenerativeModel({ model: (process.env.GEMINI_TEXT_MODEL || 'gemini-1.5-pro').trim() });
    const prompt = [
      'Return STRICT JSON only with keys: vertical, archetype, brandVoice, keywords, confidence.',
      'Use ONLY provided structured safe signals (no assumptions).',
      'keywords must be an array of short strings (<=12).',
      JSON.stringify(envelope),
    ].join('\n');

    const result = await model.generateContent({
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
    });
    const parsed = JSON.parse(result.response.text().trim());
    return {
      vertical: String(parsed.vertical || inferVerticalFromText([envelope.identity?.tagline, envelope.textSamples?.heroText].join(' '))),
      archetype: String(parsed.archetype || 'unspecified'),
      brandVoice: String(parsed.brandVoice || 'neutral'),
      keywords: Array.isArray(parsed.keywords) ? parsed.keywords.map((x) => String(x)).filter(Boolean).slice(0, 12) : [],
      confidence: Math.max(0, Math.min(1, Number(parsed.confidence || 0))),
    };
  } catch {
    return {
      vertical: inferVerticalFromText([envelope.identity?.tagline, envelope.textSamples?.heroText].join(' ')),
      archetype: 'unspecified',
      brandVoice: 'neutral',
      keywords: [],
      confidence: 0.25,
    };
  }
}

async function scrapeWebsite(inputUrl) {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const page = await browser.newPage();
    await page.goto(inputUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => null);

    const collected = await page.evaluate(() => {
      const pickMeta = (selector) => {
        const node = document.querySelector(selector);
        if (!node) return '';
        return (node.getAttribute('content') || '').trim();
      };
      const compact = (v) => (v || '').replace(/\s+/g, ' ').trim();
      const safeText = (node, maxLen = 800) => compact(node?.innerText || node?.textContent || '').slice(0, maxLen);
      const abs = (raw) => {
        try {
          return new URL(raw, window.location.href).toString();
        } catch {
          return '';
        }
      };

      const title = compact(document.title || '');
      const description = compact(pickMeta('meta[name="description"]'));
      const siteName = compact(pickMeta('meta[property="og:site_name"]'));
      const generator = compact(pickMeta('meta[name="generator"]'));
      const ogImage = abs(pickMeta('meta[property="og:image"]'));
      const h1 = safeText(document.querySelector('h1'), 220);
      const heroText = safeText(document.querySelector('main') || document.body, 1200);
      const navTextSample = safeText(document.querySelector('nav'), 260);
      const topTextSample = compact([h1, heroText].filter(Boolean).join(' | ')).slice(0, 1200);

      const iconLinks = Array.from(document.querySelectorAll('link[rel*="icon"]'))
        .map((el) => abs(el.getAttribute('href')))
        .filter(Boolean);

      const assetHosts = [];
      const addHost = (raw) => {
        if (!raw) return;
        try {
          const u = new URL(raw, window.location.href);
          assetHosts.push(u.hostname.toLowerCase());
        } catch {}
      };
      document.querySelectorAll('script[src],link[href],img[src]').forEach((el) =>
        addHost(el.getAttribute('src') || el.getAttribute('href'))
      );

      const htmlLower = (document.documentElement.outerHTML || '').toLowerCase();
      const platformHints = [];
      if (typeof window.Shopify !== 'undefined' || htmlLower.includes('/cdn/shop/') || htmlLower.includes('shopify-features')) {
        platformHints.push('shopify');
      }
      if (htmlLower.includes('nuvemshop') || htmlLower.includes('tiendanube')) {
        platformHints.push('tiendanube');
      }
      if (htmlLower.includes('pretienda')) {
        platformHints.push('pretienda');
      }

      const logoCandidates = [];
      if (ogImage) logoCandidates.push({ url: ogImage, kind: 'ogimage', alt: '', width: null, height: null });
      for (const icon of iconLinks.slice(0, 8)) {
        logoCandidates.push({ url: icon, kind: 'favicon', alt: '', width: null, height: null });
      }
      const header = document.querySelector('header');
      if (header) {
        header.querySelectorAll('img').forEach((img) => {
          const src = abs(img.getAttribute('src') || img.src || '');
          if (!src) return;
          logoCandidates.push({
            url: src,
            kind: 'header',
            alt: compact(img.getAttribute('alt') || ''),
            width: Number(img.naturalWidth || 0) || null,
            height: Number(img.naturalHeight || 0) || null,
          });
        });
        header.querySelectorAll('svg').forEach((svg, idx) => {
          logoCandidates.push({
            url: `${window.location.href}#svg-${idx}`,
            kind: 'svg',
            alt: '',
            width: Number(svg.getAttribute('width') || 0) || null,
            height: Number(svg.getAttribute('height') || 0) || null,
          });
        });
      }

      const selectors = ['body', 'header', 'main', 'h1', 'h2', 'nav a', 'button', '[class*="price"]', '[class*="product"] h2'];
      const styleSamples = selectors
        .map((selector) => {
          const node = document.querySelector(selector);
          if (!node) return null;
          const s = getComputedStyle(node);
          return {
            selector,
            fontFamily: compact(s.fontFamily || ''),
            fontWeight: compact(s.fontWeight || ''),
            color: compact(s.color || ''),
            backgroundColor: compact(s.backgroundColor || ''),
            borderColor: compact(s.borderColor || ''),
            borderRadius: compact(s.borderRadius || ''),
            boxShadow: compact(s.boxShadow || ''),
            padding: compact(s.padding || ''),
            margin: compact(s.margin || ''),
          };
        })
        .filter(Boolean);

      const cssVars = [];
      const rootStyle = getComputedStyle(document.documentElement);
      for (const name of Array.from(rootStyle)) {
        if (!name.startsWith('--')) continue;
        const value = compact(rootStyle.getPropertyValue(name));
        if (value) cssVars.push({ name, value });
      }

      const fontLinks = Array.from(document.querySelectorAll('link[rel="stylesheet"], link[href*="fonts"]'))
        .map((node) => abs(node.getAttribute('href')))
        .filter(Boolean);

      return {
        finalUrl: window.location.href,
        title,
        description,
        siteName,
        generator,
        h1,
        heroText,
        navTextSample,
        topTextSample,
        assetHosts,
        platformHints,
        iconLinks,
        ogImage,
        logoCandidates,
        styleSamples,
        cssVars,
        fontLinks,
      };
    });

    const brandName = collected.siteName || collected.title || new URL(collected.finalUrl).hostname;
    const identity = {
      brandName,
      tagline: (collected.description || collected.topTextSample || '').slice(0, 160),
      domain: new URL(collected.finalUrl).hostname,
    };
    const platform = detectPlatform(collected);

    const logos = dedupe(
      (collected.logoCandidates || [])
        .map((candidate) => ({
          url: candidate.url,
          kind: candidate.kind,
          score: scoreLogo(candidate, identity.brandName),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 6)
        .map((entry) => JSON.stringify(entry))
    ).map((x) => JSON.parse(x));

    const families = dedupe(
      (collected.styleSamples || [])
        .flatMap((s) => String(s.fontFamily || '').split(','))
        .map((f) => f.replace(/["']/g, '').trim())
        .filter(Boolean)
        .filter((f) => !['sans-serif', 'serif', 'monospace', 'system-ui'].includes(f.toLowerCase()))
    ).slice(0, 8);
    const weights = dedupe((collected.styleSamples || []).map((s) => String(s.fontWeight || '').trim()).filter(Boolean)).slice(0, 8);
    const fonts = {
      families,
      primary: families[0] || '',
      secondary: families[1] || '',
      weights,
    };

    const colorHints = [
      ...(collected.cssVars || []).map((x) => x.value),
      ...(collected.styleSamples || []).flatMap((s) => [s.color, s.backgroundColor, s.borderColor]),
    ];
    const paletteHex = dedupe(colorHints.map((c) => normalizeColor(c)).filter(Boolean)).slice(0, 14);
    const neutrals = paletteHex.filter((hex) => {
      const m = String(hex).match(/^#([0-9A-F]{6})$/);
      if (!m) return false;
      const r = parseInt(m[1].slice(0, 2), 16);
      const g = parseInt(m[1].slice(2, 4), 16);
      const b = parseInt(m[1].slice(4, 6), 16);
      return Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b)) <= 14;
    });
    const nonNeutrals = paletteHex.filter((c) => !neutrals.includes(c));
    const palette = {
      hex: paletteHex,
      primary: nonNeutrals[0] || paletteHex[0] || '',
      secondary: nonNeutrals[1] || paletteHex[1] || '',
      accent: nonNeutrals[2] || '',
      neutrals: neutrals.slice(0, 6),
      sources: ['cssVars', 'computedStyles'],
    };

    const spacingValues = (collected.styleSamples || [])
      .flatMap((s) => [s.padding, s.margin])
      .map((v) => Number(String(v).match(/-?\d+(\.\d+)?/)?.[0] || 0))
      .filter((n) => n > 0);
    const avgSpacing = spacingValues.length
      ? spacingValues.reduce((a, b) => a + b, 0) / spacingValues.length
      : 0;
    const radiusValues = (collected.styleSamples || [])
      .map((s) => Number(String(s.borderRadius).match(/-?\d+(\.\d+)?/)?.[0] || 0))
      .filter((n) => n > 0);
    const avgRadius = radiusValues.length ? radiusValues.reduce((a, b) => a + b, 0) / radiusValues.length : 0;
    const uiSignals = {
      buttonStyle: avgRadius >= 12 ? 'rounded' : 'standard',
      borderRadiusHint: avgRadius >= 16 ? 'rounded' : avgRadius > 0 ? 'mixed' : 'sharp',
      spacingHint: avgSpacing >= 22 ? 'airy' : avgSpacing > 0 && avgSpacing <= 10 ? 'compact' : 'balanced',
      shadowHint: (collected.styleSamples || []).some((s) => s.boxShadow && s.boxShadow !== 'none') ? 'elevated' : 'flat',
      densityScore: Number(Math.max(0, Math.min(1, 1 - Math.min(1, avgSpacing / 40))).toFixed(3)),
    };

    const textSamples = {
      title: collected.title || '',
      description: collected.description || '',
      h1: collected.h1 || '',
      heroText: collected.heroText || '',
      navTextSample: collected.navTextSample || '',
    };

    const semantic = await enrichSemanticSafe({
      identity,
      platform,
      textSamples,
      palette: {
        primary: palette.primary,
        secondary: palette.secondary,
        accent: palette.accent,
        hex: palette.hex.slice(0, 8),
      },
      fonts: fonts.families.slice(0, 6),
      productHints: textSamples.heroText.slice(0, 200),
    });

    return {
      identity,
      platform,
      logos,
      fonts,
      palette,
      uiSignals,
      textSamples,
      semantic,
      meta: {
        finalUrl: collected.finalUrl,
        fetchMode: 'playwright',
        errors: [],
      },
      debug: {
        siteName: collected.siteName,
        generator: collected.generator,
        topTextSample: collected.topTextSample,
      },
    };
  } finally {
    await browser.close();
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url || '/', 'http://localhost');

    if (req.method === 'GET' && requestUrl.pathname === '/') {
      const html = await readFile(path.join(__dirname, 'public', 'index.html'), 'utf8');
      return sendHtml(res, 200, html);
    }

    if (req.method === 'GET' && requestUrl.pathname === '/api/scrape') {
      let normalized;
      try {
        normalized = normalizeUrl(requestUrl.searchParams.get('url') || '');
      } catch (error) {
        return sendJson(res, 400, {
          ok: false,
          error: error instanceof Error ? error.message : 'Invalid URL',
        });
      }

      const startedAt = Date.now();
      const scraped = await scrapeWebsite(normalized);
      return sendJson(res, 200, {
        ok: true,
        inputUrl: normalized,
        elapsedMs: Date.now() - startedAt,
        data: scraped,
      });
    }

    return sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (error) {
    return sendJson(res, 500, {
      ok: false,
      error: error instanceof Error ? error.message : 'Unexpected error',
    });
  }
});

function startServer() {
  let port = BASE_PORT;
  const maxPort = BASE_PORT + MAX_PORT_ATTEMPTS - 1;

  server.on('error', (error) => {
    if (error && error.code === 'EADDRINUSE' && port < maxPort) {
      port += 1;
      server.listen(port);
      return;
    }

    console.error('Failed to start webscrapper server:', error);
    process.exit(1);
  });

  server.on('listening', () => {
    console.log(`Webscrapper test site running on http://localhost:${port}`);
  });

  server.listen(port);
}

startServer();
