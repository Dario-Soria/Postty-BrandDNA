import { acquireBrandSlot } from '../../services/brandQueue';
import {
  claimNextQueuedJob,
  createVersion,
  updateJobStatus,
  upsertBrandProfile,
  type BrandJobRecord,
} from '../../services/brandProfileStore';
import { collectWebsiteSignals } from './collectors/websiteCollector';
import { collectWebsiteSignalsHttpFallback } from './collectors/httpFallbackCollector';
import { collectInstagramProfileSignals } from './collectors/instagramCollector';
import { extractLogos } from './extractors/logoExtractor';
import { extractDeterministicColors } from './extractors/colorExtractor';
import { extractDeterministicFonts } from './extractors/fontExtractor';
import { extractPaletteProfile } from './extractors/paletteExtractor';
import { extractUiSignals } from './extractors/uiSignalsExtractor';
import { extractPlatform } from './extractors/platformExtractor';
import { extractIdentity } from './extractors/identityExtractor';
import { classifyStyleStructured } from './extractors/styleClassifier';
import { enrichBrandSemanticProfile } from './extractors/semanticEnricher';
import { scoreBrandProfileConfidence } from './scoring/confidenceScorer';
import type {
  BrandCollectedSignals,
  BrandSemanticProfile,
  BrandTextSamples,
  BrandUiSignals,
  ExtractedBrandSignals,
} from './types';

let processorTimer: NodeJS.Timeout | null = null;
let draining = false;

async function processJob(job: BrandJobRecord): Promise<void> {
  const slot = await acquireBrandSlot();
  try {
    const startedAt = Date.now();
    const extractionErrors: string[] = [];

    let collected: BrandCollectedSignals;
    let fetchMode: 'playwright' | 'http_fallback' = 'playwright';

    if (job.source_type === 'instagram') {
      collected = await collectInstagramProfileSignals(job.source_value);
    } else {
      try {
        collected = await collectWebsiteSignals(job.source_value);
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown Playwright collector error';
        extractionErrors.push(`Playwright collector failed: ${reason}`);
        const fallback = await collectWebsiteSignalsHttpFallback(job.source_value);
        collected = fallback.collected;
        fetchMode = 'http_fallback';
        extractionErrors.push(...fallback.errors);
      }
    }

    const identity = extractIdentity(collected);
    const platform = extractPlatform(collected);

    let logosResult: Awaited<ReturnType<typeof extractLogos>> = {
      logos: [],
      primaryLogoUrl: '',
      uploadedLogoUrls: [],
      errors: ['Logo extractor did not run'],
    };
    try {
      logosResult = await extractLogos({
        workspaceId: job.workspace_id,
        signals: collected,
        brandName: identity.brandName,
      });
      extractionErrors.push(...logosResult.errors);
    } catch (error) {
      extractionErrors.push(`Logo extractor failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }

    const fonts = extractDeterministicFonts(collected);
    if (!fonts.families.length) extractionErrors.push('No font families extracted');

    let logoPaletteHints: string[] = [];
    try {
      logoPaletteHints = await extractDeterministicColors({
        signals: collected,
        uploadedLogoUrls: logosResult.uploadedLogoUrls.length ? logosResult.uploadedLogoUrls : logosResult.logos.map((x) => x.url),
      });
    } catch (error) {
      extractionErrors.push(`Logo palette hint extraction failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
    const palette = extractPaletteProfile({ signals: collected, logoPaletteHints });
    if (palette.hex.length < 2) extractionErrors.push('Palette extraction returned limited colors');

    const textSamples: BrandTextSamples = {
      title: collected.title || '',
      description: collected.description || '',
      h1: collected.h1 || '',
      heroText: collected.heroText || '',
      navTextSample: collected.navTextSample || '',
    };

    const uiSignals: BrandUiSignals = extractUiSignals(collected);

    const extracted: ExtractedBrandSignals = {
      logos: logosResult.logos,
      primaryLogoUrl: logosResult.primaryLogoUrl || logosResult.logos[0]?.url || '',
      fonts,
      palette,
      platform,
      identity,
      uiSignals,
      textSamples,
    };

    let style = {
      tone: 'neutral',
      ctaStyle: 'unspecified',
      layoutTendency: 'balanced',
      notes: 'style fallback',
    };
    try {
      style = await classifyStyleStructured({ collected, extracted });
    } catch (error) {
      extractionErrors.push(`Style classifier failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }

    let semantic: BrandSemanticProfile = {
      vertical: 'unknown',
      archetype: 'unspecified',
      brandVoice: 'neutral',
      keywords: [],
      confidence: 0,
    };
    try {
      semantic = await enrichBrandSemanticProfile({ collected, extracted });
    } catch (error) {
      extractionErrors.push(`Semantic enrichment failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }

    const confidence = scoreBrandProfileConfidence({ collected, extracted });
    const elapsedMs = Date.now() - startedAt;

    const profileJson = {
      source: {
        type: job.source_type,
        value: job.source_value,
      },
      identity,
      platform,
      logos: extracted.logos,
      primaryLogoUrl: extracted.primaryLogoUrl,
      textSamples,
      palette,
      fonts,
      uiSignals,
      semantic,
      style,
      meta: {
        finalUrl: collected.finalUrl,
        elapsedMs,
        fetchMode,
        errors: extractionErrors,
      },
    };

    const signalsJson = {
      collected,
      extracted,
      queueWaitMs: slot.queueWaitMs,
    };

    const profile = await upsertBrandProfile({
      workspaceId: job.workspace_id,
      sourceType: job.source_type,
      sourceValue: job.source_value,
      createdByUid: job.created_by_uid,
      status: 'ready',
      confidenceScore: confidence,
      profileJson,
      signalsJson,
    });

    await createVersion({
      workspaceId: job.workspace_id,
      profileId: profile.id,
      createdByUid: job.created_by_uid,
      source: 'job',
      versionJson: profile.profile_json,
    });

    await updateJobStatus({
      jobId: job.id,
      workspaceId: job.workspace_id,
      status: 'succeeded',
      profileId: profile.id,
      resultJson: {
        confidence,
        profileId: profile.id,
        fetchMode,
        errors: extractionErrors,
      },
      errorMessage: null,
    });
  } catch (error) {
    await updateJobStatus({
      jobId: job.id,
      workspaceId: job.workspace_id,
      status: 'failed',
      errorMessage: error instanceof Error ? error.message : 'Unknown processing error',
    });
  } finally {
    slot.release();
  }
}

async function drainQueue(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    while (true) {
      const job = await claimNextQueuedJob();
      if (!job) break;
      // Fire-and-await sequentially so global queue and DB state remain deterministic.
      await processJob(job);
    }
  } finally {
    draining = false;
  }
}

export function kickBrandJobProcessor(): void {
  void drainQueue();
}

export function startBrandJobProcessor(): void {
  if (processorTimer) return;
  const pollMs = Math.max(500, parseInt(process.env.POSTTY_BRAND_JOB_POLL_MS || '1000', 10) || 1000);
  processorTimer = setInterval(() => {
    void drainQueue();
  }, pollMs);
  processorTimer.unref();
}

export function stopBrandJobProcessor(): void {
  if (!processorTimer) return;
  clearInterval(processorTimer);
  processorTimer = null;
}
