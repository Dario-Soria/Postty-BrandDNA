import sharp from 'sharp';
import { uploadBrandLogo } from '../../../services/imageUploader';
import type { BrandCollectedSignals, BrandLogo, CollectedAssetCandidate } from '../types';
import { assertHostIsPublic, assertSafeHttpUrl } from '../collectors/networkGuards';

const MAX_LOGO_BYTES = 10 * 1024 * 1024;
const MAX_DOWNLOADS = 12;
const MAX_REDIRECTS = 3;
const MAX_OUTPUT_LOGOS = 6;

async function fetchImageWithGuards(rawUrl: string): Promise<{ buffer: Buffer; contentType: string }> {
  let currentUrl = rawUrl;

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const parsed = assertSafeHttpUrl(currentUrl);
    await assertHostIsPublic(parsed.hostname);

    const response = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': 'postty-brand-intelligence/1.0',
        accept: 'image/*,*/*;q=0.8',
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Redirect without location');
      currentUrl = new URL(location, parsed.toString()).toString();
      continue;
    }

    if (!response.ok) {
      throw new Error(`Failed to fetch image (${response.status})`);
    }

    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/')) {
      throw new Error('Logo candidate is not image content');
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_LOGO_BYTES) {
      throw new Error('Logo candidate too large');
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.byteLength > MAX_LOGO_BYTES) {
      throw new Error('Logo candidate too large');
    }

    return { buffer, contentType };
  }

  throw new Error('Too many redirects while fetching logo');
}

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function candidateScore(candidate: CollectedAssetCandidate, brandName: string): number {
  let score = 0.2;
  if (candidate.kind === 'header') score += 0.35;
  if (candidate.kind === 'svg') score += 0.3;
  if (candidate.kind === 'ogimage') score += 0.22;
  if (candidate.kind === 'favicon') score += 0.16;

  const urlLower = (candidate.url || '').toLowerCase();
  const altLower = (candidate.alt || '').toLowerCase();
  const sourceLower = (candidate.source || '').toLowerCase();
  if (urlLower.includes('logo') || sourceLower.includes('logo')) score += 0.22;
  if (altLower.includes('logo')) score += 0.15;

  const brand = (brandName || '').toLowerCase().trim();
  if (brand && (altLower.includes(brand) || urlLower.includes(brand.replace(/\s+/g, '-')))) score += 0.12;

  const width = candidate.width ?? candidate.bboxWidth ?? 0;
  const height = candidate.height ?? candidate.bboxHeight ?? 0;
  if (width > 20 && height > 20 && width < 800 && height < 500) score += 0.1;
  if (width > 0 && height > 0) {
    const ratio = width / height;
    if (ratio >= 0.7 && ratio <= 8) score += 0.08;
  }
  return clamp01(score);
}

type LogoExtractionResult = {
  logos: BrandLogo[];
  primaryLogoUrl: string;
  uploadedLogoUrls: string[];
  errors: string[];
};

export async function extractLogos(params: {
  workspaceId: string;
  signals: BrandCollectedSignals;
  brandName: string;
}): Promise<LogoExtractionResult> {
  const errors: string[] = [];
  const uploadedLogoUrls: string[] = [];
  const unique = new Map<string, CollectedAssetCandidate>();

  for (const candidate of params.signals.logoCandidates || []) {
    const url = (candidate.url || '').trim();
    if (!url) continue;
    if (!unique.has(url)) unique.set(url, candidate);
  }

  const ranked = Array.from(unique.values())
    .map((candidate) => ({ candidate, score: candidateScore(candidate, params.brandName) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_DOWNLOADS);

  const output: BrandLogo[] = [];

  for (const entry of ranked) {
    const { candidate, score } = entry;
    const sourceUrl = candidate.url;

    if (candidate.kind === 'svg' && sourceUrl.includes('#inline-svg-')) {
      output.push({
        url: sourceUrl,
        kind: candidate.kind,
        score,
        sourceUrl,
      });
      continue;
    }

    let finalUrl = sourceUrl;
    try {
      const { buffer, contentType } = await fetchImageWithGuards(sourceUrl);
      await sharp(buffer).metadata().catch(() => null);

      try {
        const uploaded = await uploadBrandLogo({
          workspaceId: params.workspaceId,
          buffer,
          contentType,
        });
        finalUrl = uploaded.url;
        uploadedLogoUrls.push(uploaded.url);
      } catch (uploadError) {
        errors.push(
          `Logo upload failed for ${sourceUrl}: ${uploadError instanceof Error ? uploadError.message : 'unknown'}`
        );
      }
    } catch (error) {
      errors.push(`Logo fetch failed for ${sourceUrl}: ${error instanceof Error ? error.message : 'unknown'}`);
      // Keep deterministic fallback to source URL when direct fetch/upload fails.
    }

    output.push({
      url: finalUrl,
      kind: candidate.kind,
      score,
      sourceUrl,
    });
  }

  const logos = output
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_OUTPUT_LOGOS);

  const primaryLogoUrl = logos[0]?.url || params.signals.ogImage || params.signals.iconLinks[0] || '';
  if (!logos.length) errors.push('No usable logo candidates extracted');

  return {
    logos,
    primaryLogoUrl,
    uploadedLogoUrls,
    errors,
  };
}
