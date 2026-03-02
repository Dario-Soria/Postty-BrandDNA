import { analyzeCaptions } from './analyzers/captionAnalyzer';
import { analyzeMediaMix } from './analyzers/mediaMixAnalyzer';
import { analyzePalette } from './analyzers/paletteAnalyzer';
import { downloadThumbnailBuffer, fetchInstagramProfile, fetchInstagramRecentMedia } from './instagramApiClient';
import { classifyInstagramDnaWithGemini } from './styleClassifierGemini';
import { decryptTokenAtRest } from './metaOauth';
import { acquireInstagramDnaSlot } from '../../services/instagramDnaQueue';
import {
  claimNextInstagramDnaJob,
  completeInstagramDnaJobWithProfile,
  failStaleRunningInstagramDnaJobs,
  getInstagramConnection,
  type InstagramDnaJobRecord,
  updateInstagramDnaJob,
} from '../../services/instagramDnaStore';

let draining = false;
const MAX_JOB_RUNTIME_MINUTES = 10;

function parseSampleSize(inputJson: Record<string, unknown>): number {
  const raw = Number(inputJson.sampleSize || 18);
  if (!Number.isFinite(raw) || raw <= 0) return 18;
  return Math.min(18, Math.round(raw));
}

function parseDebug(inputJson: Record<string, unknown>): boolean {
  return inputJson.debug === true;
}

async function processJob(job: InstagramDnaJobRecord): Promise<void> {
  const slot = await acquireInstagramDnaSlot();
  try {
    console.info(
      JSON.stringify({
        event: 'instagram_dna_sync_start',
        workspaceId: job.workspace_id,
        igUserId: job.ig_user_id,
        jobId: job.id,
      })
    );
    await updateInstagramDnaJob({
      workspaceId: job.workspace_id,
      jobId: job.id,
      progressJson: {
        phase: 'loading_connection',
        queueWaitMs: slot.queueWaitMs,
      },
    });

    const connection = await getInstagramConnection({
      workspaceId: job.workspace_id,
      igUserId: job.ig_user_id,
    });
    if (!connection) {
      throw new Error('Instagram connection not found for workspace/account');
    }

    const accessToken = decryptTokenAtRest(connection.access_token_encrypted);
    const sampleSize = parseSampleSize(job.input_json);
    const debug = parseDebug(job.input_json);

    await updateInstagramDnaJob({
      workspaceId: job.workspace_id,
      jobId: job.id,
      progressJson: {
        phase: 'fetching_instagram_data',
        queueWaitMs: slot.queueWaitMs,
      },
    });

    const [profile, recentMedia] = await Promise.all([
      fetchInstagramProfile({ igUserId: job.ig_user_id, accessToken }),
      fetchInstagramRecentMedia({ igUserId: job.ig_user_id, accessToken, limit: sampleSize }),
    ]);

    const thumbnails = (
      await Promise.all(
        recentMedia.map(async (item) => {
          if (!item.thumbnailUrl) return null;
          try {
            const buffer = await downloadThumbnailBuffer(item.thumbnailUrl);
            return { mediaId: item.id, buffer, url: item.thumbnailUrl };
          } catch {
            return null;
          }
        })
      )
    ).filter((item): item is { mediaId: string; buffer: Buffer; url: string } => !!item);

    await updateInstagramDnaJob({
      workspaceId: job.workspace_id,
      jobId: job.id,
      progressJson: {
        phase: 'deterministic_analysis',
        mediaCount: recentMedia.length,
        thumbnailCount: thumbnails.length,
      },
    });

    const [palette, mediaMix, captionStats] = await Promise.all([
      analyzePalette(thumbnails.map((item) => item.buffer)),
      Promise.resolve(analyzeMediaMix(recentMedia.map((item) => item.mediaType))),
      Promise.resolve(analyzeCaptions(recentMedia.map((item) => item.caption))),
    ]);

    await updateInstagramDnaJob({
      workspaceId: job.workspace_id,
      jobId: job.id,
      progressJson: {
        phase: 'gemini_classification',
        mediaCount: recentMedia.length,
      },
    });

    const aiClassification = await classifyInstagramDnaWithGemini({
      profile: {
        username: profile.username,
        biography: profile.biography,
        website: profile.website,
      },
      deterministic: {
        palette,
        mediaMix,
        captionStats: {
          totalCaptions: captionStats.totalCaptions,
          avgLength: captionStats.avgLength,
          medianLength: captionStats.medianLength,
          avgEmojiDensity: captionStats.avgEmojiDensity,
          avgHashtagDensity: captionStats.avgHashtagDensity,
          ctaPhraseCounts: captionStats.ctaPhraseCounts,
        },
      },
      captionSamples: captionStats.sanitizedSamples.slice(0, 10),
    });

    const dnaJson: Record<string, unknown> = {
      profile: {
        igUserId: profile.igUserId,
        username: profile.username,
        biography: profile.biography,
        website: profile.website,
        followersCount: profile.followersCount,
        mediaCount: profile.mediaCount,
      },
      palette,
      mediaMix,
      captionStrategy: {
        totalCaptions: captionStats.totalCaptions,
        avgLength: captionStats.avgLength,
        medianLength: captionStats.medianLength,
        avgEmojiDensity: captionStats.avgEmojiDensity,
        avgHashtagDensity: captionStats.avgHashtagDensity,
        ctaPhraseCounts: captionStats.ctaPhraseCounts,
      },
    };
    if (aiClassification) {
      dnaJson.classification = aiClassification;
    }

    const signalsJson: Record<string, unknown> = {
      sampleSize,
      queueWaitMs: slot.queueWaitMs,
      mediaIds: recentMedia.map((item) => item.id),
      mediaTypes: recentMedia.map((item) => item.mediaType),
      engagement: {
        likeCounts: recentMedia.map((item) => item.likeCount),
        commentsCounts: recentMedia.map((item) => item.commentsCount),
      },
      captionSamples: captionStats.sanitizedSamples.slice(0, 10),
      // Debug-only and off by default; thumbnails are never persisted unless explicitly requested.
      debug: debug
        ? {
            thumbnailUrls: thumbnails.map((item) => item.url),
          }
        : { enabled: false },
    };

    const profileVersion = await completeInstagramDnaJobWithProfile({
      workspaceId: job.workspace_id,
      igUserId: job.ig_user_id,
      createdByUid: job.created_by_uid,
      sampleSize,
      dnaJson,
      signalsJson,
      jobId: job.id,
    });
    console.info(
      JSON.stringify({
        event: 'instagram_dna_sync_complete',
        workspaceId: job.workspace_id,
        igUserId: job.ig_user_id,
        jobId: job.id,
        version: profileVersion.version,
      })
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown instagram dna processing error';
    console.error(
      JSON.stringify({
        event: 'instagram_dna_sync_failure',
        workspaceId: job.workspace_id,
        igUserId: job.ig_user_id,
        jobId: job.id,
        error: errorMessage,
      })
    );
    await updateInstagramDnaJob({
      workspaceId: job.workspace_id,
      jobId: job.id,
      status: 'failed',
      progressJson: {
        phase: 'failed',
      },
      errorMessage,
    });
  } finally {
    // Always release queue slot, including failed jobs.
    slot.release();
  }
}

async function drainQueue(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    await failStaleRunningInstagramDnaJobs(MAX_JOB_RUNTIME_MINUTES);
    while (true) {
      const job = await claimNextInstagramDnaJob();
      if (!job) break;
      await processJob(job);
    }
  } finally {
    draining = false;
  }
}

export function kickInstagramDnaJobProcessor(): void {
  void drainQueue();
}
