import { acquireBrandSlot } from '../../services/brandQueue';
import {
  claimNextQueuedJob,
  createVersion,
  updateJobStatus,
  upsertBrandProfile,
  type BrandJobRecord,
} from '../../services/brandProfileStore';
import { collectWebsiteSignals } from './collectors/websiteCollector';
import { collectInstagramProfileSignals } from './collectors/instagramCollector';
import { extractLogos } from './extractors/logoExtractor';
import { extractDeterministicColors } from './extractors/colorExtractor';
import { extractDeterministicFonts } from './extractors/fontExtractor';
import { classifyStyleStructured } from './extractors/styleClassifier';
import { scoreBrandProfileConfidence } from './scoring/confidenceScorer';

let processorTimer: NodeJS.Timeout | null = null;
let draining = false;

async function processJob(job: BrandJobRecord): Promise<void> {
  const slot = await acquireBrandSlot();
  try {
    const collected =
      job.source_type === 'instagram'
        ? await collectInstagramProfileSignals(job.source_value)
        : await collectWebsiteSignals(job.source_value);

    const logos = await extractLogos({
      workspaceId: job.workspace_id,
      signals: collected,
    });
    const colors = await extractDeterministicColors({
      signals: collected,
      uploadedLogoUrls: logos.map((logo) => logo.s3Url),
    });
    const fonts = extractDeterministicFonts(collected);

    const extracted = { logos, colors, fonts };
    const style = await classifyStyleStructured({ collected, extracted });
    const confidence = scoreBrandProfileConfidence({ collected, extracted });

    const profileJson = {
      source: {
        type: job.source_type,
        value: job.source_value,
      },
      logos: logos.map((logo) => ({
        url: logo.s3Url,
        contentType: logo.contentType,
        width: logo.width,
        height: logo.height,
      })),
      palette: colors,
      fonts,
      style,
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
