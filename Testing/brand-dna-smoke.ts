import { collectWebsiteSignals } from '../src/modules/brandIntelligence/collectors/websiteCollector';
import { collectWebsiteSignalsHttpFallback } from '../src/modules/brandIntelligence/collectors/httpFallbackCollector';
import { extractIdentity } from '../src/modules/brandIntelligence/extractors/identityExtractor';
import { extractPlatform } from '../src/modules/brandIntelligence/extractors/platformExtractor';
import { extractLogos } from '../src/modules/brandIntelligence/extractors/logoExtractor';
import { extractDeterministicFonts } from '../src/modules/brandIntelligence/extractors/fontExtractor';
import { extractDeterministicColors } from '../src/modules/brandIntelligence/extractors/colorExtractor';
import { extractPaletteProfile } from '../src/modules/brandIntelligence/extractors/paletteExtractor';
import { extractUiSignals } from '../src/modules/brandIntelligence/extractors/uiSignalsExtractor';
import { enrichBrandSemanticProfile } from '../src/modules/brandIntelligence/extractors/semanticEnricher';
import type { BrandCollectedSignals, PlatformEngine } from '../src/modules/brandIntelligence/types';

type SmokeTarget = {
  name: string;
  url: string;
  expectedEngine?: PlatformEngine;
  optional?: boolean;
};

function assertCheck(check: boolean, message: string): void {
  if (!check) throw new Error(message);
}

async function probeReachable(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'follow', signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function resolvePretiendaUrl(): Promise<string> {
  const fromEnv = (process.env.PRETIENDA_TEST_URL || '').trim();
  if (fromEnv) return fromEnv;

  const candidates = [
    'https://pretienda.com',
    'https://www.pretienda.com',
    'https://demo.pretienda.com',
  ];

  for (const candidate of candidates) {
    if (await probeReachable(candidate)) return candidate;
  }
  return candidates[0];
}

async function collectWithFallback(url: string): Promise<{
  collected: BrandCollectedSignals;
  fetchMode: 'playwright' | 'http_fallback';
  errors: string[];
}> {
  try {
    const collected = await collectWebsiteSignals(url);
    return { collected, fetchMode: 'playwright', errors: [] };
  } catch (error) {
    const fallback = await collectWebsiteSignalsHttpFallback(url);
    return {
      collected: fallback.collected,
      fetchMode: 'http_fallback',
      errors: [`Playwright failed: ${error instanceof Error ? error.message : 'unknown error'}`, ...fallback.errors],
    };
  }
}

async function runTarget(target: SmokeTarget): Promise<void> {
  const workspaceId = (process.env.BRAND_SMOKE_WORKSPACE_ID || 'brand-smoke').trim();
  const { collected, fetchMode, errors } = await collectWithFallback(target.url);

  const identity = extractIdentity(collected);
  const platform = extractPlatform(collected);
  const logoResult = await extractLogos({
    workspaceId,
    signals: collected,
    brandName: identity.brandName,
  });
  const fonts = extractDeterministicFonts(collected);
  const logoPaletteHints = await extractDeterministicColors({
    signals: collected,
    uploadedLogoUrls: logoResult.uploadedLogoUrls.length ? logoResult.uploadedLogoUrls : logoResult.logos.map((l) => l.url),
  });
  const palette = extractPaletteProfile({ signals: collected, logoPaletteHints });
  const textSamples = {
    title: collected.title,
    description: collected.description,
    h1: collected.h1,
    heroText: collected.heroText,
    navTextSample: collected.navTextSample,
  };
  const uiSignals = extractUiSignals(collected);

  const extracted = {
    identity,
    platform,
    logos: logoResult.logos,
    primaryLogoUrl: logoResult.primaryLogoUrl,
    fonts,
    palette,
    uiSignals,
    textSamples,
  };
  const semantic = await enrichBrandSemanticProfile({ collected, extracted });

  // Fallback-aware assertions.
  if (fetchMode === 'http_fallback') {
    assertCheck(errors.length > 0, `${target.name}: fallback mode requires non-empty errors[]`);
    assertCheck(Boolean(identity.domain), `${target.name}: fallback should keep domain`);
  } else {
    assertCheck(platform.confidence > 0.6, `${target.name}: platform confidence must be > 0.6`);
    if (target.expectedEngine) {
      assertCheck(
        platform.engine === target.expectedEngine,
        `${target.name}: expected platform ${target.expectedEngine}, got ${platform.engine}`
      );
    } else {
      assertCheck(platform.engine !== 'custom', `${target.name}: platform engine should not be custom`);
    }
    assertCheck(logoResult.logos.length >= 1, `${target.name}: expected >= 1 logo`);
    assertCheck(fonts.families.length >= 2, `${target.name}: expected >= 2 font families`);
    assertCheck(palette.hex.length >= 5, `${target.name}: expected palette.hex >= 5`);
  }

  const report = {
    target: target.name,
    inputUrl: target.url,
    finalUrl: collected.finalUrl,
    fetchMode,
    errors: [...errors, ...logoResult.errors].slice(0, 20),
    identity,
    platform,
    logos: logoResult.logos.slice(0, 3),
    fonts,
    palette: {
      hex: palette.hex.slice(0, 8),
      primary: palette.primary,
      secondary: palette.secondary,
      accent: palette.accent,
    },
    semantic,
  };
  console.log(JSON.stringify(report, null, 2));
}

async function main(): Promise<void> {
  const pretiendaUrl = await resolvePretiendaUrl();
  const pretiendaResolved = await probeReachable(pretiendaUrl);
  const targets: SmokeTarget[] = [
    { name: 'Shopify', url: process.env.SHOPIFY_TEST_URL || 'https://starconcept.co' },
    { name: 'Tiendanube', url: process.env.TIENDANUBE_TEST_URL || 'https://yadashop.mitiendanube.com', expectedEngine: 'tiendanube' },
    { name: 'Pretienda', url: pretiendaUrl, expectedEngine: 'pretienda', optional: !pretiendaResolved },
  ];

  const failures: string[] = [];
  for (const target of targets) {
    try {
      await runTarget(target);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (target.optional) {
        console.warn(`SMOKE_SKIP ${target.name}: ${message}`);
        continue;
      }
      failures.push(`${target.name}: ${message}`);
      console.error(`SMOKE_FAIL ${target.name}: ${message}`);
    }
  }

  if (failures.length) {
    throw new Error(`Smoke test failures:\n- ${failures.join('\n- ')}`);
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
